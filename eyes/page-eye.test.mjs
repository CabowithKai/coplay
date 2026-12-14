// 住进网页的那只眼睛的验收：不带窗口的浏览器开本地的假游戏，脚本照“装在脚本扩展里”的样子塞进页面。
// 第一场：游戏直接画在页面上——她点一下才看一眼、字蹦完才递、连点只递一张、只抠游戏的画布；那一条种得上、她在条上打字就是亲手戳他。
// 第二场：游戏用显卡画、画完就擦——赶在它前面进门就抠得到；进门晚了，靠录画布也看得见。
// 第三场：游戏装在内嵌框里——脚本在里外两层各跑一份，里面那层看、外面那层管那一条；她点在哪儿圈就画在哪儿。
// 第四场：游戏没有画布，字写在网页里（整段换的、往下接着写的各一回）——不抠图，直接读字；她点的链接上的字直接递给小门。
// 用法：node eyes/page-eye.test.mjs   （要有 playwright，可用 COPLAY_PLAYWRIGHT 借）
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDoor } from '../door/server.mjs';
import { buildUserscript, pageScript } from './page-eye.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = name => pathToFileURL(path.join(HERE, '..', 'lab', 'fixtures', name)).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, what, ms = 10000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(50);
  }
  throw new Error(`等不到：${what}`);
}

const borrowed = process.env.COPLAY_PLAYWRIGHT;
const { chromium } = await import(borrowed ? pathToFileURL(borrowed).href : 'playwright');

// 一扇假眼睛的小门，加一个浏览器。extract 收到图就留下来，照 script 念字幕；ask 收到画了圈的图也留下来；
// sort 收到读来的字也留下来，装作小跟班：按钮和单独一条“继续”不算，剩下两条以上的才是选项。
async function stage(script, { slow = 0, patience } = {}) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'coplay-page-'));
  const shots = [];
  const marked = [];
  const reads = [];
  const door = await createDoor({
    stateDir: path.join(scratch, 'door'),
    everyPages: 99,
    extract: async file => {
      shots.push(await readFile(file));
      const count = shots.length;
      if (slow) await sleep(slow);
      return { lines: script(count), call: false, why: '', ms: 1 };
    },
    ask: async file => { marked.push(await readFile(file)); return '乙'; },
    sort: async page => {
      reads.push(page);
      const story = page.links.filter(link => !['重新开始', '存档', '继续', '跳过开场'].includes(link));
      return { choices: story.length >= 2 ? story : [], call: false, why: '' };
    },
  });
  await new Promise(resolve => door.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${door.server.address().port}`;
  const context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
    headless: true,
    viewport: { width: 800, height: 900 },
    hasTouch: true,
    args: ['--disable-gpu', '--enable-unsafe-swiftshader'],
  });
  const lens = context.pages()[0] || await context.newPage(); // 一张空白页，专门用来把收到的图解开看
  const script0 = pageScript({ door: base, key: door.key, patience });
  // late：等页面自己加载完了才把脚本塞进去（像从书签、分享菜单里点一下那样，进门晚了）
  const open = async (url, { late = false } = {}) => {
    const page = await context.newPage();
    if (!late) await page.addInitScript(script0);
    await page.goto(url);
    if (late) await page.evaluate(script0);
    return page;
  };
  // 把一张图解开，数一数亮的点、深的点、洋红的点（圈）和圈心。
  const inspect = image => lens.evaluate(async base64 => {
    const blob = await (await fetch(`data:image/jpeg;base64,${base64}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const pen = canvas.getContext('2d');
    pen.drawImage(bitmap, 0, 0);
    const data = pen.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const seen = { width: bitmap.width, height: bitmap.height, total: data.length / 4, bright: 0, dark: 0, magenta: 0, cx: 0, cy: 0 };
    for (let index = 0; index < data.length; index += 4) {
      const [r, g, b] = [data[index], data[index + 1], data[index + 2]];
      if (r > 200 && g > 200 && b > 200) seen.bright += 1;
      else if (r < 70 && g < 70 && b < 70) seen.dark += 1;
      if (r > 190 && g < 100 && b > 190) {
        seen.magenta += 1;
        seen.cx += (index / 4) % bitmap.width;
        seen.cy += Math.floor(index / 4 / bitmap.width);
      }
    }
    if (seen.magenta) { seen.cx /= seen.magenta; seen.cy /= seen.magenta; }
    return seen;
  }, image.toString('base64'));
  const close = async () => {
    await context.close().catch(() => {});
    await new Promise(resolve => { door.server.closeAllConnections(); door.server.close(resolve); });
    await rm(scratch, { recursive: true, force: true });
  };
  return { door, base, headers: { 'x-door-key': door.key }, shots, marked, reads, open, inspect, close, context };
}

