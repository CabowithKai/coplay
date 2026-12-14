// 网页眼睛的验收：开一个不带窗口的浏览器玩本地的假游戏。
// 第一场：游戏直接画在页面上——验“她点一下才看一眼、字蹦完才递、只截游戏那一块”。
// 第二场：游戏装在内嵌框里（游戏站都这样）——验“她点在哪儿，圈就画在哪儿，小门认得出她选了哪条”。
// 用法：node eyes/web-watch.test.mjs   （要有 playwright，可用 COPLAY_PLAYWRIGHT 借）
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDoor } from '../door/server.mjs';
import { decodePng } from './png.mjs';
import { watchWeb } from './web-watch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = name => pathToFileURL(path.join(HERE, '..', 'lab', 'fixtures', name)).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, what, ms = 8000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(50);
  }
  throw new Error(`等不到：${what}`);
}

// 开一扇假眼睛的小门：extract 收到图就记下它多大，照 script 念字幕；ask 收到画了圈的图就存下来。
async function stage(script) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'coplay-web-'));
  const seen = [];
  const marked = [];
  const door = await createDoor({
    stateDir: path.join(scratch, 'door'),
    everyPages: 99,
    extract: async file => {
      const { width, height, channels, pixels } = decodePng(await readFile(file));
      let bright = 0; // 接近白的点（字）
      let dark = 0; // 接近黑的点（游戏的底色）
      for (let index = 0; index < pixels.length; index += channels * 3) {
        if (pixels[index] > 200 && pixels[index + 1] > 200 && pixels[index + 2] > 200) bright += 1;
        else if (pixels[index] < 70 && pixels[index + 1] < 70 && pixels[index + 2] < 70) dark += 1;
      }
      seen.push({ width, height, bright, dark, sampled: Math.ceil(pixels.length / (channels * 3)) });
      return { lines: script(seen.length), call: false, why: '', ms: 1 };
    },
    ask: async file => { marked.push(await readFile(file)); return '乙'; },
  });
  await new Promise(resolve => door.server.listen(0, '127.0.0.1', resolve));
  const open = url => watchWeb({ url, door: `http://127.0.0.1:${door.server.address().port}`, key: door.key, headless: true, profile: path.join(scratch, 'profile'), settleMs: 300 });
  const close = async watching => {
    await watching.close();
    await new Promise(resolve => { door.server.closeAllConnections(); door.server.close(resolve); });
    await rm(scratch, { recursive: true, force: true });
  };
  return { door, seen, marked, open, close };
}

async function onThePage() {
  const { door, seen, marked, open, close } = await stage(count => [`旁白：第 ${count} 张。`]);
  const watching = await open(fixture('vn.html'));
  try {
    await until(() => seen.length === 1, '进门先看的那一眼');
    assert.deepEqual([seen[0].width, seen[0].height], [640, 360], '只截游戏那一块，框外的评论区不在图里');
    assert.ok(seen[0].dark > seen[0].sampled * 0.6 && seen[0].bright > 20, `截到的是游戏此刻的画面：深色的底上有字（深 ${seen[0].dark}，亮 ${seen[0].bright}，共 ${seen[0].sampled}）`);

    await sleep(1200);
    assert.equal(seen.length, 1, '她没动，画面也没变，就不再递');

    await watching.page.mouse.click(24 + 320, 120); // 点一下画面：下一句开始一个字一个字往外蹦
    await until(() => seen.length === 2, '她点了一下之后的那一眼');
    await sleep(1500);
    assert.equal(seen.length, 2, '一句话只递一次：等字蹦完才递，没把半句也递进去');

    await watching.page.mouse.click(24 + 320, 120);
    await sleep(120);
    await watching.page.mouse.click(24 + 320, 120); // 连点两下：只该看最后停下来的那一屏
    await until(() => seen.length === 3, '连点两下之后的那一眼');
    await sleep(1500);
    assert.equal(seen.length, 3, '连点两下只递一张');

    assert.equal(door.ledger.all().length, 3);
    assert.equal(marked.length, 0, '屏幕上没有选项，她怎么点都不去问');
  } finally {
    await close(watching);
  }
}

