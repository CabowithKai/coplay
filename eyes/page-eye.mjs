// 住进网页里的眼睛和那一条。给手机用，也给不想另开一个浏览器的人用。
// 电脑上那只网页眼睛（web-watch.mjs）是从外面开一个浏览器、从外面接画面；这一只是一份脚本，
// 装进能装脚本的浏览器里（iPhone 的 Safari 配一个装脚本的扩展、安卓上能装脚本的浏览器、电脑浏览器的脚本扩展），自己住在游戏的网页里：
//   赶在游戏之前进门，叫它的画布“画完别擦”——不这样，过后去抠只抠得到一张白纸；
//   她点一下、按一下键，它就从画布上抠一张；画面停稳了，递给小门；
//   那一条也由它种在页面上：他的话从小门取回来贴上去，她在条上打的话递给小门。
//   游戏要是没有画布、拿网页一段一段码出来的（Twine、ink 这一类），它就不抠图，直接读网页里的字。
// 游戏常常装在内嵌框里：脚本在每一层各跑一份，有游戏的那一层当眼睛，最外面那一层管那一条。
import { plantStrip } from './web-watch.mjs';

// 整个塞进页面里跑的，只许用页面里有的东西。config：{ door: 小门的地址, key: 钥匙 }
export function pageEye(config) {
  if (window.__coplayEye) return;
  window.__coplayEye = true;
  const door = String(config.door || '').replace(/\/$/, '');
  const key = String(config.key || '');
  const patience = Number(config.patience) || 40000; // 取话的那一趟最多等多久（验收时会调短）
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // 她自己当小门的玩法（solo.mjs）：没有小门，要递的东西交给同住在这一页里的那一位，由他去认字、记账。
  const solo = config.solo ? window.__coplaySolo : null;
  // 易次元的网页版（电脑站）见到触摸屏就不给开，只写一行“请前往APP阅读”。它是问浏览器“指针粗不粗、能不能悬停”来认的
  // （matchMedia 的 pointer: coarse / hover: none），所以抢在它前头替浏览器答一句“不是”。别的问法照实答。
  // 手机站（/m/ 开头的那些页）不动：那边本来就是给手指用的。
  if (/(^|\.)avg\.163\.com$/i.test(location.hostname) && !/^\/m(\/|$)/.test(location.pathname)) {
    try {
      const ask = window.matchMedia.bind(window);
      window.matchMedia = query => {
        const answer = ask(query);
        if (!/pointer:\s*coarse|hover:\s*none/i.test(String(query))) return answer;
        return new Proxy(answer, { get: (real, name) => (name === 'matches' ? false : typeof real[name] === 'function' ? real[name].bind(real) : real[name]) });
      };
    } catch { /* 改不了就照它原来的样子 */ }
  }

  // 一进门就把浏览器自己的 fetch 攥在手里：钥匙是放在请求头里递的，页面过后就算把 fetch 换成它自己的，也经不了它的手。
  const direct = window.fetch.bind(window);
  // 有的网站给自己的网页定了规矩（CSP）：页面里的脚本不许往别的地址发东西，那样直接发是发不出去的。
  // 退路：在页面上开一个小门自己的小框（网页的规矩管不到小框里面），东西交给它转手。直接发不成才走这条，走通了以后就一直走。
  const doorOrigin = (() => { try { return new URL(door).origin; } catch { return ''; } })();
  let relay = null;
  let viaRelay = false;
  function openRelay() {
    if (relay && !relay.frame.isConnected) relay = null; // 页面把整张网页重写过，小框没了，重开
    if (relay) return relay.ready;
    const frame = document.createElement('iframe');
    frame.src = `${door}/relay`;
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-99px;top:0;width:10px;height:10px;border:0;opacity:0;pointer-events:none;';
    const waiting = new Map();
    let opened;
    const ready = new Promise((resolve, reject) => { opened = resolve; setTimeout(() => reject(new Error('转手的小框没开起来')), 8000); });
    const hear = event => {
      if (event.source !== frame.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.coplayRelay === 0) { opened(); return; }
      if (data.coplayRelay !== 2) return;
      const one = waiting.get(data.id);
      if (!one) return;
      waiting.delete(data.id);
      if (data.error) one.reject(new TypeError(data.error)); else one.resolve(data);
    };
    window.addEventListener('message', hear);
    (document.body || document.documentElement).appendChild(frame);
    const mine = { frame, waiting, ready, count: 0 };
    relay = mine;
    ready.catch(() => { window.removeEventListener('message', hear); frame.remove(); if (relay === mine) relay = null; });
    return ready;
  }
  async function handOver(url, init, signal) {
    await openRelay();
    const mine = relay;
    const id = mine.count += 1;
    const body = init.body instanceof Blob ? await init.body.arrayBuffer() : init.body;
    const back = await new Promise((resolve, reject) => {
      mine.waiting.set(id, { resolve, reject });
      if (signal) signal.addEventListener('abort', () => { mine.waiting.delete(id); reject(new Error('等太久了')); }, { once: true });
      mine.frame.contentWindow.postMessage({ coplayRelay: 1, id, url, method: init.method || 'GET', headers: init.headers || {}, body }, doorOrigin);
    });
    // 回来的东西做成 fetch 回信的样子，这里用得着的只有这几样
    return { ok: back.ok, status: back.status, text: async () => back.text, json: async () => JSON.parse(back.text) };
  }
  // 每一趟最多等多久。手机锁了屏、浏览器被切到后台的时候，连着小门的那一趟可能悄悄断掉，浏览器却不报错，
  // 这一趟就永远等不回来。到点自己掐掉，让外头重来。holder 是给外头留的一只手：想提前掐，就调它的 control.abort()。
  async function send(url, init = {}, limit = 90000, holder) {
    const control = new AbortController();
    if (holder) holder.control = control;
    const timer = setTimeout(() => control.abort(), limit);
    try {
      if (!viaRelay) {
        try { return await direct(url, Object.assign({}, init, { signal: control.signal })); } catch (error) {
          // 等太久被掐掉的不算“这张网页不许往外发”，不为它改走转手那条路。
          if (control.signal.aborted || !doorOrigin || window.location.origin === doorOrigin) throw error;
        }
      }
      const answer = await handOver(url, init, control.signal);
      viaRelay = true;
      return answer;
    } finally {
      clearTimeout(timer);
    }
  }
  const post = solo
    ? (where, body, type) => Promise.resolve(solo.post(where, body, type))
    : (where, body, type) => send(`${door}${where}`, { method: 'POST', headers: { 'x-door-key': key, 'content-type': type }, body });

  // 一、赶在游戏之前：以后凡是要 WebGL 画布的，都叫它画完别擦。经了我们手的画布记在 kept 里。
  const kept = new WeakSet();
  try {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(type, attributes) {
      if (!/^(webgl|experimental-webgl)/.test(String(type))) return original.call(this, type, attributes);
      kept.add(this);
      return original.call(this, type, Object.assign({}, attributes, { preserveDrawingBuffer: true }));
    };
  } catch { /* 改不了就算了，后面有退路 */ }

  // 二、眼睛：这一层要是有游戏的画布，就归这一层看。
  const STILL = 2; // 两眼之间变了不超过几个格子算停稳
  const CHANGED = 4; // 跟上次递的差到几个格子以上算换了一屏
  const SETTLE = 700; // 她动了以后先等多久再看
  const GAP = 500; // 连看几眼，每两眼隔多久
  const TRIES = 6;

  function findCanvas() {
    let best = null;
    for (const canvas of document.querySelectorAll('canvas')) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 200 || rect.height < 150 || !canvas.width || !canvas.height) continue;
      if (!best || rect.width * rect.height > best.rect.width * best.rect.height) best = { canvas, rect };
    }
    return best;
  }

  // 指纹：缩成一小块灰度格子，比“画面变没变”用。顺带看出这一张是不是白纸（整张都是透明的）。
  const probe = document.createElement('canvas');
  function printOf(source, width, height) {
    const wide = width >= height;
    const cols = wide ? 80 : 36;
    const rows = wide ? 36 : 80;
    if (probe.width !== cols * 3 || probe.height !== rows * 3) { probe.width = cols * 3; probe.height = rows * 3; }
    const pen = probe.getContext('2d', { willReadFrequently: true });
    pen.clearRect(0, 0, probe.width, probe.height);
    pen.drawImage(source, 0, 0, probe.width, probe.height);
    const data = pen.getImageData(0, 0, probe.width, probe.height).data;
    const cells = new Uint8Array(cols * rows);
    let solid = 0;
    for (let cy = 0; cy < rows; cy += 1) {
      for (let cx = 0; cx < cols; cx += 1) {
        let sum = 0;
        for (let dy = 0; dy < 3; dy += 1) {
          for (let dx = 0; dx < 3; dx += 1) {
            const at = ((cy * 3 + dy) * probe.width + cx * 3 + dx) * 4;
            sum += (data[at] + data[at + 1] + data[at + 2]) / 3;
            solid += data[at + 3];
          }
        }
        cells[cy * cols + cx] = Math.round(sum / 9);
      }
    }
    return { cells, cols, rows, blank: solid === 0 };
  }

  // 画布四周从来没亮过的边：横版的游戏竖着拿手机玩，画布铺满整屏，画面只占中间一条，上下两条是纯黑的。
  // 记着哪些行、哪些列亮过；递图的时候只递亮过的那一块（字更大更清楚），那一条也贴着真正的画面放。
  // 只认“从来没亮过”，所以裁不掉任何出现过东西的地方；游戏后来画到更外面，这一块就跟着长大。
  let lit = null;
  function note(print) {
    const { cells, cols, rows } = print;
    if (!lit || lit.cols !== cols || lit.rows !== rows) lit = { cols, rows, row: new Uint8Array(rows), col: new Uint8Array(cols) };
    for (let cy = 0; cy < rows; cy += 1) {
      for (let cx = 0; cx < cols; cx += 1) if (cells[cy * cols + cx] > 8) { lit.row[cy] = 1; lit.col[cx] = 1; }
    }
  }
  // 真正有画面的那一块占整块画布的哪一部分（0 到 1）。还什么都没亮过，就当是整块。
  function live() {
    if (!lit || !lit.row.includes(1)) return { left: 0, top: 0, right: 1, bottom: 1 };
    return {
      left: lit.col.indexOf(1) / lit.cols,
      top: lit.row.indexOf(1) / lit.rows,
      right: (lit.col.lastIndexOf(1) + 1) / lit.cols,
      bottom: (lit.row.lastIndexOf(1) + 1) / lit.rows,
    };
  }

  function changed(a, b) {
    if (!a || !b || a.length !== b.length) return Infinity;
    let count = 0;
    for (let index = 0; index < a.length; index += 1) if (Math.abs(a[index] - b[index]) > 12) count += 1;
    return count;
  }

  // 退路：没赶在游戏前面进门的话，直接抠只有白纸。那就把画布当成一路视频来录，画面从视频里取。
  let stream = null;
  function record(canvas) {
    if (stream && stream.canvas === canvas) return;
    try {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.srcObject = canvas.captureStream(10);
      stream = { canvas, video };
      video.play().catch(() => {});
    } catch { /* 这个浏览器录不了，那这一层就看不见 */ }
  }

  // 此刻的画面可以从哪儿取：先是画布本身；开了退路的话，还有录它的那路视频。
  // 一定先试画布：退路只是垫底的，不能因为开过它就不走正路（游戏还在加载时画布也是空的，那不叫进门晚了）。
  function sourcesNow() {
    const found = findCanvas();
    if (!found) return null;
    const list = [{ source: found.canvas, width: found.canvas.width, height: found.canvas.height }];
    if (stream && stream.canvas === found.canvas && stream.video.readyState >= 2 && stream.video.videoWidth > 0) {
      list.push({ source: stream.video, width: stream.video.videoWidth, height: stream.video.videoHeight });
    }
    return { canvas: found.canvas, rect: found.rect, list };
  }

  // 哪儿取出来都是白纸：这块画布要是没经过我们的手（进门晚了），就把退路打开；经过手的，是游戏自己还没画，等着就行。
  function gaveBlank(canvas) {
    if (!kept.has(canvas) && !canvas.hasAttribute('data-coplay-kept')) record(canvas); // 后一个记号是 solo.mjs 在页面那一层留的
    return null;
  }

  // 只瞄一眼：这一刻的指纹。看不见（没画布、白纸、画布不让读）回 null。
  function peek() {
    const now = sourcesNow();
    if (!now) return null;
    for (const from of now.list) {
      try {
        const print = printOf(from.source, from.width, from.height);
        if (!print.blank) { note(print); return print.cells; }
      } catch { /* 这个来源读不了，试下一个 */ }
    }
    return gaveBlank(now.canvas);
  }

  // 抠一张：把此刻的画面拷到自己手里——只要有画面的那一块，最长边不超过 1600。
  // 连同整块画布的指纹（比“变没变”用整块，才比得稳）、画布在窗口里的位置、有画面的那一块在画布里占哪儿。
  function shoot() {
    const now = sourcesNow();
    if (!now) return null;
    for (const from of now.list) {
      try {
        const print = printOf(from.source, from.width, from.height);
        if (print.blank) continue;
        note(print);
        const area = live();
        const sx = Math.floor(area.left * from.width);
        const sy = Math.floor(area.top * from.height);
        const sw = Math.max(1, Math.ceil(area.right * from.width) - sx);
        const sh = Math.max(1, Math.ceil(area.bottom * from.height) - sy);
        const scale = Math.min(1, 1600 / Math.max(sw, sh));
        const copy = document.createElement('canvas');
        copy.width = Math.max(1, Math.round(sw * scale));
        copy.height = Math.max(1, Math.round(sh * scale));
        copy.getContext('2d').drawImage(from.source, sx, sy, sw, sh, 0, 0, copy.width, copy.height);
        return { copy, cells: print.cells, rect: now.rect, area };
      } catch { /* 这个来源读不了，试下一个 */ }
    }
    return gaveBlank(now.canvas);
  }

  // 真正有画面的那一块在这一层窗口里的位置。游戏还什么都没画出来（还在加载）就是 null：那一条等画面出来再露面，一露面就在该在的地方。
  function liveRect(rect) {
    if (!lit || !lit.row.includes(1)) return null;
    const area = live();
    return {
      left: rect.left + area.left * rect.width,
      top: rect.top + area.top * rect.height,
      right: rect.left + area.right * rect.width,
      bottom: rect.top + area.bottom * rect.height,
    };
  }

  const tellTop = message => { try { window.top.postMessage(Object.assign({ coplay: 1 }, message), '*'); } catch { /* 够不着最外面那一层 */ } };
  const toJpeg = (canvas, quality) => new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));

  let sent = null; // 上次递出去的那一屏的指纹
  let looking = false;
  let again = false;
  let reading = 0;

  async function deliver(shot) {
    const blob = await toJpeg(shot.copy, 0.85);
    if (!blob) return;
    reading += 1;
    tellTop({ reading: true });
    try {
      await post('/snap', blob, 'image/jpeg');
    } catch { /* 小门没应，这一屏就漏了 */ } finally {
      reading -= 1;
      tellTop({ reading: reading > 0 });
    }
  }

  function offer(shot) {
    if (sent && changed(shot.cells, sent) < CHANGED) return false; // 还是递过的那一屏
    sent = shot.cells;
    deliver(shot);
    return true;
  }

  // 等一等，连看几眼直到画面停稳，把她停下来的这一屏递了。看的过程中她又动了，就从头再等。
  async function look() {
    if (looking) { again = true; return; }
    looking = true;
    try {
      do {
        again = false;
        await sleep(SETTLE);
        if (again) continue;
        let shot = shoot();
        for (let attempt = 0; attempt < TRIES && !again; attempt += 1) {
          await sleep(GAP);
          if (again) break;
          const next = shoot();
          const calm = Boolean(shot && next && changed(shot.cells, next.cells) <= STILL);
          shot = next;
          if (calm) break;
        }
        if (again) continue;
        if (shot) offer(shot);
      } while (again);
    } finally {
      looking = false;
    }
  }

  // 画面从什么时候起就是现在这个样子：她动过以后的一分钟里，隔三百毫秒瞄一眼，记着最后一次变是什么时候。
  let seenCells = null;
  let changedAt = 0;
  let glanceUntil = 0;
  let glancing = null;
  // 她自己当小门的玩法里，她随时会停下来把字抄走，眼前这一屏得在账上。可有的游戏换场是先黑一下、再慢慢亮出来，
  // 连看几眼的时候抓到的是半路上的那一张，真正停下来的那一屏要等她再点一下才递。所以那种玩法里多做一步：
  // 她动过以后，画面停稳了一秒多、却跟递过的不一样，就补递。她每动一回最多补两回，画面自己一直在变的游戏不会递个没完。
  let lateLeft = 0;
  function keepGlancing() {
    glanceUntil = Date.now() + 60000;
    lateLeft = 2;
    if (glancing) return;
    glancing = setInterval(() => {
      if (Date.now() > glanceUntil) { clearInterval(glancing); glancing = null; return; }
      if (document.hidden) return;
      const cells = peek();
      if (cells && (!seenCells || changed(cells, seenCells) > STILL)) { seenCells = cells; changedAt = Date.now(); }
      if (solo && lateLeft > 0 && !looking && sent && seenCells && Date.now() - changedAt >= 1200 && changed(seenCells, sent) >= CHANGED) {
        const shot = shoot();
        if (shot && changed(shot.cells, seenCells) <= STILL && offer(shot)) lateLeft -= 1;
      }
    }, 300);
  }

  // 在她点的地方画个圈递过去：屏幕上要是正有选项，小门就知道她选了哪条。
  async function picked(shot, at) {
    const marked = document.createElement('canvas');
    marked.width = shot.copy.width;
    marked.height = shot.copy.height;
    const pen = marked.getContext('2d');
    pen.drawImage(shot.copy, 0, 0);
    const radius = Math.max(14, Math.min(marked.width, marked.height) * 0.045);
    const thick = Math.max(3, radius * 0.22);
    for (const [colour, width] of [['#ffffff', thick * 2], ['#ff00ff', thick]]) { // 洋红的圈，外面一道白边，压在什么底色上都看得见
      pen.beginPath();
      pen.arc(at.x * marked.width, at.y * marked.height, radius, 0, Math.PI * 2);
      pen.strokeStyle = colour;
      pen.lineWidth = width;
      pen.stroke();
    }
    const blob = await toJpeg(marked, 0.9);
    if (blob) post('/picked', blob, 'image/jpeg').catch(() => {});
  }

  // 她动了。她动下去的那一刻，画布上还是她刚看完的那一页：这一页要是已经停了一会儿，先递它；还在变的（字正往外蹦）不递。
  function onMove(event) {
    const path = event.composedPath ? event.composedPath() : [];
    if (path.some(node => node && node.id === 'coplay-strip')) return; // 在那一条上点、打字，不算玩游戏
    if (!findCanvas()) return; // 这一层没有游戏
    const shot = shoot();
    // 跟上一眼瞄到的不一样，说明画面就在这三百毫秒里刚变过（字正往外蹦、她连着点），不算停稳。
    if (shot && seenCells && changed(shot.cells, seenCells) > STILL) { seenCells = shot.cells; changedAt = Date.now(); }
    const settled = Date.now() - changedAt >= 400;
    keepGlancing();
    if (shot && settled) offer(shot);
    look();
    if (event.type !== 'pointerdown' || !shot) return;
    // 落点在整块画布里的位置，再换成在“有画面的那一块”里的位置（递出去的图只有那一块）。点在黑边上不算。
    const whole = { x: (event.clientX - shot.rect.left) / shot.rect.width, y: (event.clientY - shot.rect.top) / shot.rect.height };
    const at = { x: (whole.x - shot.area.left) / (shot.area.right - shot.area.left), y: (whole.y - shot.area.top) / (shot.area.bottom - shot.area.top) };
    if (at.x < 0 || at.x > 1 || at.y < 0 || at.y > 1) return;
    setTimeout(() => { picked(shot, at).catch(() => {}); }, 200); // 晚一点递：让上面那一页先进门，小门才知道屏幕上有哪几条选项
  }
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, onMove, { capture: true, passive: true });

  // 进门先看一眼：等这一层的游戏真画出东西来（加载的时候画布是空的，不算）。等五分钟还没有就不等了，她一动自然会看。
  const arrivedAt = Date.now();
  const arrive = setInterval(() => {
    if (peek()) { clearInterval(arrive); keepGlancing(); look(); return; }
    if (Date.now() - arrivedAt > 300000) clearInterval(arrive);
  }, 1500);

  // 二之二、读字的眼睛。游戏要是拿网页一段一段码出来的（Twine、ink 这一类），这一层没有画布可抠，可字本来就写在网页里：直接读。
  // 只读游戏自己的页面：游戏站的店面（itch.io 上的那些页）不读；这一层只是个壳、游戏装在里面的内嵌框里，也不读。
  // 易次元、闪艺、橙光整个站都不读：它们的游戏全是画出来的，页面上的字是简介、榜单和评论。
  // 这一层要是一个看不见的小框（网站常在页面里藏几个，管分享、管通知），也不读：那里头读出来的是一堆代码。
  const shopfront = /(^|\.)(itch\.io|avg\.163\.com|3000\.com|3000test\.com|66rpg\.com)$/i.test(location.hostname);
  const CLICKABLE = 'a, button, [role="button"], [role="link"], tw-link, input[type="button"], input[type="submit"], [onclick]';
  const labelOf = element => String(element.innerText || element.value || '').replace(/\s+/g, ' ').trim();
  let textSeen = { at: 0, yes: false }; // 这一层是不是这种游戏，一秒钟里只判断一回（那一条挪位置的时候会来问得很勤）
  function textGame() {
    const at = Date.now();
    if (at - textSeen.at < 1000) return textSeen.yes;
    let yes = Boolean(!shopfront && document.body && window.innerWidth >= 200 && window.innerHeight >= 150 && !findCanvas());
    if (yes) {
      for (const frame of document.querySelectorAll('iframe')) {
        const rect = frame.getBoundingClientRect();
        if (rect.width >= 300 && rect.height >= 200) { yes = false; break; } // 游戏在里面那一层，这一层是壳
      }
    }
    if (yes) yes = (document.body.innerText || '').trim().length >= 20;
    textSeen = { at, yes };
    return yes;
  }
  // 此刻页面上看得见的字（一行一条），和可点的那些。那一条是种在影子里的，这里读不到它，不会把他的话当成游戏的字。
  function pageNow() {
    const lines = (document.body.innerText || '').split('\n').map(line => line.trim()).filter(Boolean);
    const links = [];
    for (const element of document.querySelectorAll(CLICKABLE)) {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const label = labelOf(element);
      if (label && label.length <= 200 && !links.includes(label)) links.push(label);
    }
    return { lines, links: links.slice(0, 40) };
  }

  // 钉死在窗口上的东西（有的游戏在角上钉一个“跳过”“菜单”）：正文怎么滚它都不动，不算正文里的。
  const stuck = new WeakSet(); // 送过一回、发现纹丝不动的，也记在这儿
  // 只看它和装着它的那个滚动框之间有没有钉子：有的游戏把整页都装在一个钉死的大框里，框里面的正文照样会滚，那不算。
  function pinned(element) {
    for (let node = element; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.position === 'fixed') return true;
      if (node !== element && (style.overflowY === 'auto' || style.overflowY === 'scroll') && node.clientHeight > 0) return false;
    }
    return false;
  }
  // 她接下来要点的东西：正文里最后一个看得见、会跟着正文滚的链接或按钮。
  function storyTail() {
    const column = document.querySelector('#passages, tw-story, #story, main, article') || document.body;
    let last = null;
    for (const element of column.querySelectorAll(CLICKABLE)) {
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.height && !stuck.has(element) && !pinned(element)) last = element;
    }
    return last;
  }
  // 正文是在哪个框里滚的：从那个链接往上找头一个自己会滚的框；找不到，就是整页在滚。
  function scrollerOf(element) {
    for (let box = element && element.parentElement; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
      const flow = getComputedStyle(box).overflowY;
      if ((flow === 'auto' || flow === 'scroll') && box.clientHeight > 0) return box;
    }
    return document.body;
  }
  // 新字冒出来以后，她要点的东西要是正好被压在底边的那一条盖住了，替她把正文往上送一截，刚好够它露出来
  // （底下垫出来的那一截就是留给这个用的）。还远在窗口底下的不管：那是她自己要往下读的。
  let revealUntil = 0; // 新字出来以后盯到什么时候：按钮常常比字晚一两秒才冒出来
  let sentUp = null; // 上一回送的是谁、送之前它在哪儿
  function reveal() {
    if (window.top !== window || !window.__coplayStrip) return;
    const bar = window.__coplayStrip.rect();
    if (!bar || bar.y < window.innerHeight / 2) return; // 那一条不在底边，挡不着
    const tail = storyTail();
    if (!tail) return;
    const rect = tail.getBoundingClientRect();
    const over = rect.bottom - (bar.y - 12);
    if (over <= 0 || rect.top >= window.innerHeight) return;
    // 上一回送过它，它却没挪窝：再送也是白送，只会把正文越送越远。记下来，以后不追它。
    if (sentUp && sentUp.tail === tail && Math.abs(sentUp.bottom - rect.bottom) < 2) { stuck.add(tail); sentUp = null; return; }
    sentUp = { tail, bottom: rect.bottom };
    const box = scrollerOf(tail);
    (box === document.body ? window : box).scrollBy({ top: over, behavior: 'smooth' });
  }

  let known = new Set(); // 上回读的时候页面上有的那些行：只递新冒出来的
  let readingPage = false;
  let readAgain = false;
  async function deliverText(page) {
    reading += 1;
    tellTop({ reading: true });
    try {
      await post('/read', JSON.stringify(page), 'application/json');
    } catch { /* 小门没应，这一段就漏了 */ } finally {
      reading -= 1;
      tellTop({ reading: reading > 0 });
    }
  }
  // 等字停稳（有的游戏字是一个一个往外蹦的），把新冒出来的那几行递了。读的过程中她又动了，就从头再等。
  async function readPage() {
    if (readingPage) { readAgain = true; return; }
    readingPage = true;
    try {
      do {
        readAgain = false;
        await sleep(SETTLE);
        if (readAgain) continue;
        if (!textGame()) break;
        let now = pageNow();
        for (let attempt = 0; attempt < TRIES && !readAgain; attempt += 1) {
          await sleep(GAP);
          if (readAgain) break;
          const next = pageNow();
          const calm = next.lines.join('\n') === now.lines.join('\n');
          now = next;
          if (calm) break;
        }
        if (readAgain) continue;
        const fresh = now.lines.filter(line => !known.has(line));
        known = new Set(now.lines);
        if (fresh.length) {
          deliverText({ text: fresh.join('\n').slice(0, 6000), links: now.links });
          revealUntil = Date.now() + 6000;
          setTimeout(reveal, 100);
        }
      } while (readAgain);
    } finally {
      readingPage = false;
    }
  }
  // 她点了一下：点的要是一个链接、按钮，先把它上面的字递过去（屏幕上正有选项在等的话，小门就知道她选了哪条），再去读新冒出来的字。
  function onTextMove(event) {
    const path = event.composedPath ? event.composedPath() : [];
    if (path.some(node => node && node.id === 'coplay-strip')) return; // 在那一条上点、打字，不算玩游戏
    if (!textGame()) return;
    if (event.type === 'click') {
      const hit = path.find(node => node && node.matches && node.matches(CLICKABLE));
      const label = hit ? labelOf(hit) : '';
      if (label && label.length <= 200) post('/picked', label, 'text/plain; charset=utf-8').catch(() => {});
    }
    readPage();
  }
  for (const type of ['click', 'keydown']) window.addEventListener(type, onTextMove, { capture: true, passive: true });
  // 字自己往下走的游戏（定时出字、自动翻页）没有人点：隔一会儿瞄一眼，有新字才递。读字不花钱，花钱的只有递出去的那一下。
  setInterval(() => { if (!document.hidden && !readingPage && textGame()) readPage(); }, 1500);

  // 这一层要是装在别人的内嵌框里：把游戏画布在这一层里的位置告诉最外面，那一条好贴着画面放，而不是贴着整个内嵌框
  // （手机上游戏站常把内嵌框铺满整屏，画面只占中间一条，上下全是空地）。
  if (window.top !== window) {
    let told = '';
    setInterval(() => {
      const found = findCanvas();
      const shown = found ? liveRect(found.rect) : textGame() ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight } : null;
      const spot = shown
        ? { x: shown.left, y: shown.top, width: shown.right - shown.left, height: shown.bottom - shown.top, viewWidth: window.innerWidth, viewHeight: window.innerHeight }
        : null;
      const now = spot ? Object.values(spot).map(Math.round).join(',') : '';
      if (now === told) return;
      told = now;
      tellTop({ canvas: spot });
    }, 500);
    return;
  }

  // 三、最外面那一层：管那一条，跟小门来回传话。
  window.coplaySay = text => { post('/tell', String(text || '').trim().slice(0, 300), 'text/plain; charset=utf-8').catch(() => {}); };
  let someoneReading = false;
  let thinking = false;
  const inner = new Map(); // 哪个内嵌框里有游戏的画布，画布在它里面的什么位置
  const mark = () => { if (window.__coplayStrip) window.__coplayStrip.status({ reading: someoneReading, thinking }); };
  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || data.coplay !== 1) return;
    if ('canvas' in data && event.source) { if (data.canvas) inner.set(event.source, data.canvas); else inner.delete(event.source); }
    if ('reading' in data) { someoneReading = Boolean(data.reading); mark(); }
  });
  // 游戏那一块在窗口里的什么位置（那一条照这个摆）：这一层自己的画布，或者报过到的内嵌框里的那块画布。还没有游戏就是 null，条先不出来。
  window.__coplayFindStage = () => {
    const view = { viewWidth: window.innerWidth, viewHeight: window.innerHeight, scrollX: window.scrollX, scrollY: window.scrollY };
    const fit = (left, top, right, bottom) => {
      const x = Math.max(0, left);
      const y = Math.max(0, top);
      const width = Math.min(view.viewWidth, right) - x;
      const height = Math.min(view.viewHeight, bottom) - y;
      return width >= 150 && height >= 100 ? Object.assign({ x, y, width, height }, view) : null;
    };
    const own = findCanvas();
    if (own) {
      const shown = liveRect(own.rect);
      return shown ? fit(shown.left, shown.top, shown.right, shown.bottom) : null;
    }
    for (const frame of document.querySelectorAll('iframe')) {
      const spot = inner.get(frame.contentWindow);
      if (!spot) continue;
      const rect = frame.getBoundingClientRect();
      if (rect.width < 50 || rect.height < 50) continue;
      const sx = rect.width / (spot.viewWidth || rect.width);
      const sy = rect.height / (spot.viewHeight || rect.height);
      const left = rect.left + spot.x * sx;
      const top = rect.top + spot.y * sy;
      const found = fit(left, top, left + spot.width * sx, top + spot.height * sy);
      if (found) return found;
    }
    // 字写在网页里的游戏：没有画面可贴，那一条压在窗口边上，跟正文那一栏一样宽。
    // 平常压在底边；底边那一截有字、有按钮，顶上却空着的时候（字居中排的游戏就是这样），它挪到顶上去，不挡她要点的东西。
    if (textGame()) {
      const column = document.querySelector('tw-story, tw-passage, #passages, #story, .passage, main, article') || document.body;
      const rect = column.getBoundingClientRect();
      const left = Math.max(0, rect.left);
      const wide = Math.min(view.viewWidth, rect.right) - left;
      const x = wide >= 240 ? left : 0;
      const width = wide >= 240 ? wide : view.viewWidth;
      const tall = stripHeight();
      return textSide === 'top'
        ? Object.assign({ x, y: tall + 16, width, height: Math.max(100, view.viewHeight - tall - 16) }, view)
        : Object.assign({ x, y: 0, width, height: view.viewHeight }, view);
    }
    return null;
  };
  const stripHeight = () => { const bar = window.__coplayStrip && window.__coplayStrip.rect(); return bar ? Math.ceil(bar.height) : 170; };
  // 窗口里从 top 到 bottom 这一截有没有她要看、要点的东西：撒几排点下去，看每个点底下最上面那个元素（那一条自己不算）是不是字或者按钮。
  function busy(top, bottom) {
    const host = document.getElementById('coplay-strip');
    const rows = Math.max(4, Math.ceil((bottom - top) / 14)); // 一行字十几个像素高：点撒得再稀，就会从两条选项中间的缝里漏过去
    for (let row = 0; row < rows; row += 1) {
      for (let col = 1; col <= 5; col += 1) {
        const x = (window.innerWidth * col) / 6;
        const y = top + ((bottom - top) * (row + 0.5)) / rows;
        const under = document.elementsFromPoint(x, y).find(element => element !== host);
        if (!under || under === document.body || under === document.documentElement) continue;
        if (under.closest(CLICKABLE)) return true;
        for (const node of under.childNodes) if (node.nodeType === 3 && node.textContent.trim()) return true;
      }
    }
    return false;
  }
  // 那一条待在哪一边。压在底边的时候，给正文滚动的那个框（多半是整页，有的游戏是页面里一个自己会滚的框）
  // 底下垫出它那么高的一截，正文最后几行和选项才滚得上来。
  let textSide = 'bottom';
  let cushion = null; // 垫了底的那个框，和它原来的样子
  setInterval(() => {
    if (!document.body) return;
    const on = Boolean(window.__coplayStrip && textGame());
    if (on) {
      const tall = stripHeight();
      const low = busy(window.innerHeight - tall - 12, window.innerHeight);
      const high = busy(0, tall + 22);
      if (textSide === 'bottom' && low && !high) textSide = 'top';
      else if (textSide === 'top' && high && !low) textSide = 'bottom';
    }
    const need = on && textSide === 'bottom' ? stripHeight() + 20 : 0;
    // 垫在哪个框上：照她要点的那个东西找；这一刻页面上没有可点的（正在换页），就先不挪，免得正文跟着跳。
    const tail = need ? storyTail() : null;
    const box = !need ? null : tail ? scrollerOf(tail) : cushion && cushion.box.isConnected ? cushion.box : document.body;
    if (cushion && (cushion.box !== box || cushion.need !== need)) {
      cushion.box.style.paddingBottom = cushion.own;
      cushion = null;
    }
    if (box && !cushion) {
      const own = box.style.paddingBottom;
      const base = parseFloat(getComputedStyle(box).paddingBottom) || 0;
      box.style.paddingBottom = `${base + need}px`;
      cushion = { box, own, need };
    }
    if (on && Date.now() < revealUntil) reveal();
  }, 1000);
  if (solo) return; // 没有小门，也就没有他的话要取
  (async () => {
    let after = 0;
    let state = -1;
    let first = true;
    // 小门没有新话的时候会憋二十五秒再回。等到四十秒还没动静，多半是这一趟断了：掐掉重取。
    // 她锁屏回来、从别的应用切回来的那一下也掐一回，他在这段工夫里说的话马上就补上。
    const holding = { control: null, kicked: false };
    document.addEventListener('visibilitychange', () => { if (!document.hidden && holding.control) { holding.kicked = true; holding.control.abort(); } });
    for (;;) {
      try {
        const response = await send(`${door}/words?after=${after}&state=${state}${first ? '' : '&wait=1'}`, { headers: { 'x-door-key': key } }, patience, holding);
        if (!response.ok) throw new Error(String(response.status));
        const told = await response.json();
        if (Number.isFinite(told.state)) state = told.state;
        if (thinking !== Boolean(told.thinking)) { thinking = Boolean(told.thinking); mark(); }
        const items = told.items || [];
        if (items.length) {
          after = items[items.length - 1].seq;
          // 头一回把最近三句贴上；之后只贴他的——她自己的话，打完那一下条上已经有了。
          const show = first ? items.slice(-3) : items.filter(item => item.who !== 'her');
          if (show.length && window.__coplayStrip) window.__coplayStrip.show(show);
        }
        first = false;
      } catch {
        await sleep(holding.kicked ? 300 : 3000);
        holding.kicked = false;
      }
    }
  })();
}