// 取话的那一趟悄悄断了（手机锁了屏、浏览器切到后台以后常这样，浏览器还不报错）：到点自己掐掉重取，他的话照样落到条上。
async function stuckWords() {
  const { base, headers, open, close, context } = await stage(() => ['旁白：第 1 张。'], { patience: 1200 });
  try {
    let hung = 0;
    // 头一趟憋着等新话的请求，永远不给回信，装作这一趟断了。
    await context.route('**/words?*', route => {
      if (route.request().url().includes('wait=1') && hung === 0) { hung += 1; return undefined; }
      return route.continue();
    });
    const page = await open(fixture('vn.html'));
    await until(() => hung === 1, '憋着等新话的那一趟发出去了');
    await fetch(`${base}/say`, { method: 'POST', headers, body: '我还在。' });
    let shown = '';
    await until(() => { stripText(page).then(text => { shown = text; }).catch(() => {}); return shown.includes('我还在。'); }, '那一趟断了以后，到点重取，他的话还是落到了条上');
  } finally {
    await close();
  }
}

const stripText = page => page.evaluate(() => (window.__coplayStrip ? window.__coplayStrip.text() : ''));
const stripStatus = page => page.evaluate(() => {
  const status = document.getElementById('coplay-strip')?.shadowRoot.querySelector('.status');
  return status && status.classList.contains('on') ? status.textContent : '';
});

