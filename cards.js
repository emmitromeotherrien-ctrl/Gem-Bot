// Builds the animated blackjack GIFs: 3D cards, drawn in code.
const { W, H, head, sprite, paste, text, confetti, gif, short } = require('./art');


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
const lean = (n, count) => (n - (count - 1) / 2) * 0.035;

// hand, dealer: card names. seen: what was on the table before this move.
// reveal: turn over the dealer's hole card. result: { label, won } once the round is over.
function blackjackGif({ hand, dealer, seen = { hand: 0, dealer: 0 }, reveal = false, result = null }) {
  const table = { player: hand.slice(0, seen.hand), dealer: dealer.slice(0, seen.dealer) };
  let shown = false; // is the hole card face up
  const frames = [];
  const snapshot = (extra = {}) => frames.push({ player: [...table.player], dealer: [...table.dealer], shown, ...extra });
  const hold = (count) => { for (let n = 0; n < count; n++) snapshot(); };
  const draw = (who) => {
    const card = (who === 'player' ? hand : dealer)[table[who].length];
    const hole = who === 'dealer' && table.dealer.length === 1 && !shown;
    for (let n = 1; n <= 8; n++) snapshot({ flying: { who, card, hole, t: n / 8 } });
    table[who].push(card);
    hold(2);
  };

  if (!seen.hand) { // new round: shuffle, then two cards each
    for (const split of [0.4, 0.8, 1, 0.8, 0.4, 0, 0.5, 0.9, 0.5, 0]) snapshot({ split });
    for (const who of ['player', 'dealer', 'player', 'dealer']) draw(who);
  } else {
    hold(1);
    while (table.player.length < hand.length) draw('player');
  }
  if (reveal) {
    hold(3);
    for (let n = 1; n <= 8; n++) snapshot({ flip: n / 8 });
    shown = true;
    hold(4);
    while (table.dealer.length < dealer.length) { draw('dealer'); hold(3); }
  }
  if (result) for (let n = 0; n < 8; n++) snapshot({ end: n });
  else hold(1);

  const data = gif(frames.length, (canvas, f) => {
    const frame = frames[f];
    if (frame.split) drawDeck(canvas, frame.split);
    else canvas.set(deckStill(), 0);
    for (const who of ['dealer', 'player']) {
      const cards = frame[who], flying = frame.flying?.who === who ? frame.flying : null;
      const count = cards.length + (flying ? 1 : 0);
      const slide = flying ? ease(flying.t) : 1; // the other cards move over to make room
      cards.forEach((card, n) => {
        const pose = {
          x: mix(seatX(n, cards.length), seatX(n, count), slide), y: ROW[who],
          roll: mix(lean(n, cards.length), lean(n, count), slide), turn: 0,
        };
        if (who === 'dealer' && n === 1 && !frame.shown) {
          pose.turn = Math.PI * (1 - ease(frame.flip ?? 0));
          pose.lift = Math.sin(Math.PI * (frame.flip ?? 0)) * 26;
        }
        drawCard(canvas, pose, card);
      });
      if (flying) {
        const t = ease(flying.t);
        drawCard(canvas, {
          x: mix(DECK.x - 9, seatX(count - 1, count), t),
          y: mix(DECK.y - 15, ROW[who], t),
          lift: Math.sin(Math.PI * flying.t) * 34,
          roll: mix(0, lean(count - 1, count), t) - Math.sin(Math.PI * t) * 0.35,
          turn: flying.hole ? Math.PI : Math.PI * (1 - ease(Math.max(0, (flying.t - 0.3) / 0.7))),
          size: 1 + Math.sin(Math.PI * flying.t) * 0.14,
        }, flying.card);
      }
    }
    if (frame.dealer.length) small(canvas, `DEALER ${value(frame.shown ? frame.dealer : frame.dealer.slice(0, 1))}`, 76, 150, 0.6);
    if (frame.player.length) small(canvas, `YOU ${value(frame.player)}`, 76, 176, 0.6);
    if (frame.end === undefined) return;
    const color = result.won ? 'green' : result.label === 'PUSH' ? 'blue' : 'red';
    const pop = Math.min(1, 0.55 + frame.end * 0.15);
    paste(canvas, `${color}_l`, W / 2, 328, pop);
    if (pop < 1) return;
    text(canvas, result.won ? `${result.label} +${short(result.won)}` : result.label, W / 2, 328, result.won > 0);
    if (result.won && result.label !== 'PUSH') confetti(canvas, frame.end);
  }, 'table', TALL, blackjackTable());

  return { data, ms: frames.length * 70 };
}

module.exports = blackjackGif;