async function inAFrame() {
  // 进门那一屏就当它是选项屏，后面的都是普通字幕。
  const { door, seen, marked, open, close } = await stage(count => (count === 1 ? ['？？？：猜猜看。', '选项：甲', '选项：乙'] : [`旁白：第 ${count} 张。`]));
  const watching = await open(fixture('shell.html'));
  try {
    await until(() => seen.length === 1, '进门先看的那一眼');
    assert.deepEqual([seen[0].width, seen[0].height], [700, 460], '截的是内嵌框那一块');
    await sleep(700); // 让这一屏停稳，它才算“她刚看完的那一页”

    const box = await watching.page.locator('#game_drop').boundingBox();
    const inside = { x: 344, y: 200 }; // 点在内嵌框里的这个位置
    await watching.page.mouse.click(box.x + inside.x, box.y + inside.y);
    await until(() => marked.length === 1, '画了圈的那一页递到小门');

    const image = decodePng(marked[0]);
    assert.deepEqual([image.width, image.height], [700, 460]);
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const index = (y * image.width + x) * image.channels;
        if (image.pixels[index] === 255 && image.pixels[index + 1] === 0 && image.pixels[index + 2] === 255) { sumX += x; sumY += y; count += 1; }
      }
    }
    assert.ok(count > 50, '图上有那个洋红的圈');
    assert.ok(Math.abs(sumX / count - inside.x) < 6 && Math.abs(sumY / count - inside.y) < 6, `圈画在她点的地方（圈心 ${Math.round(sumX / count)},${Math.round(sumY / count)}，她点的是 ${inside.x},${inside.y}）`);

    await until(() => door.ledger.all().includes('她选了：乙'), '账上记下她选了哪条');
  } finally {
    await close(watching);
  }
}

