#!/usr/bin/env node
// 网页上的文字游戏：开一个浏览器窗口给她玩。她每点一下、每按一下键，它就看一眼；画面停稳了，只把游戏那一块递给小门。
// 它自己不拍照。拍照（尤其是裁着拍）会让浏览器把页面缩一下再放回去，她眼里就是画面闪两下。
// 改成让浏览器把它本来就画出来的每一帧顺手递一份过来（screencast），眼睛只从这些现成的帧里挑。
// 好处还有一个：她点下去的那一刻，手里那一帧正是她刚看完的那一页，连点得再快也不漏。
// 用法：DOOR_KEY=钥匙 node eyes/web-watch.mjs <游戏网址>
//   DOOR_URL           小门的地址，默认 http://127.0.0.1:6005
//   WATCH_SETTLE_MS    她动了以后先等多久再看，默认 700
//   WATCH_IDLE_MS      没人动的时候多久瞄一眼（留给自动播放的剧情），默认 0 不瞄
//   WATCH_HEADLESS=1   不开窗口（验收用）
//   WATCH_PROFILE      浏览器的家当放哪儿（存档都在里面），默认 door/state/browser-profile
//   COPLAY_PLAYWRIGHT  借用别处装好的 playwright（填它的 index.mjs 路径）
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { blackoutPng, changedCells, cropPng, fingerprint, markPng } from './png.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// 看屏的规矩。
//   nudge(before)：她动了一下。before 是她动之前屏幕上的那一帧（她刚看完的那一页），跟上次递的不一样就先递它；
//                  然后等一等，连看几眼直到画面停稳，把她停下来的这一屏也递了。看的过程中她又动了，就从头再等。
// still：两眼之间变了不超过几个格子算停稳；changed：跟上次递的差到几个格子以上算换了一屏。
export function createLooker({ shoot, send, still = 2, changed = 4, settleMs = 700, gapMs = 500, tries = 6, log = () => {} }) {
  let sent = null;
  let looking = false;
  let again = false;

  function offer(frame) {
    const print = fingerprint(frame);
    if (sent && changedCells(print, sent) < changed) return false; // 还是递过的那一屏
    sent = print;
    send(frame).catch(error => log(`递不进去：${error.message || error}`));
    return true;
  }

  async function look() {
    if (looking) { again = true; return; }
    looking = true;
    try {
      do {
        again = false;
        await sleep(settleMs);
        if (again) continue;
        let frame = await shoot();
        let print = fingerprint(frame);
        for (let attempt = 0; attempt < tries && !again; attempt += 1) {
          await sleep(gapMs);
          if (again) break;
          const next = await shoot();
          const nextPrint = fingerprint(next);
          const calm = changedCells(print, nextPrint) <= still;
          frame = next;
          print = nextPrint;
          if (calm) break;
        }
        if (again) continue;
        offer(frame);
      } while (again);
    } catch (error) {
      log(`这一眼没看成：${error.message || error}`);
    } finally {
      looking = false;
    }
  }

  return {
    nudge(before) {
      if (before) {
        try { offer(before); } catch (error) { log(`她刚看完的那一页没递成：${error.message || error}`); }
      }
      look();
    },
    get busy() { return looking; },
  };
}