async function onThePage() {
  const { door, base, headers, shots, marked, open, inspect, close } = await stage(count => [`旁白：第 ${count} 张。`]);
  try {
    const page = await open(fixture('vn.html'));
    await until(() => shots.length === 1, '进门先看的那一眼');
    const first = await inspect(shots[0]);
    assert.deepEqual([first.width, first.height], [640, 360], '只抠游戏的画布，框外的评论区不在图里');
    assert.ok(first.dark > first.total * 0.6 && first.bright > 20, `抠到的是游戏此刻的画面：深色的底上有字（深 ${first.dark}，亮 ${first.bright}，共 ${first.total}）`);

    await sleep(1200);
    assert.equal(shots.length, 1, '她没动，画面也没变，就不再递');

    const game = await page.locator('#stage').boundingBox();
    await page.touchscreen.tap(game.x + 320, game.y + 120); // 手指点一下画面：下一句开始一个字一个字往外蹦
    await until(() => shots.length === 2, '她点了一下之后的那一眼');
    await sleep(1500);
    assert.equal(shots.length, 2, '一句话只递一次：等字蹦完才递，没把半句也递进去');

    await page.touchscreen.tap(game.x + 320, game.y + 120);
    await sleep(120);
    await page.touchscreen.tap(game.x + 320, game.y + 120); // 连点两下：只该看最后停下来的那一屏
    await until(() => shots.length === 3, '连点两下之后的那一眼');
    await sleep(1500);
    assert.equal(shots.length, 3, '连点两下只递一张');
    assert.equal(marked.length, 0, '屏幕上没有选项，她怎么点都不去问');

    await fetch(`${base}/say`, { method: 'POST', headers, body: '别开门。' });
    await until(async () => (await stripText(page)).includes('别开门。'), '他的话落到那一条上');
    const where = await page.evaluate(() => ({ strip: window.__coplayStrip.rect(), game: document.getElementById('stage').getBoundingClientRect().toJSON() }));
    assert.ok(where.strip.y >= where.game.bottom, '那一条在游戏框正下方，不压画面');
    assert.equal(Math.round(where.strip.width), 640, '跟游戏框一样宽');

    const waiting = fetch(`${base}/wait`, { headers }).then(response => response.text()); // 他蹲在口子上
    const box = page.locator('#coplay-strip input');
    await box.fill('我押不开');
    await box.press('Enter');
    const handed = await waiting;
    assert.match(handed, /旁白：第 1 张。/, '她一说话，没讲过的字幕一起到他手里');
    assert.match(handed, /【她说】我押不开/, '她在那一条上打的话，就是亲手戳他');
    await until(async () => (await stripStatus(page)).includes('他在想'), '话交到他手里以后，条上亮起“他在想”');
    await fetch(`${base}/say`, { method: 'POST', headers, body: '开就开，我陪你。' });
    await until(async () => (await stripText(page)).includes('开就开，我陪你。') && (await stripStatus(page)) === '', '他一开口，话落下来，“他在想”灭掉');
    await sleep(1500);
    assert.equal(shots.length, 3, '在那一条上点、打字不算玩游戏，不多递图');
    assert.equal(door.ledger.all().length, 3);

    // 手机上用手指点那一栏（屏幕键盘会弹出来的那种点法）。苹果手机上浏览器自己对焦会把页面放大、滚走，游戏框常被滚出窗口。
    // 所以：那一条得赶在对焦之前先钉到窗口上半截；打字的时候不跟着游戏框走，游戏框出了窗口也不收；刚对焦时页面被滚走了，要滚回来。
    const field = () => page.evaluate(() => {
      const root = document.getElementById('coplay-strip').shadowRoot;
      const input = root.querySelector('input');
      const box = input.getBoundingClientRect();
      return { focused: root.activeElement === input, strip: window.__coplayStrip.rect(), x: box.left + box.width / 2, middle: box.top + box.height / 2, tall: window.visualViewport.height, scrolled: Math.round(window.scrollY), stage: window.__coplayFindStage() };
    });
    // 先是安卓那样的浏览器（没有苹果那种两指手势事件）：手指点那一栏还是交给浏览器，那一条不挪地方；
    // 只是打字的时候游戏框出了窗口，它也不收。
    await page.evaluate(() => {
      document.body.style.minHeight = '3000px';
      document.getElementById('coplay-strip').shadowRoot.querySelector('input').blur();
    });
    await sleep(500);
    const plain = await field();
    await page.touchscreen.tap(plain.x, plain.middle);
    await sleep(300);
    const own = await field();
    assert.ok(own.focused, '安卓：手指点那一栏，焦点落进去');
    assert.ok(Math.abs(own.strip.y - plain.strip.y) < 1, '安卓：那一条不挪地方，还在游戏框正下方');
    await page.evaluate(() => window.scrollTo(0, 700));
    await sleep(500);
    const kept = await field();
    assert.ok(kept.stage === null && kept.focused && kept.strip, '安卓：打着字的时候游戏框出了窗口，那一条也不收');
    await page.evaluate(() => {
      document.getElementById('coplay-strip').shadowRoot.querySelector('input').blur();
      window.scrollTo(0, 0);
    });
    await sleep(600);

    // 再是苹果手机那样的浏览器。
    await page.evaluate(() => {
      window.ongesturestart = null; // 苹果的浏览器才有这个
      const input = document.getElementById('coplay-strip').shadowRoot.querySelector('input');
      input.blur();
      input.addEventListener('focus', () => { window.__atFocus = window.__coplayStrip.rect().y; }, { once: true });
    });
    await sleep(500);
    const rest = await field();
    assert.ok(!rest.focused && rest.strip.y >= where.game.bottom, '没在打字的时候，它在游戏框正下方');
    await page.touchscreen.tap(rest.x, rest.middle);
    await sleep(200);
    const typing = await field();
    assert.ok(typing.focused, '手指点那一栏，焦点落进去');
    assert.ok(Math.abs(typing.middle - typing.tall * 0.26) < 3, `输入框钉在窗口上半截：它的正中在 ${Math.round(typing.middle)}，窗口高 ${typing.tall}`);
    assert.ok(Math.abs(typing.strip.y - rest.strip.y) > 20, '它从游戏框底下挪开了');
    assert.ok(Math.abs(await page.evaluate(() => window.__atFocus) - typing.strip.y) < 1, '是先挪好、再对焦的');

    await sleep(1300); // 过了刚对焦的那一阵
    await page.evaluate(() => window.scrollTo(0, 700)); // 页面被滚走，游戏框出了窗口
    await sleep(500);
    const away = await field();
    assert.equal(away.stage, null, '游戏框滚出窗口了');
    assert.ok(away.focused && away.strip, '打着字的时候，游戏框出了窗口，那一条也不收，焦点还在');
    assert.ok(Math.abs(away.strip.y - typing.strip.y) < 1, '它钉在窗口上，不跟着游戏框走');
    const told = fetch(`${base}/wait`, { headers }).then(response => response.text());
    await page.keyboard.type('手指点的');
    await page.keyboard.press('Enter');
    assert.match(await told, /【她说】手指点的/, '这时候打的话照样到他手里');

    await page.evaluate(() => document.getElementById('coplay-strip').shadowRoot.querySelector('input').blur());
    await sleep(500);
    assert.equal((await field()).strip, null, '打完了（键盘收了），游戏框不在窗口里，那一条照平常收起来');
    await page.evaluate(() => window.scrollTo(0, 40));
    await sleep(500);
    const back = await field();
    assert.ok(back.strip && back.strip.y >= back.stage.y + back.stage.height, '滚回来，它回到游戏框正下方');

    await page.touchscreen.tap(back.x, back.middle);
    await page.evaluate(() => window.scrollTo(0, 400)); // 学苹果手机刚对焦时自己滚的那一下
    await sleep(1400);
    const settled = await field();
    assert.ok(settled.focused && settled.scrolled === 40, `刚对焦时页面被滚走了，会滚回原来的地方（现在滚到 ${settled.scrolled}）`);

    // 手指按在那一栏上划走（是在滚页面，不是点）：不对焦，不弹键盘。
    await page.evaluate(() => document.getElementById('coplay-strip').shadowRoot.querySelector('input').blur());
    await sleep(500);
    const swipe = await field();
    await page.evaluate(({ x, y }) => {
      const input = document.getElementById('coplay-strip').shadowRoot.querySelector('input');
      const finger = (type, dy) => input.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, changedTouches: [new Touch({ identifier: 7, target: input, clientX: x, clientY: y + dy })] }));
      finger('touchstart', 0);
      finger('touchend', -120);
    }, { x: swipe.x, y: swipe.middle });
    await sleep(300);
    assert.ok(!(await field()).focused, '按在那一栏上划走不算点，不对焦');
  } finally {
    await close();
  }
}