async function theStrip() {
  const { door, seen, open, close } = await stage(count => [`旁白：第 ${count} 张。`]);
  const base = `http://127.0.0.1:${door.server.address().port}`;
  const headers = { 'x-door-key': door.key };
  const watching = await open(fixture('vn.html'));
  try {
    await until(() => seen.length === 1, '进门先看的那一眼');
    const page = watching.page;
    const measure = () => page.evaluate(() => ({ strip: window.__coplayStrip.rect(), side: window.__coplayStrip.side, game: document.getElementById('stage').getBoundingClientRect().toJSON() }));
    // 条上还一句话都没有的时候它多高、在哪儿，往后就一直该是这个样子。
    const empty = await measure();
    const unmoved = async what => {
      const now = await measure();
      assert.equal(Math.round(now.strip.height), Math.round(empty.strip.height), `${what}：条不长高也不变矮`);
      assert.equal(Math.round(now.strip.y), Math.round(empty.strip.y), `${what}：条不挪地方`);
    };

    await fetch(`${base}/say`, { method: 'POST', headers, body: '别开门。' });
    let shown = '';
    await until(() => {
      page.evaluate(() => window.__coplayStrip.text()).then(text => { shown = text; }).catch(() => {});
      return shown.includes('别开门。');
    }, '他的话落到那一条上');

    const where = await measure();
    assert.ok(where.strip.y >= where.game.bottom, '那一条在游戏框正下方，不压画面');
    assert.equal(Math.round(where.strip.width), 640, '跟游戏框一样宽');
    assert.equal(Math.round(where.strip.x), Math.round(where.game.left), '跟游戏框左边对齐');
    await unmoved('落了一句话');

    const long = '这一句故意写得很长很长，长到一行绝对放不下，看看它是老老实实换行，还是又拿省略号把后半截吞掉，后半截在这儿。';
    await fetch(`${base}/say`, { method: 'POST', headers, body: long });
    await until(() => {
      page.evaluate(() => window.__coplayStrip.text()).then(text => { shown = text; }).catch(() => {});
      return shown.includes('后半截在这儿。');
    }, '长的一句也落到那一条上');
    const fits = await page.evaluate(() => {
      const root = document.getElementById('coplay-strip').shadowRoot;
      const lines = [...root.querySelectorAll('.line')];
      const last = lines[lines.length - 1];
      const box = root.querySelector('.lines').getBoundingClientRect();
      const mine = last.getBoundingClientRect();
      return { wrapped: mine.height > 30, notCut: last.scrollWidth <= last.clientWidth + 1 && mine.top >= box.top - 1 && mine.bottom <= box.bottom + 1 };
    });
    assert.ok(fits.wrapped && fits.notCut, '话太长就换行，最新的一句完整露出来，不拿省略号裁');
    await unmoved('话换成了两行');

    const waiting = fetch(`${base}/wait`, { headers }).then(response => response.text()); // 他蹲在口子上
    const box = page.locator('#coplay-strip input');
    await box.fill('我押不开');
    await box.press('Enter');
    const handed = await waiting;
    assert.match(handed, /旁白：第 1 张。/, '她一说话，没讲过的字幕一起到他手里');
    assert.match(handed, /【她说】我押不开/, '她在那一条上打的话，就是亲手戳他');
    const statusText = () => page.evaluate(() => {
      const status = document.getElementById('coplay-strip').shadowRoot.querySelector('.status');
      return status.classList.contains('on') ? status.textContent : '';
    });
    let label = '';
    await until(() => { statusText().then(text => { label = text; }).catch(() => {}); return label.includes('他在想'); }, '话交到他手里以后，条上亮起“他在想”');
    await unmoved('“他在想”亮着');
    await fetch(`${base}/say`, { method: 'POST', headers, body: '开就开，我陪你。' });
    await until(() => { statusText().then(text => { label = text; }).catch(() => {}); return label === ''; }, '他一开口，“他在想”就灭掉');
    await unmoved('“他在想”灭了');
    assert.match(await page.evaluate(() => window.__coplayStrip.text()), /后半截在这儿。\n我押不开/, '她的话也留在那一条上');
    assert.equal(await box.inputValue(), '', '发出去以后小框清空');

    await sleep(1500);
    assert.equal(seen.length, 1, '条上的字变来变去不算游戏画面变了，不多递图');

    // 一句话长到四行都放不下：条照样不长高，话在里面滚，先露出这一句的开头。
    const endless = '开头在这儿。' + '这一句长得没完没了，'.repeat(24) + '结尾在这儿。';
    await fetch(`${base}/say`, { method: 'POST', headers, body: endless });
    await until(() => {
      page.evaluate(() => window.__coplayStrip.text()).then(text => { shown = text; }).catch(() => {});
      return shown.includes('结尾在这儿。');
    }, '没完没了的那一句也落到条上');
    const scrolled = await page.evaluate(() => {
      const root = document.getElementById('coplay-strip').shadowRoot;
      const area = root.querySelector('.lines');
      const last = area.lastElementChild;
      return { head: Math.abs(last.getBoundingClientRect().top - area.getBoundingClientRect().top), more: area.scrollHeight - area.clientHeight };
    });
    assert.ok(scrolled.head < 2 && scrolled.more > 20, `太长的一句从头露出来，剩下的在话区里往下滚着看（头离话区顶 ${scrolled.head}，还能滚 ${scrolled.more}）`);
    await unmoved('话长到四行放不下');

    // 那一条还没露过面的时候来了话（页面刚载入、游戏还没开始）：等它露面，最新一句得是完整的，不能被切在底下。
    // 这里把它收起来、把它的宽窄和位置也抹掉，就跟刚种下、一回都还没摆过一样。
    const older = '这是上一句，' + '它说得很长，'.repeat(22) + '到这儿才完。';
    const newest = '这是最新的一句，' + '说得不短，'.repeat(17) + '到这儿才完。';
    const latest = () => page.evaluate(() => {
      const area = document.getElementById('coplay-strip').shadowRoot.querySelector('.lines');
      const box = area.getBoundingClientRect();
      const last = area.lastElementChild.getBoundingClientRect();
      return { above: Math.round(box.top - last.top), below: Math.round(last.bottom - box.bottom), tall: Math.round(last.height), room: Math.round(box.height) };
    });
    const said = line => `这一句高 ${line.tall}，话区高 ${line.room}，上头出去 ${line.above}，底下出去 ${line.below}`;
    await page.evaluate(() => {
      document.getElementById('coplay-strip').shadowRoot.querySelector('input').blur(); // 她还在小框里打字的话，那一条是不收的
      window.__keepStage = window.__coplayFindStage;
      window.__coplayFindStage = () => null;
    });
    await sleep(800); // 等它自己每隔一会儿摆一回的那一下，把那一条收起来
    assert.equal(await page.evaluate(() => window.__coplayStrip.rect()), null, '游戏没了，那一条收起来');
    await page.evaluate(items => {
      const bar = document.getElementById('coplay-strip').shadowRoot.querySelector('.bar');
      bar.style.width = '';
      bar.style.left = '';
      window.__coplayStrip.show(items);
    }, [{ who: 'her', text: '在吗' }, { who: 'him', text: older }, { who: 'him', text: newest }]);
    await page.evaluate(() => { window.__coplayFindStage = window.__keepStage; });
    await sleep(800);
    assert.ok(await page.evaluate(() => Boolean(window.__coplayStrip.rect())), '游戏回来，那一条再露面');
    let line = await latest();
    assert.ok(line.tall > line.room / 3 && line.tall <= line.room && line.above < 2 && line.below < 2, `没露面时来的话，露面以后最新一句整句都在话区里（${said(line)}）`);

    // 游戏框变窄，话重新折行：最新一句还是从头露出来。变回来也一样。
    await page.evaluate(() => {
      window.__coplayFindStage = () => {
        const stage = window.__keepStage();
        return stage && Object.assign({}, stage, { width: stage.width / 2 });
      };
    });
    await sleep(800);
    line = await latest();
    assert.ok(line.tall > line.room && Math.abs(line.above) < 2, `游戏框变窄、话重新折行以后，最新一句从头露出来（${said(line)}）`);
    await page.evaluate(() => { window.__coplayFindStage = window.__keepStage; });
    await sleep(800);
    line = await latest();
    assert.ok(line.tall <= line.room && line.above < 2 && line.below < 2, `游戏框变回来以后，最新一句还是整句都在（${said(line)}）`);

    // 换边：只有真放不下了才换，换过去就待住，原来那边又宽敞了也不蹦回来。
    const tall = Math.round(empty.strip.height);
    assert.equal(empty.side, 'below');
    await page.evaluate(() => { document.querySelector('header').style.height = '200px'; }); // 游戏框往下挪，上面腾出一大块
    await sleep(500);
    let now = await measure();
    assert.equal(now.side, 'below', '下面还放得下，上面再宽敞也不换');
    assert.ok(now.strip.y >= now.game.bottom, '跟着游戏框一起往下挪了，还贴在它正下方');

    await page.setViewportSize({ width: 1280, height: Math.round(now.game.bottom) + tall - 20 }); // 窗口变矮：下面差二十像素放不下
    await until(() => { measure().then(got => { now = got; }).catch(() => {}); return now.side === 'above'; }, '下面放不下了，换到游戏框上面');
    assert.ok(now.strip.y + now.strip.height <= now.game.top, '在游戏框正上方，不压画面');
    assert.equal(Math.round(now.strip.height), tall, '换了边也还是那么高');

    await page.setViewportSize({ width: 1280, height: 800 }); // 窗口变回来：下面又放得下了
    await sleep(700);
    now = await measure();
    assert.equal(now.side, 'above', '下面又宽敞了也不蹦回去，待在上面');
    assert.ok(now.strip.y + now.strip.height <= now.game.top);

    await watching.page.mouse.click(now.game.left + 320, now.game.top + 120); // 条在上面的时候她点一下游戏
    await until(() => seen.length === 2, '条在上面时的那一眼');
    assert.deepEqual([seen[1].width, seen[1].height], [640, 360], '条待在上面，眼睛截的还是整块游戏');
    assert.ok(seen[1].dark > seen[1].sampled * 0.6 && seen[1].bright > 20, '截到的是游戏的画面，条不在图里');

    await page.evaluate(() => { document.querySelector('header').style.height = ''; }); // 游戏框挪回顶上，上面没地方了
    await until(() => { measure().then(got => { now = got; }).catch(() => {}); return now.side === 'below'; }, '上面放不下了，才回到下面');
    assert.ok(now.strip.y >= now.game.bottom, '回到游戏框正下方');
  } finally {
    await close(watching);
  }
}

await onThePage();
console.log('第一场：过（进门看一眼、她点了才看、字蹦完才递、连点只递一张、只截游戏框）');
await theStrip();
console.log('第三场：过（他的话落在游戏框正下方那一条上，她在条上打字就是亲手戳他，条不进截图；话多话少、标记亮灭它都不长不缩不挪，真放不下才换边）');
await inAFrame();
console.log('第二场：过（游戏在内嵌框里，圈画在她点的地方，账上记下她选了哪条）');