// 一段可以直接在页面里跑的代码：眼睛先进门（它要赶在游戏之前），再种那一条。
// 那一条照着 window.__coplayFindStage 摆，这个由眼睛在最外面那一层备好（它清楚游戏的画布到底在哪儿，不用像从外面看那样猜）。
export function pageScript(config) {
  const doorAt = String(config.door || '').replace(/\/$/, '');
  return `(() => {
  // 小门自己的安装页上不干活，只留一个记号：那一页靠它知道脚本已经装上了、装的是哪一版。
  if (${JSON.stringify(doorAt)} && location.href.indexOf(${JSON.stringify(`${doorAt}/install/`)}) === 0) { window.__coplayInstalled = ${JSON.stringify(SCRIPT_VERSION)}; return; }
  (${pageEye.toString()})(${JSON.stringify({ door: config.door, key: config.key, patience: config.patience })});
  (${plantStrip.toString()})();
})();`;
}

// 小门的转手框：眼睛所在的网页不许自己的脚本往别处发东西时，把要发的交到这儿，由这儿替它发给小门。只替小门自己这个地址转手。
export const RELAY_PAGE = `<!doctype html>
<meta charset="utf-8">
<title>coplay</title>
<script>
addEventListener('message', async event => {
  const ask = event.data;
  if (!ask || ask.coplayRelay !== 1 || !event.source) return;
  const back = answer => event.source.postMessage(Object.assign({ coplayRelay: 2, id: ask.id }, answer), '*');
  try {
    const target = new URL(String(ask.url || ''), location.href);
    if (target.origin !== location.origin) throw new Error('只替小门自己转手');
    const method = ask.method || 'GET';
    const response = await fetch(target, { method, headers: ask.headers || {}, body: method === 'GET' ? undefined : ask.body });
    back({ ok: response.ok, status: response.status, text: await response.text() });
  } catch (error) {
    back({ error: String((error && error.message) || error) });
  }
});
parent.postMessage({ coplayRelay: 0 }, '*');
</script>
`;

