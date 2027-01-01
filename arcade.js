// Crash, player against player duels and game history.
const crypto = require('node:crypto');
const { MessageFlags } = require('discord.js');
const store = require('./database');
const { GemError } = store;

store.db.exec('CREATE TABLE IF NOT EXISTS game_history (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, game TEXT NOT NULL, wager INTEGER NOT NULL, payout INTEGER NOT NULL, at INTEGER NOT NULL)');

const GRACE = 0.6; // seconds
const CHALLENGE_LASTS = 2 * 60_000;
const DUELS = { coin: '🪙 Coinflip Duel', race: '🏁 Gem Race Duel', roll: '🎲 High Roll Duel' };
// what each duel lets the players pick
const SIDES = {
  coin: { Heads: '🪙 Heads', Tails: '🪙 Tails' },
  race: { Red: '🔴 Red', Blue: '🔵 Blue', Green: '🟢 Green', Purple: '🟣 Purple' },
  roll: { High: '⬆️ High wins', Low: '⬇️ Low wins' },
};

module.exports = ({ fmt, view, button, row, ButtonStyle, active, sleep, vanish, bump, onTransfer }) => {
  const log = (error) => console.error('Game error:', error.message);

  function record(user, game, wager, payout) {
    store.db.prepare('INSERT INTO game_history (user, game, wager, payout, at) VALUES (?, ?, ?, ?, ?)').run(user, game, wager, payout, Date.now());
  }

  function history(i) {
    const lines = store.db.prepare('SELECT * FROM game_history WHERE user = ? ORDER BY id DESC LIMIT 10').all(i.user.id).map((g) => {
      const net = g.payout - g.wager;
      const result = net > 0 ? `✅ Won ${fmt(g.payout)}` : net < 0 ? (g.payout ? `❌ Got back ${fmt(g.payout)}` : '❌ Lost') : '🤝 Tie';
      return `**${g.game}** • bet ${fmt(g.wager)} • ${result} • <t:${Math.floor(g.at / 1000)}:R>`;
    });
    return i.reply({ ...view('📜 Your Last 10 Games', lines.join('\n') || 'You have not finished any games yet.'), flags: MessageFlags.Ephemeral });
  }

  // ---------- crash ----------
  // The rocket passes a multiplier m with chance 0.97 / m, so no cash out timing beats another.
  function crashPoint() {
    return 0.97 / (crypto.randomInt(1, 1e9 + 1) / 1e9);
  }

  const picture = (payload, data, name) => {
    payload.embeds[0].setImage(`attachment://${name}`);
    return { ...payload, files: [{ attachment: data, name }], attachments: [] };
  };

  // Seconds of flight so far. GRACE makes up for the picture loading on the player's screen.
  const flown = (game) => (Date.now() - game.started) / 1000 - GRACE;

  // Ends a flight and shows the result. mult is what the player gets paid at, or 0 for a crash.
  // Everything before the first await happens at once, so a flight can only end one time.
  async function land(game, mult) {
    if (game.done) return;
    game.done = true;
    clearTimeout(game.timer);
    active.delete(game.id);
    const won = Math.floor(game.wager * mult);
    const balance = store.settle(game.id, game.owner, won);
    record(game.owner, 'Crash', game.wager, won);
    const pictures = require('./crash');
    const payload = mult
      ? picture(view('💰 Cashed Out', `<@${game.owner}> bet ${fmt(game.wager)}\n## ${mult.toFixed(2)}x → ${fmt(won)}\nThe ship went on to crash at **${game.crash.toFixed(2)}x**.\nBalance: ${fmt(balance)}`), pictures.cashed(mult), 'cashed.gif')
      : picture(view('💥 Crashed!', `<@${game.owner}> lost ${fmt(game.wager)}\n## Blew up at ${game.crash.toFixed(2)}x\nBalance: ${fmt(balance)}`), pictures.exploded(game.crash), 'crashed.gif');
    await game.message.editReply(payload);
    vanish(game.message);
  }

  async function crash(i, wager, autoText = '') {
    const me = i.user.id;
    if ([...active.values()].some((g) => g.owner === me && g.type === 'crash')) throw new GemError('Your rocket is still flying.');
    const pictures = require('./crash');
    const typed = autoText.trim().replace(/x$/i, '');
    const auto = typed ? Math.floor(Number(typed) * 100) / 100 : 0;
    if (typed && !(auto > 1 && auto <= pictures.TOP)) throw new GemError(`Auto cash out must be a number from 1.01 to ${pictures.TOP}, or left empty.`);
    const game = { id: crypto.randomUUID(), type: 'crash', owner: me, wager, message: i, crash: Math.max(1, Math.floor(crashPoint() * 100) / 100) };
    store.stake(game.id, me, wager);
    active.set(game.id, game);
    try {
      await i.deferReply();
      if (game.crash <= 1) return await land(game, 0); // blew up on the launch pad
      const text = `<@${game.owner}> bet ${fmt(game.wager)}${auto ? `\nAuto cash out at **${auto.toFixed(2)}x**` : ''}`;
      const flight = view('🚀 Crash', text, [row(button(`cash:${game.id}`, '💰 CASH OUT', ButtonStyle.Success))]);
      await i.editReply(picture(flight, pictures.flying(), 'rocket.gif'));
      game.started = Date.now();
      bump(i.channelId);
      const target = auto || pictures.TOP;
      const pays = target < game.crash; // does the ship get that far?
      game.timer = setTimeout(() => land(game, pays ? target : 0).catch(log), (pictures.secondsFor(pays ? target : game.crash) + GRACE) * 1000);
    } catch (error) {
      if (!game.done) { game.done = true; active.delete(game.id); store.refund(game.id); }
      throw error;
    }
  }

  async function cashOut(i, game) {
    if (!game.started) return i.deferUpdate(); // still launching
    const mult = require('./crash').multiplierAt(flown(game));
    await Promise.all([i.deferUpdate(), land(game, mult < game.crash ? mult : 0)]);
  }

  // ---------- player against player ----------
  // Shown privately after pressing a duel button, before the wager box.
  function choose(i, kind) {
    if (!SIDES[kind]) throw new GemError('This panel is old. Use the newest one.');
    const buttons = Object.entries(SIDES[kind]).map(([side, label]) => button(`new:duel:${kind}.${side}`, label, ButtonStyle.Primary));
    return i.reply({ ...view(DUELS[kind], 'Pick your side.', [row(...buttons)]), flags: MessageFlags.Ephemeral });
  }

  async function challenge(i, choice, wager) {
    const me = i.user.id;
    const [kind, side] = choice.split('.');
    if (!SIDES[kind]?.[side]) throw new GemError('This panel is old. Use the newest one.');
    if ([...active.values()].some((g) => g.owner === me && g.type === 'duel')) throw new GemError('You already have a challenge open.');
    const game = { id: crypto.randomUUID(), type: 'duel', kind, side, owner: me, wager };
    store.stake(game.id, me, wager);
    active.set(game.id, game);
    game.timer = setTimeout(() => {
      active.delete(game.id);
      try { store.refund(game.id); } catch (error) { log(error); }
      i.deleteReply().catch(() => null);
    }, CHALLENGE_LASTS);
    const others = Object.entries(SIDES[kind]).filter(([name]) => name !== side);
    const accepts = others.map(([name, label]) => button(`tile:${game.id}:${name}`, `Accept: ${label}`, ButtonStyle.Success));
    await i.reply(view(DUELS[kind], `<@${me}> picked **${SIDES[kind][side]}** and challenges anyone for ${fmt(wager)}!\nThe winner takes ${fmt(wager * 2)}. Expires <t:${Math.ceil((Date.now() + CHALLENGE_LASTS) / 1000)}:R>.`,
      [row(...accepts, button(`tile:${game.id}:cancel`, 'Cancel'))]));
    bump(i.channelId);
  }

  async function duel(i, game, choice) {
    const me = i.user.id;
    if (choice === 'cancel') {
      if (me !== game.owner) throw new GemError('Only the challenger can cancel.');
      clearTimeout(game.timer);
      active.delete(game.id);
      store.refund(game.id);
      await i.deferUpdate();
      return i.deleteReply();
    }
    if (me === game.owner) throw new GemError('You cannot accept your own challenge.');
    if (choice === game.side || !SIDES[game.kind][choice]) throw new GemError('Pick one of the other sides.');
    store.stake(game.id, me, game.wager); // fails here if they cannot afford it
    clearTimeout(game.timer);
    active.delete(game.id);

    const first = crypto.randomInt(2) === 0; // did the challenger win
    const winner = first ? game.owner : me;
    const loser = first ? me : game.owner;
    const pot = game.wager * 2;
    store.settle(game.id, winner, pot);
    record(winner, DUELS[game.kind].slice(3), game.wager, pot);
    record(loser, DUELS[game.kind].slice(3), game.wager, 0);
    onTransfer(loser, winner, game.wager); // duels do not count for clan wars

    const lineup = `<@${game.owner}> **${SIDES[game.kind][game.side]}**\nvs\n<@${me}> **${SIDES[game.kind][choice]}**`;
    const winningSide = first ? game.side : choice;
    let extra = '';
    let file = null;
    let wait = 2_000;
    await i.deferUpdate();
    if (game.kind === 'coin') {
      file = { attachment: require('./art').coinGif(winningSide === 'Heads', pot, `${winningSide.toUpperCase()} WINS`), name: 'duel.gif' };
      wait = 3_000;
      extra = `It landed on **${winningSide}**.`;
    } else if (game.kind === 'race') {
      const art = require('./gemrace')({ mine: game.side, bot: choice, won: first, payout: pot, labels: ['P1', 'P2'], result: `${first ? 'P1' : 'P2'} WINS` });
      file = { attachment: art.data, name: 'duel.gif' };
      wait = art.ms;
      extra = 'P1 is the challenger.';
    } else {
      const roll = crypto.randomInt(1, 101);
      // the number has to agree with the winner: High takes 51-100, Low takes 1-50
      const number = winningSide === 'High' ? 50 + Math.ceil(roll / 2) : Math.ceil(roll / 2);
      extra = `The roll is **${number}** (1-50 is Low, 51-100 is High).`;
    }
    await i.editReply({ ...view(DUELS[game.kind], `${lineup}\n\nRolling...`, []), ...(file && { files: [file], attachments: [] }) });
    await sleep(wait);
    await i.editReply(view(DUELS[game.kind], `${lineup}\n\n${extra}\n🏆 <@${winner}> wins ${fmt(pot)}!`));
    vanish(i);
  }

  setImmediate(() => require('./crash').flying()); // drawn once, at startup

  return { record, history, crash, cashOut, choose, challenge, duel };
};
