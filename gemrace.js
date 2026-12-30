// The Gem Race animation: two running gems on a dirt track with a checkered finish line.
const { W, H, paste, text, confetti, gif, short, head } = require('./art');

const COLORS = { Red: [240, 55, 75], Blue: [55, 135, 250], Green: [45, 205, 110], Purple: [170, 85, 235] };
const START = 100, FINISH = 422; // where the front of a gem is at the start and at the line
const LANES = [116, 186]; // ground level for you and the bot
const HALF = 21; // half a gem's width

function rect(canvas, x0, y0, x1, y1, color) {
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) canvas.set([...color, 255], (y * W + x) * 4);
  }
}

// A smooth filled shape. inside(x, y) says whether a point belongs to it.
function shape(canvas, x0, y0, x1, y1, color, inside, strength = 1) {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, Math.ceil(x1)); x++) {
      let hits = 0;
      for (let n = 0; n < 4; n++) if (inside(x + 0.25 + (n % 2) / 2, y + 0.25 + (n >> 1) / 2)) hits++;
      if (!hits) continue;
      const to = (y * W + x) * 4, cover = (hits / 4) * strength;
      for (let k = 0; k < 3; k++) canvas[to + k] += (color[k] - canvas[to + k]) * cover;
    }
  }
}

function polygon(canvas, points, color) {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  shape(canvas, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), color, (x, y) => {
    let inside = false;
    for (let a = 0, b = points.length - 1; a < points.length; b = a++) {
      const [ax, ay] = points[a], [bx, by] = points[b];
      if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside;
  });
}

const oval = (canvas, cx, cy, rx, ry, color, strength) =>
  shape(canvas, cx - rx, cy - ry, cx + rx, cy + ry, color, (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1, strength);

function leg(canvas, x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0, length = dx * dx + dy * dy || 1;
  shape(canvas, Math.min(x0, x1) - 3, Math.min(y0, y1) - 3, Math.max(x0, x1) + 3, Math.max(y0, y1) + 3, [20, 8, 30], (x, y) => {
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / length));
    return (x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2 <= 6;
  });
  oval(canvas, x1 + 2, y1, 5, 3, [250, 244, 225]);
}

// A cut gem with legs and eyes. stride is the running pose, spin moves the light across its facets.
function gem(canvas, x, ground, color, stride, spin) {
  const hop = Math.abs(Math.sin(stride)) * 6;
  const y = ground - 30 - hop; // middle of the gem
  oval(canvas, x, ground + 2, 19 - hop, 5, [20, 8, 10], 0.45);
  for (const side of [-1, 1]) {
    const swing = Math.sin(stride) * side * 10;
    leg(canvas, x + side * 7, y + 12, x + side * 7 + swing, ground - Math.max(0, Math.cos(stride) * side) * 7);
  }
  const tone = (k) => color.map((c) => (k > 0 ? c + (255 - c) * k : c * (1 + k)));
  const top = [[-12, -18], [0, -18], [12, -18]], mid = [[-HALF, -5], [-7, -5], [7, -5], [HALF, -5]], tip = [0, 21];
  const facets = [
    [top[0], mid[0], mid[1]], [top[0], mid[1], top[1]], [top[1], mid[1], mid[2]], [top[1], mid[2], top[2]], [top[2], mid[2], mid[3]],
    [mid[0], mid[1], tip], [mid[1], mid[2], tip], [mid[2], mid[3], tip],
  ];
  const place = (points) => points.map(([px, py]) => [x + px, y + py]);
  polygon(canvas, place([[-13, -20], [13, -20], [HALF + 3, -5], [0, 24], [-HALF - 3, -5]]), [20, 8, 30]); // outline
  facets.forEach((points, n) => polygon(canvas, place(points), tone(0.45 * Math.sin(spin + n * 1.9) + (n < 5 ? 0.14 : -0.16))));
  for (const eye of [-1, 9]) {
    oval(canvas, x + eye, y - 4, 4, 5, [255, 255, 255]);
    oval(canvas, x + eye + 1.5, y - 3.5, 2, 2.6, [20, 8, 30]);
  }
}

