// Builds the animated dice, coin and blackjack GIFs from the 3D sprites in sprites.bin.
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

function paste(canvas, name, cx, cy, scale = 1) {
  const s = sprite(name);
  const w = Math.round(s.w * scale), h = Math.round(s.h * scale), height = canvas.length / (W * 4);
  const left = Math.round(cx - w / 2), top = Math.round(cy - h / 2);
  for (let y = Math.max(0, -top); y < h && top + y < height; y++) {
    for (let x = Math.max(0, -left); x < w && left + x < W; x++) {
      const from = (Math.floor(y / scale) * s.w + Math.floor(x / scale)) * 4, alpha = s.data[from + 3];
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
      if (y + dy < canvas.length / (W * 4) - 6) canvas.set([...colors[n % 6], 255], ((y + dy) * W + x + dx) * 4);
    }
  }
}

const codes = new Int16Array(4096 * 256); // lzw dictionary, 0 = not there yet
const used = [];
const reset = () => { while (used.length) codes[used.pop()] = 0; };

function lzw(pixels) {
  const out = [];
  let bits = 0, count = 0, size = 9, next = 258;
  const emit = (code) => {
    bits |= code << count;
    count += size;
    while (count >= 8) { out.push(bits & 255); bits >>>= 8; count -= 8; }
  };
  reset();
  emit(CLEAR);
  let current = pixels[0];
  for (let n = 1; n < pixels.length; n++) {
    const key = current * 256 + pixels[n];
    const found = codes[key];
    if (found) { current = found; continue; }
    emit(current);
    if (next < 4096) {
      if (next === 1 << size) size++;
      codes[key] = next++;
      used.push(key);
    } else { emit(CLEAR); reset(); size = 9; next = 258; }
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

function gif(frames, draw, scene = 'bg', height = H, background = sprite(scene).data) {
  const word = (n) => [n & 255, n >> 8];
  const colors = [];
  for (let n = 0; n < 256; n++) colors.push(...(n < 255 ? palette.subarray(n * 4, n * 4 + 3) : [0, 0, 0]));
  const parts = [Buffer.from('GIF89a'), Buffer.from([...word(W), ...word(height), 0xf7, 0, 0, ...colors])];
  let previous = null, last = null;
  for (let f = 0; f < frames; f++) {
    const canvas = new Uint8ClampedArray(background);
    draw(canvas, f);
    const pixels = new Uint8Array(W * height);
    const now = new Uint32Array(canvas.buffer);
    for (let p = 0; p < W * height; p++) pixels[p] = last && now[p] === last[p] ? previous[p] : nearest(canvas[p * 4], canvas[p * 4 + 1], canvas[p * 4 + 2]);
    last = now;
    // only send the pixels that changed since the last frame
    const changed = previous ? pixels.map((v, p) => (v === previous[p] ? SAME : v)) : pixels;
    previous = pixels;
    const delay = f === frames - 1 ? 6000 : 7;
    parts.push(Buffer.from([0x21, 0xf9, 4, 5, ...word(delay), SAME, 0, 0x2c, 0, 0, 0, 0, ...word(W), ...word(height), 0]), lzw(changed));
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

// ---------- Blackjack: 3D cards, drawn in code ----------

const TALL = 360, CW = 72, CH = 104; // picture height and card size
const TW = CW * 3, TH = CH * 3; // cards are painted at 3x and shrunk, for smooth edges
const DECK = { x: 428, y: 158 };
const ROW = { dealer: 76, player: 238 };

// Rank symbols as pen strokes in a box 10 wide and 16 tall
const oval = (cx, cy, rx, ry) => Array.from({ length: 17 }, (_, n) => [cx + rx * Math.sin((n / 8) * Math.PI), cy - ry * Math.cos((n / 8) * Math.PI)]);
const STROKES = {
  A: [[[0, 16], [5, 0], [10, 16]], [[2, 11], [8, 11]]],
  2: [[[0, 3], [3, 0], [7, 0], [10, 3], [10, 6], [0, 16], [10, 16]]],
  3: [[[0, 0], [10, 0], [4, 7], [8, 7], [10, 10], [10, 13], [7, 16], [3, 16], [0, 13]]],
  4: [[[7, 16], [7, 0], [0, 11], [10, 11]]],
  5: [[[10, 0], [1, 0], [0, 7], [7, 7], [10, 10], [10, 13], [7, 16], [2, 16], [0, 14]]],
  6: [[[8, 0], [3, 3], [0, 9], [0, 13], [3, 16], [7, 16], [10, 13], [10, 10], [7, 8], [3, 8], [0, 10]]],
  7: [[[0, 0], [10, 0], [3, 16]]],
  8: [oval(5, 4, 4, 4), oval(5, 12, 5, 4)],
  9: [[[10, 6], [7, 8], [3, 8], [0, 6], [0, 3], [3, 0], [7, 0], [10, 3], [10, 7], [7, 13], [2, 16]]],
  10: [[[0, 3], [2, 0], [2, 16]], oval(8, 8, 3.2, 8)],
  J: [[[3, 0], [10, 0]], [[8, 0], [8, 12], [5, 16], [2, 16], [0, 12]]],
  Q: [oval(5, 7.5, 5, 7.5), [[6, 11], [10, 16]]],
  K: [[[0, 0], [0, 16]], [[10, 0], [0, 9]], [[3, 7], [10, 16]]],
};

const inTriangle = (x, y, x1, y1, x2, y2, x3, y3) => {
  const a = (x - x2) * (y1 - y2) - (x1 - x2) * (y - y2);
  const b = (x - x3) * (y2 - y3) - (x2 - x3) * (y - y3);
  const c = (x - x1) * (y3 - y1) - (x3 - x1) * (y - y1);
  return !((a < 0 || b < 0 || c < 0) && (a > 0 || b > 0 || c > 0));
};
const inCircle = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
const SHAPES = { // x and y run from -1 to 1
  '♥': (x, y) => inCircle(x, y, -0.46, -0.36, 0.52) || inCircle(x, y, 0.46, -0.36, 0.52) || inTriangle(x, y, -0.93, -0.13, 0.93, -0.13, 0, 0.98),
  '♦': (x, y) => Math.abs(x) / 0.78 + Math.abs(y) <= 1,
  '♠': (x, y) => inCircle(x, y, -0.46, 0.16, 0.5) || inCircle(x, y, 0.46, 0.16, 0.5) || inTriangle(x, y, -0.91, -0.06, 0.91, -0.06, 0, -1) || inTriangle(x, y, 0, 0.1, -0.34, 1, 0.34, 1),
  '♣': (x, y) => inCircle(x, y, 0, -0.52, 0.45) || inCircle(x, y, -0.52, 0.18, 0.45) || inCircle(x, y, 0.52, 0.18, 0.45) || inCircle(x, y, 0, 0.08, 0.25) || inTriangle(x, y, 0, 0.05, -0.34, 1, 0.34, 1),
};

// Paints every pixel of a card texture inside the box that passes the test
function fill(tex, x0, y0, x1, y1, color, test) {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(TH, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(TW, Math.ceil(x1)); x++) {
      if (!test || test(x + 0.5, y + 0.5)) tex.set([...color, 255], (y * TW + x) * 4);
    }
  }
}
const rounded = (inset, r) => (x, y) => {
  const dx = Math.max(inset + r - x, 0, x - (TW - inset - r)), dy = Math.max(inset + r - y, 0, y - (TH - inset - r));
  return x >= inset && y >= inset && x <= TW - inset && y <= TH - inset && dx * dx + dy * dy <= r * r;
};
const pip = (tex, suit, cx, cy, r, color, flip) =>
  fill(tex, cx - r, cy - r, cx + r, cy + r, color, (x, y) => SHAPES[suit]((x - cx) / r, ((y - cy) / r) * (flip ? -1 : 1)));

function symbol(tex, rank, left, top, unit, thick, color, flip) {
  for (const line of STROKES[rank]) {
    for (let n = 1; n < line.length; n++) {
      const [ax, ay, bx, by] = [...line[n - 1], ...line[n]].map((v, k) => {
        const at = (k % 2 ? top : left) + v * unit;
        return flip ? (k % 2 ? TH : TW) - at : at;
      });
      const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy || 1;
      fill(tex, Math.min(ax, bx) - thick, Math.min(ay, by) - thick, Math.max(ax, bx) + thick, Math.max(ay, by) + thick, color, (x, y) => {
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length));
        return (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= thick * thick;
      });
    }
  }
}

// Where the big pips sit, as fractions of the card
const L = 0.33, M = 0.5, R = 0.67;
const PIPS = {
  2: [[M, 0.22], [M, 0.78]],
  3: [[M, 0.22], [M, 0.5], [M, 0.78]],
  4: [[L, 0.22], [R, 0.22], [L, 0.78], [R, 0.78]],
  5: [[L, 0.22], [R, 0.22], [M, 0.5], [L, 0.78], [R, 0.78]],
  6: [[L, 0.22], [R, 0.22], [L, 0.5], [R, 0.5], [L, 0.78], [R, 0.78]],
  7: [[L, 0.22], [R, 0.22], [M, 0.36], [L, 0.5], [R, 0.5], [L, 0.78], [R, 0.78]],
  8: [[L, 0.22], [R, 0.22], [M, 0.36], [L, 0.5], [R, 0.5], [M, 0.64], [L, 0.78], [R, 0.78]],
  9: [[L, 0.2], [R, 0.2], [L, 0.4], [R, 0.4], [M, 0.5], [L, 0.6], [R, 0.6], [L, 0.8], [R, 0.8]],
  10: [[L, 0.2], [R, 0.2], [M, 0.3], [L, 0.4], [R, 0.4], [L, 0.6], [R, 0.6], [M, 0.7], [L, 0.8], [R, 0.8]],
};

const textures = new Map();
function texture(card) { // card is like 'A♠' or '10♥'; 'back' is the face-down side
  if (textures.has(card)) return textures.get(card);
  const tex = new Uint8ClampedArray(TW * TH * 4);
  const gold = [222, 170, 64], white = [250, 248, 244];
  if (card === 'back') {
    fill(tex, 0, 0, TW, TH, white, rounded(0, 22));
    fill(tex, 0, 0, TW, TH, [74, 36, 140], rounded(10, 16));
    fill(tex, 0, 0, TW, TH, [112, 62, 190], (x, y) => rounded(18, 12)(x, y) && ((x + y) % 36 < 5 || (x - y + TH) % 36 < 5));
    fill(tex, 0, 0, TW, TH, gold, (x, y) => rounded(18, 12)(x, y) && !rounded(24, 9)(x, y));
    fill(tex, 0, 0, TW, TH, gold, (x, y) => SHAPES['♦']((x - TW / 2) / 62, (y - TH / 2) / 68));
    fill(tex, 0, 0, TW, TH, [190, 130, 255], (x, y) => SHAPES['♦']((x - TW / 2) / 48, (y - TH / 2) / 53));
    fill(tex, 0, 0, TW, TH, [225, 196, 255], (x, y) => y < TH / 2 && SHAPES['♦']((x - TW / 2) / 30, (y - TH / 2) / 33));
  } else {
    const suit = card.slice(-1), rank = card.slice(0, -1);
    const ink = suit === '♥' || suit === '♦' ? [204, 28, 52] : [28, 26, 40];
    fill(tex, 0, 0, TW, TH, [150, 146, 160], rounded(0, 22));
    fill(tex, 0, 0, TW, TH, white, rounded(3, 20));
    for (const flip of [false, true]) { // corner index, top left and bottom right
      symbol(tex, rank, 16, 18, 3, 4.6, ink, flip);
      pip(tex, suit, flip ? TW - 31 : 31, flip ? TH - 88 : 88, 15, ink, flip);
    }
    if (PIPS[rank]) {
      for (const [x, y] of PIPS[rank]) pip(tex, suit, x * TW, y * TH, rank === '2' || rank === '3' ? 30 : 23, ink, y > 0.55);
    } else if (rank === 'A') {
      pip(tex, suit, TW / 2, TH / 2, 66, ink);
    } else { // face cards: gold frame, crown, big letter
      const frame = (inset) => (x, y) => x > 50 + inset && x < TW - 50 - inset && y > 50 + inset && y < TH - 50 - inset;
      fill(tex, 0, 0, TW, TH, gold, frame(0));
      fill(tex, 0, 0, TW, TH, suit === '♥' || suit === '♦' ? [255, 232, 220] : [226, 228, 250], frame(6));
      fill(tex, 0, 0, TW, TH, gold, (x, y) => x > 72 && x < TW - 72 && y > 100 && y < 114);
      for (const x of [80, TW / 2, TW - 80]) fill(tex, 0, 0, TW, TH, gold, (px, py) => inTriangle(px, py, x - 22, 104, x + 22, 104, x, 68));
      symbol(tex, rank, TW / 2 - 30, 130, 6, 8, ink);
      pip(tex, suit, TW / 2, TH - 80, 22, ink);
    }
  }
  textures.set(card, tex);
  return tex;
}

// Screen corners of a card. turn 0 = face up, PI = face down; roll spins it on the table.
function corners({ x, y, turn = 0, roll = 0, size = 1 }) {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const px = (sx * CW * size) / 2, py = (sy * CH * size) / 2;
    const rx = px * Math.cos(roll) - py * Math.sin(roll), ry = px * Math.sin(roll) + py * Math.cos(roll);
    const depth = 320 / (320 + rx * Math.sin(turn)); // perspective
    const side = Math.cos(turn) < 0 ? -1 : 1; // keeps the back the right way round
    return [x + rx * Math.cos(turn) * side * depth, y + ry * depth];
  });
}

