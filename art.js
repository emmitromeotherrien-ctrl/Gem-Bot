// Builds the animated dice and coin GIFs from the 3D sprites in sprites.bin.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const W = 480, H = 270, CLEAR = 256, END = 257, SAME = 255;
const raw = zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'sprites.bin')));
const headLength = raw.readUInt32LE(0);
const head = JSON.parse(raw.subarray(4, 4 + headLength).toString());
const sprite = (name) => {
  const [offset, w, h] = head[name];
  return { w, h, data: raw.subarray(4 + headLength + offset, 4 + headLength + offset + w * h * 4) };
};
const palette = sprite('palette').data;
const lookup = new Int16Array(32768).fill(-1);
function nearest(r, g, b) {
  const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
  if (lookup[key] >= 0) return lookup[key];
  let best = 0, score = Infinity;
  for (let n = 0; n < 255; n++) {
    const d = (palette[n * 4] - r) ** 2 + (palette[n * 4 + 1] - g) ** 2 + (palette[n * 4 + 2] - b) ** 2;
    if (d < score) { best = n; score = d; }
  }
  return (lookup[key] = best);
}

function paste(canvas, name, cx, cy) {
  const s = sprite(name);
  const left = Math.round(cx - s.w / 2), top = Math.round(cy - s.h / 2);
  for (let y = Math.max(0, -top); y < s.h && top + y < H; y++) {
    for (let x = Math.max(0, -left); x < s.w && left + x < W; x++) {
      const from = (y * s.w + x) * 4, alpha = s.data[from + 3];
      if (!alpha) continue;
      const to = ((top + y) * W + left + x) * 4;
      for (let k = 0; k < 3; k++) canvas[to + k] += ((s.data[from + k] - canvas[to + k]) * alpha) / 255;
    }
  }
}

function text(canvas, words, cx, cy, extra) {
  const glyphs = [...words].map((c) => (c === ' ' ? null : `_${c}`));
  const widths = glyphs.map((g) => (g ? head[g][1] - 3 : 10));
  let x = cx - (widths.reduce((a, b) => a + b, 0) + (extra ? 36 : 0)) / 2;
  glyphs.forEach((g, n) => { if (g) paste(canvas, g, x + widths[n] / 2, cy); x += widths[n]; });
  if (extra) drawGem(canvas, x + 20, cy);
}

// Small gem after the winnings
function drawGem(canvas, cx, cy) {
  for (let y = -11; y <= 13; y++) {
    const half = y < -3 ? 9 + (y + 11) / 2 : 13 * (1 - (y + 3) / 16);
    for (let x = -Math.floor(half); x <= half; x++) {
      const to = ((cy + y) * W + Math.round(cx) + x) * 4;
      canvas.set(y < -3 ? [222, 196, 255, 255] : x < 0 ? [190, 130, 255, 255] : [140, 80, 220, 255], to);
    }
  }
}

function confetti(canvas, t) {
  const colors = [[255, 80, 100], [80, 160, 255], [80, 220, 120], [255, 210, 60], [200, 120, 255], [255, 255, 255]];
  for (let n = 0; n < 70; n++) {
    const x = (n % 2 ? 14 : 384) + ((n * 37) % 80);
    const y = Math.round(150 + ((n * 53) % 90) + t * 6);
    for (let dy = 0; dy < 5; dy++) for (let dx = 0; dx < 8; dx++) {
      if (y + dy < H - 6) canvas.set([...colors[n % 6], 255], ((y + dy) * W + x + dx) * 4);
    }
  }
}

