// Draws the 3D coin and dice as animated GIFs. No extra packages needed.
const BG = 0, EDGE = 1, DARK = 2, GOLD = 3; // gold uses 3-5, die colors use 6-17
const PALETTE = [
  '2b1b45', '15101f', '3a2a05', 'a87408', 'd99a12', 'ffc933',
  '8f1d2c', 'c92a3e', 'ff4d63', '174a9c', '2167d1', '4a90ff',
  '17712f', '1f9e42', '3ddc68', '9c7d0a', 'd4aa0e', 'ffd93b',
];
const rx = (a) => ([x, y, z]) => [x, y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
const ry = (a) => ([x, y, z]) => [x * Math.cos(a) + z * Math.sin(a), y, -x * Math.sin(a) + z * Math.cos(a)];
const chain = (...fs) => (p) => fs.reduceRight((q, f) => f(q), p);

function fill(c, points, color) {
  const ys = points.map((p) => p[1]);
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(c.h - 1, Math.ceil(Math.max(...ys))); y++) {
    const xs = [];
    points.forEach(([x1, y1], n) => {
      const [x2, y2] = points[(n + 1) % points.length];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
    });
    xs.sort((a, b) => a - b);
    for (let n = 0; n + 1 < xs.length; n += 2) {
      for (let x = Math.max(0, Math.round(xs[n])); x < Math.min(c.w, Math.round(xs[n + 1])); x++) c.px[y * c.w + x] = color;
    }
  }
}

const shade = (normal) => (normal[2] > 0.85 ? 2 : normal[1] > 0.3 || normal[2] > 0.45 ? 1 : 0);
const FACES = [ // normal, then two directions along the face
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
];
const TO_FRONT = [(p) => p, ry(-Math.PI / 2), ry(Math.PI), ry(Math.PI / 2), rx(Math.PI / 2), rx(-Math.PI / 2)];
const FACE_COLOR = [0, 1, 2, 3, 0, 1];

function die(c, cx, cy, size, turn) {
  const screen = (p) => [cx + p[0] * size, cy - p[1] * size];
  FACES.forEach(([n, u, v], f) => {
    const normal = turn(n);
    if (normal[2] <= 0.01) return;
    const quad = (s) => [[-s, -s], [s, -s], [s, s], [-s, s]].map(([a, b]) => screen(turn(n.map((k, j) => k + u[j] * a + v[j] * b))));
    fill(c, quad(1), EDGE);
    fill(c, quad(0.86), 6 + FACE_COLOR[f] * 3 + shade(normal));
  });
}

function coin(c, cx, cy, size, turn) {
  const screen = (p) => { const q = turn(p); return [cx + q[0] * size, cy - q[1] * size]; };
  const ring = (r, z) => Array.from({ length: 36 }, (_, n) => [r * Math.cos((n / 18) * Math.PI), r * Math.sin((n / 18) * Math.PI), z]);
  const near = ring(1, 0.13), far = ring(1, -0.13);
  near.forEach((p, n) => {
    const m = (n + 1) % near.length;
    if (turn([p[0], p[1], 0])[2] > 0) fill(c, [p, near[m], far[m], far[n]].map(screen), n % 2 ? GOLD : DARK);
  });
  const front = turn([0, 0, 1])[2] > 0;
  const z = front ? 0.13 : -0.13;
  fill(c, ring(1, z).map(screen), GOLD + 2);
  fill(c, ring(0.82, z).map(screen), GOLD + 1);
  // H on the front, T on the back (flipped so it reads upright after turning over)
  const bars = front
    ? [[-0.42, -0.5, -0.18, 0.5], [0.18, -0.5, 0.42, 0.5], [-0.2, -0.12, 0.2, 0.12]]
    : [[-0.45, 0.26, 0.45, 0.5], [-0.13, -0.5, 0.13, 0.3]];
  for (const [x1, y1, x2, y2] of bars) {
    fill(c, [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(([x, y]) => screen([x, front ? y : -y, z])), DARK);
  }
}

function lzw(pixels) {
  const out = [], CLEAR = 32, END = 33;
  let bits = 0, count = 0, size = 6, next = 34, dict = new Map();
  const emit = (code) => {
    bits |= code << count;
    count += size;
    while (count >= 8) { out.push(bits & 255); bits >>= 8; count -= 8; }
  };
  emit(CLEAR);
  let current = pixels[0];
  for (let n = 1; n < pixels.length; n++) {
    const key = (current << 8) | pixels[n];
    if (dict.has(key)) { current = dict.get(key); continue; }
    emit(current);
    if (next < 4096) {
      if (next === 1 << size) size++;
      dict.set(key, next++);
    } else { emit(CLEAR); dict = new Map(); size = 6; next = 34; }
    current = pixels[n];
  }
  emit(current);
  emit(END);
  if (count) out.push(bits & 255);
  const blocks = [5];
  for (let n = 0; n < out.length; n += 255) {
    const part = out.slice(n, n + 255);
    blocks.push(part.length, ...part);
  }
  blocks.push(0);
  return Buffer.from(blocks);
}

function gif(w, h, draw, frames = 24) {
  const word = (n) => [n & 255, n >> 8];
  const colors = Array.from({ length: 32 }, (_, n) => [...Buffer.from(PALETTE[n] ?? '000000', 'hex')]).flat();
  const parts = [Buffer.from('GIF89a'), Buffer.from([...word(w), ...word(h), 0xf4, 0, 0, ...colors])];
  for (let f = 0; f <= frames; f++) {
    const c = { w, h, px: new Uint8Array(w * h) };
    c.px.fill(BG);
    draw(c, f / frames);
    const delay = f === frames ? 6000 : 9; // hold the result
    parts.push(Buffer.from([0x21, 0xf9, 4, 4, ...word(delay), 0, 0, 0x2c, 0, 0, 0, 0, ...word(w), ...word(h), 0]), lzw(c.px));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

// results: four color numbers, 0 Red, 1 Blue, 2 Green, 3 Yellow
const diceGif = (results) => gif(440, 160, (c, t) => {
  const left = (1 - t) ** 2;
  results.forEach((color, n) => {
    const turn = chain(rx(0.2), ry(-0.22), rx(left * (11 + n * 2)), ry(left * (14 - n * 2)), TO_FRONT[color]);
    die(c, 58 + n * 108, 102 - Math.abs(Math.sin(t * Math.PI * 3)) * (1 - t) * 60, 30, turn);
  });
});

const coinGif = (heads) => gif(220, 260, (c, t) => {
  const angle = (heads ? 0 : Math.PI) - (1 - t) ** 2 * Math.PI * 10;
  coin(c, 110, 180 - Math.sin(Math.PI * t) * 110, 68, chain(ry(0.22), rx(angle)));
});

module.exports = { diceGif, coinGif };