// 游戏那一块在哪儿：先找常见的游戏框，再找页面上最大的画布或内嵌框；全屏了、或者什么都没找到，就是整个窗口。
// 回来的是窗口里的位置（CSS 像素），外加窗口本身多大。
// 它和下面的 plantStrip 都是整个塞进页面里跑的，所以只许用页面里有的东西；住进网页的那只眼睛（page-eye.mjs）也拿这两个去用。
export function findStage() {
  const view = { viewWidth: window.innerWidth, viewHeight: window.innerHeight, scrollX: window.scrollX, scrollY: window.scrollY };
  const whole = { x: 0, y: 0, width: view.viewWidth, height: view.viewHeight, ...view };
  if (document.fullscreenElement) return whole;
  const box = element => {
    const rect = element.getBoundingClientRect();
    const x = Math.max(0, rect.left);
    const y = Math.max(0, rect.top);
    const width = Math.min(view.viewWidth, rect.right) - x;
    const height = Math.min(view.viewHeight, rect.bottom) - y;
    return width >= 200 && height >= 150 ? { x, y, width, height, ...view } : null;
  };
  for (const selector of ['iframe#game_drop', '.game_frame iframe', '#unity-canvas']) {
    const element = document.querySelector(selector);
    const found = element && box(element);
    if (found) return found;
  }
  let best = null;
  for (const element of document.querySelectorAll('iframe, canvas')) {
    const found = box(element);
    if (found && (!best || found.width * found.height > best.width * best.height)) best = found;
  }
  return best || whole;
}

