// Gem Hub's look: a hand drawn font, banner pictures for the panels and card colors.
const zlib = require('node:zlib');

// Each letter is a few lines on a grid 4 wide and 6 tall.
const FONT = {
  A: '06 01 10 30 41 46,03 43', B: '06 00 30 41 42 33 03,33 44 45 36 06', C: '41 30 10 01 05 16 36 45', D: '00 20 42 44 26 06 00',
  E: '40 00 06 46,03 33', F: '40 00 06,03 33', G: '41 30 10 01 05 16 36 45 43 23', H: '00 06,40 46,03 43', I: '10 30,20 26,16 36',
  J: '40 45 36 16 05', K: '00 06,40 04,13 46', L: '00 06 46', M: '06 00 23 40 46', N: '06 00 46 40', O: '10 30 41 45 36 16 05 01 10',
  P: '06 00 30 41 42 33 03', Q: '10 30 41 45 36 16 05 01 10,24 46', R: '06 00 30 41 42 33 03,23 46', S: '41 30 10 01 02 13 33 44 45 36 16 05',
  T: '00 40,20 26', U: '00 05 16 36 45 40', V: '00 26 40', W: '00 16 23 36 40', X: '00 46,40 06', Y: '00 23 40,23 26', Z: '00 40 06 46',
  0: '10 30 41 45 36 16 05 01 10', 1: '11 20 26,16 36', 2: '01 10 30 41 42 06 46', 3: '00 40 22 33 44 45 36 16 05', 4: '36 30 04 44',
  5: '40 00 02 32 43 45 36 06', 6: '30 10 01 05 16 36 45 44 33 03', 7: '00 40 16', 8: '10 30 41 42 33 13 02 01 10,13 04 05 16 36 45 44 33',
  9: '43 13 02 01 10 30 41 45 36 16', '.': '26 26', '!': '20 24,26 26', '+': '21 25,03 43', '-': '13 33', x: '02 46,42 06', '?': '01 10 30 41 42 23 24,26 26',
};
const narrow = (c) => c === '.' || c === '!';

function textWidth(words, size) {
  return [...words].reduce((sum, c) => sum + (c === ' ' ? 3 : narrow(c) ? 2 : 6) * size, -2 * size);
}

