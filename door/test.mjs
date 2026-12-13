// 小门的验收。默认用一只假眼睛把门的规矩过一遍；加 --real <截图…> 用真眼睛走整条路。
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { COMPANION_INTRO, createDoor } from './server.mjs';

// 安装页上的那段脚本，拿一张假的页面跑一下，看它停在哪一步。记号可以一开门就有，也可以晚一点才到。
function installCard(html, { mark = '', lateMark = '', step = 0 } = {}) {
  const script = html.split('<script>')[1].split('</script>')[0];
  const piece = () => ({ innerHTML: '', style: {}, classList: { toggle() {}, add() {}, remove() {} }, onclick: null });
  const pieces = { card: piece(), dots: piece(), back: piece() };
  const shelf = () => {
    const data = new Map();
    return { getItem: key => (data.has(key) ? data.get(key) : null), setItem: (key, value) => { data.set(key, String(value)); }, removeItem: key => { data.delete(key); } };
  };
  const window = { innerWidth: 360, screen: { width: 360, height: 800 }, addEventListener() {}, scrollTo() {} };
  if (mark) window.__coplayInstalled = mark;
  const localStorage = shelf();
  localStorage.setItem('coplay-install-step', step);
  let tick = null;
  vm.runInNewContext(script, {
    window, localStorage, sessionStorage: shelf(), URL,
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/138.0 Mobile Safari/537.36 EdgA/138.0', maxTouchPoints: 5, platform: 'Linux armv81' },
    document: { body: { style: {} }, hidden: false, getElementById: id => pieces[id] || null, addEventListener() {} },
    location: { href: 'https://door.example/install/k/', host: 'door.example', pathname: '/install/k/', protocol: 'https:', reload() {} },
    setInterval: fn => { tick = fn; return 1; }, clearInterval() {},
  });
  if (lateMark) { window.__coplayInstalled = lateMark; tick(); }
  return pieces.card.innerHTML;
}

