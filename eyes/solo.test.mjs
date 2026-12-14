// “她自己当小门”那份脚本的验收：不带窗口的浏览器开本地的假游戏，脚本照“装在脚本扩展里”的样子塞进页面，
// 脚本扩展给的那几样本事（存东西的格子、去敲接口的通道）和认字的接口都是这里装的假。
// 第一场：画在画布上的游戏——没填接口先提醒；填好当场试通，开头那一屏补认；一屏一屏认、筛重复、认她选了哪条；
//         点按钮复制一整段；钥匙填过不再摆出来；按钮拖得走、记得住；账记得住。
// 第二场：字写在网页里的游戏——不填接口也能用，一次接口都不敲。
// 第三场：游戏装在内嵌框里——里面那层认字，外面那层记账、管按钮。
// 第四场：零碎——没有游戏的页面上按钮不出来；接口不认 max_tokens 的时候换个名字再敲。
// 用法：node eyes/solo.test.mjs   （要有 playwright，可用 COPLAY_PLAYWRIGHT 借）
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SOLO_FILE, SOLO_META_FILE, SOLO_VERSION, buildSoloUserscript, soloHead, soloScript } from './solo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = name => pathToFileURL(path.join(HERE, '..', 'lab', 'fixtures', name)).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, what, ms = 12000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(60);
  }
  throw new Error(`等不到：${what}`);
}

const borrowed = process.env.COPLAY_PLAYWRIGHT;
const { chromium } = await import(borrowed ? pathToFileURL(borrowed).href : 'playwright');

const HEAD = '【游戏字幕】（我在玩文字游戏，下面是屏幕上新出现的字）';
const CONFIG = 'coplay-solo-config';