// Draws a four-cornered shape in true perspective, with 2x2 smoothing. paint(u, v) gives [r, g, b, a].
function quad(points, paint, out) { // out collects pixel, red, green, blue, cover
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = points;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const d = (x1 - x2) * (y3 - y2) - (x3 - x2) * (y1 - y2);
  if (Math.abs(d) < 1) return; // seen edge on
  const g = (sx * (y3 - y2) - (x3 - x2) * sy) / d, h = ((x1 - x2) * sy - sx * (y1 - y2)) / d;
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, e = y1 - y0 + g * y1, f = y3 - y0 + h * y3;
  // inverse of the unit square to screen mapping
  const A = f - y0 * h, B = x0 * h - b, C = b * y0 - x0 * f, D = y0 * g - e, E = a - x0 * g, F = x0 * e - a * y0;
  const G = e * h - f * g, K = b * g - a * h, I = a * f - b * e;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(TALL, Math.ceil(Math.max(...ys))); y++) {
    for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(W, Math.ceil(Math.max(...xs))); x++) {
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let n = 0; n < 4; n++) {
        const px = x + 0.25 + (n % 2) / 2, py = y + 0.25 + (n >> 1) / 2;
        const w = G * px + K * py + I, u = (A * px + B * py + C) / w, v = (D * px + E * py + F) / w;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const c = paint(u, v);
        const k = c[3] / 255;
        red += c[0] * k; green += c[1] * k; blue += c[2] * k; alpha += k;
      }
      if (!alpha) continue;
      out.push((y * W + x) * 4, red / alpha, green / alpha, blue / alpha, alpha / 4);
    }
  }
}

