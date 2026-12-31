const crypto = require('node:crypto');
const { MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const store = require('./database');
const { diceGif, coinGif } = require('./art');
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

const PAYS = { dice: 1.4, flip: 1.95 };
const TIMEOUT = 10 * 60_000;
const COLORS = [['Red', '🟥'], ['Blue', '🟦'], ['Green', '🟩'], ['Yellow', '🟨']];
const TILES = 20;
const EDGE = 0.97; // mines pays 97% of fair odds
const active = new Map(); // game id -> game

// Blackjack helpers
function deck() {
  const cards = [];
  for (const suit of ['♠', '♥', '♦', '♣']) for (const rank of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']) cards.push({ rank, suit });
  for (let n = cards.length - 1; n > 0; n--) {
    const m = crypto.randomInt(n + 1);
    [cards[n], cards[m]] = [cards[m], cards[n]];
  }
  return cards;
}
function total(hand) {
  let sum = 0, aces = 0;
  for (const { rank } of hand) {
    if (rank === 'A') { aces++; sum += 11; } else sum += ['J', 'Q', 'K'].includes(rank) ? 10 : Number(rank);
  }
  while (sum > 21 && aces--) sum -= 10;
  return sum;
}
const show = (hand) => hand.map((c) => `\`${c.rank}${c.suit}\``).join(' ');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

module.exports = ({ embed, fmt, parseAmount, gem }) => {
  const button = (id, label, style = ButtonStyle.Secondary, disabled = false) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
  const row = (...items) => new ActionRowBuilder().addComponents(...items);
  const color = (title) => (/Win|Cashed|Blackjack!/.test(title) ? 0x2ecc71 : /Lose|Boom|Crashed/.test(title) ? 0xff4d63 : /Crash|Coin|Flipping/.test(title) ? 0xf5b400 : 0x8b5cf6);
  const view = (title, text, components = []) => ({ embeds: [embed(title, `${text}\n\n▬▬▬▬▬▬▬▬▬▬▬▬▬▬`).setColor(color(title))], components, allowedMentions: { parse: [] } });

  const PANELS = {
    dice: ['DICE_CHANNEL_ID', '🎲 Colored Dice', `Pick a color and set a wager. Four dice roll at once. If any die lands on your color you win ${PAYS.dice}x.`,
      () => COLORS.map(([name, square], n) => button(`new:dice:${name}`, name, [ButtonStyle.Danger, ButtonStyle.Primary, ButtonStyle.Success, ButtonStyle.Secondary][n]).setEmoji(square))],
    flip: ['COINFLIP_CHANNEL_ID', '🪙 Coinflip', `Pick heads or tails against the server. A correct call wins ${PAYS.flip}x.`,
      () => [button('new:flip:Heads', 'Heads', ButtonStyle.Success).setEmoji('🙂'), button('new:flip:Tails', 'Tails', ButtonStyle.Primary).setEmoji('🦅')]],
    mines: ['MINES_CHANNEL_ID', '💣 Mines', 'Set a wager and pick 1 to 19 mines. Each safe tile raises your payout. Cash out any time. Hit a mine and you lose the wager.',
      () => [button('new:mines', 'Play Mines', ButtonStyle.Danger).setEmoji('💣')]],
    crash: ['CRASH_CHANNEL_ID', '🚀 Crash', 'The multiplier climbs until the rocket crashes. Cash out before it does!',
      () => [button('new:crash', 'Launch', ButtonStyle.Success).setEmoji('🚀')]],
    bj: ['BLACKJACK_CHANNEL_ID', '🃏 Blackjack', 'One round against the server. Hit or stand. A win pays 2x, a blackjack pays 2.5x, and a tie returns your wager. The dealer stands on 17.',
      () => [button('new:bj', 'Deal me in', ButtonStyle.Success).setEmoji('🃏')]],
  };

  async function postPanels(client, forceNew = false) {
    for (const [key, [env, title, text, buttons]] of Object.entries(PANELS)) {
      if (['bj', 'crash'].includes(key) && !process.env[env]) continue; // optional channels
      const channel = await client.channels.fetch(process.env[env]);
      if (!channel?.isTextBased() || channel.guildId !== process.env.GUILD_ID) throw new Error(`${env} is not a text channel in your server.`);
      const saved = store.getMeta(`panel:${key}`);
      const old = saved ? await channel.messages.fetch(saved).catch(() => null) : null;
      const panel = view(title, `### ${text}\n\n> Press a button below to set your wager.`, [row(...buttons())]);
      if (old && !forceNew) { await old.edit(panel); continue; }
      const message = await channel.send(panel);
      store.setMeta(`panel:${key}`, message.id);
      if (old) await old.delete().catch(() => null);
    }
  }

  const clear = (game) => { clearTimeout(game.timer); active.delete(game.id); };
  const log = (error) => console.error('Game error:', error.message);

  function expire(game) {
    clearTimeout(game.timer);
    game.timer = setTimeout(() => {
      clear(game);
      try {
        if (game.type === 'bj') { // no answer means stand, so a bad hand can't be abandoned for a refund
          const result = finish(game);
          game.edit?.(result).then(() => vanish(game.last)).catch(log);
          return;
        }
        if (game.type === 'mines' && game.safe.size) store.settle(game.id, game.owner, payout(game));
        else store.refund(game.id);
        const note = 'This game timed out. Wagers were refunded, or your Mines winnings were cashed out.';
        game.edit?.(view('⌛ Game Closed', note)).then(() => vanish(game.last)).catch(log);
      } catch (error) { log(error); }
    }, TIMEOUT);
  }

  // Removes a finished game from the channel after 60 seconds.
  const vanish = (i) => setTimeout(() => i.deleteReply().catch(() => null), 60_000).unref();

  // Dice and coinflip: the result is paid first, then the 3D animation plays. Only the player sees it.
  async function instant(i, type, pick, wager) {
    const dice = type === 'dice';
    const names = dice ? COLORS.map(([name]) => name) : ['Heads', 'Tails'];
    if (!names.includes(pick)) throw new GemError('This panel is old. Use the newest one.');
    const rolls = Array.from({ length: dice ? 4 : 1 }, () => crypto.randomInt(names.length));
    const won = rolls.some((n) => names[n] === pick) ? Math.floor(wager * PAYS[type]) : 0;
    const id = crypto.randomUUID();
    store.stake(id, i.user.id, wager);
    const balance = store.settle(id, i.user.id, won);
    const title = dice ? '🎲 Rolling...' : '🪙 Flipping...';
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const file = { attachment: dice ? diceGif(rolls, names.indexOf(pick), won) : coinGif(rolls[0] === 0, won), name: `${type}.gif` };
    await i.editReply({ ...view(title, `You picked **${pick}**.`), files: [file] });
    await sleep(3000);
    const landed = rolls.map((n) => (dice ? `${COLORS[n][1]} ${names[n]}` : names[n])).join(' • ');
    const outcome = won ? `🎉 You won ${fmt(won)}!` : `You lost ${fmt(wager)}.`;
    await i.editReply(view(won ? '✨ You Win!' : '💨 You Lose', `**${landed}**\nYou picked **${pick}**.\n${outcome}\nBalance: ${fmt(balance)}`));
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
    return view(title, `Wager: ${fmt(game.wager)} • Mines: **${game.mines.size}**\nSafe tiles: **${game.safe.size}**\n${extra}`, rows);
  }

  function table(game, over = false, note = '') {
    const dealer = over ? `${show(game.dealer)} = **${total(game.dealer)}**` : `${show([game.dealer[0]])} \`??\``;
    const buttons = over ? [] : [row(button(`tile:${game.id}:hit`, 'Hit', ButtonStyle.Success).setEmoji('➕'), button(`tile:${game.id}:stand`, 'Stand', ButtonStyle.Danger).setEmoji('✋'))];
    return view('🃏 Blackjack', `Wager: ${fmt(game.wager)}\n\n**Dealer:** ${dealer}\n**You:** ${show(game.hand)} = **${total(game.hand)}**\n${note}`, buttons);
  }

  // Plays the dealer's turn, pays the player and returns the final table.
  function finish(game) {
    clear(game);
    const mine = total(game.hand);
    const natural = (hand) => hand.length === 2 && total(hand) === 21;
    if (mine <= 21 && !natural(game.hand)) while (total(game.dealer) < 17) game.dealer.push(game.cards.pop());
    const theirs = total(game.dealer);
    let pays = 0, text = 'Dealer wins.';
    if (mine > 21) text = 'Bust! You went over 21.';
    else if (natural(game.hand) && !natural(game.dealer)) { pays = 2.5; text = 'Blackjack!'; }
    else if (natural(game.dealer) && !natural(game.hand)) text = 'Dealer has blackjack.';
    else if (theirs > 21 || mine > theirs) { pays = 2; text = 'You win!'; }
    else if (mine === theirs) { pays = 1; text = 'Tie. Your wager is returned.'; }
    const paid = Math.floor(game.wager * pays);
    const balance = store.settle(game.id, game.owner, paid);
    return table(game, true, `\n**${text}**\n${paid ? `You received ${fmt(paid)}` : `You lost ${fmt(game.wager)}`}\nBalance: ${fmt(balance)}`);
  }

  async function deal(i, wager) {
    if ([...active.values()].some((g) => g.type === 'bj' && g.owner === i.user.id)) throw new GemError('Finish your current Blackjack hand first.');
    const cards = deck();
    const game = { id: crypto.randomUUID(), type: 'bj', wager, owner: i.user.id, cards, hand: [cards.pop(), cards.pop()], dealer: [cards.pop(), cards.pop()] };
    store.stake(game.id, i.user.id, wager);
    active.set(game.id, game);
    const done = total(game.hand) === 21 || total(game.dealer) === 21;
    const screen = done ? finish(game) : table(game);
    if (!done) expire(game);
    await i.reply({ ...screen, flags: MessageFlags.Ephemeral });
    game.last = i;
    game.edit = (payload) => game.last.editReply(payload);
    if (done) vanish(i);
  }

  // CRASH
  function rocket(game, state = 'flying', balance = 0) {
    const x = game.shown.toFixed(2);
    const won = Math.floor(game.wager * game.shown);
    if (state === 'crashed') return view('💥 Crashed', `# 💥 ${game.point.toFixed(2)}x\nYou lost ${fmt(game.wager)}.`);
    if (state === 'cashed') return view('💰 Cashed Out', `# ✅ ${x}x\nYou received ${fmt(won)}\nBalance: ${fmt(balance)}`);
    const climb = Math.min(10, Math.floor(Math.log2(game.shown) * 3));
    return view('🚀 Crash', `# ${x}x\n${'🟩'.repeat(climb)}🚀\n\nWager: ${fmt(game.wager)}\nCash out now: ${fmt(won)}`,
      [row(button(`tile:${game.id}:out`, `CASH OUT ${x}x`, ButtonStyle.Success).setEmoji('💰'))]);
  }

  async function launch(i, wager) {
    if ([...active.values()].some((g) => g.type === 'crash' && g.owner === i.user.id)) throw new GemError('Your rocket is still flying.');
    const roll = crypto.randomInt(1_000_000) / 1_000_000;
    const point = Math.min(1000, Math.max(1, Math.floor((EDGE / (1 - roll)) * 100) / 100));
    const game = { id: crypto.randomUUID(), type: 'crash', wager, owner: i.user.id, point, shown: 1 };
    store.stake(game.id, i.user.id, wager);
    active.set(game.id, game);
    await i.reply({ ...rocket(game), flags: MessageFlags.Ephemeral });
    const started = Date.now();
    // Cash out always pays the number on screen. Runs on its own so the reply is not held up.
    const fly = async () => {
      while (active.has(game.id)) {
        await sleep(1100); // Discord blocks faster message edits
        if (!active.has(game.id)) break;
        const next = Math.floor(Math.exp((Date.now() - started) * 0.00012) * 100) / 100;
        if (next >= game.point) {
          clear(game);
          store.settle(game.id, game.owner, 0);
          game.final = rocket(game, 'crashed');
          break;
        }
        game.shown = next;
        await i.editReply(rocket(game)).catch(log);
      }
      await i.editReply(game.final).catch(log);
      vanish(i);
    };
    fly().catch(log);
  }

  function form(i, type, side = '') {
    const input = (id, label, hint) => row(new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(hint).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(24));
    const rows = [input('wager', 'Wager', '100, 1k, 1m, 1b, 1t')];
    if (type === 'mines') rows.push(input('mines', 'Number of mines (1 to 19)', '3'));
    return i.showModal(new ModalBuilder().setCustomId(`make:${type}:${side}`).setTitle('Set your wager').addComponents(...rows));
  }

  async function create(i, type, side) {
    const wager = parseAmount(i.fields.getTextInputValue('wager'));
    if (type === 'crash') return launch(i, wager);
    if (type === 'bj') return deal(i, wager);
    if (type !== 'mines') return instant(i, type, side, wager);
    if ([...active.values()].some((g) => g.type === 'mines' && g.owner === i.user.id)) throw new GemError('Finish your current Mines game first.');
    const count = Number(i.fields.getTextInputValue('mines').trim());
    if (!Number.isInteger(count) || count < 1 || count >= TILES) throw new GemError('Choose a whole number of mines from 1 to 19.');
    const game = { id: crypto.randomUUID(), type, wager, owner: i.user.id, mines: new Set(), safe: new Set() };
    while (game.mines.size < count) game.mines.add(crypto.randomInt(TILES));
    store.stake(game.id, i.user.id, wager);
    active.set(game.id, game);
    expire(game);
    await i.reply({ ...board(game), flags: MessageFlags.Ephemeral });
    game.last = i;
    game.edit = (payload) => game.last.editReply(payload);
  }

  async function handle(i) {
    const [action, id, extra] = i.customId.split(':');
    if (action === 'new') return form(i, id, extra);
    if (action === 'make') return create(i, id, extra);
    const game = active.get(id);
    if (!game) throw new GemError('This game is over. If the bot restarted, your wager was refunded.');
    const me = i.user.id;
    if (me !== game.owner) throw new GemError('This is not your game.');
    const tile = Number(extra);
    game.last = i;
    if (game.type === 'crash') {
      clear(game);
      const balance = store.settle(game.id, me, Math.floor(game.wager * game.shown));
      game.final = rocket(game, 'cashed', balance);
      return i.update(game.final);
    }
    if (game.type === 'bj') {
      if (extra === 'hit') {
        game.hand.push(game.cards.pop());
        if (total(game.hand) < 21) { expire(game); return i.update(table(game)); }
      }
      await i.update(finish(game));
      return vanish(i);
    }
    if (action === 'tile') {
      if (game.mines.has(tile)) {
        clear(game);
        store.settle(game.id, me, 0);
        await i.update(board(game, true, '💥 Boom!', `You lost ${fmt(game.wager)}.`));
        return vanish(i);
      }
      game.safe.add(tile);
      if (game.safe.size < TILES - game.mines.size) { expire(game); return i.update(board(game)); }
    }
    const won = payout(game); // cash out, or every safe tile found
    clear(game);
    const balance = store.settle(game.id, me, won);
    await i.update(board(game, true, '💰 Cashed Out', `You received ${fmt(won)}\nBalance: ${fmt(balance)}`));
    vanish(i);
  }

  return { postPanels, handle };
};