async function open(options) {
  const stateDir = await mkdtemp(path.join(tmpdir(), 'coplay-door-'));
  const door = await createDoor({ stateDir, ...options });
  await new Promise(resolve => door.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${door.server.address().port}`;
  const close = async () => {
    door.server.closeAllConnections();
    await new Promise(resolve => door.server.close(resolve));
    await rm(stateDir, { recursive: true, force: true });
  };
  return { door, base, stateDir, close };
}

const send = async (url, init) => {
  const response = await fetch(url, init);
  return { status: response.status, text: await response.text() };
};

// 一只照剧本念的假眼睛：每来一张图，吐剧本里的下一屏。
function scripted(screens) {
  let seen = 0;
  return async () => ({ lines: [], call: false, why: '', ms: 1, ...(screens[seen++] ?? {}) });
}

const fakeImage = Buffer.alloc(2048, 7);

async function basics() {
  const { door, base, stateDir, close } = await open({
    everyPages: 99,
    extract: scripted([
      { lines: ['旁白：门外响起了敲门声。'] },
      { lines: ['旁白：门外响起了敲门声。'] }, // 同一屏又敲了一次
      { lines: ['？？？：请给我开门。'] },
      { lines: [] },
    ]),
  });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  const shoot = () => send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
  try {
    assert.equal((await send(`${base}/health`)).text, 'ok');
    const relayed = await send(`${base}/relay`);
    assert.equal(relayed.status, 200, '转手框不认钥匙，它只是一张空网页');
    assert.match(relayed.text, /coplayRelay/);
    assert.equal((await send(`${base}/snap`, { method: 'POST', body: fakeImage })).status, 401, '没钥匙要拦住');
    assert.equal((await send(`${base}/snap?k=wrong`, { method: 'POST', body: fakeImage })).status, 401, '错钥匙要拦住');
    assert.equal((await send(`${base}/snap`, { method: 'POST', headers, body: Buffer.alloc(10) })).status, 400, '空图要退回');

    assert.equal((await shoot()).text, '旁白：门外响起了敲门声。');
    assert.equal((await shoot()).text, '（这一屏没有新的字）', '重复的一屏不再记');
    assert.equal((await send(`${base}/snap?k=${door.key}`, { method: 'POST', body: fakeImage })).text, '？？？：请给我开门。', '钥匙放在网址里也认');
    assert.equal((await shoot()).text, '（这一屏没有新的字）');
    assert.equal((await send(`${base}/ledger`, { headers })).text.split('\n').length, 2);

    const called = await send(`${base}/call`, { method: 'POST', headers, body: '我押不开' });
    assert.match(called.text, /【游戏字幕】/);
    assert.match(called.text, /请给我开门/);
    assert.match(called.text, /【她说】我押不开/);
    assert.equal((await send(`${base}/ledger`, { headers })).text, '', '讲过的不再重复讲');
    assert.equal((await send(`${base}/ledger?all=1`, { headers })).text.split('\n').length, 2, '整本账还在');
    assert.match((await send(`${base}/call`, { method: 'POST', headers })).text, /这段没有新的字[\s\S]*只是捅了你一下/);

    assert.deepEqual((await readdir(stateDir)).filter(name => name.startsWith('shot-')), [], '截图认完就删，不留底');
    assert.equal((await send(`${base}/nowhere`, { headers })).status, 404);
  } finally {
    await close();
  }
}

async function pokes() {
  const { door, base, close } = await open({
    everyPages: 3,
    gapPages: 2,
    waitMs: 300,
    extract: scripted([
      { lines: ['旁白：一。'], call: true, why: '太早' }, // 第 1 屏就想叫：隔得不够，不叫
      { lines: ['旁白：二。'], call: true, why: '她要倒霉了' }, // 第 2 屏：叫
      { lines: ['旁白：三。'] },
      { lines: ['选项：开门', '选项：不开'] }, // 出选项：必叫
      { lines: ['旁白：四。'] },
      { lines: ['旁白：五。'] },
      { lines: ['旁白：六。'] }, // 攒够 3 屏：叫
      { lines: ['旁白：七。'] },
    ]),
  });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  const shoot = () => send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
  const wait = () => send(`${base}/wait`, { headers });
  try {
    assert.equal((await wait()).text, '', '没人戳的时候，等到点回一个空');

    await shoot();
    assert.match((await send(`${base}/status`, { headers })).text, /没有戳在等/, '隔得不够不叫');
    await shoot();
    const first = await wait();
    assert.match(first.text, /旁白：一。\n旁白：二。/);
    assert.match(first.text, /【小跟班说】我觉得该叫你：她要倒霉了/);
    assert.doesNotMatch(first.text, /【她说】/, '小跟班戳的时候没有她说');

    await shoot();
    const waiting = wait(); // 他先来等着
    await new Promise(resolve => setTimeout(resolve, 30));
    await shoot(); // 选项出现，等着的他当场被戳醒
    const second = await waiting;
    assert.match(second.text, /旁白：三。\n选项：开门\n选项：不开/);
    assert.match(second.text, /【小跟班说】出选项了/);

    await shoot();
    await shoot();
    assert.match((await send(`${base}/status`, { headers })).text, /没有戳在等/);
    await shoot();
    assert.match((await wait()).text, /【小跟班说】攒了 3 屏/);

    await shoot();
    const mine = await send(`${base}/call`, { method: 'POST', headers, body: '' });
    assert.match(mine.text, /旁白：七。/);
    assert.match(mine.text, /【她说】（她没说话/, '她亲手戳照样管用');
  } finally {
    await close();
  }
}

// 只是一个数在跳的提示（她在加点、在买东西）：照样记账，可不算新的一屏，不为它再叫他；交出去的时候同一个数只留最新的。
async function counters() {
  const { door, base, close } = await open({
    everyPages: 3,
    gapPages: 2,
    waitMs: 300,
    extract: scripted([
      { lines: ['旁白：请分配你的点数。'] },
      { lines: ['提示：可分配:100', '提示：魅力:0'], call: true, why: '要加点了' }, // 头一回见这两个数：算一屏，叫
      { lines: ['提示：可分配:97', '提示：魅力:3'], call: true, why: '要加点了' }, // 往后只是数在跳：不算一屏，不叫
      { lines: ['提示：可分配:58', '提示：魅力:42'], call: true, why: '要加点了' },
      { lines: ['提示：可分配:47', '提示：魅力:53'], call: true, why: '要加点了' },
      { lines: ['提示：好感度 +5'] }, // 带正负号的是一回一回的增减，每回都算新事
      { lines: ['提示：好感度 +3'], call: true, why: '好感变了' },
    ]),
  });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  const shoot = () => send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
  const wait = () => send(`${base}/wait`, { headers });
  try {
    await shoot();
    await shoot();
    const first = await wait();
    assert.match(first.text, /旁白：请分配你的点数。\n提示：可分配:100\n提示：魅力:0/);
    assert.match(first.text, /【小跟班说】我觉得该叫你：要加点了/);
    await send(`${base}/say`, { method: 'POST', headers, body: '魅力先别加。' });

    assert.equal((await shoot()).text, '提示：可分配:97\n提示：魅力:3', '跳了的数照样记账');
    await shoot();
    await shoot();
    assert.match((await send(`${base}/status`, { headers })).text, /没有戳在等/, '数在跳不算新的一屏：小跟班想叫也不叫，也不往“攒够几屏”里算');

    await shoot();
    assert.match((await send(`${base}/status`, { headers })).text, /没有戳在等/);
    await shoot();
    const second = await wait();
    assert.match(second.text, /提示：可分配:47\n提示：魅力:53\n提示：好感度 \+5\n提示：好感度 \+3/, '同一个数只交最新的；带正负号的每回都交');
    assert.doesNotMatch(second.text, /可分配:97|可分配:58|魅力:3\n|魅力:42/);
    assert.match(second.text, /【小跟班说】我觉得该叫你：好感变了/);
  } finally {
    await close();
  }
}

// 不连着戳：他手里正拿着上一戳的时候，小跟班想叫也不叫；他说完话，从那句话之后重新数屏。
async function calm() {
  const { door, base, close } = await open({
    everyPages: 99,
    gapPages: 2,
    waitMs: 300,
    extract: scripted([
      { lines: ['旁白：一。'], call: true, why: '早了' },
      { lines: ['旁白：二。'], call: true, why: '出事了' }, // 隔够了：叫
      { lines: ['旁白：三。'], call: true, why: '又出事了' }, // 他正看着上一戳
      { lines: ['旁白：四。'], call: true, why: '还在出事' }, // 隔够两屏了，可他还没回话：不叫
      { lines: ['旁白：五。'], call: true, why: '刚说完' }, // 他刚说完话，重新数：第 1 屏，不叫
      { lines: ['旁白：六。'], call: true, why: '这回该了' }, // 第 2 屏：叫
      { lines: ['选项：签字'] }, // 只有一条：只是让故事往下走的按钮，不算出选项
      { lines: ['选项：进门', '选项：掉头'] }, // 两条：要她挑了，叫
      { lines: ['旁白：电话那头说，他出了车祸。'], call: true, urgent: true, why: '出车祸了' }, // 大事：他还拿着上一戳、也没隔够屏，照样记一戳
      { lines: ['结局：BAD END'] }, // 打出结局：必叫
    ]),
  });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  const shoot = () => send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
  const wait = () => send(`${base}/wait`, { headers });
  const status = async () => (await send(`${base}/status`, { headers })).text;
  try {
    await shoot();
    await shoot();
    assert.match((await wait()).text, /【小跟班说】我觉得该叫你：出事了/);

    await shoot();
    await shoot();
    assert.match(await status(), /没有戳在等/, '他手里正拿着上一戳，小跟班想叫也不叫');

    assert.equal((await send(`${base}/say`, { method: 'POST', headers, body: '看见了。' })).text, 'ok');
    await shoot();
    assert.match(await status(), /没有戳在等/, '他刚说完话，从那句话之后重新数屏');
    await shoot();
    const next = await wait();
    assert.match(next.text, /旁白：三。\n旁白：四。\n旁白：五。\n旁白：六。/, '没叫他的那几屏，下回一起交给他');
    assert.match(next.text, /【小跟班说】我觉得该叫你：这回该了/);

    assert.equal((await wait()).text, '', '他回到门口等着，没人戳就等到点');
    const words = JSON.parse((await send(`${base}/words?after=0`, { headers })).text);
    assert.equal(words.thinking, false, '他回到门口来等了，“他在想”就灭掉');

    await shoot();
    assert.match(await status(), /没有戳在等/, '只有一条的不算出选项');
    await shoot();
    assert.match((await wait()).text, /选项：签字\n选项：进门\n选项：掉头[\s\S]*【小跟班说】出选项了/);

    await shoot();
    assert.match(await status(), /有一戳在等：出大事了：出车祸了/, '大事不等：他手里拿着上一戳、离他上次说话才一屏，也记一戳');
    assert.match((await wait()).text, /旁白：电话那头说，他出了车祸。[\s\S]*【小跟班说】出大事了：出车祸了/);

    await shoot();
    assert.match((await wait()).text, /结局：BAD END[\s\S]*【小跟班说】打出结局了/, '打出结局必叫');
  } finally {
    await close();
  }
}

// 隔了半天再开游戏，头一屏是标题画面：账上最后一行是很久以前的，这不算打出结局，不叫。
async function staleTitle() {
  const stateDir = await mkdtemp(path.join(tmpdir(), 'coplay-door-'));
  await writeFile(path.join(stateDir, 'ledger.jsonl'), `${JSON.stringify({ t: new Date(Date.now() - 3600 * 1000).toISOString(), text: '旁白：昨天玩到这儿。' })}\n`);
  await writeFile(path.join(stateDir, 'shot-1797097947870-291.jpg'), fakeImage); // 上回被半路关掉时没来得及删的截图
  await writeFile(path.join(stateDir, 'pick-1797097947874-292.png'), fakeImage);
  const door = await createDoor({ stateDir, everyPages: 99, extract: scripted([{ lines: ['结局：回到了标题画面'] }]) });
  assert.deepEqual((await readdir(stateDir)).filter(name => /^(shot|pick)-/.test(name)), [], '开门先把上回剩下的截图扫掉');
  await new Promise(resolve => door.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${door.server.address().port}`;
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  try {
    await send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
    assert.match((await send(`${base}/status`, { headers })).text, /没有戳在等/, '隔了很久才出现的标题画面不算打出结局');
  } finally {
    door.server.closeAllConnections();
    await new Promise(resolve => door.server.close(resolve));
    await rm(stateDir, { recursive: true, force: true });
  }
}

async function order() {
  // 先进门的那张认得慢，后进门的认得快：账上还得是进门的先后。
  const delays = [120, 10];
  const texts = [['旁白：先进门的。'], ['旁白：后进门的。']];
  let seen = 0;
  const extract = async () => {
    const index = seen++;
    await new Promise(resolve => setTimeout(resolve, delays[index]));
    return { lines: texts[index], call: false, why: '', ms: 1 };
  };
  const { door, base, close } = await open({ everyPages: 99, extract });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  try {
    const a = send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
    await new Promise(resolve => setTimeout(resolve, 20));
    const b = send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
    await Promise.all([a, b]);
    assert.equal((await send(`${base}/ledger`, { headers })).text, '旁白：先进门的。\n旁白：后进门的。');
  } finally {
    await close();
  }
}

async function picks() {
  const asked = [];
  const answers = ['無', '“乙。”'];
  const { door, base, close } = await open({
    everyPages: 99,
    extract: scripted([
      { lines: ['旁白：先来一句过场。'] },
      { lines: ['？？？：猜猜看。', '选项：甲。', '选项：乙。'] },
      { lines: ['？？？：选得好。'] },
    ]),
    ask: async (_file, prompt) => { asked.push(prompt); return answers.shift() ?? '无'; },
  });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  const shoot = () => send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
  const pick = () => send(`${base}/picked`, { method: 'POST', headers, body: fakeImage });
  try {
    await shoot();
    assert.equal((await pick()).text, '（没有选项在等）');
    assert.equal(asked.length, 0, '屏幕上没有选项的时候，她点一下不去问、不花钱');

    await shoot(); // 选项出来了
    assert.match((await send(`${base}/status`, { headers })).text, /有 2 条选项在等她/);
    assert.equal((await pick()).text, '（没看出点的是哪条）', '点在空地上不算选');
    assert.equal((await pick()).text, '她选了：乙。');
    assert.match(asked[1], /这一屏的选项有：\n- 甲。\n- 乙。/, '问的时候把这一屏的选项一起给它');
    assert.equal((await pick()).text, '（没有选项在等）', '选过了就不再问');

    await shoot(); // 他的回话
    const handed = (await send(`${base}/wait`, { headers })).text;
    assert.match(handed, /选项：甲。\n选项：乙。\n她选了：乙。\n？？？：选得好。/, '她选了哪条，夹在选项和他的回话中间交给他');
  } finally {
    await close();
  }

  // 账本：一屏选项整屏算。读档重走时，哪怕其中一条刚记过，只要这一屏有新的选项，就整屏都记。
  const scratch = await mkdtemp(path.join(tmpdir(), 'coplay-ledger-'));
  try {
    const { openLedger } = await import('./ledger.mjs');
    const ledger = await openLedger(scratch);
    assert.deepEqual(await ledger.add(['选项：甲', '选项：乙']), ['选项：甲', '选项：乙']);
    assert.deepEqual(await ledger.add(['旁白：过了一会儿。']), ['旁白：过了一会儿。']);
    assert.deepEqual(await ledger.add(['选项：甲', '选项：丙']), ['选项：甲', '选项：丙'], '有一条是新的，整屏都记');
    assert.deepEqual(await ledger.add(['选项：甲', '选项：丙']), [], '一条新的都没有，才算重复的一屏');
    await ledger.markTold();
    await ledger.add(['？？？：好。']);
    await ledger.add(['？？？：好。好。']);
    await ledger.add(['？？？：好。好。猜。猜。看。']);
    await ledger.add(['旁白：他笑了。']);
    assert.deepEqual(ledger.untold(), ['？？？：好。好。猜。猜。看。', '旁白：他笑了。'], '一截一截蹦出来的台词，只留最长的那一行');

    // 快进重走：很久以前记过的长句子不再记；短句子和选项照旧。
    const long = '旁白：黄昏的余晖落在地面，有位少女站在栏杆之外。';
    await ledger.add([long, '你：……']);
    for (let index = 0; index < 20; index += 1) await ledger.add([`旁白：这是中间隔着的第 ${index} 句，凑够二十句。`]);
    assert.deepEqual(await ledger.add([long]), [], '隔了二十行又出现的长句子，是快进重走，不再记');
    assert.deepEqual(await ledger.add(['你：……']), ['你：……'], '短句子哪儿都有，隔远了照样记');
    assert.deepEqual(await ledger.add(['选项：甲', '选项：丙']), ['选项：甲', '选项：丙'], '走回同一个岔口，选项照旧整屏记');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function strip() {
  const { door, base, close } = await open({ everyPages: 99, extract: scripted([{ lines: ['旁白：门响了。'] }]) });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  try {
    await send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
    assert.equal((await send(`${base}/say`, { method: 'POST', headers, body: '别开门。' })).text, 'ok');
    const first = JSON.parse((await send(`${base}/words?after=0`, { headers })).text);
    assert.deepEqual(first.items.map(item => [item.who, item.text]), [['him', '别开门。']], '他说的话，眼睛取得到');

    const later = send(`${base}/words?after=${first.items[0].seq}&wait=1`, { headers }); // 眼睛等着新话
    const waiting = send(`${base}/wait`, { headers }); // 他等着戳
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal((await send(`${base}/tell`, { method: 'POST', headers, body: '我偏要开' })).text, 'ok');
    assert.deepEqual(JSON.parse((await later).text).items.map(item => [item.who, item.text]), [['her', '我偏要开']], '她说的话也上那一条');
    const handed = (await waiting).text;
    assert.match(handed, /旁白：门响了。/, '她一说话，没讲过的字幕一起交给他');
    assert.match(handed, /【她说】我偏要开/);
    assert.doesNotMatch(handed, /【小跟班说】/);
    const now = JSON.parse((await send(`${base}/words?after=9e15&state=-1`, { headers })).text);
    assert.equal(now.thinking, true, '一戳交到他手里，就算他在想');
    const watching = send(`${base}/words?after=9e15&state=${now.state}&wait=1`, { headers }); // 眼睛等着状态变
    await new Promise(resolve => setTimeout(resolve, 30));
    await send(`${base}/say`, { method: 'POST', headers, body: '开就开，我陪你。' });
    const then = JSON.parse((await watching).text);
    assert.equal(then.thinking, false, '他一开口，就算想完了');
    assert.equal((await send(`${base}/say`, { method: 'POST', headers, body: '  ' })).status, 400);
  } finally {
    await close();
  }
}

// 他不在门口蹲着、住在一个 OpenAI 兼容的地址后面：被戳的时候小门自己去叫他，回话贴到那一条上。
async function elsewhere() {
  const asked = [];
  let fail = false;
  const him = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      asked.push({ path: request.url, auth: request.headers.authorization, body });
      response.writeHead(200, { 'content-type': 'application/json' });
      if (fail) return response.end(JSON.stringify({ error: { message: '忙不过来' } }));
      return setTimeout(() => response.end(JSON.stringify({ choices: [{ message: { content: `回${asked.length}` } }] })), 40);
    });
  });
  await new Promise(resolve => him.listen(0, '127.0.0.1', resolve));
  const { door, base, close } = await open({
    everyPages: 99,
    thinkMs: 400,
    backMs: 60,
    companion: { base: `http://127.0.0.1:${him.address().port}/v1/`, key: 'his-key', model: 'his-model' },
    extract: scripted([
      { lines: ['旁白：门响了。'] },
      { lines: ['？？？：开门。', '选项：开', '选项：不开'] },
    ]),
  });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  const hisWords = async after => {
    for (let tries = 0; tries < 40; tries += 1) {
      const got = JSON.parse((await send(`${base}/words?after=${after}&wait=1`, { headers })).text);
      const mine = got.items.filter(item => item.who === 'him');
      if (mine.length) return mine;
      if (got.items.length) after = got.items.at(-1).seq; // 先来的是她自己那句，接着等
    }
    throw new Error('等不到他的话');
  };
  const lastSeq = async () => JSON.parse((await send(`${base}/words?after=0`, { headers })).text).items.at(-1)?.seq ?? 0;
  try {
    await send(`${base}/snap`, { method: 'POST', headers, body: fakeImage });
    assert.equal(asked.length, 0, '普通的一屏不去叫他');

    assert.equal((await send(`${base}/tell`, { method: 'POST', headers, body: '在吗' })).text, 'ok');
    assert.deepEqual((await hisWords(0)).map(item => item.text), ['回1'], '她一戳，小门自己去叫他，回话落在那一条上');
    assert.equal(asked[0].path, '/v1/chat/completions');
    assert.equal(asked[0].auth, 'Bearer his-key');
    assert.equal(asked[0].body.model, 'his-model');
    assert.deepEqual(asked[0].body.messages.map(message => message.role), ['system', 'user']);
    assert.equal(asked[0].body.messages[0].content, COMPANION_INTRO, '头一回先把说明交给他');
    assert.match(asked[0].body.messages[1].content, /旁白：门响了。[\s\S]*【她说】在吗/);
    const idle = JSON.parse((await send(`${base}/words?after=9e15&state=-1`, { headers })).text);
    assert.equal(idle.thinking, false, '他说完了，条上的“在想”就灭');

    const sofar = await lastSeq();
    await send(`${base}/snap`, { method: 'POST', headers, body: fakeImage }); // 这一屏出了选项
    assert.deepEqual((await hisWords(sofar)).map(item => item.text), ['回2'], '出了选项也是小门自己去叫');
    assert.deepEqual(asked[1].body.messages.map(message => message.role), ['system', 'user', 'assistant', 'user'], '前面说过的话一起带上');
    assert.equal(asked[1].body.messages[1].content, asked[0].body.messages[1].content, '头一句原样不动');
    assert.equal(asked[1].body.messages[2].content, '回1');
    assert.match(asked[1].body.messages[3].content, /选项：开[\s\S]*【小跟班说】出选项了/);

    const waiting = send(`${base}/wait`, { headers }); // 有人蹲在门口了：这一戳归他，不去叫住在别处的那个
    await new Promise(resolve => setTimeout(resolve, 30));
    await send(`${base}/tell`, { method: 'POST', headers, body: '给门口的' });
    assert.match((await waiting).text, /【她说】给门口的/);
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(asked.length, 2, '有人在门口等的时候不重复叫');

    // 他接了这一戳去说话，门口空着，可他没走：这当口新来的戳替他留着。
    await send(`${base}/tell`, { method: 'POST', headers, body: '他还在说话呢' });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(asked.length, 2, '他接了戳还没回来的时候，新的戳不交给住在别处的那个');
    assert.equal((await send(`${base}/say`, { method: 'POST', headers, body: '门口的回话' })).text, 'ok');
    assert.match((await send(`${base}/wait`, { headers })).text, /【她说】他还在说话呢/, '他回到门口，留着的那一戳交给他');
    assert.equal((await send(`${base}/say`, { method: 'POST', headers, body: '第二句' })).text, 'ok');
    await new Promise(resolve => setTimeout(resolve, 150)); // 他说完第二句没再回来，过了留给他的那一小会儿
    assert.equal(asked.length, 2);

    fail = true;
    await send(`${base}/tell`, { method: 'POST', headers, body: '这句会丢' });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(asked.length, 3);
    fail = false;
    const before = await lastSeq();
    await send(`${base}/tell`, { method: 'POST', headers, body: '这句要到' });
    assert.deepEqual((await hisWords(before)).map(item => item.text), ['回4'], '上一回没接上，不耽误下一回');
    assert.deepEqual(asked[3].body.messages.map(message => message.role), ['system', 'user', 'assistant', 'user', 'assistant', 'user'], '没送到的那句不留在账上');
    assert.match(asked[3].body.messages[5].content, /【她说】这句要到/);

    const mark = await lastSeq();
    const called = await send(`${base}/call`, { method: 'POST', headers, body: '快捷指令来的' });
    assert.equal(called.text, '回5', '走 /call 进来的，回话照旧交回去');
    assert.deepEqual((await hisWords(mark)).map(item => item.text), ['回5'], '也贴到那一条上');

    // 他接了戳以后一去不回：留着的那一戳，到点了还是交给住在别处的那个。
    const gone = send(`${base}/wait`, { headers });
    await new Promise(resolve => setTimeout(resolve, 30));
    await send(`${base}/tell`, { method: 'POST', headers, body: '接了就走' });
    await gone;
    const sent = asked.length;
    const here = await lastSeq();
    await send(`${base}/tell`, { method: 'POST', headers, body: '没人回来' });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(asked.length, sent, '刚接走一戳，先替他留着');
    assert.deepEqual((await hisWords(here)).map(item => item.text), [`回${sent + 1}`], '他一直没回来，到点了交给住在别处的那个');
    assert.match(asked.at(-1).body.messages.at(-1).content, /【她说】没人回来/);
  } finally {
    await close();
    him.closeAllConnections();
    await new Promise(resolve => him.close(resolve));
  }
}

