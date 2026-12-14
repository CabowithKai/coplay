// 字幕账：认出来的字一行一行记下来，再记着讲到哪儿了。
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// 一本账，只管算账，不碰磁盘。小门拿它来记，住在她手机里的那份脚本（她自己当小门的玩法）也拿它来记，
// 所以它得是一整块能单独搬走的东西：用到的小工具都写在里面，不靠外面。
// start：{ entries: 旧账（每行 { t, text }）, told: 讲到第几行了 }
export function createBook(start = {}) {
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

export async function openLedger(dir) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'ledger.jsonl');
  const cursorFile = path.join(dir, 'cursor.json');

  let entries = [];
  try {
    entries = (await readFile(file, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch { /* 第一次开账，没有旧账 */ }

  let told = 0;
  try { told = JSON.parse(await readFile(cursorFile, 'utf8')).told || 0; } catch { /* 还没讲过 */ }

  const book = createBook({ entries, told });

  return {
    file,
    // 记一屏，新记下的那几行顺手写进磁盘。
    async add(lines) {
      const fresh = book.add(lines);
      if (fresh.length) await appendFile(file, `${fresh.map(entry => JSON.stringify(entry)).join('\n')}\n`);
      return fresh.map(entry => entry.text);
    },
    ticking: lines => book.ticking(lines),
    lastTime: () => book.lastTime(),
    untold: () => book.untold(),
    async markTold() { await writeFile(cursorFile, JSON.stringify({ told: book.markTold() })); },
    all: () => book.all(),
  };
}