// 一个假的认字接口，加一个浏览器。script(第几回认字) 回这一屏该认出来的几行；问“她点的是哪条”一律答“往右”；不带图的是试接口，答“好”。
// picky：装成不认 max_tokens 的那种模型，见了就退回去。
async function stage(script, { picky = false } = {}) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'coplay-solo-'));
  const asked = []; // 每敲一回接口记一笔
  const state = { count: 0 };
  const api = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const reply = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const parts = [].concat(data.messages[0].content);
        const text = parts.find(part => part.type === 'text').text;
        const image = parts.some(part => part.type === 'image_url' && /^data:image\/jpeg;base64,/.test(part.image_url.url));
        const limit = 'max_tokens' in data ? 'max_tokens' : 'max_completion_tokens' in data ? 'max_completion_tokens' : '';
        if (picky && limit === 'max_tokens') {
          asked.push({ kind: 'refused', limit });
          return reply(400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } });
        }
        const kind = /洋红色的圆圈/.test(text) ? 'which' : image ? 'see' : 'ping';
        if (kind === 'see') state.count += 1;
        asked.push({ kind, model: data.model, key: request.headers.authorization, path: request.url, limit });
        const answer = kind === 'which' ? '往右' : kind === 'ping' ? '好' : script(state.count).join('\n');
        return reply(200, { choices: [{ message: { content: answer } }] });
      } catch (error) {
        return reply(500, { error: { message: `假接口坏了：${error.message}` } });
      }
    });
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${api.address().port}/v1`;

  const vault = new Map(); // 脚本扩展存东西的格子
  const context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
    headless: true,
    viewport: { width: 800, height: 900 },
    hasTouch: true,
    permissions: ['clipboard-read', 'clipboard-write'],
    args: ['--disable-gpu', '--enable-unsafe-swiftshader'],
  });
  await context.exposeBinding('__gmGet', (_source, name) => (vault.has(name) ? vault.get(name) : null));
  await context.exposeBinding('__gmSet', (_source, name, value) => { vault.set(name, value); });
  await context.exposeBinding('__gmKnock', async (_source, details) => {
    const answer = await fetch(details.url, { method: details.method, headers: details.headers, body: details.data });
    return { status: answer.status, responseText: await answer.text() };
  });
  const gm = `window.GM = {
    getValue: (name, otherwise) => window.__gmGet(name).then(value => (value === null ? otherwise : value)),
    setValue: (name, value) => window.__gmSet(name, value),
    xmlHttpRequest: details => { window.__gmKnock({ url: details.url, method: details.method, headers: details.headers, data: details.data }).then(answer => details.onload && details.onload(answer), () => details.onerror && details.onerror()); },
  };`;
  const body = soloScript();
  const open = async url => {
    const page = await context.newPage();
    await page.addInitScript(gm);
    await page.addInitScript(body);
    await page.goto(url);
    return page;
  };
  const close = async () => {
    await context.close().catch(() => {});
    await new Promise(resolve => { api.closeAllConnections(); api.close(resolve); });
    await rm(scratch, { recursive: true, force: true });
  };
  return { base, asked, state, vault, open, close };
}

const inDock = (page, pick) => page.evaluate(what => {
  const root = document.getElementById('coplay-strip')?.shadowRoot;
  if (!root) return what === 'box' ? null : '';
  if (what === 'note') { const note = root.querySelector('.note'); return note.classList.contains('on') ? note.textContent : ''; }
  if (what === 'shown') return getComputedStyle(root.querySelector('.dock')).display;
  if (what === 'box') { const box = root.querySelector('.grip').getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height }; }
  if (what === 'key') { const key = root.querySelector('input.key'); return `${key.value}|${key.placeholder}`; }
  if (what === 'base') return root.querySelector('input.base').value;
  return root.querySelector('.copy').textContent;
}, pick);
const label = page => inDock(page, 'copy');
const note = page => inDock(page, 'note');
const clipboard = page => page.evaluate(() => navigator.clipboard.readText());

async function onCanvas() {
  const { base, asked, state, vault, open, close } = await stage(count => (
    count === 1 ? ['旁白：雨点敲在车窗上。'] : count === 2 ? ['侦探：你迟到了。', '选项：往左', '选项：往右'] : ['旁白：门开了。', '叫他：是，开门']
  ));
  try {
    const page = await open(fixture('vn.html'));
    await until(async () => (await note(page)).includes('设置'), '没填接口：按钮旁边提醒她去设置');
    assert.equal(asked.length, 0, '没填接口，一回都不去敲');
    assert.equal(await label(page), '没有新的');

    await page.locator('#coplay-strip .gear').tap();
    await page.locator('#coplay-strip input.base').fill(base);
    await page.locator('#coplay-strip input.key').fill('sk-test-123');
    await page.locator('#coplay-strip input.model').fill('eyes-model');
    await page.locator('#coplay-strip .save').tap();
    await until(async () => (await note(page)).includes('接口通了'), '存好以后当场试一下接口，通了就说通了');
    assert.ok(vault.has(CONFIG), '三样存进了脚本扩展的格子');
    assert.equal(await page.evaluate(name => window.localStorage.getItem(name), CONFIG), null, '钥匙没有落在网站自己读得到的地方');
    assert.deepEqual(asked.filter(one => one.kind !== 'see').map(one => one.kind), ['ping'], '在按钮和设置上点来点去不算玩游戏，敲的只有试接口的那一下');
    await until(async () => (await label(page)).includes('1 行'), '没填接口时看到的开头那一屏，填好以后补认上了');

    // 钥匙填过就不再摆出来；格子空着再存一回，用的还是原来那把。
    await page.locator('#coplay-strip .gear').tap();
    await until(async () => (await inDock(page, 'base')) === base, '再点开设置：地址还在');
    const shownKey = await inDock(page, 'key');
    assert.ok(shownKey.startsWith('|') && shownKey.includes('已经填过'), `钥匙那一格是空的，只说填过了：${shownKey}`);
    await page.locator('#coplay-strip .save').tap();
    await until(() => asked.filter(one => one.kind === 'ping').length === 2, '空着钥匙再存一回，又试了一下接口');
    assert.equal(JSON.parse(vault.get(CONFIG)).key, 'sk-test-123', '原来那把钥匙还在');
    assert.ok(asked.filter(one => one.kind === 'ping').every(one => one.key === 'Bearer sk-test-123'), '试接口用的是存着的那把钥匙');

    const game = await page.locator('#stage').boundingBox();
    const tap = () => page.touchscreen.tap(game.x + 320, game.y + 120);
    await tap();
    await until(async () => (await label(page)).includes('4 行'), '第二屏的对白和两条选项也记上了');
    await tap(); // 屏幕上有选项在等的时候她点了一下
    await until(async () => (await label(page)).includes('6 行'), '她选了哪条、接下来的一屏，都记上了');

    const sees = asked.filter(one => one.kind === 'see');
    assert.ok(sees.length === 3 && sees.every(one => one.model === 'eyes-model' && one.key === 'Bearer sk-test-123' && one.path === '/v1/chat/completions'), '认字是带着图、模型名和钥匙去敲的');
    assert.equal(asked.filter(one => one.kind === 'which').length, 1, '只在有选项等着的时候，才去问她点的是哪条');

    await page.locator('#coplay-strip .copy').tap();
    await until(async () => (await label(page)).includes('抄好了'), '点按钮，复制走');
    const whole = [HEAD, '旁白：雨点敲在车窗上。', '侦探：你迟到了。', '选项：往左', '选项：往右', '我选了：往右', '旁白：门开了。'].join('\n');
    assert.equal(await clipboard(page), whole, '复制走的是整整齐齐的一段：顺序对，“叫他”那一行不在里面');
    await until(async () => (await label(page)) === '没有新的', '抄走以后，按钮回到“没有新的”', 5000);

    await page.evaluate(() => navigator.clipboard.writeText('别的东西'));
    await page.locator('#coplay-strip .copy').tap();
    await until(async () => (await label(page)).includes('又抄了一遍'), '没有新的时候再点：把上一段再抄一遍');
    assert.equal(await clipboard(page), whole);
    await until(async () => (await label(page)) === '没有新的', '按钮上的字又回去了', 5000);

    // 按钮挡着东西的时候拖得走：按住拖到别处，松手的那一下不算点；放在哪儿记得住。
    const before = await inDock(page, 'box');
    const grab = { x: before.x + 30, y: before.y + before.height / 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x - 100, grab.y + 150, { steps: 4 });
    await page.mouse.move(grab.x - 200, grab.y + 300, { steps: 4 });
    await page.mouse.up();
    const after = await inDock(page, 'box');
    assert.ok(Math.abs(after.x - (before.x - 200)) < 3 && Math.abs(after.y - (before.y + 300)) < 3, `按钮跟着手走了：${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    await sleep(300);
    assert.equal(await label(page), '没有新的', '拖完松手的那一下，没有被当成点了一次');
    assert.ok([...vault.keys()].some(name => name.startsWith('coplay-solo-spot:')), '放在哪儿，存进了脚本扩展的格子');

    // 账是记得住的：重新打开这一页，认出来的还是那句“门开了”，不再算新的；按钮也还在她放的地方。
    await sleep(600);
    assert.ok([...vault.keys()].some(name => name.startsWith('coplay-solo-book:')), '账存进了脚本扩展的格子');
    const seen = state.count;
    await page.reload();
    await until(() => state.count > seen, '重新打开以后，进门的头一眼照样去认');
    await sleep(700);
    assert.equal(await label(page), '没有新的', '早就记过的句子不再算新的');
    const again = await inDock(page, 'box');
    assert.ok(Math.abs(again.x - after.x) < 3 && Math.abs(again.y - after.y) < 3, `重新打开以后按钮还在她放的地方：${JSON.stringify(again)}`);
  } finally {
    await close();
  }
}