// 在每一个页面、每一层内嵌框里装一只耳朵：她一动，就往外喊一声。是点击的话，把落点也报出来。
function plantEars() {
  const ping = event => {
    try {
      const spot = event.type === 'pointerdown'
        ? { x: event.clientX, y: event.clientY, width: window.innerWidth, height: window.innerHeight }
        : null;
      window.coplayPing(spot);
    } catch { /* 这一层够不着就算了 */ }
  };
  for (const type of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(type, ping, { capture: true, passive: true });
}

// 游戏框旁边那一条：他说的话从左边浮出来，她在右边的小框里打字、回车，就是亲手戳他。
// 它的高矮是定死的：话区永远四行高（话多了在里面滚），标记那一行不亮也占着地方。话多话少、标记亮不亮，它都不长不缩。
// 位置认准了就不挪：游戏框正下方放得下就待下方，放不下待正上方，都放不下才压在窗口底边上（那时眼睛会把它那一块涂黑，不当游戏的字）。
// 待定了一边，只要那一边还放得下就一直待着；真放不下了才换，要去的那一边还得宽裕出一截，免得卡在门槛上来回蹦。
// 游戏全屏的时候它不出来。
// 她在小框里打字的时候，游戏框滚出了窗口它也不收。苹果手机上还多一样：手指点小框，它先钉到窗口上半截再对焦，不跟着游戏框走，打完了再回去。
export function plantStrip() {
  if (window.top !== window || window.__coplayStrip) return;
  const GAP = 6; // 跟游戏框隔开多少
  const SPARE = 10; // 要换过去的那一边，得比刚好放下再宽裕这么多
  const host = document.createElement('div');
  host.id = 'coplay-strip';
  const root = host.attachShadow({ mode: 'open' });
  // 这一条上的东西都是静的：没有一闪一闪的小圆点，没有慢慢变淡，旧的一句直接换成浅一号的颜色。
  // 有的手机上（我们碰上的是一台安卓手机上的 Edge），浏览器一替网页播这种小动画，这一条底下就会闪出一块半透明的方块，盖在网页上。
  root.innerHTML = `<style>
    .bar { position: fixed; z-index: 2147483647; box-sizing: border-box; display: none; flex-direction: column; gap: 0.35em; padding: 0.6em 0.85em; touch-action: manipulation;
      background: #f6efe1; border: 0.12em solid #b9a283; border-radius: 0.7em; box-shadow: 0 0.12em 0.6em rgba(70, 50, 30, 0.22);
      font: 16px/1.5 "LXGW WenKai", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; color: #3b2f25; }
    .lines { position: relative; flex: none; min-width: 0; height: calc(6em + 0.54em); display: flex; flex-direction: column; gap: 0.18em;
      overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; }
    .lines::-webkit-scrollbar { display: none; }
    .line { flex: none; white-space: pre-wrap; overflow-wrap: anywhere; }
    .line:first-child { margin-top: auto; }
    .line.him { color: #3b2f25; }
    .line.her { color: #8a5a3c; text-align: right; }
    .line.him.old { color: #a2998c; }
    .line.her.old { color: #c5ac97; }
    .line.hint { color: #a59786; }
    .status { flex: none; display: flex; align-items: center; gap: 0.5em; height: 1.5em; font-size: 0.82em; color: #a59786; visibility: hidden; }
    .status.on { visibility: visible; }
    .status.thinking { color: #9a6b3f; }
    .status i { width: 0.5em; height: 0.5em; border-radius: 50%; background: currentColor; }
    input { flex: none; width: 100%; box-sizing: border-box; padding: 0.38em 0.8em; border: 0.09em solid #c9b79a; border-radius: 999px;
      background: #fffaf0; color: #3b2f25; font: inherit; outline: none; }
    input:focus { border-color: #8a745a; }
    input::placeholder { color: #b3a595; }
    .tag { position: fixed; z-index: 2147483647; left: 0.7em; bottom: 0.7em; display: none; padding: 0.4em 0.8em; pointer-events: none;
      background: #f6efe1; border: 0.12em solid #b9a283; border-radius: 0.7em; box-shadow: 0 0.12em 0.6em rgba(70, 50, 30, 0.22);
      font: 14px/1.5 "LXGW WenKai", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; color: #8a745a; }
  </style>
  <div class="bar"><div class="lines"><div class="line hint">他的话会落在这儿。</div></div><div class="status"><i></i><span></span></div><input placeholder="跟他说…" maxlength="300" enterkeyhint="send"></div><div class="tag">他在。游戏一开始，便签就出来。</div>`;
  const bar = root.querySelector('.bar');
  const lines = root.querySelector('.lines');
  const input = root.querySelector('input');
  const status = root.querySelector('.status');
  const tag = root.querySelector('.tag');
  const born = Date.now();

  let side = null; // 现在待在哪儿：below 游戏框下方，above 上方，edge 压着窗口底边
  // 最新一句从头露出来。它没占满四行的话，浏览器自己会停在最底下，上一句的尾巴跟着露。
  // 这个位置是照着眼下的折行量出来的。那一条还没露面的时候（页面刚载入、游戏还没开始）量不出来；
  // 字号或者宽窄一变，话重新折行，量好的也就不作数了。所以露面的那一下、字号宽窄变了的那一下，都要等宽窄定下来以后再对一回，
  // 不然露出来的是最旧的那几行，最新一句被切在底下。
  const settle = () => { lines.scrollTop = lines.lastElementChild?.offsetTop ?? 0; };
  let shaped = ''; // 上一回对的时候，字号和宽窄是多少
  // 她用手指点了小框、正在里头打字的时候，那一条的顶离“眼下看得见的那块窗口”的顶多远；没在这样打字就是 null。
  // 为什么要钉：苹果手机上，手指点进输入框，浏览器会自己把页面放大、再滚一截，要把输入框挪到键盘上方那块空地的正中。
  // 页面一滚，游戏框出了窗口，那一条照平常的规矩会把自己收起来，输入框跟着没了，键盘也就落回去，只剩页面白白滑下去一截。
  let pin = null;
  // 眼下看得见的那块窗口：顶在哪儿、多高。键盘弹出来的时候它会变矮，也可能在整张窗口里往下挪。
  const sight = () => { const view = window.visualViewport; return view ? { top: view.offsetTop, tall: view.height } : { top: 0, tall: window.innerHeight }; };
  // 手机上开着“访问电脑版”的时候，整张网页是缩小了塞进屏幕的，缩了多少倍。
  const shrink = () => Math.min(5, Math.max(1, window.innerWidth / ((window.screen && window.screen.width) || window.innerWidth)));

  function place() {
    const stage = window.__coplayFindStage ? window.__coplayFindStage() : null;
    // 整张网页缩小了多少，字就跟着放大多少，不然小得看不清。
    const shrunk = shrink();
    const writing = bar.style.display === 'flex' && root.activeElement === input; // 她正在小框里打字
    if (!writing) pin = null;
    if ((!stage || document.fullscreenElement) && !writing) {
      bar.style.display = 'none';
      // 页面上还没有游戏（多半是停在封面上，还没点开始）：进门后的头几秒露一个小标签。
      // 她一看就知道脚本装上了、他在等着，不会以为眼睛丢了。过几秒自己收起来，不碍事。
      const waited = Date.now() - born;
      const standby = !stage && !document.fullscreenElement && waited > 1200 && waited < 9000;
      tag.style.display = standby ? 'block' : 'none';
      if (standby) tag.style.fontSize = `${Math.round(14 * shrunk)}px`;
      return;
    }
    const hidden = bar.style.display !== 'flex';
    tag.style.display = 'none';
    bar.style.display = 'flex';
    // 往上取整：苹果手机见输入框里的字不到十六个点大，对焦时会自作主张把页面放大。
    bar.style.fontSize = `${Math.ceil(16 * shrunk)}px`;
    if (stage) {
      bar.style.left = `${stage.x}px`;
      bar.style.width = `${stage.width}px`;
    }
    const shape = `${bar.style.fontSize} ${Math.round(parseFloat(bar.style.width) || 0)}`;
    if (hidden || shape !== shaped) { shaped = shape; settle(); }
    const height = bar.offsetHeight;
    if (pin !== null) {
      // 钉着的时候只认窗口。键盘出来以后要是连小框都盖住了（屏幕太矮，比如横着拿），就再往上提到小框露出来为止，上面几行话出了窗口也认了。
      const view = sight();
      bar.style.top = `${view.top + Math.min(pin, view.tall - height - GAP)}px`;
      return;
    }
    if (!stage) return; // 打着字，游戏框滚出了窗口：留在原地，不收
    // 每一边把它摆下去以后还剩多少地方。
    const room = { below: stage.viewHeight - (stage.y + stage.height) - height, above: stage.y - height };
    const staying = (side === 'below' || side === 'above') && room[side] >= GAP;
    if (!staying) {
      const roomy = ['below', 'above'].find(where => room[where] >= GAP + SPARE);
      const snug = ['below', 'above'].find(where => room[where] >= GAP);
      // 已经压在底边上的，等哪一边真宽裕了才出来；头一回摆、或者刚从一边被挤出来的，刚好放得下也去。
      side = roomy || (side === 'edge' ? null : snug) || 'edge';
    }
    const top = side === 'below' ? stage.y + stage.height + GAP : side === 'above' ? stage.y - height - GAP : stage.viewHeight - height - GAP;
    bar.style.top = `${Math.max(0, top)}px`;
  }

  window.__coplayStrip = {
    show(items) {
      for (const item of items) {
        const line = document.createElement('div');
        line.className = `line ${item.who === 'her' ? 'her' : 'him'}`;
        line.textContent = item.text;
        line.title = item.text;
        lines.querySelector('.hint')?.remove();
        lines.append(line);
      }
      while (lines.children.length > 3) lines.firstElementChild.remove();
      [...lines.children].forEach((line, index, all) => line.classList.toggle('old', index < all.length - 1));
      place();
      settle();
    },
    // 两种标记：小跟班正在认这一屏（浅的）；他被叫来了、正在想（深一点的）。她看见它变深，就知道这一幕他有话说，等一下。
    status({ reading, thinking }) {
      status.classList.toggle('on', Boolean(reading || thinking));
      status.classList.toggle('thinking', Boolean(thinking));
      status.querySelector('span').textContent = thinking ? '他在想，等他一下…' : reading ? '小跟班在看这一屏…' : '';
      place();
    },
    rect() {
      if (bar.style.display === 'none') return null;
      const box = bar.getBoundingClientRect();
      return { x: box.left, y: box.top, width: box.width, height: box.height };
    },
    get side() { return side; },
    text() { return [...lines.children].map(line => line.textContent).join('\n'); },
  };

  input.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return; // 输入法正在选字时的回车不算
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    window.__coplayStrip.show([{ who: 'her', text }]);
    try { window.coplaySay(text); } catch { /* 够不着就算了 */ }
  });

  // 苹果手机上手指点小框：这一下不交给浏览器，我们自己来。先把那一条钉到窗口上半截（键盘加上它头上那一排大约占掉窗口下面一半，
  // 小框的正中摆在离窗口顶四分之一多一点的地方，正好在剩下那块空地的中间），再让小框拿焦点。
  // 在苹果手机上试过：浏览器自己对焦的话，页面会被放大、滚走；我们在手指抬起的这一下里替它对焦，页面就原地不动，键盘照样出来。
  let down = null;
  input.addEventListener('touchstart', event => { const touch = event.changedTouches[0]; down = touch ? { x: touch.clientX, y: touch.clientY } : null; }, { passive: true });
  input.addEventListener('touchend', event => {
    const touch = event.changedTouches[0];
    const tapped = down && touch && Math.hypot(touch.clientX - down.x, touch.clientY - down.y) < 12 * shrink(); // 按着划走的是在滚页面，不算点
    down = null;
    if (!tapped || !event.cancelable || root.activeElement === input) return; // 已经在打字了：这一下是挪光标，照常
    // 只有苹果的手机和平板要这么来。安卓上浏览器自己对焦一直好好的，还交给它，那一条也不挪地方。
    // 认法：苹果的浏览器才有“两指手势”这种事件（开着桌面版、自称电脑的时候也有），再加上是触摸屏。
    const apple = 'ongesturestart' in window && navigator.maxTouchPoints > 0;
    if (!apple) return;
    event.preventDefault(); // 先不让浏览器自己去对焦，等挪好了我们来
    const view = sight();
    const box = bar.getBoundingClientRect();
    const field = input.getBoundingClientRect();
    const home = { x: window.scrollX, y: window.scrollY };
    pin = Math.max(GAP, view.tall * 0.26 - (field.top + field.height / 2 - box.top));
    bar.style.top = `${view.top + pin}px`;
    input.focus({ preventScroll: true });
    place(); // 焦点要是没落进去，这一下会把它放回平常的地方
    // 万一页面还是被滚走了：那一条已经钉在窗口上，页面没必要动，滚回原来的地方。
    for (const wait of [350, 700, 1100]) {
      setTimeout(() => {
        if (root.activeElement !== input) return;
        if (Math.abs(window.scrollX - home.x) > 2 || Math.abs(window.scrollY - home.y) > 2) window.scrollTo(home.x, home.y);
      }, wait);
    }
  }, { passive: false });
  input.addEventListener('blur', () => setTimeout(place, 0)); // 打完了（键盘收了）：回平常的地方

  const mount = () => { (document.body || document.documentElement).append(host); place(); };
  if (document.body) mount(); else window.addEventListener('DOMContentLoaded', mount);
  setInterval(place, 300);
  window.addEventListener('scroll', place, { passive: true });
  window.addEventListener('resize', place);
  if (window.visualViewport) for (const type of ['resize', 'scroll']) window.visualViewport.addEventListener(type, place);
}