async function wipedCanvas() {
  // 赶在游戏前面进门
  {
    const { shots, open, inspect, close } = await stage(count => [`旁白：第 ${count} 张。`]);
    try {
      const page = await open(fixture('gl.html'));
      assert.equal(await page.evaluate(() => window.__preserved), true, '赶在游戏之前进了门：它的画布画完不擦了');
      await until(() => shots.length === 1, '进门先看的那一眼');
      const first = await inspect(shots[0]);
      assert.deepEqual([first.width, first.height], [640, 360]);
      assert.ok(first.dark > first.total * 0.6 && first.bright > 300, `抠到的不是白纸：深色的底上有一个白方块（深 ${first.dark}，亮 ${first.bright}）`);
      const game = await page.locator('#stage').boundingBox();
      await page.touchscreen.tap(game.x + 320, game.y + 120);
      await until(() => shots.length === 2, '翻页之后的那一眼');
      const second = await inspect(shots[1]);
      assert.ok(second.bright > first.bright * 1.5, `翻了一页，白方块多了一个（${first.bright} → ${second.bright}）`);
    } finally {
      await close();
    }
  }
  // 游戏加载得慢：进门的时候画布还是空的，过一会儿才画第一笔。空画布不算“进门晚了”，画出来以后照样看得见。
  {
    const { shots, open, inspect, close } = await stage(count => [`旁白：第 ${count} 张。`]);
    try {
      const page = await open(`${fixture('gl.html')}?slow=2500`);
      assert.equal(await page.evaluate(() => window.__preserved), true);
      await sleep(2000);
      assert.equal(shots.length, 0, '还没画出东西来，不递白纸');
      await until(() => shots.length === 1, '游戏画出第一笔以后的那一眼');
      const first = await inspect(shots[0]);
      assert.ok(first.dark > first.total * 0.6 && first.bright > 300, `加载完的第一屏抠到了（深 ${first.dark}，亮 ${first.bright}）`);
      const game = await page.locator('#stage').boundingBox();
      await page.touchscreen.tap(game.x + 320, game.y + 120);
      await until(() => shots.length === 2, '翻页之后的那一眼');
      assert.ok((await inspect(shots[1])).bright > first.bright * 1.5, '之后她一点，照样跟得上');
    } finally {
      await close();
    }
  }
  // 横版的画面装在一块竖着的画布里（拿手机竖着玩就是这样）：上下两条纯黑的边不递，那一条贴着真正的画面放。
  {
    const { shots, open, inspect, close } = await stage(count => [`旁白：第 ${count} 张。`]);
    try {
      const page = await open(`${fixture('gl.html')}?tall=1`);
      await until(() => shots.length === 1, '进门先看的那一眼');
      const first = await inspect(shots[0]);
      assert.equal(first.width, 640);
      assert.ok(first.height >= 360 && first.height <= 380, `只递有画面的那一条，黑边裁掉了（图高 ${first.height}，画面高 360，整块画布高 720）`);
      assert.ok(first.dark > first.total * 0.6 && first.bright > 300, '裁下来的是画面');
      const game = await page.locator('#stage').boundingBox();
      await until(() => page.evaluate(() => Boolean(window.__coplayStrip.rect())), '那一条出来');
      const strip = await page.evaluate(() => window.__coplayStrip.rect());
      const edge = game.y + 540; // 画面的下沿（画布本身还要再往下 180 像素才到底）
      assert.ok(strip.y >= edge && strip.y <= edge + 20, `那一条贴着画面的下沿，不是贴着画布的底（条在 ${Math.round(strip.y)}，画面下沿 ${edge}，画布底 ${game.y + 720}）`);
      await page.touchscreen.tap(game.x + 320, game.y + 180 + 120);
      await until(() => shots.length === 2, '翻页之后的那一眼');
      const second = await inspect(shots[1]);
      assert.ok(second.height <= 380 && second.bright > first.bright * 1.5, '翻了页照样只递画面那一条');
    } finally {
      await close();
    }
  }
  // 进门晚了：画布已经是“画完就擦”的了
  {
    const { shots, open, inspect, close } = await stage(count => [`旁白：第 ${count} 张。`]);
    try {
      const page = await open(fixture('gl.html'), { late: true });
      assert.equal(await page.evaluate(() => window.__preserved), false, '这一回是晚进门：画布画完就擦');
      await sleep(3000); // 让它先撞一回白纸，把退路打开
      assert.equal(shots.length, 0, '白纸不往小门递');
      const game = await page.locator('#stage').boundingBox();
      await page.touchscreen.tap(game.x + 320, game.y + 120);
      await until(() => shots.length >= 1, '晚进门也看得见：靠录画布', 15000);
      const seen = await inspect(shots[shots.length - 1]);
      assert.ok(seen.dark > seen.total * 0.6 && seen.bright > 300, `录下来的是真画面（深 ${seen.dark}，亮 ${seen.bright}）`);
    } finally {
      await close();
    }
  }
}

