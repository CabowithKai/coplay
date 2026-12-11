// 不靠任何外面的库，把一张 PNG 截图缩成一小块灰度指纹，用来比“画面变没变”。
import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 只认截屏会出的那种：8 位、不隔行的灰度 / RGB / RGBA。
export function decodePng(buffer) {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error('不是 PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const parts = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      const color = data[9];
      const interlace = data[12];
      channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[color];
      if (depth !== 8 || !channels || interlace) throw new Error('这种 PNG 认不了（要 8 位、不隔行）');
    } else if (type === 'IDAT') {
      parts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const out = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[out + x - channels] : 0;
      const up = y > 0 ? pixels[out + x - stride] : 0;
      const corner = x >= channels && y > 0 ? pixels[out + x - stride - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - corner;
        const a = Math.abs(estimate - left);
        const b = Math.abs(estimate - up);
        const c = Math.abs(estimate - corner);
        predicted = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[out + x] = (raw[line + x] + predicted) & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) c = CRC_TABLE[(c ^ buffer[index]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

// 把解开的像素重新包成一张 PNG（不讲究压得多小，讲究快）。
export function encodePng({ width, height, channels, pixels }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = { 1: 0, 2: 4, 3: 2, 4: 6 }[channels];
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

// 从一张 PNG 里裁出一块（x、y、width、height 是像素），裁出界的部分自动收回来。
export function cropPng(buffer, rect) {
  const image = decodePng(buffer);
  const left = Math.max(0, Math.min(image.width - 1, Math.round(rect.x)));
  const top = Math.max(0, Math.min(image.height - 1, Math.round(rect.y)));
  const width = Math.max(1, Math.min(image.width - left, Math.round(rect.width)));
  const height = Math.max(1, Math.min(image.height - top, Math.round(rect.height)));
  if (left === 0 && top === 0 && width === image.width && height === image.height) return buffer;
  const stride = width * image.channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const from = ((top + y) * image.width + left) * image.channels;
    image.pixels.copy(pixels, y * stride, from, from + stride);
  }
  return encodePng({ width, height, channels: image.channels, pixels });
}

// 把图上的一块涂黑（x、y、width、height 是像素）。用来遮住叠在游戏上面、不该被当成游戏文字的东西。
export function blackoutPng(buffer, rect) {
  const image = decodePng(buffer);
  const left = Math.max(0, Math.floor(rect.x));
  const top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(image.width, Math.ceil(rect.x + rect.width));
  const bottom = Math.min(image.height, Math.ceil(rect.y + rect.height));
  if (right <= left || bottom <= top) return buffer;
  const colours = Math.min(image.channels, 3);
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const index = (y * image.width + x) * image.channels;
      for (let channel = 0; channel < colours; channel += 1) image.pixels[index + channel] = 0;
    }
  }
  return encodePng(image);
}

// 在图上她点过的地方画一个圈（at.x、at.y 是 0 到 1 的相对位置），好让认字的那位看出她点的是哪一句。
export function markPng(buffer, at) {
  const image = decodePng(buffer);
  if (image.channels < 3) return buffer;
  const cx = at.x * image.width;
  const cy = at.y * image.height;
  const radius = Math.max(14, Math.min(image.width, image.height) * 0.045);
  const thick = Math.max(3, radius * 0.22);
  const paint = (x, y, r, g, b) => {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
    const index = (y * image.width + x) * image.channels;
    image.pixels[index] = r;
    image.pixels[index + 1] = g;
    image.pixels[index + 2] = b;
  };
  for (let y = Math.floor(cy - radius - thick); y <= cy + radius + thick; y += 1) {
    for (let x = Math.floor(cx - radius - thick); x <= cx + radius + thick; x += 1) {
      const distance = Math.hypot(x - cx, y - cy);
      if (Math.abs(distance - radius) <= thick / 2) paint(x, y, 255, 0, 255); // 洋红的圈
      else if (Math.abs(distance - radius) <= thick) paint(x, y, 255, 255, 255); // 白边，压在什么底色上都看得见
    }
  }
  return encodePng(image);
}

// 灰度指纹：把画面分成 cols × rows 个格子，每格取九个点的平均亮度。
export function fingerprint(buffer, cols = 36, rows = 80) {
  const { width, height, channels, pixels } = decodePng(buffer);
  const landscape = width > height;
  const gridX = landscape ? rows : cols;
  const gridY = landscape ? cols : rows;
  const cells = new Uint8Array(gridX * gridY);
  const colour = channels >= 3;
  for (let gy = 0; gy < gridY; gy += 1) {
    for (let gx = 0; gx < gridX; gx += 1) {
      let sum = 0;
      for (let sy = 1; sy <= 3; sy += 1) {
        for (let sx = 1; sx <= 3; sx += 1) {
          const x = Math.min(width - 1, Math.floor((gx + sx / 4) * width / gridX));
          const y = Math.min(height - 1, Math.floor((gy + sy / 4) * height / gridY));
          const at = (y * width + x) * channels;
          sum += colour ? (pixels[at] + pixels[at + 1] + pixels[at + 2]) / 3 : pixels[at];
        }
      }
      cells[gy * gridX + gx] = Math.round(sum / 9);
    }
  }
  return cells;
}

// 两张指纹有几个格子变了。文字游戏翻一页，往往背景不动、只换文字框里那一句话：
// 平均下来差得微乎其微，可那一行字压着的十几二十个格子变得很明显。所以数格子，不算平均。
// 一两个格子在闪（比如“点击继续”的小箭头）不算换屏。大小对不上（转了屏）算全变了。
export function changedCells(a, b, tolerance = 12) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let count = 0;
  for (let index = 0; index < a.length; index += 1) if (Math.abs(a[index] - b[index]) > tolerance) count += 1;
  return count;
}

// 两张指纹平均差多少：0 是一模一样，1 是全黑对全白。大小对不上（比如转了屏）算全变了。
export function difference(a, b) {
  if (!a || !b || a.length !== b.length) return 1;
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += Math.abs(a[index] - b[index]);
  return sum / a.length / 255;
}