async function onText() {
  const { asked, open, close } = await stage(() => ['旁白：不该有人来问我。']);
  try {
    const page = await open(fixture('text.html'));
    await until(async () => (await label(page)).includes('4 行'), '读到了开头两句正文和两条选项');
    await page.locator('#story a.choice', { hasText: '跟他走' }).tap();
    await until(async () => (await label(page)).includes('6 行'), '她点的那条和接下来的一句也记上了');
    await page.locator('#coplay-strip .copy').tap();
    await until(async () => (await label(page)).includes('抄好了'), '点按钮，复制走');
    assert.equal(await clipboard(page), [HEAD, '雨下了一整夜。', '管家站在楼梯口，没有让开的意思。', '选项：跟他走', '选项：转身就跑', '我选了：跟他走', '他带你穿过长廊，墙上的画像一张比一张旧。'].join('\n'),
      '正文、选项、她选的那条都在；“重新开始”“存档”“继续”这些按钮上的字不在');
    assert.equal(asked.length, 0, '字写在网页里的游戏，一回接口都不敲');
    assert.equal(await note(page), '', '也不催她去填接口');
  } finally {
    await close();
  }
}

async function inAFrame() {
  const { base, asked, vault, open, close } = await stage(count => [`旁白：框里的第 ${count} 屏。`]);
  try {
    vault.set(CONFIG, JSON.stringify({ base, key: 'sk-test-123', model: 'eyes-model' })); // 早先在别的网站上填过：各个网站共用一份
    const page = await open(fixture('shell.html'));
    await until(async () => (await label(page)).includes('1 行'), '内嵌框里的游戏被认出来，字记到了最外面那一层的按钮上');
    assert.equal(await page.frames()[1].evaluate(() => Boolean(document.getElementById('coplay-strip'))), false, '内嵌框里面不种按钮');
    assert.ok(asked.length === 1 && asked[0].kind === 'see', '认字的那一下是从里面那一层去敲的');
    assert.equal(await note(page), '', '填过了就不再提醒');
  } finally {
    await close();
  }
}

