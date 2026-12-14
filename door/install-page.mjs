// 安装页：她家那位只丢给她一条链接，她在手机上点开，照着屏幕一步一步做。
// 页面自己认这是哪种手机、哪个浏览器，一次只摆眼下该做的那一步；最后自己验一下脚本装没装上。
// 脚本装上以后，会在这一页上留一个记号（window.__coplayInstalled，值是脚本的版本号），页面靠它知道成了没有。
export function installPage({ version = '' } = {}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>一起玩 · 装到这台设备上</title>
<style>
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; background: #efe6d4; color: #3b2f25;
    font: 19px/1.7 "LXGW WenKai", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; }
  main { max-width: 34em; margin: 0 auto; padding: 1.2em 1em 3em; }
  h1 { margin: 0.2em 0 0.1em; font-size: 1.5em; }
  .sub { margin: 0 0 1em; color: #8a745a; }
  .dots { display: flex; gap: 0.5em; margin: 0 0 0.9em; }
  .dots i { width: 2.2em; height: 0.4em; border-radius: 1em; background: #d9c9ad; }
  .dots i.on { background: #8a5a3c; }
  .card { background: #f6efe1; border: 0.12em solid #b9a283; border-radius: 0.9em; padding: 1.1em 1.1em 1.2em;
    box-shadow: 0 0.12em 0.6em rgba(70, 50, 30, 0.18); }
  .card h2 { margin: 0 0 0.4em; font-size: 1.3em; }
  .card p { margin: 0.5em 0; }
  ol { margin: 0.6em 0; padding: 0; list-style: none; counter-reset: n; }
  ol li { counter-increment: n; position: relative; margin: 0.7em 0; padding-left: 2.3em; }
  ol li::before { content: counter(n); position: absolute; left: 0; top: 0.1em; width: 1.6em; height: 1.6em; border-radius: 50%;
    background: #8a5a3c; color: #fffaf0; text-align: center; line-height: 1.6em; font-weight: bold; }
  b { color: #8a3c2a; }
  .btn { display: block; width: 100%; margin: 0.9em 0 0; padding: 0.85em 1em; border: 0; border-radius: 0.8em; background: #8a5a3c;
    color: #fffaf0; font: inherit; font-size: 1.15em; font-weight: bold; text-align: center; text-decoration: none; cursor: pointer; }
  .btn.soft { background: #fffaf0; color: #8a5a3c; border: 0.12em solid #b9a283; font-weight: normal; }
  .btn:active { transform: translateY(1px); }
  .note { margin-top: 0.9em; padding: 0.7em 0.9em; border-radius: 0.7em; background: #fffaf0; color: #6b5a48; font-size: 0.92em; }
  .ok { color: #2f6b3a; font-weight: bold; }
  .bad { color: #a33a2a; font-weight: bold; }
  .back { display: inline-block; margin-top: 1.2em; color: #8a745a; font-size: 0.9em; text-decoration: underline; cursor: pointer;
    background: none; border: 0; padding: 0; font-family: inherit; }
  svg.draw { display: block; width: 100%; max-width: 20em; margin: 0.7em auto 0.2em; }
  details.note summary { cursor: pointer; list-style: none; }
  details.note summary::-webkit-details-marker { display: none; }
  details.note summary::before { content: '\\25B8\\00A0'; }
  details.note[open] summary::before { content: '\\25BE\\00A0'; }
  details.note p { margin: 0.6em 0 0; }
  .hide { display: none; }
</style>
</head>
<body>
<main>
  <h1>一起玩</h1>
  <p class="sub">把它装到这台设备上。一步一步来，每一步做完，点底下的大按钮。</p>
  <div class="dots" id="dots"></div>
  <div class="card" id="card"></div>
  <button class="back hide" id="back">上一步</button>
</main>
<script>
(() => {
  const VERSION = ${JSON.stringify(version)};
  const ua = navigator.userAgent;
  const inApp = /MicroMessenger|QQ\\/|Weibo|DingTalk|AlipayClient|BytedanceWebview|aweme|NewsArticle/i.test(ua);
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // 手机上开着“访问电脑版”的时候，浏览器会自称是一台电脑，网页也是缩小了塞进屏幕的：
  // 认手机不能只听它自己报的名字，还要看它是不是一块能摸的小屏幕；字也要跟着放大回来。
  const shrunk = Math.min(3.5, Math.max(1, window.innerWidth / ((window.screen && window.screen.width) || window.innerWidth)));
  if (shrunk > 1.05) document.body.style.fontSize = Math.round(19 * shrunk) + 'px';
  const phone = navigator.maxTouchPoints > 1 && Math.min(window.screen.width, window.screen.height) < 700;
  const android = /Android/i.test(ua) || (phone && !ios);
  const edgeAndroid = android && /Edg(A)?\\//.test(ua);
  const firefoxAndroid = android && /Firefox\\//.test(ua);
  const safari = ios && /Safari\\//.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
  const here = location.href.split('#')[0];
  const scriptUrl = new URL('coplay.user.js', here).href;
  const installed = () => (typeof window.__coplayInstalled === 'string' ? window.__coplayInstalled : '');
  const card = document.getElementById('card');
  const dots = document.getElementById('dots');
  const back = document.getElementById('back');
  const KEY = 'coplay-install-step';
  const remember = step => { try { localStorage.setItem(KEY, String(step)); } catch (error) { /* 记不住就每回从头 */ } };
  const recall = () => { try { return Number(localStorage.getItem(KEY)) || 0; } catch (error) { return 0; } };

  // 三条杠在屏幕右下角的那张小图
  const bottomBar = '<svg class="draw" viewBox="0 0 300 70" aria-hidden="true">'
    + '<rect x="2" y="8" width="296" height="54" rx="12" fill="#fffaf0" stroke="#b9a283" stroke-width="2"/>'
    + '<g stroke="#8a745a" stroke-width="3" fill="none" stroke-linecap="round">'
    + '<path d="M36 35h-16m6-7l-7 7 7 7"/><path d="M88 35h16m-6-7l7 7-7 7"/><path d="M150 25v20m-10-10h20"/>'
    + '<rect x="200" y="25" width="20" height="20" rx="4"/></g>'
    + '<circle cx="268" cy="35" r="24" fill="none" stroke="#a33a2a" stroke-width="4"/>'
    + '<g stroke="#3b2f25" stroke-width="4" stroke-linecap="round"><path d="M257 27h22M257 35h22M257 43h22"/></g></svg>';
  // 地址栏最左边那个小图标的小图（苹果手机）
  const addressBar = '<svg class="draw" viewBox="0 0 300 70" aria-hidden="true">'
    + '<rect x="2" y="12" width="296" height="46" rx="23" fill="#fffaf0" stroke="#b9a283" stroke-width="2"/>'
    + '<circle cx="36" cy="35" r="22" fill="none" stroke="#a33a2a" stroke-width="4"/>'
    + '<g stroke="#3b2f25" stroke-width="3" fill="none" stroke-linecap="round"><rect x="26" y="27" width="12" height="16" rx="2"/>'
    + '<path d="M42 31h6M42 37h6"/></g>'
    + '<text x="150" y="41" text-anchor="middle" font-size="16" fill="#8a745a">网址在这儿</text></svg>';

  // 便签长什么样（各家手机都一样的那两段）
  const strip = '<p>游戏画面底下会多出一块<b>米色的便签</b>。他的话落在那上面；你在「跟他说…」那一栏里打字、发送，就是叫他。</p>'
    + '<div class="note">游戏还没开始的时候，便签不出来，角上会有个小牌子写着「他在」。点了开始，它才贴上去。</div>';
  const play = '<p>打开你要玩的游戏。闪艺、橙光、易次元、itch 上的都行。</p>' + strip;
  // 国内三家各自怎么开（收在一个能点开的小标题底下，不玩这三家的人不用看）
  const three = apple => '<details class="note"><summary><b>闪艺、橙光、易次元，各自怎么开</b>（点开看）</summary>'
    + '<p><b>要登录的，先登录好再点开始。</b>便签贴出来以后，可能正好挡住网站自己的登录框；挡住了，把页面滑一下，登录框就露出来了。</p>'
    + '<p><b>闪艺</b>：打开作品那一页，点画面上的「开始阅读」。要先登录。</p>'
    + (apple
      ? '<p><b>橙光</b>：打开作品那一页，切成桌面版，游戏就在页面最上头的框里，直接在框里玩。要先登录。别点「在线看」：它另开的那一页在苹果手机上是横着满屏的。</p>'
      : '<p><b>橙光</b>：打开作品那一页，点「在线看」。</p>')
    + '<p><b>易次元</b>：打开游戏那一页，点画面上的「开始剧情」。要先登录。'
    + '游戏里夹着的小段视频要是停着不动，点一下它上面的播放键，放完游戏就接上了。</p>'
    + '<p>三家都一样：页面要是变成了手机版（游戏横过来、便签压在画面上），就是桌面版没开上，照下面那一条再做一遍。</p>'
    + '<p>桌面版的页面在手机上很小，登录打字的时候浏览器还会把它猛地放大。都不要紧：两根手指捏一捏，缩放到游戏正好占满屏幕那么宽，便签就在游戏正下方。</p></details>';

  const flows = {
    inApp: [{ title: '这里装不了', body: '<p>你现在是在聊天软件里打开的这一页，它装不了东西。</p>'
      + '<ol><li>点屏幕<b>右上角的「…」</b></li><li>选<b>「在浏览器打开」</b></li></ol>' }],
    otherAndroid: [{ title: '先换一个浏览器', body: '<p>你现在用的这个浏览器装不了脚本。要换一个叫 <b>Edge</b> 的。</p>'
      + '<a class="btn" href="market://details?id=com.microsoft.emmx">去应用商店装 Edge</a>'
      + '<p>装好以后，回到这一页，点下面这个：</p>'
      + '<a class="btn" id="toEdge" href="#">用 Edge 打开这一页</a>'
      + '<p>它要是弹出来问要不要打开 Edge，点<b>「允许」</b>。</p>'
      + '<div class="note">点了没反应？<button class="btn soft" id="copy">先复制这一页的地址</button>'
      + '然后自己打开 Edge，点最上面那一栏，粘贴，回车。</div>' }],
    edge: [
      { title: '装一个小帮手：篡改猴', body: '<p>脚本要靠它才进得了网页。在这个浏览器里装，不用去应用商店。</p>' + bottomBar
        + '<ol><li>点屏幕<b>右下角的三条杠</b></li><li>点<b>「扩展」</b></li>'
        + '<li>找到<b>「篡改猴」</b>，点它右边的<b>「获取」</b></li><li>等它装完，回到这一页</li></ol>',
        next: '装好了，下一步' },
      { title: '装脚本', script: true, body: '<p>点下面的按钮。会跳出一张<b>绿色的页面</b>，点上面的<b>「安装」</b>（以前装过的话，那个按钮写的是「更新」或者「重新安装」）。</p>'
        + '<p>点完它会自己回到这里。</p>' },
      { title: '装好了，去玩', done: true, body: play + three(false)
        + '<div class="note">闪艺、橙光、易次元这三家，要先点右下角三条杠里的<b>「查看桌面网站」</b>，'
        + '再把游戏那一页重新打开一次。</div>' },
    ],
    firefox: [
      { title: '装一个小帮手', body: '<p>脚本要靠它才进得了网页。</p>'
        + '<ol><li>点浏览器的<b>菜单</b>（三个点）</li><li>点<b>「扩展」</b>或<b>「附加组件」</b></li>'
        + '<li>找到 <b>Tampermonkey</b> 或 <b>Violentmonkey</b>，点<b>添加</b></li><li>回到这一页</li></ol>',
        next: '装好了，下一步' },
      { title: '装脚本', script: true, body: '<p>点下面的按钮。会跳出一张安装页，点上面的<b>「安装」</b>。</p><p>点完回到这里。</p>' },
      { title: '装好了，去玩', done: true, body: play + three(false)
        + '<div class="note">闪艺、橙光、易次元这三家，要先在菜单里点<b>「桌面版网站」</b>，再把游戏那一页重新打开一次。</div>' },
    ],
    safari: [
      { title: '装一个小帮手：Userscripts', body: '<p>脚本要靠它才进得了网页。它是免费的。</p>'
        + '<a class="btn" href="https://apps.apple.com/app/userscripts/id1463298887">去 App Store 装 Userscripts</a>'
        + '<ol><li>装完<b>打开它一次</b>。它会自己准备好放脚本的地方；老一点的版本会让你选一个文件夹，<b>随便选一个</b>就行</li><li>回到这一页</li></ol>',
        next: '装好了，下一步' },
      { title: '把小帮手打开', body: addressBar
        + '<ol><li>点地址栏<b>最左边的小图标</b></li><li>点<b>「管理扩展」</b></li>'
        + '<li>把 <b>Userscripts</b> 的开关<b>拨上</b></li><li>点右上角的<b>对勾</b>（老一点的系统上写的是「完成」）</li></ol>'
        + '<div class="note">点开小图标，菜单里已经有 Userscripts 这一行，就是早就拨上了，直接下一步。</div>', next: '拨上了，下一步' },
      { title: '装脚本', script: true, body: '<p>点下面的按钮，会打开一屏密密麻麻的代码，别慌。</p>'
        + '<ol><li>再点地址栏<b>最左边的小图标</b>，点 <b>Userscripts</b></li>'
        + '<li>头一回它会问：「Userscripts」想访问这个网站。点<b>「允许一天」</b>或者<b>「始终允许…」</b>都行。点完要是什么都没出来，就再点一次小图标、再点 Userscripts</li>'
        + '<li>弹出一块<b>黑色的面板</b>（它在中文手机上也是英文的），上面有一条<b>绿色的横条</b>，写着 Userscript Detected: <u>Tap to install</u>。以前装过的话，它写的是 Userscript Installed: <u>Tap to re-install</u>，那不是说已经装好了，照样要点。点<b>带下划线的那几个字</b>，点横条别处没反应</li>'
        + '<li>把面板<b>滑到最底下</b>，点右边的 <b>Install</b></li>'
        + '<li>点 Safari 左下角的<b>返回箭头</b>，回到这一页</li></ol>' },
      { title: '装好了。到了游戏页，还要放行一次', done: true, body: '<p>苹果手机上，<b>每个游戏网站头一回打开，都要再放行一次</b>。不放行，便签不会出来，页面上也不会有任何提示。</p>'
        + '<ol><li>打开你要玩的游戏那一页。闪艺、橙光、易次元、itch 上的都行</li>'
        + '<li>点地址栏<b>最左边的小图标</b>，点 <b>Userscripts</b>。它那一行的小图标是黑的，就是这个网站还没放行</li>'
        + '<li>它问能不能访问这个网站，点<b>「始终允许…」</b>，再点带<b>「此网站」</b>的那一项。别点「允许一天」，那个到明天就失效了</li>'
        + '<li><b>刷新一下</b>这一页</li></ol>'
        + strip + three(true)
        + '<div class="note">便签没出来的时候，先刷新一下游戏页。还没有，再点开小图标看 Userscripts 那一行：图标是蓝的，才是放行了。</div>'
        + '<div class="note">闪艺、橙光、易次元这三家，还要切成桌面版：点最左边的小图标，点菜单右下角的<b>「···」</b>，再点<b>「请求桌面网站」</b>。刷新以后要是变回了手机版，再切一次。</div>'
        + '<div class="note">橙光在苹果手机上要放行两回：刚打开作品那一页（手机版）放行一回；切成桌面版以后页面换了，再放行一回，然后刷新。</div>'
        + '<div class="note">闪艺在苹果手机上多一道弯：切成桌面版以后它会回到首页，从首页点作品又会另开一页、变回手机版。请他把这部作品电脑版的地址发给你，在已经切成桌面版的那一页里，长按地址栏，点「粘贴并前往」。</div>' },
    ],
    otherIos: [{ title: '请用 Safari 打开', body: '<p>苹果手机上只有 <b>Safari</b> 装得了脚本。</p>'
      + '<button class="btn" id="copy">复制这一页的地址</button><p>然后打开 Safari，点最底下那一栏，粘贴，前往。</p>' }],
    desktop: [
      { title: '装一个脚本扩展', body: '<p>脚本要靠它才进得了网页。两个里头装一个就行：</p>'
        + '<a class="btn soft" href="https://www.tampermonkey.net/" target="_blank" rel="noopener">Tampermonkey（篡改猴）</a>'
        + '<a class="btn soft" href="https://violentmonkey.github.io/" target="_blank" rel="noopener">Violentmonkey（暴力猴）</a>',
        next: '装好了，下一步' },
      { title: '装脚本', script: true, body: '<p>点下面的按钮，扩展会弹出安装页，点<b>「安装」</b>。然后回到这一页。</p>' },
      { title: '装好了，去玩', done: true, body: play + three },
    ],
  };
  const name = inApp ? 'inApp' : edgeAndroid ? 'edge' : firefoxAndroid ? 'firefox' : android ? 'otherAndroid'
    : safari ? 'safari' : ios ? 'otherIos' : 'desktop';
  const flow = flows[name];
  const scriptAt = flow.findIndex(step => step.script);
  let at = Math.min(recall(), flow.length - 1);
  // 脚本已经在了、也是这扇门现在发的这一版：直接到最后一步。装着的是旧的一版：回到装脚本那一步，那儿会请她点“更新脚本”。
  // 记号没了（卸掉了、换了浏览器）：从装脚本那一步之前算起。
  const fresh = () => Boolean(installed()) && (!VERSION || installed() === VERSION);
  if (scriptAt >= 0 && fresh()) at = flow.length - 1;
  else if (scriptAt >= 0 && installed()) at = scriptAt;
  else if (flow[at] && flow[at].done) at = Math.max(0, scriptAt);

  function copyHere(button) {
    const done = () => { button.textContent = '复制好了'; };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(here).then(done, () => window.prompt('长按复制：', here));
    else window.prompt('长按复制：', here);
  }

  function show() {
    const step = flow[at];
    remember(at);
    dots.innerHTML = flow.length > 1 ? flow.map((one, index) => '<i class="' + (index <= at ? 'on' : '') + '"></i>').join('') : '';
    back.classList.toggle('hide', at === 0 || flow.length < 2);
    let html = '<h2>' + step.title + '</h2>' + step.body;
    if (step.script) {
      const have = installed();
      if (have && have === VERSION) html += '<p class="ok">✓ 脚本装好了。</p>';
      else if (have) html += '<p class="bad">装着的是旧的一版（' + have + '），现在是 ' + VERSION + '。点下面的按钮换成新的；跳出来的那一页上点「更新」或者「重新安装」。</p>';
      else if (sessionStorage.getItem('coplay-tried')) html += '<p class="bad">好像还没装上。再点一次；跳出来的那一页上要点「安装」。</p>';
      html += '<a class="btn" id="get" href="' + scriptUrl + '">' + (have && have !== VERSION ? '更新脚本' : '点这里装脚本') + '</a>';
      html += '<button class="btn soft" id="check">我装完了，验一下</button>';
      if (name === 'edge') html += '<div class="note">点了「安装」还是不行：回到「扩展」，点篡改猴右边的三个点，'
        + '<b>「允许用户脚本」</b>那个开关要开着。</div>';
    }
    if (step.next) html += '<button class="btn" id="next">' + step.next + '</button>';
    if (step.done) html += '<p class="ok">✓ 这台设备上都装好了' + (installed() ? '（脚本 ' + installed() + '）' : '') + '。</p>';
    card.innerHTML = html;
    const next = document.getElementById('next');
    if (next) next.onclick = () => { at += 1; show(); window.scrollTo(0, 0); };
    const get = document.getElementById('get');
    if (get) get.onclick = () => { sessionStorage.setItem('coplay-tried', '1'); sessionStorage.setItem('coplay-away', '1'); };
    const check = document.getElementById('check');
    if (check) check.onclick = () => { sessionStorage.setItem('coplay-tried', '1'); location.reload(); };
    const copy = document.getElementById('copy');
    if (copy) copy.onclick = () => copyHere(copy);
    const toEdge = document.getElementById('toEdge');
    if (toEdge) toEdge.href = 'intent://' + location.host + location.pathname + '#Intent;scheme=' + location.protocol.replace(':', '')
      + ';package=com.microsoft.emmx;end';
  }
  back.onclick = () => { at = Math.max(0, at - 1); show(); window.scrollTo(0, 0); };

  // 她点了“装脚本”跳走了，装完回到这一页：脚本只在页面打开的那一刻进来，所以重新载入一回，记号就有了。
  const returned = () => {
    if (document.hidden || !sessionStorage.getItem('coplay-away')) return;
    sessionStorage.removeItem('coplay-away');
    location.reload();
  };
  document.addEventListener('visibilitychange', returned);
  window.addEventListener('pageshow', event => { if (event.persisted) returned(); });

  // 记号是脚本在页面刚打开时留的，可有的扩展放得晚一点：等一等再认。
  if (flow[at] && flow[at].script && fresh()) { at = flow.length - 1; }
  show();
  let waited = 0;
  const late = setInterval(() => {
    waited += 1;
    // 记号晚到的：是这一版就到最后一步；是旧的一版就停在装脚本那一步，把“更新脚本”亮出来。
    if (installed() && scriptAt >= 0 && at <= scriptAt) { at = fresh() ? flow.length - 1 : scriptAt; show(); clearInterval(late); }
    if (waited > 10) clearInterval(late);
  }, 300);
})();
</script>
</body>
</html>
`;
}
