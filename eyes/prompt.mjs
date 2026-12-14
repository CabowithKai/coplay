// 字幕提取用的那段话：交给识图模型，让它把截图上的剧情文字按固定的格式一行一行抄出来。
export const EXTRACT_PROMPT = [
  '这是文字游戏（视觉小说、互动小说）的截图，可能是手机竖屏，也可能是电脑横屏。',
  '提取画面中的剧情文本，每行一条，格式严格遵守：',
  '- 带说话人名牌的对话 → 名字：内容（名牌显示？？？就写 ？？？：内容）',
  '- 没有说话人的叙述文字 → 旁白：内容',
  '- 玩家选择支：画面中间上下排开的两条或几条横条，每条一句短话，是摆给玩家挑的几种说法或做法（比如一条“一起回家”、一条“再等一会儿”），等着玩家点其中一条。横条可能是带边框的按钮，也可能只是一条半透明的底色、连边框都没有；这时候底部平常出对白的那个框多半不在。旁白和对白一次只出一段，不会同时摆出两三条分开的横条：看见这样分开的几条，就是选项。带引号也算选项，不算对话或旁白 → 选项：内容（每个选项单独一行，按从上到下的顺序）',
  '- 聊天界面（像聊天软件那样的气泡）：右侧气泡是玩家自己发的 → 我：内容；左侧气泡按旁边的名字标，同一个头像没再写名字就沿用上一个名字',
  '- 游戏给玩家的提示（数值变化、获得物品、章节标题、规则说明、图上的小注）→ 提示：内容',
  '- 结局画面（屏幕上打出 BAD END、GAME OVER、HAPPY END、TRUE END、“结局”“全剧终”“游戏结束”“达成结局：……”这一类大字，哪怕整屏只有这几个字）→ 结局：画面上的字',
  '示例输出：',
  '旁白：雨点敲在车窗上，她把围巾又绕紧了一圈。',
  '？？？：你迟到了，侦探小姐。',
  '选项：“先告诉我你是谁。”',
  '选项：“少废话。”',
  '提示：好感度 +5',
  '忽略界面按钮文字（开始/设置/跳过/自动/保存/读取/存档/历史/回顾/偏好设置/菜单/快进等）。',
  '忽略手机状态栏（时间、电量、信号）和通知横幅，也忽略小游戏、牌桌界面上的固定标签。',
  '画面上如果有一块浅米色、带棕色边框的圆角对话框，里面是深色的聊天文字，底下有个写着“跟他说”的输入框，那是两个玩家自己的聊天条，不是游戏的一部分，整块都不要抄。',
  '标题画面、主菜单、存读档页这类只有游戏名和按钮的画面，算没有剧情文本。只有一种情况例外：前情里故事还讲到半中间，这一屏却突然回到了游戏的标题画面，多半是打出了结局、被送回来了，这时候输出一行 结局：回到了标题画面。',
  '画面没有剧情文本时只输出：无',
  '照原文抄写，不翻译、不解释、不加序号、不输出任何多余内容。',
].join('\n');

// 什么样的一屏才值得叫他。认截图的和读网页的两段话共用这几句。
const WHEN_TO_CALL = [
  '有两个人在一起玩这个游戏，其中一个没在看屏幕，你替他盯着。叫他一回，他得放下手里的事过来看，她也得停下来等他，所以要省着叫：十屏里顶多一两屏该写是，拿不准就写否。',
  '这一屏上当场出了事才写是：剧情反转了、谜底揭开了；有人死了、伤了、被抓了，主角当场倒了大霉，或者要做一个要紧的决定；吓人的东西已经到了眼前；有一句话好笑到、气人到她一定想马上讲给他听。',
  '出的是大事，就写急：有人死了、出了车祸、失踪了、被绑走了，凶手或者谁的真面目当场揭开，整个故事翻了过来。她看到这一屏会喊出声的那种。急很少见，一章里顶多一两回。',
  '只是气氛、铺垫、伏笔、悬念、“好像不太对劲”，写否：恐怖游戏屏屏阴森，悬疑游戏句句是悬念，这些不算出事。游戏给玩家的提示、须知、说明、加载时的话、数值和菜单，也写否。前情里已经出过的事，这一屏只是接着往下说，也写否。',
];

// 小跟班的差事：认完字，顺便说一句这一屏值不值得把他叫出来。
export const VERDICT_RULE = [
  '全部抄完以后，另起最后一行，写 叫他：急、叫他：是 或 叫他：否，后面可以跟一个逗号和不超过十个字的理由。理由只写在这一行里，不要另起一行解释。',
  ...WHEN_TO_CALL,
  '画面没有剧情文本、只输出 无 的时候，不用写这一行。',
].join('\n');

