// 看屏规矩的验收（不开浏览器）：重点验“她点下去的那一刻，先把她刚看完的那一页递了”。
// 用法：node eyes/looker.test.mjs
import assert from 'node:assert/strict';
import { cropPng, decodePng, encodePng } from './png.mjs';
import { createLooker } from './web-watch.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const page = shade => encodePng({ width: 160, height: 72, channels: 1, pixels: Buffer.alloc(160 * 72, shade) });
const [A, B, C, D] = [20, 90, 160, 230].map(page);
const names = new Map([[A, '甲'], [B, '乙'], [C, '丙'], [D, '丁']]);

// 先验裁图：裁出来的大小对，像素也对。
const striped = Buffer.alloc(8 * 4 * 3);
for (let index = 0; index < 8 * 4; index += 1) striped.fill(index, index * 3, index * 3 + 3);
const cropped = decodePng(cropPng(encodePng({ width: 8, height: 4, channels: 3, pixels: striped }), { x: 2, y: 1, width: 3, height: 2 }));
assert.deepEqual([cropped.width, cropped.height, cropped.pixels[0], cropped.pixels[cropped.pixels.length - 1]], [3, 2, 10, 20]);

let screen = A;
const sent = [];
const looker = createLooker({ shoot: async () => screen, send: async frame => { sent.push(names.get(frame)); }, settleMs: 30, gapMs: 30 });

looker.nudge(); // 进门看一眼
await sleep(200);
assert.deepEqual(sent, ['甲']);

screen = B;
looker.nudge(A); // 她点了一下：点之前是甲（递过了，不重递），停下来是乙
await sleep(200);
assert.deepEqual(sent, ['甲', '乙']);

screen = C;
looker.nudge(B); // 再点一下：屏幕换成丙
await sleep(10); // 丙还没来得及等到“停稳”那一眼……
screen = D;
looker.nudge(C); // ……她又点了：丙是她刚看完的那一页，这一刻就得递，不能漏
assert.deepEqual(sent, ['甲', '乙', '丙'], '连点得快，中间那一页也要递到');
await sleep(250);
assert.deepEqual(sent, ['甲', '乙', '丙', '丁']);

looker.nudge(D); // 没换屏的乱点，不重递
await sleep(200);
assert.deepEqual(sent, ['甲', '乙', '丙', '丁']);
console.log('看屏的规矩：过（裁图对、点下去那一刻先递刚看完的那页、连点不漏、不重递）');
