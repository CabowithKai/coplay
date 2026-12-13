// 眼睛：一张截图进来，几行字幕出去，外加一句“这一屏值不值得叫他”。几种认法：
//   api    —— 任何 OpenAI 兼容接口上的识图模型（地址、钥匙、模型名三个空）
//   claude —— 本机 Claude Code 登录着的订阅，叫最便宜的模型来认
//   vision —— macOS 系统自带的认字（和 iPhone 快捷指令里“从图像中提取文本”是同一家），只认字，不判断
//   combo  —— 系统认字先打草稿，再把草稿和图一起交给识图模型
// 用法：node eyes/extract.mjs <api|claude|vision|combo> <截图路径>
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildPrompt, buildSortPrompt, parseOutput, parseSort } from './prompt.mjs';

const run = promisify(execFile);
const BIG = 16 * 1024 * 1024;

// 把截图缩成长边不超过 maxSide 的 JPEG：字还看得清，传得快，也省钱。
// 缩图借系统里现成的工具：macOS 自带的 sips，别的系统上的 ImageMagick（magick，老版本叫 convert）或 ffmpeg，哪个在就用哪个。
// 一个都没有也不拦路：把原图照搬过去认，只是慢一点、贵一点。
// COPLAY_SHRINK 可以点名用哪个（sips / magick / convert / ffmpeg），写 none 就是不缩。
const SHRINKERS = {
  sips: (input, out, side) => ['sips', ['-Z', String(side), '-s', 'format', 'jpeg', '-s', 'formatOptions', '75', input, '--out', out]],
  magick: (input, out, side) => ['magick', [input, '-resize', `${side}x${side}>`, '-quality', '75', out]],
  convert: (input, out, side) => ['convert', [input, '-resize', `${side}x${side}>`, '-quality', '75', out]],
  ffmpeg: (input, out, side) => ['ffmpeg', ['-y', '-loglevel', 'error', '-i', input, '-vf', `scale=w='min(${side},iw)':h='min(${side},ih)':force_original_aspect_ratio=decrease`, '-frames:v', '1', '-update', '1', '-q:v', '4', out]],
};
// Windows 上的 convert 是系统自带的磁盘工具，不是 ImageMagick，不去碰它。
const SHRINK_ORDER = process.platform === 'darwin' ? ['sips', 'magick', 'ffmpeg'] : process.platform === 'win32' ? ['magick', 'ffmpeg'] : ['magick', 'convert', 'ffmpeg'];
let shrinker; // 记住头一个能用的；试过一圈都没有就是 null

export async function shrink(imagePath, dir, maxSide = 1600) {
  const out = path.join(dir, 'shot.jpg');
  const named = process.env.COPLAY_SHRINK;
  if (named && named !== 'none' && !SHRINKERS[named]) throw new Error(`COPLAY_SHRINK 不认识 ${named}，能填的是 ${Object.keys(SHRINKERS).join(' / ')} / none`);
  const candidates = named === 'none' ? [] : named ? [named] : shrinker === undefined ? SHRINK_ORDER : shrinker ? [shrinker] : [];
  for (const name of candidates) {
    const [command, args] = SHRINKERS[name](imagePath, out, maxSide);
    try {
      await run(command, args);
      if (!named) shrinker = name;
      return out;
    } catch (error) {
      if (named) throw new Error(`用 ${name} 缩图没成：${String(error.stderr || error.message).trim().slice(0, 200)}`);
    }
  }
  if (!named && shrinker === undefined) {
    shrinker = null;
    console.error('（没找到缩图的工具：sips、ImageMagick、ffmpeg 都不在。截图会原样送去认，能用，只是慢一点、贵一点。）');
  }
  // 原图照搬一份到这个文件夹里：后面的认法只认这个文件夹里的图。
  const same = path.join(dir, `shot${path.extname(imagePath).toLowerCase() || '.png'}`);
  await copyFile(imagePath, same);
  return same;
}

// api 这条路不替人挑：接口地址、钥匙、模型名，三样都要自己给。缺了哪样，照直说。
function needApi({ base, key, model }) {
  const missing = [!base && '接口地址', !key && '钥匙', !model && '模型名'].filter(Boolean);
  if (missing.length) throw new Error(`api 这条路要自己写全三样：接口地址、钥匙、模型名。现在缺：${missing.join('、')}`);
}

