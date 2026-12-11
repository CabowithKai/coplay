// 说话：他的一句话，贴到游戏画面底下那一条上。
// 用法：node door/say.mjs 想说的话        （话里有引号、换行的，用管道喂：echo "……" | node door/say.mjs）
//   DOOR_URL  小门的地址，默认 http://127.0.0.1:6005
//   DOOR_KEY  小门的钥匙；不写就读同一个文件夹下的 state/key.txt
//   DOOR_STATE 小门用它换过存东西的文件夹的话，这里写同一个，钥匙就去那儿读
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const door = (process.env.DOOR_URL || 'http://127.0.0.1:6005').replace(/\/$/, '');
const stateDir = process.env.DOOR_STATE ? path.resolve(process.env.DOOR_STATE) : path.join(HERE, 'state');
const key = process.env.DOOR_KEY || (await readFile(path.join(stateDir, 'key.txt'), 'utf8').catch(() => '')).trim();

let words = process.argv.slice(2).join(' ').trim();
if (!words && !process.stdin.isTTY) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  words = Buffer.concat(chunks).toString('utf8').trim();
}
if (!words) {
  console.error('用法：node door/say.mjs 想说的话');
  process.exit(2);
}
if (!key) {
  console.error('没有钥匙：先把小门开一回（它会自己配一把），或者用 DOOR_KEY 给一把');
  process.exit(2);
}

const response = await fetch(`${door}/say`, { method: 'POST', headers: { 'x-door-key': key, 'content-type': 'text/plain; charset=utf-8' }, body: words })
  .catch(error => ({ ok: false, status: 0, text: async () => error.cause?.code || error.message }));
const answer = await response.text();
if (!response.ok) {
  console.error(`没说出去（${response.status || '小门没应'}）：${answer.slice(0, 200)}`);
  process.exit(1);
}
console.log('说出去了');