// 他住在这台电脑的 claude 命令后面（-p）：小门到他的文件夹里喊他，第二回起带上会话号。
async function local() {
  const dir = await mkdtemp(path.join(tmpdir(), 'coplay-his-'));
  const calls = path.join(dir, 'calls.jsonl');
  const script = path.join(dir, 'fake-claude.mjs');
  await writeFile(script, `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
const calls = ${JSON.stringify(calls)};
const count = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\\n').length + 1 : 1;
const leaked = Object.keys(process.env).filter(name => /^(CLAUDE|ANTHROPIC)/.test(name));
appendFileSync(calls, JSON.stringify({ args, cwd: process.cwd(), leaked }) + '\\n');
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
if (resume === 'gone') { console.error('No conversation found with session ID: gone'); process.exit(1); }
console.log(JSON.stringify({ type: 'result', is_error: false, result: '回' + count, session_id: resume || 'S-1' }));
`);
  const bin = path.join(dir, 'claude');
  await writeFile(bin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`);
  await chmod(bin, 0o755);
  const home = path.join(dir, 'home');
  await mkdir(home);
  const read = async () => (await readFile(calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const says = async (base, headers, after) => {
    for (let tries = 0; tries < 40; tries += 1) {
      const got = JSON.parse((await send(`${base}/words?after=${after}&wait=1`, { headers })).text);
      const mine = got.items.filter(item => item.who === 'him');
      if (mine.length) return mine.map(item => item.text);
      if (got.items.length) after = got.items.at(-1).seq;
    }
    throw new Error('等不到他的话');
  };
  process.env.CLAUDE_FAKE_FOR_TEST = '1'; // 他是另一个进程，不该看见小门这头的 CLAUDE_ 环境变量
  const first = await open({ everyPages: 99, companion: { home, model: 'his-model', bin } });
  try {
    const headers = { 'x-door-key': first.door.key };
    await send(`${first.base}/tell`, { method: 'POST', headers, body: '在吗' });
    assert.deepEqual(await says(first.base, headers, 0), ['回1'], '她一戳，小门到他的文件夹里喊他，回话落在那一条上');
    let seen = await read();
    assert.equal(seen[0].cwd, await realpath(home), '在他的那个文件夹里喊');
    assert.deepEqual(seen[0].leaked, [], '不把这头的 CLAUDE_ 环境变量带过去');
    assert.equal(seen[0].args[0], '-p');
    assert.match(seen[0].args[1], /【她说】在吗/);
    assert.deepEqual(seen[0].args.slice(2), ['--output-format', 'json', '--model', 'his-model', '--append-system-prompt', COMPANION_INTRO], '头一回不带会话号');

    const before = JSON.parse((await send(`${first.base}/words?after=0`, { headers })).text).items.at(-1).seq;
    await send(`${first.base}/tell`, { method: 'POST', headers, body: '第二句' });
    assert.deepEqual(await says(first.base, headers, before), ['回2']);
    seen = await read();
    assert.deepEqual(seen[1].args.slice(-2), ['--resume', 'S-1'], '第二回带上会话号，他才接得上前文');
    assert.ok(seen[1].args.includes('--append-system-prompt'), '说明每回都附上');
    assert.deepEqual(JSON.parse(await readFile(path.join(first.stateDir, 'his-session.json'), 'utf8')), { home, session: 'S-1' }, '会话号存下来了');
  } finally {
    await first.close();
  }

  const second = await open({ everyPages: 99, companion: { home, bin, session: 'gone' } }); // 记着的那个会话已经没了
  try {
    const headers = { 'x-door-key': second.door.key };
    await send(`${second.base}/tell`, { method: 'POST', headers, body: '还在吗' });
    assert.deepEqual(await says(second.base, headers, 0), ['回4'], '接不上旧会话就另起一段，话照样回来');
    const seen = await read();
    assert.deepEqual(seen[2].args.slice(-2), ['--resume', 'gone']);
    assert.ok(!seen[3].args.includes('--resume'), '另起的那一回不带会话号');
    assert.ok(!seen[3].args.includes('--model'), '没写型号就不传，用他那头默认的');
  } finally {
    await second.close();
    delete process.env.CLAUDE_FAKE_FOR_TEST;
    await rm(dir, { recursive: true, force: true });
  }
}

// 他住在一条命令后面：话从标准输入喂进去，标准输出上的就是回话；说明和存东西的文件夹走环境变量。
async function command() {
  const dir = await mkdtemp(path.join(tmpdir(), 'coplay-cmd-'));
  const calls = path.join(dir, 'calls.jsonl');
  const script = path.join(dir, 'him.mjs');
  await writeFile(script, `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
let text = '';
for await (const chunk of process.stdin) text += chunk;
const calls = ${JSON.stringify(calls)};
const count = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\\n').length + 1 : 1;
appendFileSync(calls, JSON.stringify({ text, intro: process.env.DOOR_INTRO, state: process.env.DOOR_STATE }) + '\\n');
if (text.includes('炸')) { console.error('炸了'); process.exit(3); }
console.log('  回' + count + '  ');
`);
  const read = async () => (await readFile(calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const { door, base, stateDir, close } = await open({ everyPages: 99, companion: { cmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}` } });
  try {
    const headers = { 'x-door-key': door.key };
    const mine = async () => JSON.parse((await send(`${base}/words?after=0`, { headers })).text).items.filter(item => item.who === 'him').map(item => item.text);
    const until = async want => {
      for (let tries = 0; tries < 100; tries += 1) {
        const got = await mine();
        if (got.length >= want) return got;
        await pause(50);
      }
      throw new Error('等不到他的话');
    };
    await send(`${base}/tell`, { method: 'POST', headers, body: '在吗' });
    assert.deepEqual(await until(1), ['回1'], '她一戳，小门把话喂给那条命令，它打出来的话落在那一条上（头尾的空白不要）');
    const seen = await read();
    assert.match(seen[0].text, /【她说】在吗/, '话是从标准输入进去的');
    assert.equal(seen[0].intro, COMPANION_INTRO, '说明放在 DOOR_INTRO 里');
    assert.equal(seen[0].state, stateDir, '小门存东西的文件夹放在 DOOR_STATE 里');

    await send(`${base}/tell`, { method: 'POST', headers, body: '炸' });
    for (let tries = 0; tries < 100 && (await read()).length < 2; tries += 1) await pause(50);
    await pause(200);
    assert.deepEqual(await mine(), ['回1'], '那条命令出了错，条上不多出话来，门也不倒');

    const answer = await send(`${base}/call`, { method: 'POST', headers, body: '还在吗' });
    assert.equal(answer.text, '回3', '亲手叫的时候也走那条命令，回话交回来');
    assert.deepEqual(await mine(), ['回1', '回3'], '亲手叫的回话也落在那一条上');
  } finally {
    await close();
    await rm(dir, { recursive: true, force: true });
  }
}