async function viaApi(imagePath, dir, { base, key, model, maxSide, ...ask } = {}) {
  needApi({ base, key, model });
  const small = await shrink(imagePath, dir, maxSide);
  const image = await readFile(small);
  const body = JSON.stringify({
    model,
    max_tokens: 700,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: ask.prompt ?? buildPrompt(ask) },
        { type: 'image_url', image_url: { url: `data:image/${/\.png$/i.test(small) ? 'png' : 'jpeg'};base64,${image.toString('base64')}`, detail: 'high' } },
      ],
    }],
  });
  const requestFile = path.join(dir, 'request.json');
  await writeFile(requestFile, body);
  // 用 curl：它自己会认 HTTPS_PROXY，不用在这里管网络怎么出门。
  const { stdout } = await run('curl', [
    '-sS', '-m', '60', `${base.replace(/\/$/, '')}/chat/completions`,
    '-H', 'content-type: application/json',
    '-H', `authorization: Bearer ${key}`,
    '-d', `@${requestFile}`,
  ], { maxBuffer: BIG });
  let data;
  try { data = JSON.parse(stdout); } catch { throw new Error(`接口回来的不是 JSON：${stdout.slice(0, 160)}`); }
  if (data.error) throw new Error(`接口报错：${data.error.message || data.error.code || 'unknown'}`);
  return String(data.choices?.[0]?.message?.content || '');
}

// 从另一个 Claude 会话里被叫起来时，外层会话的环境变量会让它用不上自己的登录，先摘干净。
export function ownEnv() {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC)/.test(name) || name === 'AI_AGENT') continue;
    env[name] = value;
  }
  return env;
}

