#!/usr/bin/env node
// 走线的安卓：电脑隔着数据线自己盯着手机屏幕。画面换了、又停稳了，就截一张递给小门。
// 她只管玩，不用敲任何东西；字一个一个往外蹦的时候它会等字蹦完，长按快进的时候它几乎不递。
// 用法：DOOR_KEY=钥匙 node eyes/adb-watch.mjs
//   DOOR_URL             小门的地址，默认 http://127.0.0.1:6005
//   ADB_SERIAL           有好几台手机连着时，指明哪一台
//   WATCH_EVERY_MS       多久看一眼，默认 900
//   WATCH_STILL_CELLS    两眼之间变了不超过几个格子算“停稳了”，默认 2
//   WATCH_CHANGED_CELLS  跟上次递进去的那张差到几个格子以上算“换了一屏”，默认 4
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { changedCells, fingerprint } from './png.mjs';

const run = promisify(execFile);

// 盯屏的规矩单独拎出来，好让它脱离手机也能验：grab 给一张 PNG，send 把它递走。
// 画面一直不肯停（立绘在眨眼、背景在飘）的时候，连着 restless 眼都在动，也递一张，免得整段戏漏掉。
export function createWatcher({ grab, send, still = 2, changed = 4, restless = 6, log = () => {} }) {
  let previous = null; // 上一眼
  let sent = null; // 上次递进去的那张
  let calm = 0; // 连着几眼没动
  let moving = 0; // 连着几眼在动
  return {
    async tick() {
      const frame = await grab();
      const print = fingerprint(frame);
      const quiet = previous && changedCells(print, previous) <= still;
      calm = quiet ? calm + 1 : 0;
      moving = quiet ? 0 : moving + 1;
      previous = print;
      if (calm < 1 && moving < restless) return 'moving'; // 还在动：字在蹦、在转场、在快进
      if (sent && changedCells(print, sent) < changed) return 'same'; // 还是递过的那一屏
      sent = print;
      moving = 0;
      send(frame).catch(error => log(`递不进去：${error.message || error}`));
      return 'sent';
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const door = (process.env.DOOR_URL || 'http://127.0.0.1:6005').replace(/\/$/, '');
  const key = process.env.DOOR_KEY;
  if (!key) {
    console.error('要先给一把小门的钥匙：DOOR_KEY=…');
    process.exit(2);
  }
  const serial = process.env.ADB_SERIAL ? ['-s', process.env.ADB_SERIAL] : [];
  const every = Number(process.env.WATCH_EVERY_MS) || 900;
  const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

  const grab = async () => {
    const { stdout } = await run('adb', [...serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 15_000 });
    return stdout;
  };
  const send = async frame => {
    const response = await fetch(`${door}/snap`, { method: 'POST', headers: { 'x-door-key': key, 'content-type': 'image/png' }, body: frame });
    const text = await response.text();
    if (!response.ok) throw new Error(text);
    if (!text.startsWith('（')) console.log(`[${stamp()}]\n${text}`); // 新认出来的字，顺手在这儿滚一遍
  };

  const watcher = createWatcher({
    grab,
    send,
    still: Number(process.env.WATCH_STILL_CELLS) || undefined,
    changed: Number(process.env.WATCH_CHANGED_CELLS) || undefined,
    log: text => console.error(`[${stamp()}] ${text}`),
  });

  console.log(`开始盯着手机屏幕，每 ${every} 毫秒看一眼。Ctrl-C 收工。`);
  let grumbled = false;
  for (;;) {
    const started = Date.now();
    try {
      await watcher.tick();
      grumbled = false;
    } catch (error) {
      if (!grumbled) console.error(`[${stamp()}] 看不到手机：${String(error.stderr || error.message || error).trim().slice(0, 200)}`);
      grumbled = true;
    }
    await new Promise(resolve => setTimeout(resolve, Math.max(100, every - (Date.now() - started))));
  }
}
