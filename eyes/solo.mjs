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
import { DEFAULT_MATCHES, SCRIPT_VERSION, pageEye } from './page-eye.mjs';
import { EXTRACT_PROMPT, fixName, matchChoice, parseOutput, tidy, whichPrompt } from './prompt.mjs';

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
  const gm = typeof GM !== 'undefined' && GM ? GM : null; // 脚本扩展给的那几样本事；没有的话（只在验收里）退回网页自己的
  const isTop = window.top === window;
  const flat = text => String(text).replace(/\s+/g, '');
  const tellTop = message => { try { window.top.postMessage(Object.assign({ coplay: 1 }, message), '*'); } catch { /* 够不着最外面那一层 */ } };

  // 存东西的格子：脚本扩展的（各个网站共用一份，网站自己读不到）。
  const store = {
    async get(name) { try { return gm && gm.getValue ? await gm.getValue(name, null) : window.localStorage.getItem(name); } catch { return null; } },
    async set(name, value) { try { if (gm && gm.setValue) await gm.setValue(name, value); else window.localStorage.setItem(name, value); } catch { /* 存不上就算了 */ } },
  };

  // 认字的接口：地址、钥匙、模型名，三样齐了才算有。
  const CONFIG = 'coplay-solo-config';
  let cached = { at: 0, value: null };
  async function config() {
    if (Date.now() - cached.at < 3000) return cached.value;
    let value = null;
    try {
      const raw = await store.get(CONFIG);
      const got = raw ? JSON.parse(raw) : null;
      if (got && got.base && got.key && got.model) value = got;
    } catch { /* 当它没填 */ }
    if (!value && kit.preset && kit.preset.base) value = kit.preset;
    cached = { at: Date.now(), value };
    return value;
  }

  // 去敲接口。content 是交给模型的那几样（一段话，外加一张图）。
  function knock(cfg, content, maxTokens) {
    const url = cfg.url || `${String(cfg.base).replace(/\/$/, '')}/chat/completions`; // url：试验时点名整条地址
    const body = JSON.stringify({ model: cfg.model, max_tokens: maxTokens, messages: [{ role: 'user', content }] });
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` };
    const read = text => {
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('接口回来的不是能读的东西，看看地址填对没有'); }
      if (data.error) throw new Error(`接口报错：${data.error.message || data.error.code || '没说原因'}`);
      const said = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      return typeof said === 'string' ? said : Array.isArray(said) ? said.map(part => part.text || '').join('') : '';
    };
    if (gm && gm.xmlHttpRequest) {
      return new Promise((resolve, reject) => {
        gm.xmlHttpRequest({
          method: 'POST', url, headers, data: body, timeout: 60000,
          onload: answer => { try { resolve(read(answer.responseText)); } catch (error) { reject(error); } },
          onerror: () => reject(new Error('接口没敲通，看看地址和网络')),
          ontimeout: () => reject(new Error('接口等太久没回')),
        });
      });
    }
    return fetch(url, { method: 'POST', headers, body }).then(answer => answer.text()).then(read);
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
    const words = String((error && error.message) || error).slice(0, 80);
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

  // 眼睛递来一张画面：敲接口认字。
  async function snap(blob) {
    const cfg = await config();
    if (!cfg) { if (isTop) window.__coplaySolo.need(); else tellTop({ soloNeed: true }); return; }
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
      const answer = await knock(cfg, [{ type: 'text', text: whichPrompt(waiting.choices) }, { type: 'image_url', image_url: { url: await toDataUrl(body), detail: 'high' } }], 100);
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
  const BOOK = `coplay-solo-book:${location.host}${location.pathname}`;
  const KEEP = 800; // 账只留最近这么多行，够筛重复用了
  let book = createBook();
  const loaded = (async () => {
    try {
      const raw = await store.get(BOOK);
      const old = raw ? JSON.parse(raw) : null;
      if (old && Array.isArray(old.entries)) book = createBook({ entries: old.entries, told: old.told });
    } catch { /* 旧账读不出来，就从新的一页开始 */ }
  })();
  let saving = null;
  const save = () => {
    clearTimeout(saving);
    saving = setTimeout(() => {
      const dropped = Math.max(0, book.entries.length - KEEP);
      store.set(BOOK, JSON.stringify({ entries: book.entries.slice(-KEEP), told: Math.max(0, book.told - dropped) }));
    }, 400);
  };

  const host = document.createElement('div');
  host.id = 'coplay-strip'; // 跟那一条用同一个名字：眼睛见了这个名字，就知道在它上面点不算玩游戏
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    .dock { position: fixed; z-index: 2147483647; display: flex; flex-direction: column; align-items: flex-end; gap: 0.4em; touch-action: manipulation;
      font: 16px/1.4 "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; color: #3b2f25; }
    .row { display: flex; gap: 0.35em; align-items: center; }
    button { font: inherit; color: inherit; margin: 0; padding: 0.32em 0.8em; border: 0.09em solid #b9a283; border-radius: 999px; background: #f6efe1;
      box-shadow: 0 0.1em 0.5em rgba(70, 50, 30, 0.22); -webkit-tap-highlight-color: transparent; }
    button.copy.empty { opacity: 0.6; }
    button.copy.busy::before { content: "· "; }
    button.small { padding: 0.32em 0.6em; font-size: 0.85em; }
    .note { display: none; max-width: 15em; padding: 0.45em 0.7em; border: 0.09em solid #c9b79a; border-radius: 0.6em; background: #fffaf0; font-size: 0.85em; }
    .note.on { display: block; }
    .panel { display: none; flex-direction: column; gap: 0.35em; width: 16em; padding: 0.7em; border: 0.09em solid #b9a283; border-radius: 0.7em; background: #f6efe1;
      box-shadow: 0 0.12em 0.6em rgba(70, 50, 30, 0.22); }
    .panel.on { display: flex; }
    .panel label { font-size: 0.8em; color: #8a745a; }
    .panel input { font: inherit; color: inherit; width: 100%; box-sizing: border-box; padding: 0.35em 0.6em; border: 0.09em solid #c9b79a; border-radius: 0.5em; background: #fffaf0; outline: none; }
    .panel p { margin: 0; font-size: 0.8em; color: #8a745a; }
  </style>
  <div class="dock">
    <div class="row"><button class="copy empty">没有新的</button><button class="small gear">设置</button></div>
    <div class="note"></div>
    <div class="panel">
      <p>画在画面上的字要靠接口来认，填一回就行。字直接写在网页里的游戏不用填。</p>
      <label>接口地址（以 /v1 结尾的那一串）</label><input class="base" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="https://……/v1">
      <label>钥匙</label><input class="key" autocapitalize="off" autocomplete="off" spellcheck="false">
      <label>能看图的模型名</label><input class="model" autocapitalize="off" autocomplete="off" spellcheck="false">
      <div class="row"><button class="small save">存好</button><button class="small close">关上</button></div>
    </div>
  </div>`;
  const dock = root.querySelector('.dock');
  const copy = root.querySelector('.copy');
  const note = root.querySelector('.note');
  const panel = root.querySelector('.panel');
  const fields = { base: root.querySelector('.base'), key: root.querySelector('.key'), model: root.querySelector('.model') };

  let flash = ''; // 按钮上临时换的字
  let busy = false; // 正在认这一屏
  let last = ''; // 上一回抄走的那一段：她要是没贴成，再点一下还能抄一遍
  let hush = null;
  function say(words, ms = 6000) {
    note.textContent = words;
    note.classList.add('on');
    clearTimeout(hush);
    hush = setTimeout(() => note.classList.remove('on'), ms);
  }
  // 手机上开着“访问电脑版”的时候，整张网页是缩小了塞进屏幕的，字要跟着放大回来。
  const shrink = () => Math.min(5, Math.max(1, window.innerWidth / ((window.screen && window.screen.width) || window.innerWidth)));
  function paint() {
    const count = book.untold().length;
    copy.textContent = flash || (count ? `抄给他 · ${count} 行` : '没有新的');
    copy.classList.toggle('empty', !count && !flash);
    copy.classList.toggle('busy', busy);
    // 钉在眼下看得见的那块窗口的右上角
    const view = window.visualViewport;
    const size = Math.ceil(16 * shrink());
    dock.style.fontSize = `${size}px`;
    dock.style.top = `${(view ? view.offsetTop : 0) + size * 0.6}px`;
    const wide = document.documentElement.clientWidth || window.innerWidth;
    dock.style.right = `${Math.max(0, view ? wide - (view.offsetLeft + view.width) : 0) + size * 0.6}px`;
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
    if (data.soloTrouble) say(String(data.soloTrouble));
    if ('reading' in data) { busy = Boolean(data.reading); paint(); }
  });

  async function toClipboard(text) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* 这条路不通，换下一条 */ }
    try { if (gm && gm.setClipboard) { await gm.setClipboard(text); return; } } catch { /* 脚本扩展也没放成，换老办法 */ }
    const box = document.createElement('textarea');
    box.value = text;
    box.style.cssText = 'position:fixed;left:-99px;top:0;opacity:0;';
    root.append(box);
    box.select();
    const done = document.execCommand('copy');
    box.remove();
    if (!done) throw new Error('没复制成');
  }
  copy.addEventListener('click', async () => {
    await loaded;
    const lines = book.untold();
    const text = lines.length ? `【游戏字幕】（我在玩文字游戏，这是接着上回发你的那一段，屏幕上新出现的字）\n${lines.join('\n')}` : last;
    if (!text) { say('还没有新的剧情，玩几屏再来。', 3000); return; }
    try { await toClipboard(text); } catch { say('没复制成，再点一次试试。', 4000); return; }
    if (lines.length) { last = text; book.markTold(); save(); }
    flash = lines.length ? '抄好了，去贴给他' : '上一段又抄了一遍';
    paint();
    setTimeout(() => { flash = ''; paint(); }, 2500);
  });
  root.querySelector('.gear').addEventListener('click', async () => {
    if (panel.classList.toggle('on')) {
      cached.at = 0;
      const now = (await config()) || {};
      for (const name of Object.keys(fields)) fields[name].value = now[name] || '';
    }
  });
  root.querySelector('.close').addEventListener('click', () => panel.classList.remove('on'));
  root.querySelector('.save').addEventListener('click', async () => {
    const next = {};
    for (const name of Object.keys(fields)) next[name] = fields[name].value.trim();
    await store.set(CONFIG, JSON.stringify(next));
    cached.at = 0;
    asked = false;
    panel.classList.remove('on');
    say(next.base && next.key && next.model ? '存好了。接着玩，新的一屏就会去认。' : '三样没填全，画在画面上的字还认不了。', 5000);
  });
  for (const field of Object.values(fields)) field.addEventListener('keydown', event => event.stopPropagation()); // 在格子里打字，别让游戏当成按键

  const mount = () => { (document.body || document.documentElement).append(host); loaded.then(paint); };
  if (document.body) mount(); else window.addEventListener('DOMContentLoaded', mount);
  setInterval(paint, 500);
  window.addEventListener('resize', paint);
  if (window.visualViewport) for (const type of ['resize', 'scroll']) window.visualViewport.addEventListener(type, paint);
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
export function buildSoloUserscript({ matches = DEFAULT_MATCHES, name = '一起玩·抄给他', preset } = {}) {
  const head = [
    '// ==UserScript==',
    `// @name        ${name}`,
    '// @description 把网页文字游戏里的剧情理成字，点一下复制，贴给聊天窗口里的他',
    `// @version     ${SCRIPT_VERSION}`,
    ...matches.map(match => `// @match       ${match}`),
    '// @run-at      document-start',
    '// @inject-into content',
    '// @grant       GM.getValue',
    '// @grant       GM.setValue',
    '// @grant       GM.xmlHttpRequest',
    '// @grant       GM.setClipboard',
    '// @connect     *',
    '// ==/UserScript==',
  ];
  return `${head.join('\n')}\n\n${soloScript(preset ? { preset } : {})}\n`;
}

export const SOLO_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'solo', 'coplay-solo.user.js');

if (import.meta.url === `file://${process.argv[1]}`) {
  await mkdir(path.dirname(SOLO_FILE), { recursive: true });
  await writeFile(SOLO_FILE, buildSoloUserscript());
  console.log(`写好了：${path.relative(process.cwd(), SOLO_FILE)}`);
}