export function runQuiet(command, args, { cwd, env, timeout = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] }); // 不给它留 stdin，免得干等
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${command} 超过 ${timeout / 1000} 秒没回来`)); }, timeout);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout).trim().slice(0, 400) || `${command} 退出码 ${code}`));
    });
  });
}

// 模型要点全名：这台机器上 claude 命令的 haiku 别名还指着老一代（4.5），艺术字会认错。
async function viaClaude(imagePath, dir, { model = 'claude-haiku-5-5', maxSide, bin = 'claude', ...ask } = {}) {
  const small = await shrink(imagePath, dir, maxSide);
  const words = `${ask.prompt ?? buildPrompt(ask)}\n\n截图就是当前文件夹里的 ${path.basename(small)}。先用 Read 工具看这张图，再按上面的格式输出，除此之外什么都不要说。`;
  // 在一个空文件夹里跑：不带任何项目的设定和记忆，它只是个认字的。
  const { stdout } = await runQuiet(bin, [
    '-p', words,
    '--model', model,
    '--tools', 'Read',
    '--allowedTools', 'Read',
    '--system-prompt', '你是一个字幕提取工具。只输出提取结果。',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--output-format', 'text',
  ], { cwd: dir, env: ownEnv() });
  if (/^Failed to authenticate|^Not logged in/i.test(stdout.trim())) throw new Error(`Claude Code 没登录上：${stdout.trim().slice(0, 160)}`);
  return stdout;
}

async function visionLines(imagePath, bin) {
  if (!bin) throw new Error('vision 这条路要系统认字小程序的路径（bin）');
  const { stdout } = await run(bin, [imagePath], { maxBuffer: BIG });
  const rows = JSON.parse(stdout);
  rows.sort((a, b) => (b.y + b.height / 2) - (a.y + a.height / 2)); // Vision 的原点在左下，从上往下排
  return rows.map(row => row.text.trim()).filter(Boolean);
}

async function viaVision(imagePath, _dir, { bin } = {}) {
  return (await visionLines(imagePath, bin)).join('\n');
}

async function viaCombo(imagePath, dir, { bin, ...options } = {}) {
  const draft = await visionLines(imagePath, bin);
  return viaApi(imagePath, dir, { ...options, draft });
}

const BACKENDS = { api: viaApi, claude: viaClaude, vision: viaVision, combo: viaCombo };

// 回来的是 { lines, call, why, ms }：字幕、要不要叫他、小跟班给的理由、花了多少毫秒。
export async function extract(imagePath, { backend = 'api', ...options } = {}) {
  const fn = BACKENDS[backend];
  if (!fn) throw new Error(`没有这种认法：${backend}`);
  const dir = await mkdtemp(path.join(tmpdir(), 'coplay-eyes-'));
  const started = Date.now();
  try {
    const raw = await fn(path.resolve(imagePath), dir, options);
    return { ...parseOutput(raw), ms: Date.now() - started };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// 拿一张图问一句别的话（不是提字幕），回它的原话。vision 那只只会认字，问不了。
export async function askAbout(imagePath, prompt, { backend = 'claude', ...options } = {}) {
  const fn = BACKENDS[backend];
  if (!fn || backend === 'vision') throw new Error(`这种认法问不了话：${backend}`);
  const dir = await mkdtemp(path.join(tmpdir(), 'coplay-eyes-'));
  try {
    return String(await fn(path.resolve(imagePath), dir, { ...options, prompt })).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// 网页排版的游戏：字是眼睛从网页里直接读来的，不带图。这里只问小跟班两件事——页面上可点的那些里哪几条是剧情选择、
// 这一段值不值得叫他——所以它答得快，正文再长也不用它重抄。
async function wordsViaApi(prompt, { base, key, model } = {}) {
  needApi({ base, key, model });
  const { stdout } = await run('curl', [
    '-sS', '-m', '60', `${base.replace(/\/$/, '')}/chat/completions`,
    '-H', 'content-type: application/json',
    '-H', `authorization: Bearer ${key}`,
    '-d', JSON.stringify({ model, max_tokens: 400, messages: [{ role: 'user', content: prompt }] }),
  ], { maxBuffer: BIG });
  let data;
  try { data = JSON.parse(stdout); } catch { throw new Error(`接口回来的不是 JSON：${stdout.slice(0, 160)}`); }
  if (data.error) throw new Error(`接口报错：${data.error.message || data.error.code || 'unknown'}`);
  return String(data.choices?.[0]?.message?.content || '');
}

async function wordsViaClaude(prompt, dir, { model = 'claude-haiku-5-5', bin = 'claude' } = {}) {
  const { stdout } = await runQuiet(bin, [
    '-p', prompt,
    '--model', model,
    '--tools', 'Read',
    '--allowedTools', 'Read',
    '--system-prompt', '你是一个文字游戏的场记。只输出要求的那几行。',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--output-format', 'text',
  ], { cwd: dir, env: ownEnv() });
  if (/^Failed to authenticate|^Not logged in/i.test(stdout.trim())) throw new Error(`Claude Code 没登录上：${stdout.trim().slice(0, 160)}`);
  return stdout;
}

// 回来的是 { choices, call, why, ms }：links 里属于剧情选择的那几条（原文）、要不要叫他、理由、花了多少毫秒。
export async function sortText({ text = '', links = [] } = {}, { backend = 'claude', context, ...options } = {}) {
  const prompt = buildSortPrompt({ text: String(text).slice(-2000), links, context }); // 正文太长只给它看结尾那一截，够它判断了
  const started = Date.now();
  let raw;
  if (backend === 'api' || backend === 'combo') {
    raw = await wordsViaApi(prompt, options);
  } else if (backend === 'claude') {
    const dir = await mkdtemp(path.join(tmpdir(), 'coplay-eyes-'));
    try { raw = await wordsViaClaude(prompt, dir, options); } finally { await rm(dir, { recursive: true, force: true }); }
  } else {
    throw new Error(`这种认法读不了网页上的字：${backend}`);
  }
  return { ...parseSort(raw, links), ms: Date.now() - started };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [backend, image] = process.argv.slice(2);
  if (!backend || !image) {
    console.error('用法：node eyes/extract.mjs <api|claude|vision|combo> <截图路径>');
    process.exit(2);
  }
  const options = {
    backend,
    base: process.env.COPLAY_API_BASE,
    key: process.env.COPLAY_API_KEY,
    model: process.env.COPLAY_MODEL,
    bin: process.env.COPLAY_VISION_BIN,
  };
  for (const name of Object.keys(options)) if (options[name] === undefined) delete options[name];
  const { lines, call, why, ms } = await extract(image, options);
  console.log(lines.length ? lines.join('\n') : '无');
  console.error(`（${backend}，${ms} 毫秒，叫他：${call === undefined ? '没说' : call ? '是' : '否'}${why ? `，${why}` : ''}）`);
}