// 她点的那一下，落在游戏那一块的什么位置（0 到 1）。点在游戏框外面就是 null。
// spot 是事件所在那一层里的位置；那一层要是内嵌框，先换算成它在整个窗口里的位置。
async function locate(source, spot, stage) {
  let x = spot.x;
  let y = spot.y;
  if (source.frame !== source.page.mainFrame()) {
    const element = await source.frame.frameElement();
    const box = await element.boundingBox();
    if (!box || !spot.width || !spot.height) return null;
    x = box.x + spot.x * (box.width / spot.width);
    y = box.y + spot.y * (box.height / spot.height);
  }
  const at = { x: (x - stage.x) / stage.width, y: (y - stage.y) / stage.height };
  return at.x >= 0 && at.x <= 1 && at.y >= 0 && at.y <= 1 ? at : null;
}

async function loadPlaywright() {
  const borrowed = process.env.COPLAY_PLAYWRIGHT;
  try {
    return await import(borrowed ? pathToFileURL(borrowed).href : 'playwright');
  } catch (error) {
    throw new Error(`网页这只眼睛要用 playwright，没找到（${error.code || error.message}）。在这个文件夹里 npm install playwright，或者用 COPLAY_PLAYWRIGHT 指一个装好的。`);
  }
}

// 让浏览器把画出来的帧递过来，手里只留最新的一帧。每帧隔 200 毫秒才回执，等于一秒最多收五帧，不跟游戏抢力气。
// 有个坑：浏览器要等上一帧的回执才递下一帧，等回执的那 200 毫秒里画出来的帧它直接丢掉、过后也不补。
// 画面要是正好在那会儿画完最后一笔就不动了，手里攥的就成了旧画面（半句话、还没画完的页）。
// 所以每次回执之后要是没有新帧跟来，就重新要一帧“此刻”的（refresh）；要看的时候也先要一帧现成的（fresh）。
async function openCast(context, page, maxSide = 1600) {
  const session = await context.newCDPSession(page);
  let latest = null;
  let serial = 0; // 收到过几帧
  let closed = false;
  let restarting = null;
  const start = () => session.send('Page.startScreencast', { format: 'png', maxWidth: maxSide, maxHeight: maxSide, everyNthFrame: 1 });

  // 停一下再开：一开，浏览器就会把此刻的画面递一帧过来。
  function refresh() {
    if (closed) return Promise.resolve();
    restarting ||= (async () => {
      try {
        await session.send('Page.stopScreencast');
        await start();
      } catch { /* 页面正在换，下一回再说 */ } finally {
        restarting = null;
      }
    })();
    return restarting;
  }

  session.on('Page.screencastFrame', frame => {
    const mine = serial += 1;
    // at 记的是“画面从什么时候起就是这个样子”：一模一样的帧再递一遍，不算画面变了。
    const same = latest && latest.data === frame.data;
    const meta = frame.metadata || {};
    latest = { data: frame.data, at: same ? latest.at : Date.now(), scrollX: meta.scrollOffsetX, scrollY: meta.scrollOffsetY };
    setTimeout(async () => {
      await session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
      if (same) return; // 这一帧没带来新东西，画面已经是最新的，到此为止
      setTimeout(() => { if (serial === mine) refresh(); }, 250); // 回执之后没有新帧跟来：补要一帧，免得丢了最后一笔
    }, 200);
  });
  await start();
  return {
    get latest() { return latest; },
    // 要一帧“此刻”的画面：重新要，等它到（最多等一秒）。
    async fresh() {
      const before = serial;
      await refresh();
      for (let waited = 0; serial === before && waited < 1000; waited += 25) await sleep(25);
      return latest;
    },
    async stop() {
      closed = true;
      await session.send('Page.stopScreencast').catch(() => {});
    },
  };
}

