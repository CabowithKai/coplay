// 她自己当小门：给住在官方聊天窗口里的那一位（claude.ai、ChatGPT 的网页和 App）用。
// 那样的他，小门叫不到；她多半也只有一部手机，没有地方装小门。这一份脚本把小门干的活搬进了她手机的浏览器里：
//   眼睛还是那只眼睛（page-eye.mjs），照旧看她玩到了哪儿；
//   画在画面上的字，由这里直接去敲认字的接口（地址、钥匙、模型名她自己填一回）；写在网页里的字直接读，不用接口；
//   认出来的字记在一本账上，筛掉重复的；页面角上有一颗小按钮，点一下，把还没给他看的那一段复制走，她贴进聊天窗口。
// 没有那一条便签：他的话回在聊天窗口里，所以游戏可以满屏玩。
// 钥匙存在脚本扩展自己的格子里，去敲接口也走脚本扩展的通道：游戏网站的脚本读不到钥匙，网站的规矩也拦不住。
// 做出脚本文件：node eyes/solo.mjs   （写到 solo/coplay-solo.user.js）
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBook } from '../door/ledger.mjs';
import { DEFAULT_MATCHES, pageEye } from './page-eye.mjs';
import { EXTRACT_PROMPT, fixName, matchChoice, parseOutput, tidy, whichPrompt } from './prompt.mjs';

// 这一份脚本自己的版本号。脚本扩展靠它认新旧：改了这个文件、或者改了眼睛，都要往上加，装着旧版的人才收得到新的。
export const SOLO_VERSION = '0.1.0';
// 发出去的那一份放在哪儿。写进脚本头里，脚本扩展以后就从这儿取新版：
// 它先看那份只有头的小文件（.meta.js）里的版本号，比装着的新，再去取整份脚本。
export const SOLO_HOME = 'https://raw.githubusercontent.com/CabowithKai/coplay/main/solo/coplay-solo.user.js';
export const SOLO_META = SOLO_HOME.replace(/\.user\.js$/, '.meta.js');

// 要在“页面自己那一层”里做的两件事（这份脚本住在脚本扩展的那一层，改不到页面自己用的东西）：
// 叫显卡画的画布画完别擦，不然过后只抠得到白纸；替易次元的电脑站答一句“不是触摸屏”。
export function pageHooks() {
  if (window.__coplayHooks) return;
  window.__coplayHooks = true;
  try {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function getContext(type, attributes) {
      if (!/^(webgl|experimental-webgl)/.test(String(type))) return original.call(this, type, attributes);
      try { this.setAttribute('data-coplay-kept', '1'); } catch { /* 记号留不上就算了 */ }
      return original.call(this, type, Object.assign({}, attributes, { preserveDrawingBuffer: true }));
    };
  } catch { /* 改不了就算了，眼睛有退路 */ }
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
}