// words in the sprite font, drawn at any size
function words(canvas, message, cx, cy, scale) {
  const widths = [...message].map((c) => (c === ' ' ? 10 : head[`_${c}`][1] - 3) * scale);
  let x = cx - widths.reduce((a, b) => a + b, 0) / 2;
  [...message].forEach((c, n) => { if (c !== ' ') paste(canvas, `_${c}`, x + widths[n] / 2, cy, scale); x += widths[n]; });
}

let track;
function background() {
  if (track) return track;
  track = new Uint8ClampedArray(W * H * 4);
  rect(track, 0, 0, W, H, [34, 150, 72]); // grass
  for (let n = 0; n < 420; n++) rect(track, (n * 137) % W, (n * 89) % H, ((n * 137) % W) + 2, ((n * 89) % H) + 4, n % 2 ? [26, 110, 54] : [52, 184, 90]);
  rect(track, 0, 62, W, 212, [150, 105, 20]); // dirt
  for (let n = 0; n < 650; n++) {
    const x = (n * 211) % W, y = 64 + ((n * 67) % 146);
    rect(track, x, y, x + 2 + (n % 3), y + 2, [[124, 90, 14], [178, 132, 55], [110, 76, 18]][n % 3]);
  }
  for (const y of [59, 135, 212]) rect(track, 0, y, W, y + 4, [235, 225, 195]); // lane edges
  rect(track, START + 3, 63, START + 7, 212, [250, 244, 225]); // start line
  for (let y = 63; y < 212; y += 10) { // checkered finish line
    for (let c = 0; c < 2; c++) rect(track, FINISH + c * 10, y, FINISH + c * 10 + 10, Math.min(212, y + 10), (((y - 63) / 10) + c) % 2 ? [15, 10, 20] : [255, 250, 235]);
  }
  return track;
}

// mine, bot: color names. won: whether the player's gem crosses first. payout: what they receive.
module.exports = function gemRaceGif({ mine, bot, won, payout }) {
  const COUNT = 18, RUN = 46, AFTER = 9;
  const margin = 0.86 + Math.random() * 0.11; // how far the loser is when the winner crosses
  const phase = Math.random() * 6;
  // Both gems surge and fade so the lead can change; the winner is always the first to reach 1.
  const progress = (u, winner) => {
    const wave = Math.sin(u * Math.PI * 3 + phase) * Math.sin(u * Math.PI) * 0.07;
    return winner ? Math.min(1, u - wave * 0.8) : Math.min(0.975, u * margin + wave * (1 - u * 0.5));
  };

  const data = gif(COUNT + RUN + AFTER, (canvas, f) => {
    const t = Math.max(0, f - COUNT + 1);
    const u = Math.min(1, t / RUN);
    const done = f - COUNT - RUN + 1; // frames since the finish
    [[mine, won, 'YOU'], [bot, !won, 'BOT']].forEach(([name, winner, label], lane) => {
      const x = START - HALF + progress(u, winner) * (FINISH - START) + (winner && done > 0 ? Math.min(done * 3, 14) : 0);
      const moving = t > 0 && done <= (winner ? 4 : 0);
      if (moving) for (let n = 1; n <= 3; n++) oval(canvas, x - 18 - n * 11, LANES[lane] - 2 - ((f + n) % 3) * 3, 7 - n, 6 - n, [214, 178, 120], 0.65 - n * 0.13);
      gem(canvas, x, LANES[lane], COLORS[name], moving ? f * 1.25 + lane * 1.6 : 0, f * 0.45 + lane * 3);
      words(canvas, label, 28, LANES[lane] - 24, 0.7);
    });
    if (f < COUNT) words(canvas, f < 5 ? '3' : f < 10 ? '2' : f < 15 ? '1' : 'GO', W / 2, 31, 1.2);
    else if (done <= 0) words(canvas, 'GEM RACE', W / 2, 31, 0.8);
    if (done <= 0) return;
    words(canvas, won ? `${mine.toUpperCase()} WINS` : `${bot.toUpperCase()} WINS`, W / 2, 31, 1);
    paste(canvas, won ? 'green_l' : 'red_l', W / 2, 242);
    text(canvas, won ? `YOU WIN +${short(payout)}` : 'BOT WINS', W / 2, 242, won);
    if (won) confetti(canvas, done);
  }, 'table', H, background());

  return { data, ms: (COUNT + RUN + AFTER) * 70 };
};