async function inAFrame() {
  // 进门那一屏就当它是选项屏，后面的都是普通字幕。认字故意慢一点，好看见“小跟班在看”。
  const { door, shots, marked, open, inspect, close } = await stage(count => (count === 1 ? ['？？？：猜猜看。', '选项：甲', '选项：乙'] : [`旁白：第 ${count} 张。`]), { slow: 400 });
  try {
    const page = await open(fixture('shell.html'));
    await until(() => shots.length === 1, '进门先看的那一眼');
    const first = await inspect(shots[0]);
    assert.deepEqual([first.width, first.height], [640, 360], '抠的是内嵌框里那块画布');
    assert.ok(first.dark > first.total * 0.6 && first.bright > 20, '内嵌框里的画面抠得到');

    // 里面那层会把画布在内嵌框里的位置报给外面，那一条照着画面摆（不是照着整个内嵌框）。
    await until(() => page.evaluate(() => Boolean(window.__coplayStrip.rect())), '里面那层报了到，那一条才出来');
    const where = await page.evaluate(() => ({ strip: window.__coplayStrip.rect(), frame: document.getElementById('game_drop').getBoundingClientRect().toJSON() }));
    const drawn = await page.frames()[1].evaluate(() => document.getElementById('stage').getBoundingClientRect().toJSON());
    assert.ok(where.strip.y >= where.frame.top + drawn.bottom && where.strip.y < where.frame.bottom, '那一条种在最外面那一层，贴着游戏画面正下方');
    assert.equal(Math.round(where.strip.width), 640, '跟游戏画面一样宽');
    assert.equal(Math.round(where.strip.x), Math.round(where.frame.left + drawn.left), '跟游戏画面左边对齐');
    assert.equal(await page.frames()[1].evaluate(() => Boolean(document.getElementById('coplay-strip'))), false, '内嵌框里面不种条');

    await sleep(1200); // 让这一屏停稳、认完，它才算“她刚看完的那一页”
    const frame = await page.locator('#game_drop').boundingBox();
    const inside = { x: 344, y: 200 }; // 点在内嵌框里的这个位置
    await page.touchscreen.tap(frame.x + inside.x, frame.y + inside.y);
    await until(() => marked.length === 1, '画了圈的那一页递到小门');
    const ring = await inspect(marked[0]);
    const canvas = await page.frames()[1].evaluate(() => document.getElementById('stage').getBoundingClientRect().toJSON());
    const expected = { x: inside.x - canvas.left, y: inside.y - canvas.top };
    assert.ok(ring.magenta > 50, '图上有那个洋红的圈');
    assert.ok(Math.abs(ring.cx - expected.x) < 8 && Math.abs(ring.cy - expected.y) < 8, `圈画在她点的地方（圈心 ${Math.round(ring.cx)},${Math.round(ring.cy)}，她点的是 ${expected.x},${expected.y}）`);
    await until(() => door.ledger.all().includes('她选了：乙'), '账上记下她选了哪条');

    await until(async () => (await stripStatus(page)).includes('小跟班在看'), '里面那层在递图的时候，外面那一条上亮起“小跟班在看”');
    await until(async () => (await stripStatus(page)) === '', '认完了，标记灭掉');
  } finally {
    await close();
  }
}

