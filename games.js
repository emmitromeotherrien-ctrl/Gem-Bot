const crypto = require('node:crypto');
const { MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const store = require('./database');
const { GemError } = store;

const MAX_WAGER = 1e9;
const TIMEOUT = 10 * 60_000;
const COLORS = [['Red', '🟥'], ['Blue', '🟦'], ['Green', '🟩'], ['Yellow', '🟨']];
const TILES = 20;
const EDGE = 0.97; // mines pays 97% of fair odds
const active = new Map(); // game id -> game
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

module.exports = ({ embed, fmt, parseAmount }) => {
  const button = (id, label, style = ButtonStyle.Secondary, disabled = false) =>
    new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
  const row = (...items) => new ActionRowBuilder().addComponents(...items);
  const view = (title, text, components = []) => ({ embeds: [embed(title, text)], components, allowedMentions: { parse: [] } });

  const PANELS = {
    dice: ['DICE_CHANNEL_ID', '🎲 Colored Dice', 'Up to 4 players, one color each. The die picks a color and that player takes the whole pot.', () => [button('new:dice', 'Start a game', ButtonStyle.Primary)]],
    flip: ['COINFLIP_CHANNEL_ID', '🪙 Coinflip', 'Pick a side and set a wager. Another player takes the other side. Winner takes the pot.', () => [button('new:flip:Heads', 'Heads', ButtonStyle.Primary), button('new:flip:Tails', 'Tails', ButtonStyle.Primary)]],
    mines: ['MINES_CHANNEL_ID', '💣 Mines', 'Set a wager and pick 1 to 19 mines. Each safe tile raises your payout. Cash out any time. Hit a mine and you lose the wager.', () => [button('new:mines', 'Play Mines', ButtonStyle.Primary)]],
  };

  async function postPanels(client, forceNew = false) {
    for (const [key, [env, title, text, buttons]] of Object.entries(PANELS)) {
      const channel = await client.channels.fetch(process.env[env]);
      if (!channel?.isTextBased() || channel.guildId !== process.env.GUILD_ID) throw new Error(`${env} is not a text channel in your server.`);
      const saved = store.getMeta(`panel:${key}`);
      const old = saved ? await channel.messages.fetch(saved).catch(() => null) : null;
      const panel = view(title, text, [row(...buttons())]);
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
        if (game.type === 'mines' && game.safe.size) store.settle(game.id, game.owner, payout(game));
        else store.refund(game.id);
        const note = 'This game timed out. Wagers were refunded, or your Mines winnings were cashed out.';
        game.edit?.(view('⌛ Game Closed', note)).catch(log);
      } catch (error) { log(error); }
    }, TIMEOUT);
  }

  function lobby(game) {
    if (game.type === 'flip') {
      const other = game.side === 'Heads' ? 'Tails' : 'Heads';
      return view('🪙 Coinflip', `<@${game.owner}> picked **${game.side}** for ${fmt(game.wager)}.\nJoin to take **${other}**.`,
        [row(button(`join:${game.id}`, `Join as ${other}`, ButtonStyle.Success), button(`cancel:${game.id}`, 'Cancel', ButtonStyle.Danger))]);
    }
    const seats = COLORS.map(([name, square], n) => `${square} **${name}:** ${game.players[n] ? `<@${game.players[n]}>` : 'open'}`);
    return view('🎲 Colored Dice', `Wager: ${fmt(game.wager)} each\nPot: ${fmt(game.wager * game.players.length)}\n\n${seats.join('\n')}\n\nRolls when 4 join. The host can start with 2 or more.`,
      [row(button(`join:${game.id}`, 'Join', ButtonStyle.Success), button(`start:${game.id}`, 'Start now', ButtonStyle.Primary, game.players.length < 2), button(`cancel:${game.id}`, 'Cancel', ButtonStyle.Danger))]);
  }

  // The winner is chosen and paid first, then the animation plays.
  async function play(i, game) {
    clear(game);
    const n = crypto.randomInt(game.players.length);
    const winner = game.players[n];
    const pot = game.wager * game.players.length;
    store.settle(game.id, winner, pot);
    const dice = game.type === 'dice';
    const faces = dice ? COLORS.slice(0, game.players.length).map(([name, s]) => `${s} ${name}`) : ['🙂 Heads', '🦅 Tails'];
    // In coinflip the host is players[0] and owns game.side.
    const result = dice ? faces[n] : (n === 0) === (game.side === 'Heads') ? faces[0] : faces[1];
    const title = dice ? '🎲 Rolling...' : '🪙 Flipping...';
    await i.update(view(title, `# ${faces[0]}`));
    for (let f = 1; f <= 4; f++) {
      await sleep(800);
      await i.editReply(view(title, `# ${faces[f % faces.length]}`));
    }
    await sleep(800);
    await i.editReply(view(dice ? '🎲 Result' : '🪙 Result', `# ${result}\n🏆 <@${winner}> wins ${fmt(pot)}!`));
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
      return button(`tile:${game.id}:${t}`, safe ? '💎' : mine ? '💣' : '❔', safe ? ButtonStyle.Success : mine ? ButtonStyle.Danger : ButtonStyle.Secondary, over || safe);
    })));
    if (!over) rows.push(row(button(`cash:${game.id}`, `Cash out ${payout(game).toLocaleString('en-US')}`, ButtonStyle.Primary, !game.safe.size)));
    return view(title, `Wager: ${fmt(game.wager)} • Mines: **${game.mines.size}**\nSafe tiles: **${game.safe.size}**\n${extra}`, rows);
  }

  function form(i, type, side = '') {
    const input = (id, label, hint) => row(new TextInputBuilder().setCustomId(id).setLabel(label).setPlaceholder(hint).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(12));
    const rows = [input('wager', 'Wager', '100, 1k, 1m')];
    if (type === 'mines') rows.push(input('mines', 'Number of mines (1 to 19)', '3'));
    return i.showModal(new ModalBuilder().setCustomId(`make:${type}:${side}`).setTitle('Set your wager').addComponents(...rows));
  }

  async function create(i, type, side) {
    const wager = parseAmount(i.fields.getTextInputValue('wager'));
    if (wager > MAX_WAGER) throw new GemError('The maximum wager is 1b.');
    if ([...active.values()].some((g) => g.type === type && g.owner === i.user.id)) throw new GemError('Finish or cancel your current game first.');
    const game = { id: crypto.randomUUID(), type, side, wager, owner: i.user.id, players: [i.user.id] };
    if (type === 'mines') {
      const count = Number(i.fields.getTextInputValue('mines').trim());
      if (!Number.isInteger(count) || count < 1 || count >= TILES) throw new GemError('Choose a whole number of mines from 1 to 19.');
      game.mines = new Set();
      while (game.mines.size < count) game.mines.add(crypto.randomInt(TILES));
      game.safe = new Set();
    }
    store.stake(game.id, i.user.id, wager);
    active.set(game.id, game);
    expire(game);
    await i.reply(type === 'mines' ? { ...board(game), flags: MessageFlags.Ephemeral } : lobby(game));
    game.edit = (payload) => i.editReply(payload);
  }

  async function handle(i) {
    const [action, id, extra] = i.customId.split(':');
    if (action === 'new') return form(i, id, extra);
    if (action === 'make') return create(i, id, extra);
    const game = active.get(id);
    if (!game) throw new GemError('This game is over. If the bot restarted, your wager was refunded.');
    const me = i.user.id;

    if (action === 'join') {
      if (game.players.includes(me)) throw new GemError('You are already in this game.');
      store.stake(game.id, me, game.wager);
      game.players.push(me);
      if (game.players.length === (game.type === 'flip' ? 2 : 4)) return play(i, game);
      return i.update(lobby(game));
    }
    if (game.type !== 'mines' && me !== game.owner) throw new GemError('Only the host can do that.');
    if (action === 'start') {
      if (game.players.length < 2) throw new GemError('At least 2 players are needed.');
      return play(i, game);
    }
    if (action === 'cancel') {
      clear(game);
      store.refund(game.id);
      return i.update(view('Game Cancelled', 'All wagers were refunded.'));
    }
    if (me !== game.owner) throw new GemError('This is not your game.');
    const tile = Number(extra);
    if (action === 'tile') {
      if (game.mines.has(tile)) {
        clear(game);
        store.settle(game.id, me, 0);
        return i.update(board(game, true, '💥 Boom!', `You lost ${fmt(game.wager)}.`));
      }
      game.safe.add(tile);
      if (game.safe.size < TILES - game.mines.size) { expire(game); return i.update(board(game)); }
    }
    const won = payout(game); // cash out, or every safe tile found
    clear(game);
    const balance = store.settle(game.id, me, won);
    return i.update(board(game, true, '💰 Cashed Out', `You received ${fmt(won)}\nBalance: ${fmt(balance)}`));
  }

  return { postPanels, handle };
};