export async function watchWeb({
  url,
  door = 'http://127.0.0.1:6005',
  key,
  headless = false,
  profile = path.join(HERE, '..', 'door', 'state', 'browser-profile'),
  settleMs,
  idleMs = 0,
  onLines = () => {},
  log = () => {},
} = {}) {
  const { chromium } = await loadPlaywright();
  const context = await chromium.launchPersistentContext(profile, {
    headless,
    viewport: headless ? { width: 1280, height: 800 } : null,
    // 不开窗口的时候不靠显卡画：有的机器上无窗的浏览器用显卡合成会交白卷，整窗白板、画布是空的，眼睛就把白板当成了第一屏。
    args: headless ? ['--disable-gpu'] : [],
  });
  let page = context.pages()[0] || await context.newPage();
  let cast = await openCast(context, page);
  context.on('page', async opened => { // 游戏在新窗口里开的话，眼睛跟过去
    page = opened;
    await cast.stop();
    cast = await openCast(context, opened).catch(error => { log(`新窗口的画面接不上：${error.message}`); return cast; });
  });

  // 把一帧整窗的画面裁成只剩游戏那一块。回来的是裁好的图，和游戏那一块在窗口里的位置。
  async function cut(frame) {
    const stage = await page.evaluate(findStage).catch(() => null);
    const whole = Buffer.from(frame.data, 'base64');
    if (!stage) return { image: whole, stage: null };
    const scale = whole.readUInt32BE(16) / stage.viewWidth; // 这一帧比窗口大还是小（PNG 头里第 16 字节起是宽）
    // 游戏框的位置是“现在”量的，画面却是“刚才”那一帧：中间她滚过页面的话，按那一帧自己的滚动位置挪回去，不然会裁歪。
    const slipX = Number.isFinite(frame.scrollX) ? stage.scrollX - frame.scrollX : 0;
    const slipY = Number.isFinite(frame.scrollY) ? stage.scrollY - frame.scrollY : 0;
    let image = cropPng(whole, { x: (stage.x + slipX) * scale, y: (stage.y + slipY) * scale, width: stage.width * scale, height: stage.height * scale });
    // 那一条要是不得已压在了游戏上面，把它那一块涂黑：那是他和她说的话，不是游戏里的字。
    const strip = await page.evaluate(() => (window.__coplayStrip ? window.__coplayStrip.rect() : null)).catch(() => null);
    if (strip && strip.x < stage.x + stage.width && strip.x + strip.width > stage.x && strip.y < stage.y + stage.height && strip.y + strip.height > stage.y) {
      image = blackoutPng(image, { x: (strip.x - stage.x) * scale, y: (strip.y - stage.y) * scale, width: strip.width * scale, height: strip.height * scale });
    }
    return { image, stage };
  }

  const shoot = async () => {
    const frame = await cast.fresh();
    if (!frame) throw new Error('浏览器没递画面过来（窗口是不是被盖住或最小化了）');
    return (await cut(frame)).image;
  };
  const post = async (where, frame) => {
    const response = await fetch(`${door.replace(/\/$/, '')}${where}`, { method: 'POST', headers: { 'x-door-key': key, 'content-type': 'image/png' }, body: frame });
    const text = await response.text();
    if (!response.ok) throw new Error(text);
    return text;
  };
  // 条上的两种标记：有截图正在小门里认（reading），他被叫来了正在想（thinking）。
  let reading = 0;
  let thinking = false;
  const mark = () => page.evaluate(state => { if (window.__coplayStrip) window.__coplayStrip.status(state); }, { reading: reading > 0, thinking }).catch(() => {});
  const send = async frame => {
    reading += 1;
    mark();
    try {
      onLines(await post('/snap', frame));
    } finally {
      reading -= 1;
      mark();
    }
  };
  const looker = createLooker({ shoot, send, settleMs, log });

  // 她动了：手里这一帧要是已经停了 400 毫秒以上，它就是她刚看完的那一页，先递它。
  // 还在变的（字正往外蹦、正在转场）不递，免得把半句话记进账。
  // 是点击的话，再在这一页上她点的地方画个圈递过去：屏幕上要是正有选项，小门就知道她选了哪条。
  await context.exposeBinding('coplayPing', async (source, spot) => {
    if (source.page !== page) return;
    const frame = cast.latest;
    if (!frame) { looker.nudge(null); return; }
    const settled = Date.now() - frame.at >= 400;
    const before = await cut(frame).catch(() => null); // 她点下去那一刻屏幕上的样子
    looker.nudge(settled ? before?.image ?? null : null);
    // 认她点了哪条，不等“停稳”：鼠标一挪到选项上，选项就会变个颜色，画面永远是“刚变过”的。
    if (!before?.stage || !spot) return;
    const at = await locate(source, spot, before.stage).catch(error => { log(`落点没算出来：${error.message || error}`); return null; });
    if (!at) return;
    // 晚 200 毫秒再递：让上面那一页先进门，小门才知道屏幕上有哪几条选项。
    setTimeout(() => {
      post('/picked', markPng(before.image, at))
        .then(text => { if (text.startsWith('她选了')) onLines(text); })
        .catch(error => log(`落点没递成：${error.message || error}`));
    }, 200);
  });
  await context.addInitScript(plantEars);

  // 游戏框旁边那一条。她在上面打的话递给小门（等于亲手戳他）；他说的话从小门取回来贴上去。
  const doorUrl = door.replace(/\/$/, '');
  const recent = []; // 最近几句，页面刷新以后好重新贴上
  const paste = items => page.evaluate(list => { if (window.__coplayStrip) window.__coplayStrip.show(list); }, items).catch(() => {});
  await context.exposeBinding('coplaySay', async (source, text) => {
    if (source.page !== page) return;
    const said = String(text || '').trim().slice(0, 300);
    if (!said) return;
    await fetch(`${doorUrl}/tell`, { method: 'POST', headers: { 'x-door-key': key, 'content-type': 'text/plain; charset=utf-8' }, body: said })
      .catch(error => log(`她的话没递成：${error.message || error}`));
  });
  await context.addInitScript(`window.__coplayFindStage = ${findStage.toString()};`);
  await context.addInitScript(plantStrip);
  context.on('page', opened => opened.on('load', () => { paste(recent); mark(); }));
  page.on('load', () => { paste(recent); mark(); });

  let listening = true;
  const hangUp = new AbortController();
  (async () => {
    let after = 0;
    let state = -1;
    let first = true;
    while (listening) {
      try {
        const response = await fetch(`${doorUrl}/words?after=${after}&state=${state}${first ? '' : '&wait=1'}`, { headers: { 'x-door-key': key }, signal: hangUp.signal });
        const told = await response.json();
        const { items } = told;
        if (Number.isFinite(told.state)) state = told.state;
        if (thinking !== Boolean(told.thinking)) {
          thinking = Boolean(told.thinking);
          mark();
        }
        if (items.length) {
          after = items[items.length - 1].seq;
          recent.push(...items);
          while (recent.length > 3) recent.shift();
          // 头一回把最近几句都贴上；之后只贴他的——她自己的话，打完那一下条上已经有了。
          await paste(first ? recent : items.filter(item => item.who !== 'her'));
        }
        first = false;
      } catch {
        if (listening) await sleep(1500);
      }
    }
  })();
  const stopListening = () => { listening = false; hangUp.abort(); };

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  looker.nudge(); // 进门先看一眼

  const idle = idleMs > 0 ? setInterval(() => { if (!looker.busy) looker.nudge(); }, idleMs) : null;
  const closed = new Promise(resolve => context.on('close', resolve));
  closed.then(stopListening);
  return {
    get page() { return page; },
    closed,
    async close() {
      stopListening();
      if (idle) clearInterval(idle);
      await context.close().catch(() => {});
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.argv[2];
  const key = process.env.DOOR_KEY;
  if (!url || !key) {
    console.error('用法：DOOR_KEY=钥匙 node eyes/web-watch.mjs <游戏网址>');
    process.exit(2);
  }
  const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const watching = await watchWeb({
    url,
    key,
    door: process.env.DOOR_URL,
    headless: process.env.WATCH_HEADLESS === '1',
    profile: process.env.WATCH_PROFILE,
    settleMs: Number(process.env.WATCH_SETTLE_MS) || undefined,
    idleMs: process.env.WATCH_IDLE_MS === undefined ? undefined : Number(process.env.WATCH_IDLE_MS),
    onLines: text => { if (!text.startsWith('（')) console.log(`[${stamp()}]\n${text}`); },
    log: text => console.error(`[${stamp()}] ${text}`),
  });
  console.log('游戏窗口开了。你只管玩，关掉窗口就收工。');
  await watching.closed;
  process.exit(0);
}