async function written() {
  for (const variant of ['', '?append=1']) {
    const { door, base, headers, shots, reads, open, close } = await stage(() => []);
    try {
      const page = await open(`${fixture('text.html')}${variant}`);
      await until(() => reads.length === 1, '进门读的那一段');
      assert.deepEqual(reads[0].links, ['重新开始', '存档', '跟他走', '转身就跑'], '页面上可点的那些一起递了');
      assert.deepEqual(door.ledger.all(), ['雨下了一整夜。', '管家站在楼梯口，没有让开的意思。', '选项：跟他走', '选项：转身就跑'], '两句话和选项在同一段里读到了，按钮上的字没进账');
      assert.equal(shots.length, 0, '没有画布，不抠图');
      await sleep(2500);
      assert.equal(reads.length, 1, '没有新字就不再递');

      await until(() => page.evaluate(() => Boolean(window.__coplayStrip && window.__coplayStrip.rect())), '那一条出来');
      const where = await page.evaluate(() => ({ strip: window.__coplayStrip.rect(), view: window.innerHeight, column: document.getElementById('story').getBoundingClientRect().toJSON() }));
      const foot = where.strip.y + where.strip.height;
      assert.ok(foot <= where.view && foot >= where.view - 12, `没有画面可贴，那一条压在窗口底边上（条底 ${Math.round(foot)}，窗口高 ${where.view}）`);
      assert.equal(Math.round(where.strip.width), Math.round(where.column.width), '跟正文那一栏一样宽');
      await until(() => page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom) >= window.__coplayStrip.rect().height), '页面底下垫出了那一条的高度，最后几行不会被挡住');

      await page.getByText('转身就跑').tap();
      await until(() => door.ledger.all().includes('你刚迈出一步，身后的门自己关上了。'), '她点了以后新冒出来的字');
      const all = door.ledger.all();
      assert.equal(all.indexOf('她选了：转身就跑'), 4, `她点的那个链接上的字直接递给了小门，记在新字的前头（账：${all.join(' / ')}）`);
      assert.equal(all.at(-1), '你刚迈出一步，身后的门自己关上了。', '单独一条“继续”不算选项，也不进账');
      assert.equal(reads.length, 2);
      assert.deepEqual(reads[1].text.split('\n'), ['你刚迈出一步，身后的门自己关上了。', '继续'], '只递新冒出来的那几行，读过的不重递');

      await fetch(`${base}/say`, { method: 'POST', headers, body: '别回头。' });
      await until(async () => (await stripText(page)).includes('别回头。'), '他的话落到那一条上');
      const box = page.locator('#coplay-strip input');
      await box.fill('我偏要回头');
      await box.press('Enter');
      await sleep(400);
      const handed = await (await fetch(`${base}/wait`, { headers })).text();
      assert.match(handed, /【她说】我偏要回头/, '她在那一条上打的话照样到他手里');
      await sleep(2500);
      assert.equal(reads.length, 2, '他的话、她在条上打的字，都不会被当成游戏的字读进去');
    } finally {
      await close();
    }
  }
}