// 游戏站的网址写在这儿。游戏本体要是装在另一个域名的内嵌框里，那个域名也得写上。
export const DEFAULT_MATCHES = ['*://*.itch.io/*', '*://*.itch.zone/*', '*://avg.163.com/*', '*://*.3000.com/*', '*://*.66rpg.com/*'];

// 脚本的版本号。脚本扩展靠它认新旧；安装页也拿它跟装着的那一份比。
export const SCRIPT_VERSION = '0.3.5';

// 包成一份能装进脚本扩展的脚本。
export function buildUserscript({ door, key, matches = DEFAULT_MATCHES, name = '一起玩' }) {
  const head = [
    '// ==UserScript==',
    `// @name        ${name}`,
    '// @description 在网页文字游戏旁边放一条：他看得见你玩到哪儿，把话说在你眼前',
    `// @version     ${SCRIPT_VERSION}`,
    ...matches.map(match => `// @match       ${match}`),
    // 小门自己的安装页：脚本在那儿只留个记号（用 @include，因为门牌可能带端口，@match 不认端口）
    `// @include     ${String(door || '').replace(/\/$/, '')}/install/*`,
    '// @run-at      document-start',
    '// @inject-into page',
    '// @grant       none',
    '// ==/UserScript==',
  ];
  return `${head.join('\n')}\n\n${pageScript({ door, key })}\n`;
}