// 替身小门。整个塞进脚本里跑；parseOutput、whichPrompt、matchChoice、createBook 这几样跟它摆在同一个屋檐下（见 soloScript）。
// kit：{ prompt: 认字用的那段话, preset: 她还没填接口时先用的那一份（只在试验里用，发出去的那份脚本里没有） }
export function soloCore(kit) {
  if (window.__coplaySolo) return;
  const isTop = window.top === window;
  const flat = text => String(text).replace(/\s+/g, '');
  const tellTop = message => { try { window.top.postMessage(Object.assign({ coplay: 1 }, message), '*'); } catch { /* 够不着最外面那一层 */ } };

  // 脚本扩展给的几样本事。各家的叫法不一样（GM.getValue、GM_getValue），都认；一样都没有的时候（只在验收里）退回网页自己的。
  /* global GM, GM_getValue, GM_setValue, GM_xmlhttpRequest, GM_setClipboard */
  const G = typeof GM !== 'undefined' && GM ? GM : {};
  const gm = {
    get: G.getValue ? name => G.getValue(name, null) : typeof GM_getValue === 'function' ? async name => GM_getValue(name, null) : null,
    set: G.setValue ? (name, value) => G.setValue(name, value) : typeof GM_setValue === 'function' ? async (name, value) => GM_setValue(name, value) : null,
    knock: G.xmlHttpRequest ? details => G.xmlHttpRequest(details) : typeof GM_xmlhttpRequest === 'function' ? details => GM_xmlhttpRequest(details) : null,
    copy: G.setClipboard ? text => G.setClipboard(text) : typeof GM_setClipboard === 'function' ? async text => GM_setClipboard(text) : null,
  };

  // 存东西的格子：脚本扩展的（各个网站共用一份，网站自己读不到）。
  const store = {
    async get(name) {
      try {
        const value = gm.get ? await gm.get(name) : window.localStorage.getItem(name);
        return value === undefined ? null : value;
      } catch { return null; }
    },
    async set(name, value) { try { if (gm.set) await gm.set(name, value); else window.localStorage.setItem(name, value); } catch { /* 存不上就算了 */ } },
  };

  // 认字的接口：地址、钥匙、模型名，三样齐了才算有。
  const CONFIG = 'coplay-solo-config';
  const filled = async () => { try { const raw = await store.get(CONFIG); return (raw && JSON.parse(raw)) || {}; } catch { return {}; } };
  let cached = { at: 0, value: null };
  async function config() {
    if (Date.now() - cached.at < 3000) return cached.value;
    const got = await filled();
    let value = got.base && got.key && got.model ? got : null;
    if (!value && kit.preset && kit.preset.base) value = kit.preset;
    cached = { at: Date.now(), value };
    return value;
  }

  // 去敲接口。content 是交给模型的那几样（一段话，外加一张图）。
  let limitName = 'max_tokens'; // “最多回多少字”这个数叫什么名字
  function once(cfg, content, maxTokens) {
    const base = String(cfg.base).replace(/\/+$/, '');
    const url = cfg.url || (/\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`); // url：试验时点名整条地址
    const body = JSON.stringify({ model: cfg.model, [limitName]: maxTokens, messages: [{ role: 'user', content }] });
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` };
    const read = (text, status) => {
      let data;
      try { data = JSON.parse(text); } catch { throw new Error(`接口回来的不是能读的东西${status ? `（${status}）` : ''}，看看地址填对没有`); }
      if (data && data.error) throw new Error(`接口报错：${(typeof data.error === 'string' ? data.error : data.error.message || data.error.code) || '没说原因'}`);
      const first = data && Array.isArray(data.choices) ? data.choices[0] : null;
      if (!first) throw new Error('接口回来的东西不对，看看地址填对没有');
      const said = first.message && first.message.content;
      return typeof said === 'string' ? said : Array.isArray(said) ? said.map(part => (part && part.text) || '').join('') : '';
    };
    const failed = new Error('接口没敲通，看看地址和网络');
    if (gm.knock) {
      return new Promise((resolve, reject) => {
        try {
          const sent = gm.knock({
            method: 'POST', url, headers, data: body, timeout: 60000,
            onload: answer => { try { resolve(read(answer.responseText, answer.status)); } catch (error) { reject(error); } },
            onerror: () => reject(failed),
            ontimeout: () => reject(new Error('接口等太久没回')),
          });
          if (sent && typeof sent.catch === 'function') sent.catch(() => reject(failed));
        } catch { reject(failed); }
      });
    }
    return fetch(url, { method: 'POST', headers, body }).then(async answer => read(await answer.text(), answer.status), () => { throw failed; });
  }
  // 有的模型不认 max_tokens，要叫 max_completion_tokens：头一回被这么退回来就换个名字再敲，之后一直用新的。
  async function knock(cfg, content, maxTokens) {
    try { return await once(cfg, content, maxTokens); } catch (error) {
      if (limitName !== 'max_tokens' || !/max_completion_tokens/.test(String(error && error.message))) throw error;
      limitName = 'max_completion_tokens';
      return once(cfg, content, maxTokens);
    }
  }
  const toDataUrl = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('图读不出来'));
    reader.readAsDataURL(blob);
  });

  // —— 有游戏的那一层：认字，认她选了哪条 ——
  let menu = null; // 屏幕上正等她选的那一屏选项：{ choices, picked, gone }
  const recent = []; // 最近认出来的几行，给模型当前情
  let line = Promise.resolve(); // 一屏一屏排着队记，先后不乱
  let handBook = null; // 最外面那一层收字的手（在下面）
  function give(lines) {
    if (!lines.length) return;
    recent.push(...lines);
    while (recent.length > 6) recent.shift();
    if (isTop) handBook(lines); else tellTop({ soloLines: lines });
  }
  const trouble = error => {
    const words = String((error && error.message) || error).slice(0, 90);
    if (isTop) window.__coplaySolo.say(words); else tellTop({ soloTrouble: words });
  };
  // 这一屏要是摆出了两条以上的选项，记着，等她点；选项出过以后又过了两屏新字，就当它过去了。
  function seeMenu(lines) {
    const choices = lines.filter(text => /^选项[：:]/.test(text)).map(text => text.replace(/^选项[：:]\s*/, ''));
    if (choices.length > 1) {
      if (!menu || menu.picked || menu.choices.join('\n') !== choices.join('\n')) menu = { choices, picked: false, gone: 0 };
      else menu.gone = 0;
    } else if (menu && lines.length) {
      menu.gone += 1;
      if (menu.gone >= 2) menu = null;
    }
  }

  // 接口还没填的时候眼睛递来的最后一屏先留着：眼睛当它递过了，不会再递第二回；等她填好了补认，不然开头这一屏就漏了。
  let held = null;
  let holding = null;
  function hold(blob) {
    held = { blob, until: Date.now() + 600000 };
    if (holding) return;
    holding = setInterval(async () => {
      if (held && Date.now() <= held.until) {
        cached.at = 0;
        if (!(await config()) || !held) return;
      }
      const kept = held;
      held = null;
      clearInterval(holding);
      holding = null;
      if (kept && Date.now() <= kept.until) snap(kept.blob);
    }, 2000);
  }

  // 眼睛递来一张画面：敲接口认字。
  async function snap(blob) {
    const cfg = await config();
    if (!cfg) { hold(blob); if (isTop) window.__coplaySolo.need(); else tellTop({ soloNeed: true }); return; }
    const prompt = kit.prompt + (recent.length ? `\n\n前情（最近几行，只用来判断是不是刚打出结局，不要抄进结果里）：\n${recent.join('\n')}` : '');
    const seeing = toDataUrl(blob).then(url => knock(cfg, [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url, detail: 'high' } }], 700));
    seeing.catch(() => {}); // 出错留给下面按顺序处理
    const done = line.then(async () => {
      const { lines } = parseOutput(await seeing);
      seeMenu(lines);
      give(lines);
    });
    line = done.catch(trouble);
    return line;
  }

  // 字写在网页里的游戏：眼睛把新冒出来的字和页面上可点的那些直接递过来，不用接口。
  // 可点的里面，去掉“存档、设置、继续”这一类，还剩两条以上，就当是摆给她挑的。
  const PLAIN = /^(重新开始|重来|撤销|返回|后退|存档|读档|保存|载入|设置|全屏|分享|菜单|继续|下一页|restart|undo|back|save|saves|load|settings|options|fullscreen|share|menu|continue|next|about|credits)$/i;
  function read(page) {
    const text = String((page && page.text) || '').slice(0, 8000);
    const links = (Array.isArray(page && page.links) ? page.links : []).map(link => String(link).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 40);
    if (!text.trim()) return line;
    line = line.then(() => {
      const story = links.filter(link => link.length <= 80 && !PLAIN.test(link));
      const choices = story.length > 1 ? story : [];
      // 按钮、链接自己的字不算正文。并排的几个按钮会连成一行，所以看的是“这一行去掉所有按钮上的字以后还剩不剩东西”。
      const labels = links.map(flat).filter(Boolean).sort((a, b) => b.length - a.length);
      const onlyLabels = row => {
        let rest = flat(row);
        for (const label of labels) rest = rest.split(label).join('');
        return !rest.replace(/[|·•/\\,，、。.:：;；()（）[\]<>«»‹›→←↑↓-]+/g, '');
      };
      const prose = text.split('\n').map(row => row.trim()).filter(row => row && !onlyLabels(row));
      const lines = [...prose, ...choices.map(choice => `选项：${choice}`)];
      seeMenu(lines);
      give(lines);
    }).catch(trouble);
    return line;
  }

  // 她点了一下。屏幕上正有选项在等，才去认她点的是哪条。
  async function picked(body, type) {
    if (/^text\//i.test(type || '')) {
      const label = flat(body);
      line = line.then(() => {
        if (!menu || menu.picked) return;
        const chosen = label && menu.choices.find(choice => flat(choice) === label);
        if (!chosen) return;
        menu.picked = true;
        give([`我选了：${chosen}`]);
      }).catch(() => {});
      return line;
    }
    const cfg = await config();
    if (!cfg) return line;
    line = line.then(async () => {
      if (!menu || menu.picked) return;
      const waiting = menu;
      const answer = await knock(cfg, [{ type: 'text', text: whichPrompt(waiting.choices) }, { type: 'image_url', image_url: { url: await toDataUrl(body), detail: 'high' } }], 700);
      const chosen = matchChoice(answer, waiting.choices);
      if (!chosen) return;
      waiting.picked = true;
      give([`我选了：${chosen}`]);
    }).catch(() => {});
    return line;
  }

  window.__coplaySolo = {
    // 眼睛原来递给小门的那几样，改递到这儿。
    post(where, body, type) {
      if (where === '/snap') return snap(body);
      if (where === '/read') { try { return read(JSON.parse(body)); } catch { return line; } }
      if (where === '/picked') return picked(body, type);
      return line;
    },
    say() {},
    need() {},
  };
  if (!isTop) return;

  // —— 最外面那一层：一本账，一颗按钮 ——
  const HEAD = '【游戏字幕】（我在玩文字游戏，下面是屏幕上新出现的字）';
  const BOOK = `coplay-solo-book:${location.host}${location.pathname}`; // 一个游戏一本账
  const SPOT = `coplay-solo-spot:${location.host}`; // 按钮被她拖到了哪儿，一个网站记一处
  const KEEP = 800; // 账只留最近这么多行，够筛重复用了
  let book = createBook();
  let spot = null; // { x, y }：按钮离看得见的那块窗口的右边、顶边各占几成；没拖过就是 null，待在右上角
  let ready = false;
  const loaded = (async () => {
    try {
      const raw = await store.get(BOOK);
      const old = raw ? JSON.parse(raw) : null;
      if (old && Array.isArray(old.entries)) book = createBook({ entries: old.entries, told: old.told });
    } catch { /* 旧账读不出来，就从新的一页开始 */ }
    try {
      const raw = await store.get(SPOT);
      const old = raw ? JSON.parse(raw) : null;
      if (old && Number.isFinite(old.x) && Number.isFinite(old.y)) spot = { x: old.x, y: old.y };
    } catch { /* 记不得就回右上角 */ }
    ready = true;
  })();
  let saving = null;
  const write = () => {
    saving = null;
    const dropped = Math.max(0, book.entries.length - KEEP);
    store.set(BOOK, JSON.stringify({ entries: book.entries.slice(-KEEP), told: Math.max(0, book.told - dropped) }));
  };
  const save = () => { clearTimeout(saving); saving = setTimeout(write, 400); };
  // 她抄完多半马上切去聊天窗口：页面一被盖住就把账落下，免得浏览器把这一页收走以后，下回又把抄过的当成新的。
  const flush = () => { if (saving) { clearTimeout(saving); write(); } };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

  const host = document.createElement('div');
  host.id = 'coplay-strip'; // 跟那一条用同一个名字：眼睛见了这个名字，就知道在它上面点不算玩游戏
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    .dock { position: fixed; z-index: 2147483647; display: none; flex-direction: column; align-items: flex-end; gap: 0.4em;
      font: 16px/1.4 "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; color: #3b2f25;
      -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
    .row { display: flex; gap: 0.35em; align-items: center; touch-action: none; }
    button { font: inherit; color: inherit; margin: 0; padding: 0.32em 0.8em; border: 0.09em solid #b9a283; border-radius: 999px; background: #f6efe1;
      box-shadow: 0 0.1em 0.5em rgba(70, 50, 30, 0.22); -webkit-tap-highlight-color: transparent; white-space: nowrap; cursor: pointer; }
    button.copy.empty { opacity: 0.62; }
    button.copy.busy::before { content: "· "; }
    button.small { padding: 0.32em 0.6em; font-size: 0.85em; }
    .note { display: none; max-width: 15em; padding: 0.45em 0.7em; border: 0.09em solid #c9b79a; border-radius: 0.6em; background: #fffaf0; font-size: 0.85em; }
    .note.on { display: block; }
    .panel { display: none; flex-direction: column; gap: 0.35em; width: 16em; max-width: 92vw; box-sizing: border-box; padding: 0.7em; border: 0.09em solid #b9a283;
      border-radius: 0.7em; background: #f6efe1; box-shadow: 0 0.12em 0.6em rgba(70, 50, 30, 0.22); touch-action: manipulation; }
    .panel.on { display: flex; }
    .panel label { font-size: 0.8em; color: #8a745a; }
    .panel input { font: inherit; color: inherit; width: 100%; box-sizing: border-box; padding: 0.35em 0.6em; border: 0.09em solid #c9b79a; border-radius: 0.5em;
      background: #fffaf0; outline: none; -webkit-user-select: text; user-select: text; }
    .panel p { margin: 0; font-size: 0.8em; color: #8a745a; }
    .panel .row { touch-action: manipulation; }
  </style>
  <div class="dock">
    <div class="row grip"><button class="copy empty">没有新的</button><button class="small gear">设置</button></div>
    <div class="note"></div>
    <div class="panel">
      <p>画在画面上的字要靠接口来认，填一回就行。字直接写在网页里的游戏不用填。</p>
      <label>接口地址（以 /v1 结尾的那一串）</label><input class="base" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="https://……/v1">
      <label>钥匙</label><input class="key" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false">
      <label>能看图的模型名</label><input class="model" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false">
      <div class="row"><button class="small save">存好</button><button class="small close">关上</button></div>
    </div>
  </div>`;
  const dock = root.querySelector('.dock');
  const grip = root.querySelector('.grip');
  const copy = root.querySelector('.copy');
  const note = root.querySelector('.note');
  const panel = root.querySelector('.panel');
  const fields = { base: root.querySelector('.base'), key: root.querySelector('.key'), model: root.querySelector('.model') };
  // 在按钮上点、在格子里打字，都到这儿为止，不往页面上传：有的游戏是在整张网页上听点击和按键的。
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click', 'dblclick', 'keydown', 'keyup', 'keypress']) {
    host.addEventListener(type, event => event.stopPropagation(), { passive: true });
  }

  let flash = ''; // 按钮上临时换的字
  let busy = false; // 正在认这一屏
  let last = ''; // 上一回抄走的那一段：她要是没贴成，再点一下还能抄一遍
  let staged = false; // 这一页上见没见过游戏：没见过、账上也没有新字的时候，按钮不出来（游戏站的店面上用不着它）
  let hush = null;
  // 手机上开着“访问电脑版”的时候，整张网页是缩小了塞进屏幕的，字要跟着放大回来。
  const shrink = () => Math.min(5, Math.max(1, window.innerWidth / ((window.screen && window.screen.width) || window.innerWidth)));
  // 眼下看得见的那块窗口（她把页面放大过的话，看得见的只是其中一块）。
  const sight = () => {
    const view = window.visualViewport;
    const wide = document.documentElement.clientWidth || window.innerWidth;
    return view
      ? { left: view.offsetLeft, top: view.offsetTop, width: view.width, height: view.height, wide }
      : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight, wide };
  };
  // 按钮种在哪儿：平常种在网页的正文上；游戏把自己的某一块放成了满屏，就种进那一块里去，不然满屏的时候看不见它。
  const home = () => {
    const full = document.fullscreenElement || document.webkitFullscreenElement;
    if (full && full !== document.documentElement && full !== document.body && !/^(CANVAS|VIDEO|IFRAME|IMG|OBJECT|EMBED)$/.test(full.tagName)) return full;
    return document.body;
  };
  const mount = () => { const where = home(); if (where && host.parentNode !== where) where.append(host); };
  function paint() {
    mount();
    const count = ready ? book.untold().length : 0;
    copy.textContent = flash || (count ? `抄给他 · ${count} 行` : '没有新的');
    copy.classList.toggle('empty', !count && !flash);
    copy.classList.toggle('busy', busy);
    if (!staged) { try { staged = Boolean(window.__coplayFindStage && window.__coplayFindStage()); } catch { /* 眼睛还没备好 */ } }
    const shown = staged || count > 0 || panel.classList.contains('on') || note.classList.contains('on');
    dock.style.display = shown ? 'flex' : 'none';
    if (!shown) return;
    // 钉在眼下看得见的那块窗口里：没拖过就在右上角，拖过就在她放的地方（整个放不下的时候往里收，不让它掉到窗口外面）。
    const size = Math.ceil(16 * shrink());
    dock.style.fontSize = `${size}px`;
    const now = sight();
    const box = dock.getBoundingClientRect();
    const right = Math.max(0, Math.min(spot ? spot.x * now.width : size * 0.6, now.width - box.width));
    const top = Math.max(0, Math.min(spot ? spot.y * now.height : size * 0.6, now.height - box.height));
    dock.style.top = `${now.top + top}px`;
    dock.style.right = `${Math.max(0, now.wide - (now.left + now.width)) + right}px`;
  }
  function say(words, ms = 6000) {
    note.textContent = words;
    note.classList.add('on');
    clearTimeout(hush);
    hush = setTimeout(() => { note.classList.remove('on'); paint(); }, ms);
    paint();
  }

  handBook = async lines => {
    await loaded;
    if (book.add(lines).length) { save(); paint(); }
  };
  window.__coplaySolo.say = say;
  let asked = false;
  window.__coplaySolo.need = () => {
    if (asked) return;
    asked = true;
    say('这个游戏的字是画在画面上的，要先填认字的接口：点“设置”。', 12000);
  };
  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || data.coplay !== 1) return;
    if (Array.isArray(data.soloLines)) handBook(data.soloLines.map(String).slice(0, 80));
    if (data.soloNeed) window.__coplaySolo.need();
    if (data.soloTrouble) say(String(data.soloTrouble).slice(0, 90));
    if ('reading' in data) { busy = Boolean(data.reading); paint(); }
  });

  // 按钮挡着她要点的东西：按住拖到别处去。放在哪儿记着，下回还在那儿。
  let drag = null;
  let draggedAt = 0;
  const justDragged = () => Date.now() - draggedAt < 400; // 拖完松手的那一下不算点
  grip.addEventListener('pointerdown', event => {
    if (event.button) return;
    const box = dock.getBoundingClientRect();
    const now = sight();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, right: now.left + now.width - box.right, top: box.top - now.top, moved: false };
  });
  // 手一拖就离开按钮了，所以“挪”和“松手”是在整个窗口上听的。
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 10 * shrink()) return; // 手指点下去总会晃一点，晃这么一点不算拖
      drag.moved = true;
      try { grip.setPointerCapture(drag.id); } catch { /* 抓不住就算了，手指还在按钮上就照样跟着走 */ }
    }
    const now = sight();
    spot = { x: (drag.right - dx) / now.width, y: (drag.top + dy) / now.height };
    paint();
  }, true);
  const drop = event => {
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.moved) {
      draggedAt = Date.now();
      spot = { x: Math.min(1, Math.max(0, spot.x)), y: Math.min(1, Math.max(0, spot.y)) };
      store.set(SPOT, JSON.stringify(spot));
    }
    drag = null;
  };
  window.addEventListener('pointerup', drop, true);
  window.addEventListener('pointercancel', drop, true);

  async function toClipboard(text) {
    // 头一条路得在她点下去的那一下里走，前面不能等别的东西。
    try { await navigator.clipboard.writeText(text); return; } catch { /* 这条路不通，换下一条 */ }
    try { if (gm.copy && (await gm.copy(text)) !== false) return; } catch { /* 脚本扩展也没放成，换老办法 */ }
    const box = document.createElement('textarea');
    box.value = text;
    box.style.cssText = 'position:fixed;left:-99px;top:0;opacity:0;';
    root.append(box);
    box.select();
    box.setSelectionRange(0, text.length);
    const done = document.execCommand('copy');
    box.remove();
    if (!done) throw new Error('没复制成');
  }
  copy.addEventListener('click', () => {
    if (justDragged() || !ready) return;
    const upto = book.entries.length; // 抄到账上的第几行：复制的工夫里又认出来的新字，不算在这一回里
    const lines = book.untold();
    const text = lines.length ? `${HEAD}\n${lines.join('\n')}` : last;
    if (!text) { say('还没有新的剧情，玩几屏再来。', 3000); return; }
    toClipboard(text).then(() => {
      if (lines.length) { last = text; book.markTold(upto); save(); }
      flash = !lines.length ? '上一段又抄了一遍' : busy ? '抄好了，还有一屏在认' : '抄好了，去贴给他';
      paint();
      setTimeout(() => { flash = ''; paint(); }, 2500);
    }, () => say('没复制成，再点一次试试。', 4000));
  });
  root.querySelector('.gear').addEventListener('click', async () => {
    if (justDragged()) return;
    if (panel.classList.toggle('on')) {
      const now = await filled();
      fields.base.value = now.base || '';
      fields.model.value = now.model || '';
      // 钥匙填过就不再摆出来（她可能正截着图问人）；格子空着存，用的还是原来那把。
      fields.key.value = '';
      fields.key.placeholder = now.key ? '已经填过了，要换才用再填' : '';
    }
    paint();
  });
  root.querySelector('.close').addEventListener('click', () => { panel.classList.remove('on'); paint(); });
  root.querySelector('.save').addEventListener('click', async () => {
    const before = await filled();
    const next = { base: fields.base.value.trim(), key: fields.key.value.trim() || before.key || '', model: fields.model.value.trim() };
    await store.set(CONFIG, JSON.stringify(next));
    cached.at = 0;
    asked = false;
    const cfg = await config();
    if (!cfg) { say('三样没填全，画在画面上的字还认不了。', 6000); return; }
    // 存好就当场敲一下，通不通马上知道，不用玩了半天才发现字没认上。
    say('存好了，正在试接口……', 60000);
    try {
      await knock(cfg, [{ type: 'text', text: '只回一个字：好' }], 50);
      panel.classList.remove('on');
      say('接口通了。接着玩，新的一屏就会去认。', 6000);
    } catch (error) {
      say(`接口没通。${String((error && error.message) || error).slice(0, 90)}`, 15000);
    }
  });

  if (!document.body) window.addEventListener('DOMContentLoaded', paint);
  loaded.then(paint);
  setInterval(paint, 500);
  window.addEventListener('resize', paint);
  if (window.visualViewport) for (const type of ['resize', 'scroll']) window.visualViewport.addEventListener(type, paint);
  for (const type of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(type, paint);
}

// 一段可以直接跑的代码：先在页面那一层留下那两个钩子，再请替身小门进门，最后是眼睛。
export function soloScript(extra = {}) {
  return `(() => {
  try {
    const hooks = document.createElement('script');
    hooks.textContent = ${JSON.stringify(`(${pageHooks.toString()})();`)};
    (document.documentElement || document.head || document).appendChild(hooks);
    hooks.remove();
  } catch (error) { /* 页面不许塞脚本：那两个钩子就没有，眼睛还有退路 */ }
  ${fixName.toString()}
  ${tidy.toString()}
  ${parseOutput.toString()}
  ${whichPrompt.toString()}
  ${matchChoice.toString()}
  ${createBook.toString()}
  (${soloCore.toString()})(${JSON.stringify({ prompt: EXTRACT_PROMPT, ...extra })});
  (${pageEye.toString()})({ solo: true });
})();`;
}

// 包成一份能装进脚本扩展的脚本。里面没有任何人的地址和钥匙，谁装都是同一份。
// home：以后去哪儿取新版；试验用的那一份传空的，不让它自己去换。
export function soloHead({ matches = DEFAULT_MATCHES, name = '一起玩·抄给他', home = SOLO_HOME } = {}) {
  return [
    '// ==UserScript==',
    `// @name        ${name}`,
    '// @namespace   https://github.com/CabowithKai/coplay',
    '// @description 把网页文字游戏里的剧情理成字，点一下复制，贴给聊天窗口里的他',
    `// @version     ${SOLO_VERSION}`,
    ...matches.map(match => `// @match       ${match}`),
    '// @run-at      document-start',
    '// @inject-into content',
    // 要的本事：只写各家脚本扩展都认的那种叫法
    ...['GM.getValue', 'GM.setValue', 'GM.xmlHttpRequest', 'GM.setClipboard'].map(grant => `// @grant       ${grant}`),
    '// @connect     *',
    ...(home ? [`// @downloadURL ${home}`, `// @updateURL   ${home.replace(/\.user\.js$/, '.meta.js')}`] : []),
    '// ==/UserScript==',
  ].join('\n');
}
export function buildSoloUserscript({ preset, ...head } = {}) {
  return `${soloHead(head)}\n\n${soloScript(preset ? { preset } : {})}\n`;
}

export const SOLO_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'solo', 'coplay-solo.user.js');

export const SOLO_META_FILE = SOLO_FILE.replace(/\.user\.js$/, '.meta.js');

if (import.meta.url === `file://${process.argv[1]}`) {
  await mkdir(path.dirname(SOLO_FILE), { recursive: true });
  await writeFile(SOLO_FILE, buildSoloUserscript());
  await writeFile(SOLO_META_FILE, `${soloHead()}\n`);
  console.log(`写好了：${path.relative(process.cwd(), SOLO_FILE)} 和只有头的 ${path.basename(SOLO_META_FILE)}`);
}
