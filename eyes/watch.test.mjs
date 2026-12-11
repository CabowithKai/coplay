// 盯屏规矩的验收：不用连手机，拿几张现成的截图当“屏幕”放给它看。
// 用法：node eyes/watch.test.mjs <截图甲.png> <截图乙.png>
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWatcher } from './adb-watch.mjs';
import { decodePng, difference, fingerprint } from './png.mjs';

const [pathA, pathB] = process.argv.slice(2);
if (!pathA || !pathB) {
  console.error('用法：node eyes/watch.test.mjs <截图甲.png> <截图乙.png>');
  process.exit(2);
}
const A = await readFile(pathA);
const B = await readFile(pathB);

const started = Date.now();
const shape = decodePng(A);
const printA = fingerprint(A);
const printB = fingerprint(B);
console.log(`解一张 ${shape.width}×${shape.height} 的图并取指纹：${Date.now() - started} 毫秒（含两张）`);
assert.equal(difference(printA, printA), 0, '同一张图差是 0');
const gap = difference(printA, printB);
console.log(`两张不同的截图，指纹差 ${gap.toFixed(4)}`);
assert.ok(gap > 0.012, '不同的两屏要认得出是换了');

// 放映：甲、甲（停稳，递）、甲（不重递）、乙（刚换，还在动）、乙（停稳，递）、乙、甲、乙（一直在动，不递）、乙（停稳但递过乙了……上一张递的是乙，不重递）
const reel = [A, A, A, B, B, B, A, B, B];
const expected = ['moving', 'sent', 'same', 'moving', 'sent', 'same', 'moving', 'moving', 'same'];
let frame = 0;
const sentFrames = [];
const watcher = createWatcher({
  grab: async () => reel[frame++],
  send: async image => { sentFrames.push(image === A ? '甲' : '乙'); },
});
const got = [];
for (let index = 0; index < reel.length; index += 1) got.push(await watcher.tick());
assert.deepEqual(got, expected);
assert.deepEqual(sentFrames, ['甲', '乙']);
console.log('盯屏的规矩：过（停稳才递，递过的不重递，一直在动不递）');
