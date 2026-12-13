#!/usr/bin/env node
// 小门：家里那台开着的机器上的一个小服务。截图递进来，它认字、记账，还替她盯着什么时候该把他叫出来。
//   POST /snap    截图（图片原样当请求体）→ 认字 → 记进字幕账 → 回这一屏新出现的字
//   POST /read    网页排版的游戏：眼睛从网页里直接读来的新字和可点的那些（JSON：{ text, links }）→ 分出选项 → 记账
//   POST /picked  她点下去的那一屏、落点上画了圈的截图 → 屏幕上正有选项在等，就认出她点的是哪条，记一行“她选了：…”
//                 网页排版的游戏递来的是她点的那个链接上的字（纯文本），直接对
//   GET  /wait    他在这儿等戳：有人戳了就把没讲过的那一段交给他；一直没动静就回一个空
//   POST /say     他说的一句话：贴到游戏窗口里那一条上
//   POST /tell    她在那一条上打的一句话：等于亲手戳他，话会连同新字幕一起到他手里
//   GET  /words   眼睛来取那一条上的新话（?after=序号，&wait 是没有新的就等一会儿），顺带告诉它他是不是正在想
//   POST /call    她亲手戳：把没讲过的那一段（加上她这会儿想说的话）交出去
//   GET  /ledger  还没讲给他听的那一段（加 ?all=1 是整本账）
//   GET  /status  攒了几屏、有没有一戳在等
//   GET  /health  活着没有
//   GET  /coplay.user.js  住进网页的那份脚本（眼睛和那一条），里面已经写好这扇门的地址和钥匙，装进脚本扩展就能用；
//                         有的扩展只认以 .user.js 结尾的网址，那就用 /install/<钥匙>/coplay.user.js
//   GET  /install/<钥匙>/  安装页：她在手机上点开，照着屏幕一步一步装；页面自己认设备和浏览器，最后验脚本装没装上
// 除了 /health，都要带钥匙：请求头 x-door-key，或者网址后面 ?k=
// 网页里的脚本是从别的网站上来敲门的，所以每个回话都带着“谁来都接”的头；认的还是钥匙。
//
// 五种叫法：出选项了必叫；打出结局必叫；出了大事（小跟班写“急”）必叫；认字的小跟班觉得这一屏该叫（离他上次说话至少隔 gapPages 屏，他手里正拿着上一戳的时候不叫）；他有 everyPages 屏没说话了。
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { askAbout as realAsk, extract as realExtract, ownEnv, runQuiet, sortText as realSort } from '../eyes/extract.mjs';
import { buildUserscript, DEFAULT_MATCHES, RELAY_PAGE, SCRIPT_VERSION } from '../eyes/page-eye.mjs';
import { installPage } from './install-page.mjs';
import { matchChoice, whichPrompt } from '../eyes/prompt.mjs';
import { openLedger } from './ledger.mjs';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_IMAGE = 12 * 1024 * 1024;
const MAX_WORDS = 8 * 1024;
const MAX_PAGE = 64 * 1024;

