// Crash, player against player duels and game history.
const crypto = require('node:crypto');
const { MessageFlags } = require('discord.js');
const store = require('./database');
const { GemError } = store;

store.db.exec('CREATE TABLE IF NOT EXISTS game_history (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, game TEXT NOT NULL, wager INTEGER NOT NULL, payout INTEGER NOT NULL, at INTEGER NOT NULL)');

const TICK = 1_800; // time between multiplier steps
const GROWTH = 1.15;
const MAX_MULTIPLIER = 100;
const CHALLENGE_LASTS = 2 * 60_000;
const DUELS = { coin: '🪙 Coinflip Duel', race: '🏁 Gem Race Duel', roll: '🎲 High Roll Duel' };
const step = (n) => Math.floor(GROWTH ** n * 100) / 100;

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

  const flightView = (game) => view('🚀 Crash', `<@${game.owner}> bet ${fmt(game.wager)}\n# ${game.mult.toFixed(2)}x\nCash out now for ${fmt(Math.floor(game.wager * game.mult))}`,
    [row(button(`cash:${game.id}`, `💰 Cash out ${game.mult.toFixed(2)}x`, ButtonStyle.Success))]);

  // Ends a flight and works out its final message. Runs without waiting, so it can only happen once.
  function land(game, cashed) {
    const won = cashed ? Math.floor(game.wager * game.mult) : 0;
    game.done = true;
    active.delete(game.id);
    const balance = store.settle(game.id, game.owner, won);
    record(game.owner, 'Crash', game.wager, won);
    game.final = cashed
      ? view('💰 Cashed Out', `<@${game.owner}> bet ${fmt(game.wager)}\n# ${game.mult.toFixed(2)}x\nWon ${fmt(won)}\nThe ship would have crashed at **${game.crash.toFixed(2)}x**.\nBalance: ${fmt(balance)}`)
      : view('💥 Crashed!', `<@${game.owner}> lost ${fmt(game.wager)}\n# ${game.mult.toFixed(2)}x was the last stop\nBalance: ${fmt(balance)}`);
    return game.final;
  }

  async function crash(i, wager) {
    const me = i.user.id;
    if ([...active.values()].some((g) => g.owner === me && g.type === 'crash')) throw new GemError('Your rocket is still flying.');
    const game = { id: crypto.randomUUID(), type: 'crash', owner: me, wager, mult: 1, crash: Math.max(1, Math.floor(crashPoint() * 100) / 100) };
    store.stake(game.id, me, wager);
    active.set(game.id, game);
    try {
      await i.deferReply();
      const pictures = require('./crash');
      const explode = async () => {
        const payload = land(game, false);
        await i.editReply({ ...payload, files: [{ attachment: pictures.exploded(game.crash), name: 'crashed.gif' }], attachments: [] });
      };
      if (game.crash <= 1) {
        await explode(); // blew up on the launch pad
      } else {
        await i.editReply({ ...flightView(game), files: [{ attachment: pictures.flying(), name: 'rocket.gif' }] });
        bump(i.channelId);
        for (let n = 1; !game.done; n++) {
          await sleep(TICK);
          if (game.done) break;
          const next = step(n);
          if (next >= game.crash) { await explode(); break; }
          if (next >= MAX_MULTIPLIER) { game.mult = next; await i.editReply(land(game, true)); break; }
          const shown = { ...game, mult: next };
          await i.editReply(flightView(shown));
          if (!game.done) game.mult = next; // you are paid what you can see
          else await i.editReply(game.final); // cashed out while this update was on its way
        }
      }
    } catch (error) {
      if (!game.done) { active.delete(game.id); store.refund(game.id); }
      throw error;
    }
    vanish(i);
  }

  const cashOut = (i, game) => i.update(land(game, true));

  // ---------- player against player ----------
  async function challenge(i, kind, wager) {
    const me = i.user.id;
    if (!DUELS[kind]) throw new GemError('This panel is old. Use the newest one.');
    if ([...active.values()].some((g) => g.owner === me && g.type === 'duel')) throw new GemError('You already have a challenge open.');
    const game = { id: crypto.randomUUID(), type: 'duel', kind, owner: me, wager };
    store.stake(game.id, me, wager);
    active.set(game.id, game);
    game.timer = setTimeout(() => {
      active.delete(game.id);
      try { store.refund(game.id); } catch (error) { log(error); }
      i.deleteReply().catch(() => null);
    }, CHALLENGE_LASTS);
    await i.reply(view(DUELS[kind], `<@${me}> challenges anyone for ${fmt(wager)}!\nThe winner takes ${fmt(wager * 2)}. Expires <t:${Math.ceil((Date.now() + CHALLENGE_LASTS) / 1000)}:R>.`,
      [row(button(`tile:${game.id}:accept`, '⚔️ Accept', ButtonStyle.Success), button(`tile:${game.id}:cancel`, 'Cancel'))]));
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

    const lineup = `**P1** <@${game.owner}> vs **P2** <@${me}>`;
    let extra = '';
    let file = null;
    let wait = 2_000;
    await i.deferUpdate();
    if (game.kind === 'coin') {
      file = { attachment: require('./art').coinGif(first, pot, `${first ? 'P1' : 'P2'} WINS`), name: 'duel.gif' };
      wait = 3_000;
      extra = 'P1 is Heads, P2 is Tails.';
    } else if (game.kind === 'race') {
      const art = require('./gemrace')({ mine: 'Blue', bot: 'Red', won: first, payout: pot, labels: ['P1', 'P2'], result: `${first ? 'P1' : 'P2'} WINS` });
      file = { attachment: art.data, name: 'duel.gif' };
      wait = art.ms;
      extra = 'P1 is Blue, P2 is Red.';
    } else {
      let a = 0, b = 0;
      while (a === b) { a = crypto.randomInt(1, 101); b = crypto.randomInt(1, 101); }
      if ((a > b) !== first) [a, b] = [b, a];
      extra = `P1 rolled **${a}** and P2 rolled **${b}**.`;
    }
    await i.editReply({ ...view(DUELS[game.kind], `${lineup}\nRolling...`), ...(file && { files: [file], attachments: [] }) });
    await sleep(wait);
    await i.editReply(view(DUELS[game.kind], `${lineup}\n${extra}\n\n🏆 <@${winner}> wins ${fmt(pot)}!`));
    vanish(i);
  }

  return { record, history, crash, cashOut, challenge, duel, DUELS };
};