async function oddsAndEnds() {
  // 没有游戏的页面（游戏站的店面、随便一张网页）：按钮不出来。
  const quiet = await stage(() => ['旁白：不该有人来问我。']);
  try {
    const page = await quiet.open('data:text/html,<title>x</title><p>hi</p>');
    await until(() => page.evaluate(() => Boolean(document.getElementById('coplay-strip'))), '脚本进了门');
    await sleep(1200);
    assert.equal(await inDock(page, 'shown'), 'none', '没有游戏的页面上按钮不出来');
    assert.equal(quiet.asked.length, 0);
  } finally {
    await quiet.close();
  }
  // 换场先黑一下、过一会儿才出字的游戏：她只点了一下，停下来的那一屏不用等她再点，也会补认上。
  const slow = await stage(count => (count === 1 ? ['旁白：开头。'] : count === 2 ? ['无'] : ['旁白：敲门声。']));
  try {
    slow.vault.set(CONFIG, JSON.stringify({ base: slow.base, key: 'sk-test-123', model: 'eyes-model' }));
    const page = await slow.open(`${fixture('vn.html')}?fade=1`);
    await until(async () => (await label(page)).includes('1 行'), '进门那一眼认上了');
    const game = await page.locator('#stage').boundingBox();
    await page.touchscreen.tap(game.x + 320, game.y + 120);
    await until(async () => (await label(page)).includes('2 行'), '只点了一下：黑着的那一张不算数，停下来的那一屏补认上了');
    await sleep(2500);
    assert.equal(slow.asked.filter(one => one.kind === 'see').length, 3, '补递只补到停下来的那一屏为止，不会递个没完');
  } finally {
    await slow.close();
  }
  // 有的模型不认 max_tokens：头一回被退回来，换个名字再敲，之后一直用新名字。
  const picky = await stage(count => [`旁白：第 ${count} 屏。`], { picky: true });
  try {
    picky.vault.set(CONFIG, JSON.stringify({ base: picky.base, key: 'sk-test-123', model: 'eyes-model' }));
    const page = await picky.open(fixture('vn.html'));
    await until(async () => (await label(page)).includes('1 行'), '被退回来一次以后，换了名字，字还是认上了');
    const game = await page.locator('#stage').boundingBox();
    await page.touchscreen.tap(game.x + 320, game.y + 120);
    await until(async () => (await label(page)).includes('2 行'), '下一屏也认上了');
    assert.deepEqual(picky.asked.map(one => `${one.kind}:${one.limit}`), ['refused:max_tokens', 'see:max_completion_tokens', 'see:max_completion_tokens'], '只被退回来一次，之后都用新名字');
  } finally {
    await picky.close();
  }
}

// 放在仓库里给人装的那一份，得跟现在的代码做出来的一模一样；里面不带任何人的地址和钥匙。
async function builtFile() {
  const made = buildSoloUserscript();
  const kept = await readFile(SOLO_FILE, 'utf8').catch(() => '');
  assert.equal(kept, made, '仓库里的 solo/coplay-solo.user.js 不是最新的：跑一遍 node eyes/solo.mjs 再提交');
  for (const need of ['// @inject-into content', '// @grant       GM.getValue', '// @grant       GM.setValue', '// @grant       GM.xmlHttpRequest', '// @grant       GM.setClipboard', '// @run-at      document-start', `// @version     ${SOLO_VERSION}`]) {
    assert.ok(made.includes(need), `脚本头里要有 ${need}`);
  }
  assert.ok(!/sk-[A-Za-z0-9]{8,}/.test(made) && !/"preset"/.test(made), '脚本里没有钥匙，也没有预先填好的接口');
  assert.ok(/\/\/ @downloadURL https:\/\/\S+\.user\.js\n/.test(made) && /\/\/ @updateURL   https:\/\/\S+\.meta\.js\n/.test(made), '取新版：整份脚本一个地址，只有头的小文件一个地址');
  assert.equal(await readFile(SOLO_META_FILE, 'utf8').catch(() => ''), `${soloHead()}\n`, '仓库里那份只有头的小文件也得是最新的');
}

await builtFile();
console.log('脚本本身：过（仓库里那一份是最新的，要的本事都写在头上，里面没有钥匙）');
await onCanvas();
console.log('第一场：过（没填接口先提醒；填好当场试通，开头那一屏补认；一屏一屏认，筛重复，认她选了哪条；点按钮复制一整段，再点再抄；钥匙不落在网站读得到的地方、填过不再摆出来；按钮拖得走；账和位置都记得住）');
await onText();
console.log('第二场：过（字写在网页里的游戏：不填接口也能用，一回接口都不敲，按钮上的字不混进正文）');
await inAFrame();
console.log('第三场：过（游戏在内嵌框里：里面那层认字，外面那层记账、管按钮）');
await oddsAndEnds();
console.log('第四场：过（没有游戏的页面上按钮不出来；换场先黑一下的游戏，停下来的那一屏会补认；接口不认 max_tokens 时换个名字再敲）');
