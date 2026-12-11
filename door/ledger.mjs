// 字幕账：认出来的字一行一行记下来，再记着讲到哪儿了。
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// 比“是不是同一句”的时候，空白不算，全角半角的标点、弯的直的引号也不算——同一屏拍两回，认出来的标点常常不一样。
const PAIRS = { '？': '?', '！': '!', '，': ',', '：': ':', '；': ';', '（': '(', '）': ')', '“': '"', '”': '"', '‘': "'", '’': "'", '…': '.', '。': '.' };
const squeeze = text => String(text).replace(/\s+/g, '').replace(/[？！，：；（）“”‘’…。]/g, mark => PAIRS[mark]).replace(/\.+/g, '.');

// 有的台词是一截一截往外蹦的，中间还停顿，会被记成“好。”“好。好。”“好。好。猜。”一串。
// 前一行要是后一行的开头，交出去的时候只留长的那一行。
const collapse = list => list.filter((text, index) => !(index + 1 < list.length && list[index + 1].length > text.length && list[index + 1].startsWith(text)));

export async function openLedger(dir) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'ledger.jsonl');
  const cursorFile = path.join(dir, 'cursor.json');

  let entries = [];
  try {
    entries = (await readFile(file, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch { /* 第一次开账，没有旧账 */ }

  let told = 0;
  try { told = Math.min(JSON.parse(await readFile(cursorFile, 'utf8')).told || 0, entries.length); } catch { /* 还没讲过 */ }

  return {
    file,
    // 记一屏。同一屏敲了两次、或者翻回去又看了一眼，最近十几行里有过的就不再记。
    // 选项是一屏一起算的：这一屏只要有一条选项是新的，整屏选项都记，免得读档重走时只剩半边。
    async add(lines) {
      const recent = new Set(entries.slice(-12).map(entry => squeeze(entry.text)));
      const isOption = text => /^选项[：:]/.test(text);
      const wholeMenu = lines.some(text => isOption(text) && !recent.has(squeeze(text)));
      const fresh = [];
      const thisScreen = new Set();
      for (const text of lines) {
        const key = squeeze(text);
        if (!key || thisScreen.has(key)) continue;
        thisScreen.add(key);
        if (recent.has(key) && !(wholeMenu && isOption(text))) continue;
        recent.add(key);
        fresh.push({ t: new Date().toISOString(), text });
      }
      if (fresh.length) {
        entries.push(...fresh);
        await appendFile(file, `${fresh.map(entry => JSON.stringify(entry)).join('\n')}\n`);
      }
      return fresh.map(entry => entry.text);
    },
    // 还没讲给他听的那一段。
    untold() { return collapse(entries.slice(told).map(entry => entry.text)); },
    async markTold() {
      told = entries.length;
      await writeFile(cursorFile, JSON.stringify({ told }));
    },
    all() { return collapse(entries.map(entry => entry.text)); },
  };
}
