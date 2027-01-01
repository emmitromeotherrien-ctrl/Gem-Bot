const crypto = require('node:crypto');
const { MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const store = require('./database');
const { diceGif, coinGif, blackjackGif } = require('./art');
const { GemError } = store;

// Wager handling, for a database.js that does not have it. Wagers are held until a game ends.
if (typeof store.stake !== 'function') {
  const { db } = store;
  db.exec('CREATE TABLE IF NOT EXISTS wagers (game TEXT NOT NULL, user TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (game, user))');
  const together = (work) => { // all the changes happen, or none of them
    db.exec('SAVEPOINT wager');
    try {
      const result = work();
      db.exec('RELEASE wager');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO wager');
      db.exec('RELEASE wager');
      throw error;
    }
  };
  const credit = (key, id, amount) => {
    const safe = Math.min(amount, Number.MAX_SAFE_INTEGER - store.user(id).balance);
    if (safe > 0) store.adjust(key, id, safe);
  };

  store.stake = (game, id, amount) => together(() => {
    if (store.user(id).balance < amount) throw new GemError('Not enough gems for that.');
    store.adjust(`stake:${game}:${id}`, id, -amount);
    db.prepare('INSERT INTO wagers VALUES (?, ?, ?)').run(game, id, amount);
  });
  store.settle = (game, winner, payout) => together(() => {
    if (!db.prepare('DELETE FROM wagers WHERE game = ?').run(game).changes) throw new GemError('This game already ended.');
    credit(`settle:${game}`, winner, payout);
    return store.user(winner).balance;
  });
  store.refund = (game) => together(() => {
    for (const w of db.prepare('SELECT * FROM wagers WHERE game = ?').all(game)) credit(`refund:${game}:${w.user}`, w.user, w.amount);
    db.prepare('DELETE FROM wagers WHERE game = ?').run(game);
  });
  store.refundAll = () => {
    for (const { game } of db.prepare('SELECT DISTINCT game FROM wagers').all()) store.refund(game);
  };
}

const PAYS = { dice: 1.4, flip: 1.95, race: 2 };
const GEMS = [['Red', '🔴'], ['Blue', '🔵'], ['Green', '🟢'], ['Purple', '🟣']];
const KEEP_FINISHED = 2 * 60_000; // finished games stay visible this long
const TIMEOUT = 10 * 60_000;
const COLORS = [['Red', '🟥'], ['Blue', '🟦'], ['Green', '🟩'], ['Yellow', '🟨']];
const TILES = 20;
const EDGE = 0.97; // mines pays 97% of fair odds
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];

// Blackjack hand value. An ace counts as 11 unless that would go over 21.
function total(hand) {
  let sum = 0;
  let aces = 0;
  for (const card of hand) {
    const rank = card.slice(0, -1);
    if (rank === 'A') aces++;
    sum += rank === 'A' ? 11 : Math.min(10, Number(rank) || 10);
  }
  while (sum > 21 && aces--) sum -= 10;
  return sum;
}
const active = new Map(); // game id -> game
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

