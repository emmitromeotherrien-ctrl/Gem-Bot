// Pictures for the Crash game: the climbing counter, the explosion and the cash out.
const { W, H, gif, lzw, nearest, palette } = require('./art');
const { write, textWidth } = require('./banner');

const INK = [22, 6, 34];
const WHITE = [255, 255, 255];
const SKY = [38, 22, 66];

function rect(canvas, x0, y0, w, h, color) {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(H, Math.round(y0 + h)); y++) {
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(W, Math.round(x0 + w)); x++) canvas.set([...color, 255], (y * W + x) * 4);
  }
}
function polygon(canvas, points, color) {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(H, Math.max(...ys)); y++) {
    for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(W, Math.max(...xs)); x++) {
      let inside = false;
      for (let a = 0, b = points.length - 1; a < points.length; b = a++) {
        const [ax, ay] = points[a], [bx, by] = points[b];
        if ((ay > y + 0.5) !== (by > y + 0.5) && x + 0.5 < ((bx - ax) * (y + 0.5 - ay)) / (by - ay) + ax) inside = !inside;
      }
      if (inside) canvas.set([...color, 255], (y * W + x) * 4);
    }
  }
}
const circle = (canvas, cx, cy, r, color) => polygon(canvas, Array.from({ length: 24 }, (_, n) => [cx + r * Math.cos(n / 3.82), cy + r * Math.sin(n / 3.82)]), color);

// Space, with stars sliding down and left so the rocket seems to climb. Repeats every 12 frames.
function space(canvas, f) {
  rect(canvas, 0, 0, W, H, SKY);
  for (let n = 0; n < 60; n++) {
    const far = n % 3;
    const x = (((n * 97 - f * (far ? 40 : 80)) % W) + W) % W;
    const y = (n * 61 + f * (far ? 22.5 : 45)) % H;
    if (far) rect(canvas, x, y, 2, 2, [190, 180, 230]);
    else polygon(canvas, [[x, y], [x + 2, y], [x - 12, y + 14], [x - 13, y + 13]], WHITE);
  }
}

// A rocket pointing up and to the right
function rocket(canvas, cx, cy, f) {
  const turn = Math.PI / 4;
  const at = (points) => points.map(([x, y]) => [cx + x * Math.cos(turn) - y * Math.sin(turn), cy + x * Math.sin(turn) + y * Math.cos(turn)]);
  const flame = [58, 72, 64][f % 3];
  polygon(canvas, at([[-16, 30], [16, 30], [0, 30 + flame]]), [255, 120, 40]);
  polygon(canvas, at([[-9, 30], [9, 30], [0, 6 + flame]]), [255, 220, 60]);
  polygon(canvas, at([[-22, -4], [-42, 34], [-18, 28]]), [235, 50, 70]); // fins
  polygon(canvas, at([[22, -4], [42, 34], [18, 28]]), [235, 50, 70]);
  polygon(canvas, at([[0, -66], [17, -42], [24, -12], [19, 32], [-19, 32], [-24, -12], [-17, -42]]), INK);
  polygon(canvas, at([[0, -61], [14, -40], [20, -12], [16, 28], [-16, 28], [-20, -12], [-14, -40]]), WHITE);
  polygon(canvas, at([[4, -40], [20, -12], [16, 28], [6, 28]]), [200, 195, 220]); // shaded side
  polygon(canvas, at([[0, -61], [14, -40], [-14, -40]]), [235, 50, 70]); // nose
  const [[wx, wy]] = at([[0, -16]]);
  circle(canvas, wx, wy, 12, INK);
  circle(canvas, wx, wy, 9, [70, 160, 250]);
  circle(canvas, wx - 3, wy - 3, 3, WHITE);
}

const LEAD = 1.5; // seconds showing 1.00x before the climb, so the picture has time to load
const SPEED = 0.15; // bigger climbs faster
const TOP = 100;
const FPS = 100 / 7; // about one frame for every 0.01 at the start
// The multiplier this many seconds after the picture appears. The bot pays by this same rule.
const multiplierAt = (seconds) => Math.min(TOP, Math.floor(100 * Math.exp(SPEED * Math.max(0, seconds - LEAD))) / 100);
const secondsFor = (multiplier) => LEAD + Math.log(multiplier) / SPEED;