async function loadOrMakeToken(stateDir) {
  const file = path.join(stateDir, 'key.txt');
  try {
    const saved = (await readFile(file, 'utf8')).trim();
    if (saved) return saved;
  } catch { /* 还没有钥匙，现配一把 */ }
  const fresh = randomBytes(18).toString('base64url');
  await writeFile(file, `${fresh}\n`);
  await chmod(file, 0o600);
  return fresh;
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(Object.assign(new Error('太大了'), { status: 413 })); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

// 交到他手里的那段话。reason 是小跟班为什么戳他；said 是她亲手戳的时候说的话（没说就是空串）。
export function composeCall(lines, { reason, said } = {}) {
  const parts = ['【游戏字幕】（我们在一起玩文字游戏，这是上次叫你之后屏幕上新出现的字）'];
  parts.push(lines.length ? lines.join('\n') : '（这段没有新的字）');
  if (reason) parts.push(`【小跟班说】${reason}`);
  if (said !== undefined) parts.push(`【她说】${said || '（她没说话，只是捅了你一下，让你看）'}`);
  return parts.join('\n');
}

// 他不在门口蹲着、住在一个 OpenAI 兼容的地址后面时，开头先交给他的那段说明：这是怎么回事，话会落在哪儿，该怎么说。
const ENDING_FRESH_MS = 5 * 60 * 1000; // 结局那一屏离上一行字最多隔多久，才算是刚打出来的

export const COMPANION_INTRO = [
  '【小窗口】你正在和她一起玩一个网页上的文字游戏。你看不见画面，有一扇“小门”替你盯着屏幕，把新出现的字抄给你：',
  '【游戏字幕】是游戏里新出的旁白、对白和选项，“她选了：……”是她刚点的那一条；',
  '【小跟班说】是替你盯屏幕的小模型为什么这时候叫你；',
  '【她说】是她在游戏画面底下那一条上打给你的话。',
  '你回的话会原样贴在游戏画面底下那一条上，她一边玩一边看。那一条很窄，所以这里说短话：平常一两句，最多三四句。',
  '你也是玩家。你是在直接和她对话，你们俩看的是同一段剧情：把你当下真实的第一反应都说出来，怕了、气了、笑了、想骂谁、猜到了什么；出了选项，就说你想选哪一条。',
  '不用复述字幕，不铺场景，不写列表和标题。没有新字、她只是戳了你一下的时候，就跟她说句话。',
].join('\n');

// 他住在一个 OpenAI 兼容的地址后面时，替她把话带过去。messages 是这一局里来回说过的话，一起带上他才接得上前文。
async function askCompanion({ base, key, model }, messages) {
  const args = ['-sS', '-m', '180', `${base.replace(/\/$/, '')}/chat/completions`, '-H', 'content-type: application/json'];
  if (key) args.push('-H', `authorization: Bearer ${key}`);
  args.push('-d', JSON.stringify({ model, messages: typeof messages === 'string' ? [{ role: 'user', content: messages }] : messages }));
  const { stdout } = await run('curl', args, { maxBuffer: 16 * 1024 * 1024 });
  let data;
  try { data = JSON.parse(stdout); } catch { throw new Error(`他那头回来的不是 JSON：${stdout.slice(0, 160)}`); }
  if (data.error) throw new Error(`他那头报错：${data.error.message || data.error.code || 'unknown'}`);
  return String(data.choices?.[0]?.message?.content || '').trim();
}

// 他住在这台电脑的 claude 命令后面（-p）时：到他的那个文件夹里喊一声，带上上一回的会话号，他就接着前文说。
// 那个文件夹里的 CLAUDE.md、记忆这些，claude 自己会带上；说明每回都附上，因为它不跟着会话存。
async function askClaudeCode(his, text, intro) {
  const args = ['-p', text, '--output-format', 'json'];
  if (his.model) args.push('--model', his.model);
  if (intro) args.push('--append-system-prompt', intro);
  if (his.session) args.push('--resume', his.session);
  const { stdout } = await runQuiet(his.bin || 'claude', args, { cwd: his.home, env: ownEnv(), timeout: 300_000 });
  let data;
  try { data = JSON.parse(stdout); } catch { throw new Error(`他那头回来的不是 JSON：${stdout.trim().slice(0, 160)}`); }
  if (data.is_error) throw new Error(`他那头报错：${String(data.result || data.subtype || 'unknown').slice(0, 200)}`);
  return { answer: String(data.result || '').trim(), session: data.session_id || his.session };
}

// 他住在一条命令后面（别家在终端里喊一声答一句的，或者一段自己写的小脚本）：
// 把这一段话从标准输入喂给那条命令，它打到标准输出上的就是他的回话。
// 说明放在环境变量 DOOR_INTRO 里；DOOR_STATE 是小门存东西的文件夹，那条命令想记会话号，可以记在里面。
function askCommand(his, text, intro, stateDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(his.cmd, { shell: true, env: { ...process.env, DOOR_INTRO: intro || '', DOOR_STATE: stateDir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('那条命令超过 300 秒没回来')); }, 300_000);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', () => {}); // 那条命令没读输入就退出了，不算这头的错
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`那条命令退出码 ${code}：${(stderr || stdout).trim().slice(0, 200)}`));
    });
    child.stdin.end(text);
  });
}