const drawn = new Map();
function blend(canvas, pixels) {
  for (let n = 0; n < pixels.length; n += 5) {
    const to = pixels[n], cover = pixels[n + 4];
    for (let k = 0; k < 3; k++) canvas[to + k] += (pixels[n + 1 + k] - canvas[to + k]) * cover;
  }
}

// One card with its shadow and edge. lift = height above the table.
function drawCard(canvas, pose, card) {
  const key = [card, pose.x, pose.y, pose.turn ?? 0, pose.roll ?? 0, pose.size ?? 1, pose.lift ?? 0].join();
  if (drawn.has(key)) return blend(canvas, drawn.get(key));
  const out = [];
  const turn = pose.turn ?? 0, lift = pose.lift ?? 0;
  const faceDown = Math.cos(turn) < 0;
  const tex = texture(faceDown ? 'back' : card);
  const shade = 0.55 + 0.45 * Math.abs(Math.cos(turn));
  const at = (u, v) => (Math.floor(v * TH) * TW + Math.floor(u * TW)) * 4;
  const points = corners({ ...pose, y: pose.y - lift });
  const shadow = corners({ ...pose, x: pose.x + 5 + lift * 0.3, y: pose.y + 6 });
  quad(shadow, (u, v) => [0, 12, 16, tex[at(u, v) + 3] * Math.max(0.15, 0.45 - lift / 200)], out);
  quad(points.map(([x, y]) => [x + 1.5, y + 2]), (u, v) => [170, 160, 185, tex[at(u, v) + 3]], out);
  quad(points, (u, v) => {
    const p = at(u, v);
    return [tex[p] * shade, tex[p + 1] * shade, tex[p + 2] * shade, tex[p + 3]];
  }, out);
  if (drawn.size >= 600) drawn.delete(drawn.keys().next().value);
  drawn.set(key, Float32Array.from(out));
  blend(canvas, drawn.get(key));
}