// Draws words centred on cx, cy into RGBA pixels. size is the width of one grid square.
function write(pixels, width, words, cx, cy, size, thick, color) {
  const height = pixels.length / (width * 4);
  let left = cx - textWidth(words, size) / 2;
  for (const c of words) {
    const lines = [];
    for (const path of FONT[c]?.split(',') ?? []) {
      const points = path.split(' ').map((p) => [left + (p[0] - (narrow(c) ? 2 : 0)) * size, cy + (p[1] - 3) * size]);
      for (let n = 1; n < points.length; n++) lines.push([points[n - 1], points[n]]);
    }
    for (const [[ax, ay], [bx, by]] of lines) {
      const r = thick / 2, dx = bx - ax, dy = by - ay, long = dx * dx + dy * dy || 1;
      for (let y = Math.max(0, Math.floor(Math.min(ay, by) - r - 1)); y <= Math.min(height - 1, Math.max(ay, by) + r + 1); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - r - 1)); x <= Math.min(width - 1, Math.max(ax, bx) + r + 1); x++) {
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / long));
          const cover = Math.min(1, r + 0.5 - Math.hypot(x - ax - t * dx, y - ay - t * dy)); // soft edges
          if (cover <= 0) continue;
          const at = (y * width + x) * 4;
          for (let k = 0; k < 3; k++) pixels[at + k] += (color[k] - pixels[at + k]) * cover;
          pixels[at + 3] = 255;
        }
      }
    }
    left += (c === ' ' ? 3 : narrow(c) ? 2 : 6) * size;
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
  return out;
}
function png(width, height, pixels) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(pixels.buffer, y * width * 4, width * 4).copy(rows, y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// A cut gem, lit from the left
function jewel(pixels, width, cx, cy, r, [red, green, blue]) {
  const height = pixels.length / (width * 4);
  for (let y = Math.max(0, Math.floor(cy - r * 0.8)); y < Math.min(height, cy + r); y++) {
    const top = y < cy - r * 0.25;
    const half = top ? r * (0.6 + (0.4 * (y - cy + r * 0.8)) / (r * 0.55)) : r * (1 - (y - cy + r * 0.25) / (r * 1.25));
    for (let x = Math.max(0, Math.ceil(cx - half)); x <= Math.min(width - 1, cx + half); x++) {
      const side = (x - cx) / (half || 1);
      const light = (top ? 1.35 : 1) * (side < -0.35 ? 1.15 : side > 0.35 ? 0.65 : 0.9);
      pixels.set([red * light, green * light, blue * light, 255], (y * width + x) * 4);
    }
  }
}

const THEMES = {
  games: [123, 44, 191], dice: [211, 67, 85], flip: [214, 150, 20], mines: [200, 70, 40], blackjack: [20, 130, 80], race: [40, 110, 210],
  crash: [90, 50, 180], versus: [180, 40, 120], clans: [45, 85, 190], tickets: [20, 140, 130], event: [200, 40, 90],
};
const cache = new Map();

// A wide banner: title and a smaller line under it
function banner(theme, title, line) {
  const key = `${theme}:${title}:${line}`;
  if (cache.has(key)) return cache.get(key);
  const W = 960, H = 240, tone = THEMES[theme] ?? THEMES.games;
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const glow = Math.max(0, 1 - Math.hypot((x - W / 2) / 520, (y - H / 2) / 210));
      const stripe = (x + y) % 80 < 40 ? 1 : 0.93;
      pixels.set([...tone.map((v) => (12 + v * (0.22 + glow * 0.75)) * stripe), 255], (y * W + x) * 4);
    }
  }
  for (const [x, y, r, color] of [[78, 80, 40, [190, 130, 255]], [128, 170, 24, [90, 200, 255]], [882, 84, 40, [90, 235, 160]], [830, 174, 24, [255, 210, 80]]]) jewel(pixels, W, x, y, r, color);
  const size = Math.min(13.5, 620 / textWidth(title, 1));
  write(pixels, W, title, W / 2 + 4, 100 + 6, size, size * 1.7, [20, 8, 34]);
  write(pixels, W, title, W / 2, 100, size, size * 1.7, [255, 255, 255]);
  write(pixels, W, line, W / 2, 192, Math.min(5, 640 / textWidth(line, 1)), 6, [255, 226, 140]);
  const picture = png(W, H, pixels);
  cache.set(key, picture);
  return picture;
}

// Card colors, chosen by the emoji a title starts with
const TINTS = [[/^(✨|🎉|💰|🏆|🎁|💜)/u, 0x2ecc71], [/^(💨|💥|⚠|🔒)/u, 0xed4245], [/^(🤝|⌛|⏳|⚡)/u, 0xf1c40f], [/^(🚀|🏁|🛡)/u, 0x3b82f6]];
const tint = (title) => TINTS.find(([start]) => start.test(title))?.[1] ?? 0x7b2cbf;

// A message made of one card: banner, text, rows of buttons
function panelCard(theme, title, line, blocks) {
  const { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags } = require('discord.js');
  const [r, g, b] = THEMES[theme];
  const card = new ContainerBuilder().setAccentColor((r << 16) | (g << 8) | b)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://banner.png')));
  for (const block of blocks) {
    if (typeof block === 'string') card.addTextDisplayComponents(new TextDisplayBuilder().setContent(block));
    else if (block === null) card.addSeparatorComponents(new SeparatorBuilder());
    else card.addActionRowComponents(block);
  }
  return {
    components: [card],
    files: [{ attachment: banner(theme, title, line), name: 'banner.png' }],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

module.exports = { banner, panelCard, write, textWidth, tint, THEMES };
