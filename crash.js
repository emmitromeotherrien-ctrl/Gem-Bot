// Pictures for the Crash game: a looping rocket flight and the explosion.
const { W, H, paste, text, gif } = require('./art');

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

let flight = null;
function flying() {
  if (flight) return flight;
  const data = gif(12, (canvas, f) => {
    space(canvas, f);
    for (let n = 0; n < 9; n++) circle(canvas, 190 - n * 24 - (f % 3) * 8, 185 + n * 14 + (f % 3) * 4, 9 - n * 0.7, [150, 140, 185]); // smoke
    rocket(canvas, 262 + Math.sin((f / 12) * Math.PI * 2) * 3, 125 + Math.cos((f / 12) * Math.PI * 4) * 3, f);
  });
  // make it loop, and stop the last frame from being held
  const last = data.lastIndexOf(Buffer.from([0x21, 0xf9, 4, 5]));
  data.writeUInt16LE(7, last + 4);
  const start = 13 + 256 * 3;
  const loop = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('NETSCAPE2.0'), Buffer.from([3, 1, 0, 0, 0])]);
  flight = Buffer.concat([data.subarray(0, start), loop, data.subarray(start)]);
  return flight;
}

const exploded = (multiplier) => gif(14, (canvas, f) => {
  space(canvas, 0);
  const grow = Math.min(1, (f + 3) / 9);
  for (const [color, size] of [[[235, 50, 70], 88], [[255, 120, 40], 66], [[255, 220, 60], 42], [WHITE, 18]]) {
    polygon(canvas, Array.from({ length: 24 }, (_, n) => {
      const r = size * grow * (n % 2 ? 0.6 : 1 + 0.12 * Math.sin(n + f));
      return [262 + r * Math.cos((n / 12) * Math.PI), 125 + r * Math.sin((n / 12) * Math.PI)];
    }), color);
  }
  if (f < 4) return;
  paste(canvas, 'red_l', W / 2, 232);
  text(canvas, `CRASHED ${multiplier.toFixed(2)}X`, W / 2, 232);
});

module.exports = { flying, exploded };
