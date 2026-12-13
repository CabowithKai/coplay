// 蹲门口：给住在一个开着的窗口里的他用（Claude Code 这类能在后台跑命令、命令跑完会被叫醒的）。
// 它一直等，等到小门来戳才把那段话打出来、然后退出；他读完、回完话，再跑一遍接着等。
// 用法：node door/wait.mjs
//   DOOR_URL   小门的地址，默认 http://127.0.0.1:6005
//   DOOR_KEY   小门的钥匙；不写就读同一个文件夹下的 state/key.txt
//   DOOR_STATE 小门用它换过存东西的文件夹的话，这里写同一个，钥匙就去那儿读
//   WAIT_HOURS 最多蹲几个小时，默认 4。到点没人戳就说一声、退出
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const door = (process.env.DOOR_URL || 'http://127.0.0.1:6005').replace(/\/$/, '');
const stateDir = process.env.DOOR_STATE ? path.resolve(process.env.DOOR_STATE) : path.join(HERE, 'state');
const key = process.env.DOOR_KEY || (await readFile(path.join(stateDir, 'key.txt'), 'utf8').catch(() => '')).trim();
if (!key) {
  console.error('没有钥匙：先把小门开一回（它会自己配一把），或者用 DOOR_KEY 给一把');
  process.exit(2);
}

const hours = Number(process.env.WAIT_HOURS) || 4;
const slice = Number(process.env.WAIT_SLICE_MS) || 4 * 60_000; // 一口气等多久再松手重来（验收用得着把它调短）
const until = Date.now() + hours * 3600_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// 小门在别的机器上的话（门牌是个网址），隔着网闪一下、小门重开一下都是常事：够不着就缓五秒再来，连着一分钟都够不着才撤。
// 小门就在本机的话，够不着多半是它没开，马上说。
const far = !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(door);
let misses = 0;
const missed = async why => {
  misses += 1;
  if (!far || misses >= 12) {
    console.error(`（小门没应：${why}）`);
    process.exit(1);
  }
  await sleep(5000);
};

while (Date.now() < until) {
  try {
    // Node 自带的 fetch 等回话最多等五分钟，所以每隔几分钟松一次手，再接着等。没人接的那一戳小门会留着，不会丢。
    const response = await fetch(`${door}/wait`, { headers: { 'x-door-key': key }, signal: AbortSignal.timeout(slice) });
    if (response.status === 401) {
      console.error('钥匙不对');
      process.exit(2);
    }
    const text = (await response.text()).trim();
    if (response.ok && text) {
      console.log(text);
      process.exit(0);
    }
    if (response.ok) misses = 0;
    else if (far) { await missed(`回的是 ${response.status}`); continue; }
  } catch (error) {
    const gaveUp = error.name === 'TimeoutError' || error.name === 'AbortError' || error.cause?.code === 'UND_ERR_HEADERS_TIMEOUT';
    if (gaveUp) misses = 0;
    else { await missed(error.cause?.code || error.message); continue; }
  }
  await sleep(500);
}
console.log(`（蹲了 ${hours} 个小时没人戳，先撤了）`);