module.exports = ({ embed, fmt, parseAmount, gem, onTransfer = () => {} }) => {
  const button = (id, label, style = ButtonStyle.Secondary, disabled = false) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
  const row = (...items) => new ActionRowBuilder().addComponents(...items);
  const view = (title, text, components = []) => ({ embeds: [embed(title, text)], components, allowedMentions: { parse: [] } });

  const PANELS = {
    dice: ['DICE_CHANNEL_ID', '🎲 Colored Dice', `Pick a color and set a wager. Four dice roll at once. If any die lands on your color you win ${PAYS.dice}x.`,
      () => COLORS.map(([name, square]) => button(`new:dice:${name}`, `${square} ${name}`))],
    flip: ['COINFLIP_CHANNEL_ID', '🪙 Coinflip', `Pick heads or tails against the server. A correct call wins ${PAYS.flip}x.`,
      () => [button('new:flip:Heads', 'Heads', ButtonStyle.Primary), button('new:flip:Tails', 'Tails', ButtonStyle.Primary)]],
    mines: ['MINES_CHANNEL_ID', '💣 Mines', 'Set a wager and pick 1 to 19 mines. Each safe tile raises your payout. Cash out any time. Hit a mine and you lose the wager.',
      () => [button('new:mines', 'Play Mines', ButtonStyle.Primary)]],
    blackjack: ['BLACKJACK_CHANNEL_ID', '🃏 Blackjack', 'One round against the dealer (the bot). Hit or stand, closest to 21 wins. A win pays 2x, a two card blackjack pays 2.5x, a tie returns your wager. The dealer stands on 17.',
      () => [button('new:blackjack', 'Play Blackjack', ButtonStyle.Primary)]],
    race: ['GEMRACE_CHANNEL_ID', '🏁 Gem Race', `Pick your gem and set a wager. The bot gets another gem and you race down the dirt track. Cross the checkered line first to win ${PAYS.race}x.`,
      () => GEMS.map(([name, dot]) => button(`new:race:${name}`, `${dot} ${name}`))],
    crash: ['CRASH_CHANNEL_ID', '🚀 Crash', 'The multiplier races up by 0.01. Cash out before the ship blows up, or lose your wager. You can also set an auto cash out.',
      () => [button('new:crash', '🚀 Launch', ButtonStyle.Danger)]],
    versus: ['VERSUS_CHANNEL_ID', '⚔️ Player vs Player', 'Challenge other players. You both put in the same wager and the winner takes it all.',
      () => [button('new:duel:coin', '🪙 Coin Duel', ButtonStyle.Success), button('new:duel:race', '🏁 Race Duel', ButtonStyle.Success), button('new:duel:roll', '🎲 High Roll', ButtonStyle.Success)]],
  };

  // Games without a channel of their own share the coinflip channel.
  const channelOf = (key) => process.env[PANELS[key][0]] || process.env.COINFLIP_CHANNEL_ID;

  const { postPanels, bump } = require('./panels')({ PANELS, channelOf, button, row });

  const clear = (game) => { clearTimeout(game.timer); active.delete(game.id); };
  const log = (error) => console.error('Game error:', error.message);

  function expire(game) {
    clearTimeout(game.timer);
    game.timer = setTimeout(() => {
      clear(game);
      try {
        if (game.type === 'blackjack') { // stand, so waiting out a bad hand gives no refund
          play(game.last, game, finish(game, onTable(game))).then(() => vanish(game.last)).catch(log);
          return;
        }
        if (game.type === 'mines' && game.safe.size) {
          store.settle(game.id, game.owner, payout(game));
          record(game.owner, 'Mines', game.wager, payout(game));
        } else store.refund(game.id);
        const note = 'This game timed out. Wagers were refunded, or your Mines winnings were cashed out.';
        game.edit?.(view('⌛ Game Closed', note)).then(() => vanish(game.last)).catch(log);
      } catch (error) { log(error); }
    }, TIMEOUT);
  }

  // Removes a finished game from the channel. It stays in the player's history.
  const vanish = (i) => setTimeout(() => i.deleteReply().catch(() => null), KEEP_FINISHED).unref();

  const arcade = require('./arcade')({ fmt, view, button, row, ButtonStyle, active, sleep, vanish, bump, onTransfer });
  const { record } = arcade;

  // Dice and coinflip: the result is paid first, then the 3D animation plays.
  async function instant(i, type, pick, wager) {
    const dice = type === 'dice';
    const names = dice ? COLORS.map(([name]) => name) : ['Heads', 'Tails'];
    if (!names.includes(pick)) throw new GemError('This panel is old. Use the newest one.');
    const rolls = Array.from({ length: dice ? 4 : 1 }, () => crypto.randomInt(names.length));
    const won = rolls.some((n) => names[n] === pick) ? Math.floor(wager * PAYS[type]) : 0;
    const id = crypto.randomUUID();
    store.stake(id, i.user.id, wager);
    const balance = store.settle(id, i.user.id, won);
    record(i.user.id, dice ? 'Dice' : 'Coinflip', wager, won);
    const title = dice ? '🎲 Rolling...' : '🪙 Flipping...';
    await i.deferReply();
    const file = { attachment: dice ? diceGif(rolls, names.indexOf(pick), won) : coinGif(rolls[0] === 0, won), name: `${type}.gif` };
    await i.editReply({ ...view(title, `<@${i.user.id}> picked **${pick}** and bet ${fmt(wager)}.`), files: [file] });
    bump(i.channelId);
    await sleep(3000);
    const landed = rolls.map((n) => (dice ? `${COLORS[n][1]} ${names[n]}` : names[n])).join(' • ');
    const outcome = won ? `🎉 Won ${fmt(won)}!` : `Lost ${fmt(wager)}.`;
    await i.editReply(view(won ? '✨ Winner!' : '💨 No Win', `**${landed}**\n<@${i.user.id}> picked **${pick}** and bet ${fmt(wager)}.\n${outcome}\nBalance: ${fmt(balance)}`));
    vanish(i);
  }

  // Gem race: the winner is a fair coin toss, paid first and then shown.
  async function gemRace(i, pick, wager) {
    const names = GEMS.map(([name]) => name);
    if (!names.includes(pick)) throw new GemError('This panel is old. Use the newest one.');
    const others = names.filter((name) => name !== pick);
    const bot = others[crypto.randomInt(others.length)];
    const won = crypto.randomInt(2) === 0;
    const prize = won ? wager * PAYS.race : 0;
    const id = crypto.randomUUID();
    store.stake(id, i.user.id, wager);
    const balance = store.settle(id, i.user.id, prize);
    record(i.user.id, 'Gem Race', wager, prize);
    await i.deferReply();
    const art = require('./gemrace')({ mine: pick, bot, won, payout: prize });
    const icon = (name) => `${GEMS.find(([n]) => n === name)[1]} ${name}`;
    const lineup = `<@${i.user.id}> bet ${fmt(wager)}\nPlayer: **${icon(pick)}**\nBot: **${icon(bot)}**`;
    await i.editReply({ ...view('🏁 They\'re off!', lineup), files: [{ attachment: art.data, name: 'race.gif' }] });
    bump(i.channelId);
    await sleep(art.ms);
    const outcome = won ? `🎉 Won ${fmt(prize)}!` : `You lost ${fmt(wager)}.`;
    await i.editReply(view(won ? '✨ The Gem Wins!' : '💨 The Bot Wins', `${lineup}\n\n${outcome}\nBalance: ${fmt(balance)}`));
    vanish(i);
  }

  function payout(game) {
    let mult = EDGE;
    for (let k = 0; k < game.safe.size; k++) mult *= (TILES - k) / (TILES - game.mines.size - k);
    return game.safe.size ? Math.floor(game.wager * mult) : game.wager;
  }

  function board(game, over = false, title = '💣 Mines', extra = '') {
    const rows = [0, 1, 2, 3].map((y) => row(...[0, 1, 2, 3, 4].map((x) => {
      const t = y * 5 + x;
      const safe = game.safe.has(t);
      const mine = over && game.mines.has(t);
      if (safe) return new ButtonBuilder().setCustomId(`tile:${game.id}:${t}`).setEmoji(gem.id ?? '💎').setStyle(ButtonStyle.Success).setDisabled(true);
      return button(`tile:${game.id}:${t}`, mine ? '💣' : '❔', mine ? ButtonStyle.Danger : ButtonStyle.Secondary, over);
    })));
    if (!over) rows.push(row(button(`cash:${game.id}`, `Cash out ${payout(game).toLocaleString('en-US')}`, ButtonStyle.Primary, !game.safe.size)));
    return view(title, `<@${game.owner}> • Wager: ${fmt(game.wager)} • Mines: **${game.mines.size}**\nSafe tiles: **${game.safe.size}**\n${extra}`, rows);
  }

  const cards = (hand) => hand.map((card) => `\`${card}\``).join(' ');
  const onTable = (game) => ({ hand: game.hand.length, dealer: game.dealer.length });

  // A blackjack message: the animation plus its text and buttons. The text never runs ahead of the cards.
  function table(game, { seen, reveal = false, result = null } = {}) {
    const art = blackjackGif({ hand: game.hand, dealer: game.dealer, seen, reveal, result });
    const buttons = (disabled) => (result ? [] : [row(button(`tile:${game.id}:hit`, '🂠 Hit', ButtonStyle.Success, disabled), button(`tile:${game.id}:stand`, '✋ Stand', ButtonStyle.Danger, disabled))]);
    const dealer = result ? `${cards(game.dealer)} = **${total(game.dealer)}**` : `${cards(game.dealer.slice(0, 1))} \`??\``;
    const hands = `**Dealer:** ${dealer}\n**You:** ${cards(game.hand)} = **${total(game.hand)}**`;
    return {
      ms: art.ms,
      // shown while the cards move
      first: { ...view('🃏 Blackjack', `<@${game.owner}> • Wager: ${fmt(game.wager)}`, buttons(true)), files: [{ attachment: art.data, name: 'blackjack.gif' }], attachments: [] },
      // shown once they have landed
      last: view(result?.title ?? '🃏 Blackjack', `<@${game.owner}> • Wager: ${fmt(game.wager)}\n\n${hands}\n\n${result?.outcome ?? 'Hit or Stand?'}`, buttons(false)),
    };
  }

  // Ends the round: the dealer draws to 17, the wager is paid and the reveal is animated.
  function finish(game, seen) {
    const natural = (hand) => hand.length === 2 && total(hand) === 21;
    const mine = total(game.hand);
    if (mine <= 21 && !natural(game.hand) && !natural(game.dealer)) {
      while (total(game.dealer) < 17) game.dealer.push(game.deck.pop());
    }
    const theirs = total(game.dealer);
    let won = 0;
    let title = '💨 Dealer Wins';
    let label = 'DEALER WINS';
    if (mine > 21) { title = '💥 Bust!'; label = 'BUST'; }
    else if (natural(game.hand) && !natural(game.dealer)) { won = Math.floor(game.wager * 2.5); title = '✨ Blackjack!'; label = 'BLACKJACK'; }
    else if (natural(game.dealer) && !natural(game.hand)) title = '💨 Dealer Blackjack';
    else if (theirs > 21 || mine > theirs) { won = game.wager * 2; title = '✨ You Win!'; label = 'YOU WIN'; }
    else if (mine === theirs) { won = game.wager; title = '🤝 Push'; label = 'PUSH'; }
    clear(game);
    const balance = store.settle(game.id, game.owner, won);
    record(game.owner, 'Blackjack', game.wager, won);
    const outcome = `${won > game.wager ? `🎉 You received ${fmt(won)}!` : won ? 'Your wager was returned.' : `You lost ${fmt(game.wager)}.`}\nBalance: ${fmt(balance)}`;
    return table(game, { seen, reveal: true, result: { title, label, won, outcome } });
  }

  // Plays a move's animation, then shows its text. Clicks are ignored until it is done.
  async function play(i, game, move) {
    game.busy = true;
    try {
      await i.editReply(move.first);
      await sleep(move.ms);
      await i.editReply(move.last);
    } finally { game.busy = false; }
  }

  async function deal(i, wager) {
    if ([...active.values()].some((g) => g.owner === i.user.id && g.type === 'blackjack')) throw new GemError('Finish your current Blackjack hand first.');
    const deck = SUITS.flatMap((suit) => RANKS.map((rank) => rank + suit));
    for (let k = deck.length - 1; k > 0; k--) {
      const j = crypto.randomInt(k + 1);
      [deck[k], deck[j]] = [deck[j], deck[k]];
    }
    const game = { id: crypto.randomUUID(), type: 'blackjack', wager, owner: i.user.id, deck, hand: [deck.pop(), deck.pop()], dealer: [deck.pop(), deck.pop()] };
    store.stake(game.id, i.user.id, wager);
    active.set(game.id, game);
    expire(game);
    game.last = i;
    game.edit = (payload) => game.last.editReply(payload);
    await i.deferReply();
    const done = total(game.hand) === 21 || total(game.dealer) === 21; // a blackjack ends it at once
    await play(i, game, done ? finish(game) : table(game));
    bump(i.channelId);
    if (done) vanish(i);
  }

  function form(i, type, side = '') {
    const input = (id, label, hint, needed = true) => row(new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(hint).setStyle(TextInputStyle.Short).setRequired(needed).setMaxLength(24));
    const rows = [input('wager', 'Wager', '100, 1k, 1m, 1b, 1t')];
    if (type === 'crash') rows.push(input('auto', 'Auto cash out at (optional)', '2.00', false));
    if (type === 'mines') rows.push(input('mines', 'Number of mines (1 to 19)', '3'));
    return i.showModal(new ModalBuilder().setCustomId(`make:${type}:${side}`).setTitle('Set your wager').addComponents(...rows));
  }

  async function create(i, type, side) {
    const wager = parseAmount(i.fields.getTextInputValue('wager'));
    if (type === 'blackjack') return deal(i, wager);
    if (type === 'crash') return arcade.crash(i, wager, i.fields.getTextInputValue('auto'));
    if (type === 'duel') return arcade.challenge(i, side, wager);
    if (type === 'race') return gemRace(i, side, wager);
    if (type !== 'mines') return instant(i, type, side, wager);
    if ([...active.values()].some((g) => g.owner === i.user.id && g.type === 'mines')) throw new GemError('Finish your current Mines game first.');
    const count = Number(i.fields.getTextInputValue('mines').trim());
    if (!Number.isInteger(count) || count < 1 || count >= TILES) throw new GemError('Choose a whole number of mines from 1 to 19.');
    const game = { id: crypto.randomUUID(), type, wager, owner: i.user.id, mines: new Set(), safe: new Set() };
    while (game.mines.size < count) game.mines.add(crypto.randomInt(TILES));
    store.stake(game.id, i.user.id, wager);
    active.set(game.id, game);
    expire(game);
    await i.reply(board(game));
    bump(i.channelId);
    game.last = i;
    game.edit = (payload) => game.last.editReply(payload);
  }

  async function handle(i) {
    const [action, id, extra] = i.customId.split(':');
    if (action === 'new') {
      if (id === 'history') return arcade.history(i);
      if (id === 'duel' && !extra.includes('.')) return arcade.choose(i, extra);
      return form(i, id, extra);
    }
    if (action === 'make') return create(i, id, extra);
    const game = active.get(id);
    if (!game) throw new GemError('This game is over. If the bot restarted, your wager was refunded.');
    const me = i.user.id;
    if (game.type === 'duel') return arcade.duel(i, game, extra);
    if (me !== game.owner) throw new GemError('This is not your game.');
    const tile = Number(extra);
    game.last = i;
    if (game.type === 'crash') return arcade.cashOut(i, game);
    if (game.type === 'blackjack') {
      await i.deferUpdate();
      if (game.busy || !active.has(game.id)) return; // a second click while the cards were moving
      const seen = onTable(game);
      if (extra === 'hit') {
        game.hand.push(game.deck.pop());
        if (total(game.hand) < 21) { expire(game); return play(i, game, table(game, { seen })); }
      }
      await play(i, game, finish(game, seen)); // stand, bust or 21
      return vanish(i);
    }
    if (action === 'tile') {
      if (game.mines.has(tile)) {
        clear(game);
        store.settle(game.id, me, 0);
        record(me, 'Mines', game.wager, 0);
        await i.update(board(game, true, '💥 Boom!', `You lost ${fmt(game.wager)}.`));
        return vanish(i);
      }
      game.safe.add(tile);
      if (game.safe.size < TILES - game.mines.size) { expire(game); return i.update(board(game)); }
    }
    const won = payout(game); // cash out, or every safe tile found
    clear(game);
    const balance = store.settle(game.id, me, won);
    record(me, 'Mines', game.wager, won);
    await i.update(board(game, true, '💰 Cashed Out', `You received ${fmt(won)}\nBalance: ${fmt(balance)}`));
    vanish(i);
  }

  return { postPanels, handle };
};