// 她点下去的那一屏上画了个圈，问认字的那位：她点的是哪一条。choices 是这一屏已经认出来的几条选项。
export function whichPrompt(choices = []) {
  return [
    '这是文字游戏的截图，画面上有几条选项按钮。洋红色的圆圈是她刚才点下去的位置。',
    '她点的是哪一条选项？只回那一条选项的原文，不要加任何别的字。',
    ...(choices.length ? ['这一屏的选项有：', ...choices.map(choice => `- ${choice}`)] : []),
    '圆圈没有落在任何一条选项上，就只回：无',
  ].join('\n');
}

// 把它答的那一句对回这一屏的某条选项上；对不上（或者它答的是“无”）就是 null。
export function matchChoice(answer, choices = []) {
  const bare = text => String(text || '').replace(/[\s"'“”‘’「」『』。.！!？?，,、]/g, '');
  const said = bare(answer);
  if (!said || /^[无無]$/.test(said)) return null;
  return choices.find(choice => bare(choice) === said)
    || choices.find(choice => bare(choice).includes(said) || said.includes(bare(choice)))
    || null;
}

export function buildPrompt({ context = [], verdict = true, draft } = {}) {
  let text = EXTRACT_PROMPT;
  if (verdict) text += `\n${VERDICT_RULE}`;
  if (context.length) text += `\n\n前情（最近几行，只用来判断要不要叫他、是不是刚打出结局，不要抄进结果里）：\n${context.join('\n')}`;
  // 给识图模型垫一份草稿：系统认字抄得死板但字多半是对的，模型拿它对着图校，能少看错字、少漏选项。
  if (draft?.length) text += `\n\n下面是系统自带认字给出的草稿，字多半是对的，但可能有错别字、断行、顺序乱，还混着按钮和状态栏的字。请以图片为准，对照草稿把字抄准，再按上面的格式整理：\n${draft.join('\n')}`;
  return text;
}

// 网页排版的游戏（Twine、ink 这一类）：字是眼睛从网页里直接读来的，不用认，也不用再抄一遍。
// 交给小跟班的只剩两件事：页面上可点的那些里，哪几条是剧情选择；这一段值不值得把他叫出来。
export const SORT_PROMPT = [
  '下面是一个文字游戏（互动小说）的网页上刚出现的一段正文，和页面上此刻可以点的链接、按钮。字是从网页里直接读出来的，不是截图。',
  '先看【可点的】：哪些是剧情里让玩家做的选择？每一条单独输出一行，写成 选项：原文（照【可点的】里的原文抄，一个字都不改，照原来的顺序）。',
  '界面按钮不算：重新开始、撤销、返回、存档、读档、设置、全屏、分享、切换语言、作者和网站的链接这一类，都不要输出。',
  '只有一条可点、而且只是让故事接着往下走的（继续、下一页、Next、Continue、一个箭头，或者唯一的一条路），不算选择，也不要输出。',
  '一条剧情选择都没有，就不输出选项行。',
  '然后另起最后一行，写 叫他：急、叫他：是 或 叫他：否，后面可以跟一个逗号和不超过十个字的理由。',
  ...WHEN_TO_CALL,
  '除了这几行，什么都不要输出。',
].join('\n');

export function buildSortPrompt({ text = '', links = [], context = [] } = {}) {
  let prompt = SORT_PROMPT;
  if (context.length) prompt += `\n\n前情（最近几行，只用来判断要不要叫他）：\n${context.join('\n')}`;
  prompt += `\n\n【正文】\n${text.trim() || '（没有新的字）'}\n\n【可点的】\n${links.length ? links.join('\n') : '（没有）'}`;
  return prompt;
}

// 它答回来的几行，收成 { choices, call, why }。choices 一定是 links 里的原文；对不上的不要。
export function parseSort(raw, links = []) {
  let call;
  let urgent = false;
  let why = '';
  const choices = [];
  for (const line of tidy(raw)) {
    const verdict = line.match(/^叫他[：:]\s*(急|是|否)[，,。.\s]*(.*)$/);
    if (verdict) { call = verdict[1] !== '否'; urgent = verdict[1] === '急'; why = verdict[2].trim(); continue; }
    const option = line.match(/^选项[：:]\s*(.+)$/);
    const found = option && matchChoice(option[1], links);
    if (found && !choices.includes(found)) choices.push(found);
  }
  return { choices, call, why, urgent };
}

// 名牌是一串问号时，模型偶尔会夹进一个怪字符，统一收成 ？？？。
export function fixName(line) {
  const match = line.match(/^([^：:]{1,12})[：:](.*)$/);
  if (!match) return line;
  const marks = (match[1].match(/[?？]/g) || []).length;
  if (marks >= 2 && match[1].length - marks <= 1) return `？？？：${match[2].trim()}`;
  return line;
}

// 模型回来的字，收拾成一行一条。
export function tidy(text) {
  const lines = String(text || '').split('\n').map(line => fixName(line.trim())).filter(Boolean);
  if (lines.length === 1 && /^[无無][。.]?$/.test(lines[0])) return [];
  return lines;
}

// 把字幕和“叫不叫他”那一行分开。call 是 true / false，模型没写那一行就是 undefined；它写的是“急”，urgent 就是 true。
export function parseOutput(raw) {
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