// 网页排版的游戏：眼睛递来的是字。字照原样记，按钮自己的字不记，小跟班只管分出选项；她点的链接直接对。
async function readsText() {
  const asked = [];
  const answers = [
    { choices: ['跟他走', '转身就跑'], call: false, why: '' },
    { choices: [], call: true, why: '门关上了' },
    { choices: ['推开那扇门'], call: false, why: '' },
  ];
  const logs = [];
  const sort = async (page, options) => {
    asked.push({ page, options });
    const next = answers.shift();
    if (!next) throw new Error('小跟班罢工');
    return next;
  };
  const { door, base, close } = await open({ everyPages: 99, sort, log: line => logs.push(line) });
  try {
    const headers = { 'x-door-key': door.key };
    const read = body => send(`${base}/read`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const pick = label => send(`${base}/picked`, { method: 'POST', headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' }, body: label });

    const first = await read({ text: '重新开始 存档\n雨下了一整夜。\n管家站在楼梯口。\n跟他走\n转身就跑', links: ['重新开始', '存档', '跟他走', '转身就跑'] });
    assert.equal(first.status, 200);
    assert.deepEqual(door.ledger.all(), ['雨下了一整夜。', '管家站在楼梯口。', '选项：跟他走', '选项：转身就跑'], '正文照原样记；按钮自己的字（并排连成一行的也算）不记；剧情选择记成选项');
    assert.deepEqual(asked[0].page.links, ['重新开始', '存档', '跟他走', '转身就跑'], '可点的那些原样交给小跟班去分');
    assert.match((await send(`${base}/status`, { headers })).text, /有一戳在等：出选项了.*屏幕上有 2 条选项在等她/, '出了选项照样戳他');

    assert.equal((await pick('重新开始')).text, '（点的不是选项）', '点的是界面按钮，不记');
    assert.equal((await pick(' 转身就跑 ')).text, '她选了：转身就跑', '她点的链接上写着什么，直接跟等着的选项对上');
    assert.equal(door.ledger.all().at(-1), '她选了：转身就跑');
    assert.equal((await pick('跟他走')).text, '（没有选项在等）', '这一屏选过了，再点别的不重复记');

    await read({ text: '你刚迈出一步，身后的门自己关上了。\n继续', links: ['重新开始', '存档', '继续'] });
    assert.equal(door.ledger.all().at(-1), '你刚迈出一步，身后的门自己关上了。', '只有一条“继续”的不算选项，按钮上的字也不记');

    await read({ text: '走廊尽头只有一扇门。\n推开那扇门', links: ['重新开始', '存档', '推开那扇门'] });
    assert.equal(door.ledger.all().at(-1), '走廊尽头只有一扇门。', '小跟班只挑出一条来，那是唯一的一条路，不记成选项');
    assert.doesNotMatch((await send(`${base}/status`, { headers })).text, /条选项在等她/, '也不算有选项在等她');
    assert.equal(logs.filter(line => /戳他：出选项了/.test(line)).length, 1, '不为唯一的一条路叫他');

    const third = await read({ text: '（完）', links: ['重新开始'] });
    assert.equal(third.status, 200, '小跟班问不成，字照样记');
    assert.equal(door.ledger.all().at(-1), '（完）');
    assert.equal((await read({ text: '   ', links: [] })).status, 400, '没有字不收');
  } finally {
    await close();
  }
}

// 住进网页的那份脚本是从别的网站上来敲门的：浏览器会先问一声“让不让进”，门还得能把脚本本身交出去。
async function fromAPage() {
  const { door, base, close } = await open({ everyPages: 99, extract: scripted([]) });
  try {
    const asked = await fetch(`${base}/snap`, { method: 'OPTIONS', headers: { origin: 'https://game.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-door-key,content-type' } });
    assert.equal(asked.status, 204, '浏览器先来问一声，门答应');
    assert.equal(asked.headers.get('access-control-allow-origin'), '*');
    assert.match(asked.headers.get('access-control-allow-headers'), /x-door-key/, '带钥匙的那个头许它带');
    const hello = await fetch(`${base}/health`, { headers: { origin: 'https://game.example' } });
    assert.equal(hello.headers.get('access-control-allow-origin'), '*', '每个回话都带着“谁来都接”的头');
    assert.equal((await send(`${base}/status`, { headers: { origin: 'https://game.example' } })).status, 401, '认的还是钥匙，不是从哪个网站来');

    assert.equal((await send(`${base}/coplay.user.js`)).status, 401, '脚本里写着钥匙，没钥匙不给');
    const script = await fetch(`${base}/coplay.user.js?k=${door.key}`);
    assert.match(script.headers.get('content-type'), /javascript/);
    const text = await script.text();
    assert.match(text, /^\/\/ ==UserScript==/);
    assert.ok(text.includes(`"door":"${base}"`) && text.includes(`"key":"${door.key}"`), '脚本里写好了这扇门的地址和钥匙');
    assert.equal((await send(`${base}/install/${door.key}/coplay.user.js`)).status, 200, '钥匙写在路径里的装法也认');
    assert.equal((await send(`${base}/install/wrong/coplay.user.js`)).status, 401);
    const guide = await send(`${base}/install/${door.key}/`);
    assert.equal(guide.status, 200, '安装页：钥匙写在路径里，点开一条链接就到');
    assert.match(guide.text, /装到这台设备上[\s\S]*coplay\.user\.js[\s\S]*__coplayInstalled/, '安装页上有装脚本的按钮，也会认脚本留的记号');
    assert.equal((await send(`${base}/install/wrong/`)).status, 401, '安装页也要钥匙');
    const bare = await fetch(`${base}/install/${door.key}`, { redirect: 'manual' });
    assert.equal(bare.status, 302, '地址末尾少一道斜杠就补上');
    assert.equal(bare.headers.get('location'), `/install/${door.key}/`);
    const viaPath = (await send(`${base}/install/${door.key}/coplay.user.js`)).text;
    assert.match(viaPath, new RegExp(`@include\\s+${base.replace(/[.]/g, '\\.')}/install/\\*`), '脚本也认小门自己的安装页');
    assert.match(viaPath, /__coplayInstalled/, '在安装页上留记号');
    const now = guide.text.match(/const VERSION = "([^"]+)"/)[1];
    assert.match(installCard(guide.text, { mark: now }), /这台设备上都装好了/, '装着的就是这一版：直接到最后一步');
    assert.match(installCard(guide.text, { mark: '0.0.1', step: 2 }), /装着的是旧的一版（0\.0\.1）[\s\S]*更新脚本/, '装着旧的一版：回到装脚本那一步，请她更新');
    assert.match(installCard(guide.text, { lateMark: '0.0.1', step: 1 }), /装着的是旧的一版（0\.0\.1）[\s\S]*更新脚本/, '记号晚到、又是旧的一版：也停在装脚本那一步');
    assert.match(installCard(guide.text, { lateMark: now, step: 1 }), /这台设备上都装好了/, '记号晚到、是这一版：到最后一步');
    assert.doesNotMatch(installCard(guide.text, { step: 2 }), /都装好了/, '记号没了：不说装好了');
  } finally {
    await close();
  }

  // 挂在别的地址底下（隧道只把 /coplay 这一截分给它）
  const under = await open({ everyPages: 99, extract: scripted([]), prefix: '/coplay', matches: ['*://*.example.com/*'] });
  try {
    assert.equal((await send(`${under.base}/coplay/health`)).text, 'ok', '带着那一截来敲也开');
    assert.equal((await send(`${under.base}/health`)).text, 'ok', '不带也开');
    const text = (await send(`${under.base}/coplay/coplay.user.js?k=${under.door.key}`, { headers: { 'x-forwarded-proto': 'https' } })).text;
    assert.ok(text.includes(`"door":"https://127.0.0.1:${under.door.server.address().port}/coplay"`), '从隧道进来的，脚本里的地址也跟着是隧道那一头的');
    assert.match(text, /\/\/ @match +\*:\/\/\*\.example\.com\/\*\n/, '在哪些网站上干活，照门上配的写');
  } finally {
    await under.close();
  }
}

async function real(images) {
  const { door, base, close } = await open({ eyes: { backend: process.env.DOOR_EYES || 'claude' }, log: text => console.log(`   · ${text}`) });
  const headers = { 'x-door-key': door.key, 'content-type': 'image/png' };
  try {
    for (const image of images) {
      const started = Date.now();
      const result = await send(`${base}/snap`, { method: 'POST', headers, body: await readFile(image) });
      console.log(`\n=== ${path.basename(image)}（${((Date.now() - started) / 1000).toFixed(1)} 秒，${result.status}）\n${result.text}`);
      console.log(`   ${(await send(`${base}/status`, { headers })).text}`);
    }
  } finally {
    await close();
  }
}

const realAt = process.argv.indexOf('--real');
if (realAt >= 0) {
  await real(process.argv.slice(realAt + 1));
} else {
  await basics();
  console.log('门的规矩：过');
  await pokes();
  console.log('三种叫法和等戳：过');
  await counters();
  console.log('只是数字在跳的提示：照样记、不另叫、交出去只留最新的：过');
  await calm();
  console.log('不连着戳：他拿着上一戳时不叫、他说完话重新数屏：过');
  await staleTitle();
  console.log('打出结局必叫，隔了很久才见的标题画面不算：过');
  await order();
  console.log('记账的先后：过');
  await picks();
  console.log('她选了哪条、选项整屏算：过');
  await strip();
  console.log('那一条上的话、她亲口戳他：过');
  await elsewhere();
  console.log('他住在别处时小门自己去叫、回话落条：过');
  await local();
  console.log('他住在本机 claude 命令后面时到他的文件夹里喊、带会话号接前文：过');
  await command();
  console.log('他住在一条命令后面时把话喂进去、它说的话落条：过');
  await readsText();
  console.log('网页排版的游戏递来的是字：照原样记、分出选项、她点的链接直接对：过');
  await fromAPage();
  console.log('从网页里来敲门、把脚本交出去、挂在别的地址底下：过');
}