export async function createDoor({
  stateDir = path.join(HERE, 'state'),
  token,
  eyes = { backend: 'claude' },
  extract = realExtract,
  ask = realAsk,
  sort = realSort,
  companion,
  companionIntro = COMPANION_INTRO, // 头一回叫他时先交给他的那段说明
  everyPages = 30, // 他多少屏没说话了，就叫他一次
  gapPages = 10, // 小跟班自己想叫的时候，离他上次说话至少隔几屏
  waitMs = 20 * 60 * 1000, // 他等戳最多等多久，到点回一个空，让他重新来等
  thinkMs = 90 * 1000, // 话交到他手里以后，那一条上的“他在想”最多亮多久
  backMs = 20 * 1000, // 他说完话以后，给他多久回到门口接着蹲
  prefix = '', // 这扇门挂在别的地址底下的话（比如隧道只把 /coplay 这一截分给它），那一截写在这儿
  publicUrl = '', // 外面的人够得着这扇门的地址；不写就照来敲门的人用的地址算
  matches = DEFAULT_MATCHES, // 脚本在哪些网站上干活
  log = () => {},
} = {}) {
  await mkdir(stateDir, { recursive: true });
  // 她的屏幕不留底：截图认完就删。可小门要是被半路关掉，正认着的那几张来不及删，所以开门先扫一遍。
  for (const name of await readdir(stateDir).catch(() => [])) {
    if (/^(shot|pick)-\d+-\d+\.(png|jpe?g)$/.test(name)) await rm(path.join(stateDir, name), { force: true });
  }
  const ledger = await openLedger(stateDir);
  const key = token || await loadOrMakeToken(stateDir);
  const keyBytes = Buffer.from(key);
  let counter = 0;

  // 认字可以三张一起认，记账必须按截图进门的先后来。
  let commit = Promise.resolve();
  let busy = 0;
  const queued = [];
  const limit = task => new Promise((resolve, reject) => {
    const go = () => {
      busy += 1;
      task().then(resolve, reject).finally(() => { busy -= 1; queued.shift()?.(); });
    };
    if (busy < 3) go(); else queued.push(go);
  });

  let pages = 0; // 上次叫他之后，新记了几屏
  let poke = null; // 等着送出去的那一戳
  let waiter = null; // 正在等戳的他
  let menu = null; // 屏幕上正等她选的那一屏选项：{ choices, picked }

  // 游戏窗口里那一条上的话：他说的（him）和她说的（her），只留最近几十句。眼睛来这儿取了去贴。
  const words = [];
  // 序号从开门的时刻起数：小门重开以后，新话的序号也比眼睛手里记着的大，不会被当成旧话漏掉。
  let wordSeq = Date.now();
  const listeners = new Set();
  // 他是不是正在想：一戳真的交到他手里了就算在想，他说出话来（或者一分半钟没动静）就算想完了。
  // 眼睛拿这个去条上点一个标记，她才知道这一幕他在看，别急着翻过去。
  let thinking = false;
  let stateSeq = 0;
  let thinkTimer = null;
  function setThinking(on) {
    clearTimeout(thinkTimer);
    if (on) thinkTimer = setTimeout(() => setThinking(false), thinkMs);
    if (thinking === on) return;
    thinking = on;
    stateSeq += 1;
    for (const wake of [...listeners]) wake();
  }

  function speak(who, text) {
    if (who === 'him') pages = 0; // 他刚说过话：小跟班再想叫他，从这句话落下之后重新数屏，不是从把戳交给他那一刻数
    const item = { seq: wordSeq += 1, who, text };
    words.push(item);
    if (words.length > 60) words.shift();
    for (const wake of [...listeners]) wake();
    return item;
  }

  function allowed(request, url) {
    const given = Buffer.from(String(request.headers['x-door-key'] || url.searchParams.get('k') || ''));
    return given.length === keyBytes.length && timingSafeEqual(given, keyBytes);
  }

  function reply(response, status, text) {
    if (response.writableEnded) return;
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    response.end(text);
  }

  // 把没讲过的那一段交出去，账上记一笔“讲到这儿了”。
  async function hand(extra) {
    const text = composeCall(ledger.untold(), extra);
    await ledger.markTold();
    pages = 0;
    poke = null;
    return text;
  }

  // 他住在别处（一个 OpenAI 兼容的地址后面）的时候，这一局里跟他来回说过的话。每回都整段带上：他那头才接得上前文。
  const chat = [];
  const lives = Boolean(companion && (companion.base || companion.home || companion.cmd)); // 他有没有一个小门自己够得着的住处
  const sessionFile = path.join(stateDir, 'his-session.json');
  if (companion?.home && !companion.session) {
    // 上回跟他说到哪儿的会话号存着：小门重开以后还接得上。换了文件夹就不认了。
    try {
      const saved = JSON.parse(await readFile(sessionFile, 'utf8'));
      if (saved.home === companion.home) companion.session = saved.session;
    } catch { /* 头一回，没有存过 */ }
  }
  async function tellLocal(text) {
    let got;
    try {
      got = await askClaudeCode(companion, text, companionIntro);
    } catch (error) {
      if (!companion.session) throw error;
      log(`接不上上一回的会话，另起一段：${String(error.message || error).slice(0, 80)}`);
      companion.session = undefined;
      got = await askClaudeCode(companion, text, companionIntro);
    }
    if (got.session && got.session !== companion.session) {
      companion.session = got.session;
      await writeFile(sessionFile, JSON.stringify({ home: companion.home, session: got.session })).catch(() => {});
    }
    return got.answer;
  }
  async function tellCompanion(text) {
    if (companion.home) return tellLocal(text);
    if (companion.cmd) return askCommand(companion, text, companionIntro, stateDir);
    if (!chat.length && companionIntro) chat.push({ role: 'system', content: companionIntro });
    chat.push({ role: 'user', content: text });
    try {
      const answer = await askCompanion(companion, chat);
      chat.push({ role: 'assistant', content: answer });
      // 话多了只留开头那一问一答和最近的四十句：开头留着，是因为有的住处靠头一句认这是哪一局。
      const head = chat[0]?.role === 'system' ? 3 : 2;
      if (chat.length > head + 40) chat.splice(head, chat.length - head - 40);
      return answer;
    } catch (error) {
      chat.pop(); // 这一句没送到，别留在账上，下回重新说
      if (chat.length === 1 && chat[0].role === 'system') chat.pop();
      throw error;
    }
  }

  // 没有人蹲在门口等戳、他又住在别处：小门自己把这一戳送过去，回话贴到那一条上。一回只送一戳，送的时候又来了新的，回来接着送。
  let ringing = false;
  async function ring() {
    if (ringing) return;
    ringing = true;
    try {
      while (poke && !waiter) {
        const text = await hand(poke);
        setThinking(true);
        try {
          const answer = await tellCompanion(text);
          if (answer) speak('him', answer);
          log(`他回了：${answer.slice(0, 40) || '（没说话）'}`);
        } catch (error) {
          log(`他那头没接上：${error.message || error}`);
        }
        setThinking(false);
      }
    } finally {
      ringing = false;
    }
  }

  // 他蹲在门口接走一戳，要说完话才回得来。这段工夫里门口是空的，可他没走：新来的戳替他留着，不交给住在别处的那个。
  // backBy 之前都当他还会回来；到点了他还没来，留着的那一戳才照“没人蹲”的办法送。
  let backBy = 0;
  let backTimer = null;
  function expectBack(ms) {
    backBy = Date.now() + ms;
    clearTimeout(backTimer);
    backTimer = setTimeout(() => {
      backBy = 0;
      if (poke && !waiter && lives) ring();
    }, ms);
    backTimer.unref?.();
  }
  function cameBack() {
    backBy = 0;
    clearTimeout(backTimer);
  }

  // 戳他。reason 是小跟班的理由，said 是她亲口说的话；一戳还没送出去又来一戳，两样都留着一起送。
  async function raise(reason, said) {
    log(said === undefined ? `戳他：${reason}` : `她戳他：${said || '（没说话）'}`);
    poke = { reason: reason ?? poke?.reason, said: said ?? poke?.said };
    if (!waiter) {
      if (lives && Date.now() >= backBy) ring();
      return;
    }
    const { response, timer } = waiter;
    waiter = null;
    clearTimeout(timer);
    reply(response, 200, await hand(poke));
    setThinking(true);
    expectBack(thinkMs + backMs);
  }

  async function consider(fresh, call, why, options = 2, urgent = false, ended = false) {
    pages += 1;
    if (ended) return raise('打出结局了');
    // 只有一条的不算出选项（“签字”“继续”这种，只是让故事往下走的按钮）：要她挑的时候才叫他。
    if (options > 1 && fresh.some(text => /^选项[：:]/.test(text))) return raise('出选项了');
    if (poke) return undefined; // 已经有一戳在等他了，别连着戳
    // 他手里正拿着上一戳（还在看、还在想怎么回）的时候，小跟班觉得该叫也先不叫：等他回完话，她一抬头又是“他在想”，就成了一惊一乍。
    // 大事（小跟班写的是“急”：死了人、出了车祸、真相揭开）不等：不管离他上次说话隔了几屏、他是不是还拿着上一戳，都记一戳，他一回门口就交给他。
    if (call && urgent) return raise(why ? `出大事了：${why}` : '出大事了');
    if (call && !thinking && pages >= gapPages) return raise(why ? `我觉得该叫你：${why}` : '我觉得该叫你');
    if (pages >= everyPages) return raise(`攒了 ${pages} 屏`);
    return undefined;
  }

  // 认出来（或者读出来）的一屏：记账，看屏幕上有没有选项在等她，决定叫不叫他。回这一屏新记下的几行。
  async function record(lines, call, why, urgent) {
    const choices = lines.filter(text => /^选项[：:]/.test(text)).map(text => text.replace(/^选项[：:]\s*/, ''));
    const ticks = new Set(ledger.ticking(lines)); // 只是一个数在跳的那几行（她在加点、在买东西，数字一下一变）
    const before = ledger.lastTime();
    const fresh = await ledger.add(lines);
    if (choices.length) {
      if (!menu || menu.picked || menu.choices.join('\n') !== choices.join('\n')) menu = { choices, picked: false, gone: 0 };
      else menu.gone = 0;
    } else if (menu && fresh.length) {
      // 没有选项的新一屏。只来一屏不作数——同一屏选项被重拍、这回没认全也是这个样子；连着两屏都没有，才当它过去了。
      menu.gone += 1;
      if (menu.gone >= 2) menu = null;
    }
    // 数照样记账，可不算新的一屏：不然她每点一下加号，小跟班就要为同一屏再叫他一回。
    const moved = fresh.filter(text => !ticks.has(text));
    // 结局必叫。可得是玩着玩着打出来的：上一行字是几分钟之内记的才算。隔了半天再开游戏，头一屏就是标题画面，那不是结局。
    const ended = moved.some(text => /^结局[：:]/.test(text)) && Date.now() - before < ENDING_FRESH_MS;
    if (moved.length) await consider(moved, call, why, choices.length, urgent, ended);
    return fresh;
  }

  async function snap(request) {
    const image = await readBody(request, MAX_IMAGE);
    if (image.length < 100) throw Object.assign(new Error('没收到图'), { status: 400 });
    const extension = /jpe?g/i.test(request.headers['content-type'] || '') ? 'jpg' : 'png';
    const file = path.join(stateDir, `shot-${Date.now()}-${counter += 1}.${extension}`);
    await writeFile(file, image);
    const context = ledger.all().slice(-6);
    const seeing = limit(() => extract(file, { ...eyes, context }))
      .finally(() => rm(file, { force: true })); // 她的屏幕不留底，认完就删
    seeing.catch(() => {}); // 出错留给下面按顺序处理，别让它在排队时没人接
    const done = commit.then(async () => {
      const { lines, call, why, urgent } = await seeing;
      return record(lines, call, why, urgent);
    });
    commit = done.catch(() => {});
    const fresh = await done;
    return fresh.length ? fresh.join('\n') : '（这一屏没有新的字）';
  }

  // 网页排版的游戏（Twine、ink 这一类）：眼睛把网页里新出现的字直接递过来，不是截图，连同页面上此刻可点的那些。
  // 字照原样记账，不用小跟班重抄；只问它两件事：可点的里面哪几条是剧情选择，这一段值不值得叫他。问不成也不耽误记账。
  const flat = text => String(text).replace(/\s+/g, '');
  async function read(request) {
    let page;
    try { page = JSON.parse((await readBody(request, MAX_PAGE)).toString('utf8')); } catch { throw Object.assign(new Error('递来的不是能读的字'), { status: 400 }); }
    const text = String(page?.text || '').slice(0, 8000);
    const links = (Array.isArray(page?.links) ? page.links : []).map(link => String(link).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 40);
    if (!text.trim()) throw Object.assign(new Error('没收到字'), { status: 400 });
    const context = ledger.all().slice(-6);
    const sorting = limit(() => sort({ text, links }, { ...eyes, context }))
      .catch(error => { log(`小跟班没分出选项来：${error.message || error}`); return { choices: [] }; });
    const done = commit.then(async () => {
      const { choices: sorted, call, why, urgent } = await sorting;
      // 只挑出一条来，那是唯一的一条路，不是选择：不记成选项，也不为它叫他。
      const choices = sorted?.length > 1 ? sorted : [];
      // 按钮、链接自己的字（重新开始、存档、继续……）不算正文；其中是剧情选择的，挪到最后记成选项。
      // 并排的几个按钮会连成一行，所以看的是“这一行去掉所有按钮上的字以后还剩不剩东西”。
      const labels = links.map(flat).filter(Boolean).sort((a, b) => b.length - a.length);
      const onlyLabels = line => {
        let rest = flat(line);
        for (const label of labels) rest = rest.split(label).join('');
        return !rest.replace(/[|·•/\\,，、。.:：;；()（）\[\]<>«»‹›→←↑↓-]+/g, '');
      };
      const prose = text.split('\n').map(line => line.trim()).filter(line => line && !onlyLabels(line));
      return record([...prose, ...choices.map(choice => `选项：${choice}`)], call, why, urgent);
    });
    commit = done.catch(() => {});
    const fresh = await done;
    return fresh.length ? fresh.join('\n') : '（这一段没有新的字）';
  }

  // 她点了一下，眼睛把落点画了圈递过来。屏幕上正有选项在等，才去认她点的是哪条；别的点击当场放过，不花钱。
  // 跟截图排同一条队：先把她点之前的那些屏记完，才轮到这一下，账上的先后才对。
  async function picked(request) {
    const image = await readBody(request, MAX_IMAGE);
    // 网页排版的游戏：她点的那个链接上写着什么，眼睛直接知道，递来的是字。不用认，跟屏幕上等着的那几条一对就行。
    if (/^text\//i.test(request.headers['content-type'] || '')) {
      const label = flat(image.toString('utf8'));
      const done = commit.then(async () => {
        if (!menu || menu.picked) return '（没有选项在等）';
        const chosen = label && menu.choices.find(choice => flat(choice) === label);
        if (!chosen) { log(`她点了「${image.toString('utf8').trim().slice(0, 40)}」，不是等着的那几条选项`); return '（点的不是选项）'; }
        menu.picked = true;
        await ledger.add([`她选了：${chosen}`]);
        log(`她选了：${chosen}`);
        return `她选了：${chosen}`;
      });
      commit = done.catch(() => {});
      return done;
    }
    if (image.length < 100) throw Object.assign(new Error('没收到图'), { status: 400 });
    const file = path.join(stateDir, `pick-${Date.now()}-${counter += 1}.png`);
    await writeFile(file, image);
    const done = commit.then(async () => {
      try {
        if (!menu || menu.picked) return '（没有选项在等）';
        const waiting = menu;
        const answer = await limit(() => ask(file, whichPrompt(waiting.choices), eyes));
        const chosen = matchChoice(answer, waiting.choices);
        if (!chosen) return '（没看出点的是哪条）';
        waiting.picked = true;
        await ledger.add([`她选了：${chosen}`]);
        log(`她选了：${chosen}`);
        return `她选了：${chosen}`;
      } finally {
        await rm(file, { force: true });
      }
    });
    commit = done.catch(() => {});
    return done;
  }

  async function call(request) {
    const said = (await readBody(request, MAX_WORDS)).toString('utf8').trim();
    await commit; // 等排队的截图认完再交，不然会漏掉刚敲的那一屏
    const text = await hand({ said });
    if (!lives) return text;
    const answer = await tellCompanion(text);
    if (answer) speak('him', answer);
    return answer;
  }

  // 他说了一句：贴到游戏窗口那一条上。
  async function say(request) {
    const text = (await readBody(request, MAX_WORDS)).toString('utf8').trim();
    if (!text) throw Object.assign(new Error('没说话'), { status: 400 });
    setThinking(false);
    speak('him', text);
    if (backBy) expectBack(backMs); // 他是从门口接了戳去说话的：话说完了，等他回来蹲
    return 'ok';
  }

  // 她在那一条上打了一句：记下来，等排队的截图认完，连同没讲过的字幕一起去戳他。
  async function tell(request) {
    const said = (await readBody(request, MAX_WORDS)).toString('utf8').trim();
    if (!said) throw Object.assign(new Error('没说话'), { status: 400 });
    speak('her', said);
    commit.then(() => raise(undefined, said)).catch(error => log(`她的话没带到：${error.message || error}`));
    return 'ok';
  }

  // 眼睛来取那一条上的新话：?after=序号 之后的；带 wait 的话，没有新的就最多等 25 秒。
  function wordsAfter(url, response) {
    const after = Number(url.searchParams.get('after')) || 0;
    const known = url.searchParams.has('state') ? Number(url.searchParams.get('state')) : stateSeq;
    const answer = () => {
      if (response.writableEnded) return;
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ items: words.filter(item => item.seq > after), thinking, state: stateSeq }));
    };
    if (!url.searchParams.has('wait') || known !== stateSeq || words.some(item => item.seq > after)) return answer();
    const wake = () => { clearTimeout(timer); listeners.delete(wake); answer(); };
    const timer = setTimeout(wake, 25_000);
    listeners.add(wake);
    response.on('close', () => { clearTimeout(timer); listeners.delete(wake); });
    return undefined;
  }

  async function wait(request, response) {
    cameBack();
    if (poke) {
      reply(response, 200, await hand(poke));
      setThinking(true);
      expectBack(thinkMs + backMs);
      return undefined;
    }
    setThinking(false); // 他回到门口来等了：上一戳他看完了，说没说话都算
    if (waiter) { // 只留最新来等的那一个
      clearTimeout(waiter.timer);
      reply(waiter.response, 200, '');
    }
    const timer = setTimeout(() => {
      if (waiter?.response === response) waiter = null;
      reply(response, 200, '');
    }, waitMs);
    waiter = { response, timer };
    request.on('close', () => {
      if (waiter?.response === response) { clearTimeout(timer); waiter = null; }
    });
    return undefined;
  }

  // 住进网页的那份脚本：把这扇门的地址和钥匙写进去再交出去。
  function userscript(request, response) {
    const proto = String(request.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const base = publicUrl || `${proto}://${request.headers.host}${prefix}`;
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    response.end(buildUserscript({ door: base.replace(/\/$/, ''), key, matches }));
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://door');
    if (prefix && (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) url.pathname = url.pathname.slice(prefix.length) || '/';
    response.setHeader('access-control-allow-origin', '*');
    response.setHeader('access-control-allow-headers', 'x-door-key, content-type');
    response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    response.setHeader('access-control-allow-private-network', 'true');
    response.setHeader('access-control-max-age', '86400');
    if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return undefined; }
    const install = /^\/install\/([^/]+)\/[^/]+\.user\.js$/.exec(url.pathname);
    if (install) url.searchParams.set('k', decodeURIComponent(install[1]));
    const guide = /^\/install\/([^/]+)\/?$/.exec(url.pathname); // 安装页：钥匙也写在路径里，她只要点开一条链接
    if (guide) url.searchParams.set('k', decodeURIComponent(guide[1]));
    try {
      if (request.method === 'GET' && url.pathname === '/health') return reply(response, 200, 'ok');
      if (request.method === 'GET' && url.pathname === '/relay') {
        // 转手框：不认钥匙（它只是一张空网页），钥匙在它替人转的每一个请求里。
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(RELAY_PAGE);
        return undefined;
      }
      if (!allowed(request, url)) return reply(response, 401, '钥匙不对');
      if (request.method === 'GET' && (install || url.pathname === '/coplay.user.js')) return userscript(request, response);
      if (request.method === 'GET' && guide) {
        // 地址末尾少了那一道斜杠的话补上：页面里是照着“同一个文件夹”去找脚本的。
        if (!url.pathname.endsWith('/')) { response.writeHead(302, { location: `${prefix}${url.pathname}/` }); response.end(); return undefined; }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(installPage({ version: SCRIPT_VERSION }));
        return undefined;
      }
      if (request.method === 'POST' && url.pathname === '/snap') return reply(response, 200, await snap(request));
      if (request.method === 'POST' && url.pathname === '/read') return reply(response, 200, await read(request));
      if (request.method === 'POST' && url.pathname === '/picked') return reply(response, 200, await picked(request));
      if (request.method === 'POST' && url.pathname === '/call') return reply(response, 200, await call(request));
      if (request.method === 'GET' && url.pathname === '/wait') return await wait(request, response);
      if (request.method === 'POST' && url.pathname === '/say') return reply(response, 200, await say(request));
      if (request.method === 'POST' && url.pathname === '/tell') return reply(response, 200, await tell(request));
      if (request.method === 'GET' && url.pathname === '/words') return wordsAfter(url, response);
      if (request.method === 'GET' && url.pathname === '/ledger') {
        const lines = url.searchParams.has('all') ? ledger.all() : ledger.untold();
        return reply(response, 200, lines.join('\n'));
      }
      if (request.method === 'GET' && url.pathname === '/status') {
        const waitingMenu = menu && !menu.picked ? `，屏幕上有 ${menu.choices.length} 条选项在等她` : '';
        return reply(response, 200, `新记了 ${pages} 屏，没讲过的有 ${ledger.untold().length} 行，${poke ? `有一戳在等：${poke.reason}` : '没有戳在等'}${waitingMenu}`);
      }
      return reply(response, 404, '没有这扇门');
    } catch (error) {
      log(`出错：${error.message || error}`);
      return reply(response, error.status || 502, `没办成：${String(error.message || error).slice(0, 300)}`);
    }
  });

  return { server, key, ledger };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const host = process.env.DOOR_HOST || '127.0.0.1'; // 想让别的设备在同一个 Wi-Fi 里够得着，就设成 0.0.0.0
  const port = Number(process.env.DOOR_PORT) || 6005;
  const eyes = { backend: process.env.DOOR_EYES || 'claude' };
  if (process.env.DOOR_EYES_MODEL) eyes.model = process.env.DOOR_EYES_MODEL;
  if (process.env.DOOR_EYES_BASE) eyes.base = process.env.DOOR_EYES_BASE;
  if (process.env.DOOR_EYES_KEY) eyes.key = process.env.DOOR_EYES_KEY;
  // api 那条路不替人挑地址和模型：三样没写全就不开门，免得开了门小跟班却一屏都认不出来。
  if (eyes.backend === 'api') {
    const missing = [!eyes.base && 'DOOR_EYES_BASE（接口地址）', !eyes.key && 'DOOR_EYES_KEY（钥匙）', !eyes.model && 'DOOR_EYES_MODEL（模型名）'].filter(Boolean);
    if (missing.length) {
      console.error(`小跟班走 api 那条路，要自己写全三样。现在缺：${missing.join('、')}`);
      process.exit(2);
    }
  }
  // 他住在哪儿，三选一；填了以后，没人蹲在 /wait 的时候小门会自己去叫他。
  // DOOR_HIS_HOME：他住在这台电脑的 claude 命令后面（-p），这里填他的那个文件夹（里面的 CLAUDE.md 和记忆会跟着他来）。
  // DOOR_HIS_CMD：他住在一条命令后面。话从标准输入喂进去，它打到标准输出上的就是回话（别家的命令行、自己写的小脚本都行）。
  // DOOR_HIS_BASE（加 DOOR_HIS_KEY）：他住在一个 OpenAI 兼容的地址后面（自己搭的桥、别家的接口）。
  // DOOR_HIS_MODEL 头尾两种都认，不填就用他那头默认的。
  const companion = process.env.DOOR_HIS_HOME
    ? { home: path.resolve(process.env.DOOR_HIS_HOME), model: process.env.DOOR_HIS_MODEL, bin: process.env.DOOR_HIS_BIN }
    : process.env.DOOR_HIS_CMD
      ? { cmd: process.env.DOOR_HIS_CMD }
      : process.env.DOOR_HIS_BASE
        ? { base: process.env.DOOR_HIS_BASE, key: process.env.DOOR_HIS_KEY, model: process.env.DOOR_HIS_MODEL }
        : undefined;
  // DOOR_HIS_WHO：一个文本文件，写着他是谁（人设、记得的事）。小门把它放在那段说明的前头，一起交给他。
  const who = process.env.DOOR_HIS_WHO ? (await readFile(path.resolve(process.env.DOOR_HIS_WHO), 'utf8')).trim() : '';
  // DOOR_STATE：账、钥匙这些存在哪个文件夹，不写就是这个文件旁边的 state。
  const stateDir = process.env.DOOR_STATE ? path.resolve(process.env.DOOR_STATE) : path.join(HERE, 'state');
  const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const door = await createDoor({
    stateDir,
    eyes,
    companion,
    companionIntro: who ? `${who}\n\n${COMPANION_INTRO}` : undefined,
    everyPages: Number(process.env.DOOR_EVERY_PAGES) || undefined,
    gapPages: Number(process.env.DOOR_GAP_PAGES) || undefined,
    prefix: (process.env.DOOR_PREFIX || '').replace(/\/$/, '') || undefined,
    publicUrl: process.env.DOOR_PUBLIC || undefined,
    // DOOR_MATCH：除了自带的那几个，脚本还要在哪些网站上干活（逗号隔开，写法如 *://*.example.com/*）
    matches: process.env.DOOR_MATCH ? [...DEFAULT_MATCHES, ...process.env.DOOR_MATCH.split(',').map(text => text.trim()).filter(Boolean)] : undefined,
    log: text => console.log(`[${stamp()}] ${text}`),
  });
  door.server.listen(port, host, () => {
    console.log(`小门开了：http://${host}:${port}`);
    console.log(`眼睛：${eyes.backend}${eyes.model ? `（${eyes.model}）` : ''}`);
    if (companion) {
      const where = companion.home ? `这台电脑的 claude 后面，文件夹 ${companion.home}` : companion.cmd ? `一条命令后面：${companion.cmd}` : companion.base;
      const model = companion.cmd ? '' : `（${companion.model || '型号用他那头默认的'}）`;
      console.log(`他住在：${where}${model}。没人蹲在门口等戳的时候，小门自己去叫他`);
      if (who) console.log(`他是谁：照 ${path.resolve(process.env.DOOR_HIS_WHO)} 里写的`);
    }
    console.log(`钥匙在 ${path.join(stateDir, 'key.txt')}`);
  });
}
