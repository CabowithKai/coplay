// ==UserScript==
// @name        一起玩·抄给他
// @namespace   https://github.com/CabowithKai/coplay
// @description 把网页文字游戏里的剧情理成字，点一下复制，贴给聊天窗口里的他
// @version     0.1.0
// @match       *://*.itch.io/*
// @match       *://*.itch.zone/*
// @match       *://avg.163.com/*
// @match       *://*.3000.com/*
// @match       *://*.66rpg.com/*
// @run-at      document-start
// @inject-into content
// @grant       GM.getValue
// @grant       GM.setValue
// @grant       GM.xmlHttpRequest
// @grant       GM.setClipboard
// @connect     *
// @downloadURL https://raw.githubusercontent.com/CabowithKai/coplay/main/solo/coplay-solo.user.js
// @updateURL   https://raw.githubusercontent.com/CabowithKai/coplay/main/solo/coplay-solo.meta.js
// ==/UserScript==

(() => {
  try {
    const hooks = document.createElement('script');
    hooks.textContent = "(function pageHooks() {\n  if (window.__coplayHooks) return;\n  window.__coplayHooks = true;\n  try {\n    const original = HTMLCanvasElement.prototype.getContext;\n    HTMLCanvasElement.prototype.getContext = function getContext(type, attributes) {\n      if (!/^(webgl|experimental-webgl)/.test(String(type))) return original.call(this, type, attributes);\n      try { this.setAttribute('data-coplay-kept', '1'); } catch { /* 记号留不上就算了 */ }\n      return original.call(this, type, Object.assign({}, attributes, { preserveDrawingBuffer: true }));\n    };\n  } catch { /* 改不了就算了，眼睛有退路 */ }\n  if (/(^|\\.)avg\\.163\\.com$/i.test(location.hostname) && !/^\\/m(\\/|$)/.test(location.pathname)) {\n    try {\n      const ask = window.matchMedia.bind(window);\n      window.matchMedia = query => {\n        const answer = ask(query);\n        if (!/pointer:\\s*coarse|hover:\\s*none/i.test(String(query))) return answer;\n        return new Proxy(answer, { get: (real, name) => (name === 'matches' ? false : typeof real[name] === 'function' ? real[name].bind(real) : real[name]) });\n      };\n    } catch { /* 改不了就照它原来的样子 */ }\n  }\n})();";
    (document.documentElement || document.head || document).appendChild(hooks);
    hooks.remove();
  } catch (error) { /* 页面不许塞脚本：那两个钩子就没有，眼睛还有退路 */ }
  function fixName(line) {
  const match = line.match(/^([^：:]{1,12})[：:](.*)$/);
  if (!match) return line;
  const marks = (match[1].match(/[?？]/g) || []).length;
  if (marks >= 2 && match[1].length - marks <= 1) return `？？？：${match[2].trim()}`;
  return line;
}
  function tidy(text) {
  const lines = String(text || '').split('\n').map(line => fixName(line.trim())).filter(Boolean);
  if (lines.length === 1 && /^[无無][。.]?$/.test(lines[0])) return [];
  return lines;
}
  function parseOutput(raw) {
  let call;
  let urgent = false;
  let why = '';
  const lines = [];
  for (const line of tidy(raw)) {
    const match = line.match(/^叫他[：:]\s*(急|是|否)[，,。.\s]*(.*)$/);
    if (match) {
      call = match[1] !== '否';
      urgent = match[1] === '急';
      why = match[2].trim();
    } else {
      lines.push(line);
    }
  }
  if (lines.length === 1 && /^[无無][。.]?$/.test(lines[0])) return { lines: [], call: false, why: '' };
  // 它偶尔会在字幕中间或者末尾多写一句自己的话（“等等，这一行应该是……”“只是铺垫”），或者把“无”抄成一行字幕：
  // 游戏里的字每一行都是“谁：说了什么”，没有说话人的、内容只有一个“无”字的，都不要。
  const spoken = lines.filter(line => { const got = line.match(/^[^：:]{1,16}[：:]\s*(.*)$/); return Boolean(got) && got[1].trim() !== '' && !/^[无無][。.]?$/.test(got[1].trim()); });
  lines.length = 0;
  lines.push(...spoken);
  if (!lines.length) return { lines: [], call: false, why: '' };
  return { lines, call, why, urgent };
}
  function whichPrompt(choices = []) {
  return [
    '这是文字游戏的截图，画面上有几条选项按钮。洋红色的圆圈是她刚才点下去的位置。',
    '她点的是哪一条选项？只回那一条选项的原文，不要加任何别的字。',
    ...(choices.length ? ['这一屏的选项有：', ...choices.map(choice => `- ${choice}`)] : []),
    '圆圈没有落在任何一条选项上，就只回：无',
  ].join('\n');
}
  function matchChoice(answer, choices = []) {
  const bare = text => String(text || '').replace(/[\s"'“”‘’「」『』。.！!？?，,、]/g, '');
  const said = bare(answer);
  if (!said || /^[无無]$/.test(said)) return null;
  return choices.find(choice => bare(choice) === said)
    || choices.find(choice => bare(choice).includes(said) || said.includes(bare(choice)))
    || null;
}
  function createBook(start = {}) {
  // 比“是不是同一句”的时候，空白不算，全角半角的标点、弯的直的引号也不算——同一屏拍两回，认出来的标点常常不一样。
  const PAIRS = { '？': '?', '！': '!', '，': ',', '：': ':', '；': ';', '（': '(', '）': ')', '“': '"', '”': '"', '‘': "'", '’': "'", '…': '.', '。': '.' };
  const squeeze = text => String(text).replace(/\s+/g, '').replace(/[？！，：；（）“”‘’…。]/g, mark => PAIRS[mark]).replace(/\.+/g, '.');

  // 有的台词是一截一截往外蹦的，中间还停顿，会被记成“好。”“好。好。”“好。好。猜。”一串。
  // 前一行要是后一行的开头，交出去的时候只留长的那一行。
  // 游戏提示里会跳的数（剩余点数、血量、倒计时）：“提示：可分配:97”变成“提示：可分配:58”，只有数字不一样，其实是同一行。
  // 这样的两行有同一个“模样”（数字抹掉以后一样）。带正负号的（“好感度 +5”）是一回一回的增减，每回都是新事，不算。
  const shapeOf = text => {
    const flat = squeeze(text);
    return /^提示:/.test(flat) && /\d/.test(flat) && !/[+\-＋－]\d/.test(flat) ? flat.replace(/\d+/g, '#') : '';
  };
  const collapse = list => list.filter((text, index) => {
    if (index + 1 < list.length && list[index + 1].length > text.length && list[index + 1].startsWith(text)) return false;
    // 会跳的数只留最新的：后面十来行里同一个数又变了，前面这行就不交了。
    const shape = shapeOf(text);
    if (shape) for (let ahead = index + 1; ahead < list.length && ahead <= index + 12; ahead += 1) if (shapeOf(list[ahead]) === shape) return false;
    return true;
  });

  const entries = Array.isArray(start.entries) ? start.entries.slice() : [];
  let told = Math.min(Number(start.told) || 0, entries.length);

  return {
    entries,
    get told() { return told; },
    // 记一屏，回来的是新记下的那几行（{ t, text }）。同一屏敲了两次、或者翻回去又看了一眼，最近十几行里有过的就不再记。
    // 选项是一屏一起算的：这一屏只要有一条选项是新的，整屏选项都记，免得读档重走时只剩半边。
    add(lines) {
      const recent = new Set(entries.slice(-12).map(entry => squeeze(entry.text)));
      // 快进、读档重走、打出结局从头再来的时候，早就记过的句子会再出现一遍：
      // 往回多看几百行，见过的长句子就不再记。短句子（“……”“好。”这种）故事里哪儿都有，还是只看最近十几行。
      // 选项照旧整屏算：走回同一个岔口，要让他知道。
      const replayed = new Set(entries.slice(-600).map(entry => squeeze(entry.text)).filter(key => key.length >= 12));
      const isOption = text => /^选项[：:]/.test(text);
      const wholeMenu = lines.some(text => isOption(text) && !recent.has(squeeze(text)));
      const fresh = [];
      const thisScreen = new Set();
      for (const text of lines) {
        const key = squeeze(text);
        if (!key || thisScreen.has(key)) continue;
        thisScreen.add(key);
        if ((recent.has(key) || replayed.has(key)) && !(wholeMenu && isOption(text))) continue;
        recent.add(key);
        fresh.push({ t: new Date().toISOString(), text });
      }
      entries.push(...fresh);
      return fresh;
    },
    // 这一屏的字里，哪几行只是前面记过的数又跳了一下（要在记这一屏之前问）。
    ticking(lines) {
      const seen = new Set(entries.slice(-30).map(entry => shapeOf(entry.text)).filter(Boolean));
      return lines.filter(text => { const shape = shapeOf(text); return Boolean(shape) && seen.has(shape); });
    },
    // 最后记下的那一行是什么时候记的（毫秒）；一行都没有就是 0。
    lastTime() { const last = entries[entries.length - 1]; return last ? Date.parse(last.t) || 0 : 0; },
    // 还没讲给他听的那一段。
    untold() { return collapse(entries.slice(told).map(entry => entry.text)); },
    // 讲到这儿了。回来的是讲到第几行。upto：只讲到账上的第几行（不给就是讲到最后）；只往前挪，不往回退。
    markTold(upto = entries.length) { told = Math.max(told, Math.min(Math.floor(Number(upto)) || 0, entries.length)); return told; },
    all() { return collapse(entries.map(entry => entry.text)); },
  };
}
  (function soloCore(kit) {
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
})({"prompt":"这是文字游戏（视觉小说、互动小说）的截图，可能是手机竖屏，也可能是电脑横屏。\n提取画面中的剧情文本，每行一条，格式严格遵守：\n- 带说话人名牌的对话 → 名字：内容（名牌显示？？？就写 ？？？：内容）\n- 没有说话人的叙述文字 → 旁白：内容\n- 玩家选择支：画面中间上下排开的两条或几条横条，每条一句短话，是摆给玩家挑的几种说法或做法（比如一条“一起回家”、一条“再等一会儿”），等着玩家点其中一条。横条可能是带边框的按钮，也可能只是一条半透明的底色、连边框都没有；这时候底部平常出对白的那个框多半不在。旁白和对白一次只出一段，不会同时摆出两三条分开的横条：看见这样分开的几条，就是选项。带引号也算选项，不算对话或旁白 → 选项：内容（每个选项单独一行，按从上到下的顺序）\n- 聊天界面（像聊天软件那样的气泡）：右侧气泡是玩家自己发的 → 我：内容；左侧气泡按旁边的名字标，同一个头像没再写名字就沿用上一个名字\n- 游戏给玩家的提示（数值变化、获得物品、章节标题、规则说明、图上的小注）→ 提示：内容\n- 结局画面（屏幕上打出 BAD END、GAME OVER、HAPPY END、TRUE END、“结局”“全剧终”“游戏结束”“达成结局：……”这一类大字，哪怕整屏只有这几个字）→ 结局：画面上的字\n示例输出：\n旁白：雨点敲在车窗上，她把围巾又绕紧了一圈。\n？？？：你迟到了，侦探小姐。\n选项：“先告诉我你是谁。”\n选项：“少废话。”\n提示：好感度 +5\n忽略界面按钮文字（开始/设置/跳过/自动/保存/读取/存档/历史/回顾/偏好设置/菜单/快进等）。\n忽略手机状态栏（时间、电量、信号）和通知横幅，也忽略小游戏、牌桌界面上的固定标签。\n画面上如果有一块浅米色、带棕色边框的圆角对话框，里面是深色的聊天文字，底下有个写着“跟他说”的输入框，那是两个玩家自己的聊天条，不是游戏的一部分，整块都不要抄。\n标题画面、主菜单、存读档页这类只有游戏名和按钮的画面，算没有剧情文本。只有一种情况例外：前情里故事还讲到半中间，这一屏却突然回到了游戏的标题画面，多半是打出了结局、被送回来了，这时候输出一行 结局：回到了标题画面。\n画面没有剧情文本时只输出：无\n照原文抄写，不翻译、不解释、不加序号、不输出任何多余内容。"});
  (function pageEye(config) {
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
})({ solo: true });
})();