// The deck you draw from. split opens it in two for the shuffle.
function drawDeck(canvas, split = 0) {
  for (const side of split ? [-1, 1] : [0]) {
    for (let n = 0; n < (split ? 5 : 10); n++) {
      const pose = { x: DECK.x + side * split * 26 - n, y: DECK.y - n * 1.6, roll: side * split * 0.22 };
      const shade = [];
      quad(corners(pose).map(([x, y]) => [x + 3, y + 3]), () => [0, 12, 16, 70], shade);
      blend(canvas, shade);
      drawCard(canvas, { ...pose, turn: Math.PI }, 'back');
    }
  }
}

let still;
function deckStill() { // table with the deck resting on it
  if (still) return still;
  still = new Uint8ClampedArray(blackjackTable());
  drawDeck(still);
  return still;
}

let felt;
function blackjackTable() {
  if (felt) return felt;
  const source = sprite('table').data;
  felt = new Uint8ClampedArray(W * TALL * 4);
  for (let y = 0; y < TALL; y++) {
    const row = Math.floor((y * H) / TALL);
    felt.set(source.subarray(row * W * 4, (row + 1) * W * 4), y * W * 4);
  }
  for (let x = 134; x <= 372; x++) { // gold arc across the middle
    const y = Math.round(150 + 24 * (1 - ((x - 210) / 180) ** 2));
    for (let dy = 0; dy < 2; dy++) felt.set([190, 158, 84, 255], ((y + dy) * W + x) * 4);
  }
  return felt;
}

// words drawn smaller than the sprite font, centred on cx
function small(canvas, words, cx, cy, scale) {
  const widths = [...words].map((c) => (c === ' ' ? 10 : head[`_${c}`][1] - 3) * scale);
  let x = cx - widths.reduce((a, b) => a + b, 0) / 2;
  [...words].forEach((c, n) => { if (c !== ' ') paste(canvas, `_${c}`, x + widths[n] / 2, cy, scale); x += widths[n]; });
}

function value(cards) {
  let sum = 0, aces = 0;
  for (const card of cards) {
    const rank = card.slice(0, -1);
    if (rank === 'A') aces++;
    sum += rank === 'A' ? 11 : Math.min(10, Number(rank) || 10);
  }
  while (sum > 21 && aces--) sum -= 10;
  return sum;
}

const ease = (t) => t * t * (3 - 2 * t);
const mix = (a, b, t) => a + (b - a) * t;
const seatX = (n, count) => 210 + (n - (count - 1) / 2) * Math.min(CW + 8, 250 / Math.max(1, count - 1));
const lean = (n, count) => (n - (count