const big = (canvas, words, y, color, size = 14) => {
  const fit = Math.min(size, 250 / textWidth(words, 1)); // always inside the left side
  write(canvas, W, words, 150 + 3, y + 4, fit, fit * 1.5, INK);
  write(canvas, W, words, 150, y, fit, fit * 1.5, color);
};

// One animation for every flight, so it gives nothing away about where a ship will crash.
let flight = null;
function flying() {
  if (flight) return flight;
  const word = (n) => [n & 255, n >> 8];
  const colors = [];
  for (let n = 0; n < 256; n++) colors.push(...(n < 255 ? palette.subarray(n * 4, n * 4 + 3) : [0, 0, 0]));
  const parts = [Buffer.from('GIF89a'), Buffer.from([...word(W), ...word(H), 0xf7, 0, 0, ...colors])];
  const sky = new Uint8ClampedArray(W * H * 4);
  space(sky, 0);
  for (let n = 0; n < 8; n++) circle(sky, 318 - n * 22, 208 + n * 10, 9 - n * 0.8, [150, 140, 185]); // smoke

  const canvas = new Uint8ClampedArray(sky);
  const add = (x, y, w, h, delay) => {
    const pixels = new Uint8Array(w * h);
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const p = ((y + row) * W + x + col) * 4;
        pixels[row * w + col] = nearest(canvas[p], canvas[p + 1], canvas[p + 2]);
      }
    }
    parts.push(Buffer.from([0x21, 0xf9, 4, 4, ...word(delay), 0, 0, 0x2c, ...word(x), ...word(y), ...word(w), ...word(h), 0]), lzw(pixels));
  };
  const clear = (x, y, w, h) => {
    for (let row = y; row < y + h; row++) canvas.set(sky.subarray((row * W + x) * 4, (row * W + x + w) * 4), (row * W + x) * 4);
  };
  const number = (value) => {
    clear(0, 80, 300, 110);
    big(canvas, `${value.toFixed(2)}x`, 134, value < 2 ? WHITE : value < 10 ? [120, 255, 160] : [255, 215, 80]);
  };

  number(1);
  rocket(canvas, 372, 122, 0);
  add(0, 0, W, H, LEAD * 100);
  const frames = Math.ceil((Math.log(TOP) / SPEED) * FPS);
  for (let f = 1; f <= frames; f++) {
    number(multiplierAt(LEAD + f / FPS));
    add(0, 80, 300, 110, f === frames ? 6000 : 100 / FPS);
    if (f % 5 === 0) { // flickering engine
      clear(300, 40, 160, 190);
      rocket(canvas, 372 + Math.sin(f / 7) * 3, 122 + Math.cos(f / 6) * 3, f / 5);
      add(300, 40, 160, 190, 0);
    }
  }
  parts.push(Buffer.from([0x3b]));
  return (flight = Buffer.concat(parts));
}

const exploded = (multiplier) => gif(14, (canvas, f) => {
  space(canvas, 0);
  const grow = Math.min(1, (f + 3) / 9);
  for (const [color, size] of [[[235, 50, 70], 88], [[255, 120, 40], 66], [[255, 220, 60], 42], [WHITE, 18]]) {
    polygon(canvas, Array.from({ length: 24 }, (_, n) => {
      const r = size * grow * (n % 2 ? 0.6 : 1 + 0.12 * Math.sin(n + f));
      return [372 + r * Math.cos((n / 12) * Math.PI), 122 + r * Math.sin((n / 12) * Math.PI)];
    }), color);
  }
  if (f < 4) return;
  big(canvas, 'CRASHED', 80, [255, 90, 100], 9);
  big(canvas, `${multiplier.toFixed(2)}x`, 175, [255, 90, 100]);
}, 'table');

const cashed = (multiplier) => gif(8, (canvas, f) => {
  space(canvas, 0);
  rocket(canvas, 372 + f * 9, 122 - f * 9, f);
  big(canvas, 'CASHED', 80, [120, 255, 160], 9);
  big(canvas, `${multiplier.toFixed(2)}x`, 175, [120, 255, 160]);
}, 'table');

module.exports = { flying, exploded, cashed, multiplierAt, secondsFor, TOP };