function lzw(pixels) {
  const out = [];
  let bits = 0, count = 0, size = 9, next = 258, dict = new Map();
  const emit = (code) => {
    bits |= code << count;
    count += size;
    while (count >= 8) { out.push(bits & 255); bits >>>= 8; count -= 8; }
  };
  emit(CLEAR);
  let current = pixels[0];
  for (let n = 1; n < pixels.length; n++) {
    const key = current * 256 + pixels[n];
    const found = dict.get(key);
    if (found !== undefined) { current = found; continue; }
    emit(current);
    if (next < 4096) {
      if (next === 1 << size) size++;
      dict.set(key, next++);
    } else { emit(CLEAR); dict = new Map(); size = 9; next = 258; }
    current = pixels[n];
  }
  emit(current);
  emit(END);
  if (count) out.push(bits & 255);
  const blocks = [8];
  for (let n = 0; n < out.length; n += 255) {
    const part = out.slice(n, n + 255);
    blocks.push(part.length, ...part);
  }
  blocks.push(0);
  return Buffer.from(blocks);
}

function gif(frames, draw, scene = 'bg') {
  const word = (n) => [n & 255, n >> 8];
  const colors = [];
  for (let n = 0; n < 256; n++) colors.push(...(n < 255 ? palette.subarray(n * 4, n * 4 + 3) : [0, 0, 0]));
  const parts = [Buffer.from('GIF89a'), Buffer.from([...word(W), ...word(H), 0xf7, 0, 0, ...colors])];
  let previous = null;
  for (let f = 0; f < frames; f++) {
    const canvas = new Uint8ClampedArray(sprite(scene).data);
    draw(canvas, f);
    const pixels = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) pixels[p] = nearest(canvas[p * 4], canvas[p * 4 + 1], canvas[p * 4 + 2]);
    // only send the pixels that changed since the last frame
    const changed = previous ? pixels.map((v, p) => (v === previous[p] ? SAME : v)) : pixels;
    previous = pixels;
    const delay = f === frames - 1 ? 6000 : 7;
    parts.push(Buffer.from([0x21, 0xf9, 4, 5, ...word(delay), SAME, 0, 0x2c, 0, 0, 0, 0, ...word(W), ...word(H), 0]), lzw(changed));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

const COLOR = ['red', 'blue', 'green', 'yellow'];
const short = (n) => {
  for (const [size, letter] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (n >= size) return `${Math.floor((n / size) * 10) / 10}${letter}`;
  return String(n);
};

function banner(canvas, won) {
  paste(canvas, won ? 'green_l' : 'gray_l', W / 2, 232);
  text(canvas, won ? `YOU WIN +${short(won)}` : 'NO WIN', W / 2, 232, won > 0);
}

// results: four color numbers, pick: the player's color number
const diceGif = (results, pick, won) => gif(25, (canvas, f) => {
  results.forEach((color, n) => {
    const step = Math.max(0, Math.min(15, f - n)); // dice land one after another
    const bounce = Math.abs(Math.sin((step / 15) * Math.PI * 2)) * (1 - step / 15) * 55;
    paste(canvas, `die${color}_${step}`, 72 + n * 112, (n === 1 || n === 2 ? 86 : 104) - bounce);
  });
  if (f < 20) return;
  paste(canvas, `${COLOR[pick]}_s`, W / 2, 184);
  text(canvas, `${COLOR[pick].toUpperCase()} X ${results.filter((c) => c === pick).length}`, W / 2, 184);
  banner(canvas, won);
  if (won) confetti(canvas, f - 20);
}, 'table');

const coinGif = (heads, won) => {
  const flips = heads ? 24 : 30; // ends on pose 0 (heads) or pose 6 (tails)
  return gif(flips + 5, (canvas, f) => {
    const t = Math.min(1, f / flips);
    paste(canvas, `coin${Math.min(f, flips) % 12}`, W / 2, 125 - Math.sin(Math.PI * t) * 45);
    if (f <= flips) return;
    paste(canvas, 'yellow_s', W / 2, 32);
    text(canvas, heads ? 'HEADS' : 'TAILS', W / 2, 32);
    banner(canvas, won);
    if (won) confetti(canvas, f - flips);
  }, 'table');
};

module.exports = { diceGif, coinGif };