// 字排在窗口下半截、顶上空着的页面：那一条压在底边会挡住选项，它得自己挪到顶上去。
async function writtenLow() {
  const { door, reads, open, close } = await stage(() => []);
  try {
    const page = await open(`${fixture('text.html')}?low=1`);
    await until(() => reads.length === 1, '进门读的那一段');
    await until(() => page.evaluate(() => { const bar = window.__coplayStrip && window.__coplayStrip.rect(); return Boolean(bar && bar.y < 60); }), '那一条挪到了窗口顶上');
    const where = await page.evaluate(() => ({
      strip: window.__coplayStrip.rect(),
      links: [...document.querySelectorAll('#story a.choice')].map(link => link.getBoundingClientRect().toJSON()),
      padding: parseFloat(getComputedStyle(document.body).paddingBottom) || 0,
    }));
    assert.equal(where.links.length, 2);
    for (const link of where.links) assert.ok(link.top >= where.strip.y + where.strip.height || link.bottom <= where.strip.y, `选项没有被那一条挡住（选项在 ${Math.round(link.top)}，条从 ${Math.round(where.strip.y)} 到 ${Math.round(where.strip.y + where.strip.height)}）`);
    assert.equal(where.padding, 0, '挪到顶上以后，页面底下不用再垫');
    await page.getByText('跟他走').tap();
    await until(() => door.ledger.all().includes('他带你穿过长廊，墙上的画像一张比一张旧。'), '她点得着选项，新字照样读进来');
    assert.ok(door.ledger.all().includes('她选了：跟他走'));
  } finally {
    await close();
  }
}

// 整页不滚、正文装在一个自己会滚的框里，开头一段长得把选项挤到了窗口底下：垫底要垫在那个框上，还要替她把选项送到那一条上面。
async function writtenBox() {
  const { door, reads, open, close } = await stage(() => []);
  try {
    const page = await open(`${fixture('text.html')}?box=1`);
    await until(() => reads.length >= 1 && door.ledger.all().includes('选项：转身就跑'), '进门读的那一段');
    await until(() => page.evaluate(() => Boolean(window.__coplayStrip && window.__coplayStrip.rect())), '那一条出来');
    await until(() => page.evaluate(() => {
      const bar = window.__coplayStrip.rect();
      const links = [...document.querySelectorAll('#story a.choice')];
      return links.length === 2 && links.every(link => link.getBoundingClientRect().bottom <= bar.y && link.getBoundingClientRect().top >= 0);
    }), '选项被送到了那一条的上面，没被盖住', 15000);
    const padding = await page.evaluate(() => ({
      box: parseFloat(getComputedStyle(document.getElementById('story')).paddingBottom) || 0,
      body: parseFloat(getComputedStyle(document.body).paddingBottom) || 0,
      strip: window.__coplayStrip.rect().height,
    }));
    assert.ok(padding.box >= padding.strip, `垫底垫在正文滚动的那个框上（垫了 ${padding.box}，条高 ${Math.round(padding.strip)}）`);
    assert.equal(padding.body, 0, '整页不滚，就不垫整页');
    await sleep(4000); // 右下角钉着一个不跟着正文滚的“跳过开场”：不能追着它一直送，把正文送出窗口
    const after = await page.evaluate(() => ({
      first: document.querySelector('#story p').getBoundingClientRect().bottom,
      link: document.querySelector('#story a.choice').getBoundingClientRect().top,
      strip: window.__coplayStrip.rect().y,
    }));
    assert.ok(after.link > 0 && after.link < after.strip, `送到选项露出来就停了，没有越送越远（选项在 ${Math.round(after.link)}，条顶 ${Math.round(after.strip)}）`);
    await page.getByText('跟他走').tap();
    await until(() => door.ledger.all().includes('她选了：跟他走'), '她点得着选项');
  } finally {
    await close();
  }
}

// 第五场：网页给自己立了规矩，页面里的脚本不许往别的地址发东西——眼睛借小门自己的小框转手，字照样递得出、他的话照样取得回。
async function walled() {
  const { door, base, headers, reads, open, close } = await stage(() => []);
  try {
    const page = await open(`${fixture('text.html')}?wall=1`);
    await until(() => reads.length === 1, '隔着网页的规矩，进门读的那一段也递到了', 20000);
    assert.ok(await page.evaluate(() => Boolean(document.querySelector('iframe[src$="/relay"]'))), '直接发不出去，开了小门的转手框');
    assert.deepEqual(door.ledger.all(), ['雨下了一整夜。', '管家站在楼梯口，没有让开的意思。', '选项：跟他走', '选项：转身就跑'], '转了一道手，字一个没少');
    await fetch(`${base}/say`, { method: 'POST', headers, body: '墙挡不住我。' });
    await until(async () => (await stripText(page)).includes('墙挡不住我。'), '他的话也隔着墙取回来了', 20000);
    await page.getByText('转身就跑').tap();
    await until(() => door.ledger.all().includes('她选了：转身就跑'), '她点的那一下也递到了');
    const box = page.locator('#coplay-strip input');
    await box.fill('我在墙这边');
    await box.press('Enter');
    await sleep(600);
    assert.match(await (await fetch(`${base}/wait`, { headers })).text(), /【她说】我在墙这边/, '她在条上打的话也转得出去');
  } finally {
    await close();
  }
}

// 易次元：电脑站见到触摸屏就不给开，脚本抢在它前头把触摸屏藏起来；手机站不动；它的页面不当成字的游戏去读。网站是假的，只借它的网址。
async function disguised() {
  const { reads, open, close } = await stage(() => []);
  try {
    const page = await open('about:blank');
    const body = `<!doctype html><meta charset="utf-8"><body><script>document.body.dataset.touch = String(matchMedia('(pointer: coarse)').matches) + '/' + String(matchMedia('(hover: none)').matches) + '/' + String(matchMedia('(min-width: 1px)').matches);</script><p>简介和评论，很多很多字，足够二十个字以上了，这些都不是游戏里的话。</p></body>`;
    // 让这个浏览器照触摸屏的样子答：指针是粗的、不能悬停
    const wire = await page.context().newCDPSession(page);
    await wire.send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] });
    await page.context().route('https://avg.163.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
    await page.goto('https://avg.163.com/game/detail/1');
    assert.equal(await page.evaluate(() => document.body.dataset.touch), 'false/false/true', '易次元的电脑站上，它问“是不是触摸屏”都答不是，别的问法照实答');
    await page.goto('https://avg.163.com/m/home');
    assert.equal(await page.evaluate(() => document.body.dataset.touch), 'true/true/true', '手机站不动');
    await sleep(3000);
    assert.equal(reads.length, 0, '易次元的页面不当成字的游戏去读');
  } finally {
    await close();
  }
}

function theScript() {
  const text = buildUserscript({ door: 'https://door.example/coplay', key: 'KEY123', matches: ['*://*.example.com/*'] });
  assert.match(text, /^\/\/ ==UserScript==\n/, '是一份脚本扩展认得的脚本');
  assert.match(text, /\/\/ @run-at +document-start\n/, '要赶在游戏之前进门');
  assert.match(text, /\/\/ @inject-into +page\n/, '要住进页面自己的那个世界，才改得了它的画布');
  assert.match(text, /\/\/ @match +\*:\/\/\*\.example\.com\/\*\n/);
  assert.ok(text.includes('"door":"https://door.example/coplay"') && text.includes('"key":"KEY123"'), '门的地址和钥匙写在里面');
  assert.doesNotThrow(() => new Function(text), '整份脚本是一段能跑的代码');
}

theScript();
console.log('脚本本身：过（脚本扩展认得、赶在游戏之前、门和钥匙写在里面）');
await onThePage();
console.log('第一场：过（进门看一眼、她点了才看、字蹦完才递、连点只递一张、只抠画布；条种得上、她在条上打字就是亲手戳他）');
await wipedCanvas();
console.log('第二场：过（显卡画的、画完就擦的游戏：赶在前面进门抠得到，进门晚了靠录画布也看得见）');
await inAFrame();
console.log('第三场：过（游戏在内嵌框里：里面那层看、外面那层管条，圈画在她点的地方，账上记下她选了哪条）');
await written();
await writtenLow();
await writtenBox();
console.log('第四场：过（字写在网页里的游戏：不抠图直接读字，只递新冒出来的，她点的链接直接记；那一条压在窗口底边，底下有东西要点时自己挪到顶上，挪不了就替她把正文往上送）');
await walled();
await disguised();
await stuckWords();
console.log('第五场：过（网页不许脚本往外发东西时，借小门的转手框照样递得出、取得回；取话的那一趟断了，到点自己重来；易次元的电脑站上把触摸屏藏起来，它的页面不当成字的游戏读）');
