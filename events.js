// "Admin abuse" events that moderators and the owner can set off with /event.
const crypto = require('node:crypto');
const { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const store = require('./database');
const { banner } = require('./banner');
const { GemError } = store;

const LASTS = 60_000; // how long button events stay open
const BOOST = 5; // chat frenzy multiplier
const EVENTS = {
  rain: { name: '💸 Gem Rain (everyone who catches gets paid)', title: '💸 GEM RAIN', amount: 5e6 },
  mystery: { name: '🎁 Mystery Boxes (random prize each)', title: '🎁 MYSTERY BOXES', amount: 25e6 },
  drop: { name: '💣 Mega Drop (first click wins it all)', title: '💣 MEGA DROP', amount: 100e6 },
  math: { name: '🧠 Math Race (first right answer wins)', title: '🧠 MATH RACE', amount: 50e6 },
  frenzy: { name: `⚡ Chat Frenzy (${BOOST}x chat gems)`, title: '⚡ CHAT FRENZY' },
  daily: { name: '🔄 Daily Reset (everyone can claim daily again)', title: '🔄 DAILY RESET' },
};

module.exports = ({ embed, fmt, parseAmount }) => {
  const live = new Map(); // event id -> event
  const mayHost = (i) => i.memberPermissions?.has(PermissionFlagsBits.ManageMessages);

  const commands = [new SlashCommandBuilder()
    .setName('event')
    .setDescription('Moderator: start an admin abuse event')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption((o) => o.setName('type').setDescription('Which event').setRequired(true)
      .addChoices(...Object.entries(EVENTS).map(([value, e]) => ({ name: e.name, value }))))
    .addStringOption((o) => o.setName('amount').setDescription('Gems, like 10m. Leave empty for the normal amount').setMaxLength(24))
    .addIntegerOption((o) => o.setName('minutes').setDescription('Chat Frenzy length (default 10)').setMinValue(1).setMaxValue(120))
    .addBooleanOption((o) => o.setName('ping').setDescription('Ping @here'))];

  // Chat rewards are multiplied by this.
  const chatBoost = () => (Date.now() < Number(store.getMeta('frenzy_ends') ?? 0) ? BOOST : 1);

  function message(type, title, text, buttons = []) {
    const card = embed(title, text).setImage('attachment://event.png');
    return {
      embeds: [card],
      components: buttons.length ? [new ActionRowBuilder().addComponents(...buttons)] : [],
      files: [{ attachment: banner('event', EVENTS[type].title.replace(/^[^A-Z]+/, ''), 'ADMIN ABUSE EVENT'), name: 'event.png' }],
      attachments: [],
      allowedMentions: { parse: [] },
    };
  }
  const button = (id, label, style = ButtonStyle.Success) => new ButtonBuilder().setCustomId(`event:${id}`).setLabel(label).setStyle(style);

  // What the event message says right now, with or without its buttons
  function view(game, over = false) {
    const { type, amount, id, ends, winners } = game;
    const when = over ? '**This event is over.**' : `Ends <t:${Math.ceil(ends / 1000)}:R>.`;
    const won = [...winners].slice(-15).map(([user, prize]) => `<@${user}> +${fmt(prize)}`).join('\n');
    const list = won ? `\n\n**Winners (${winners.size})**\n${won}` : '';
    const intro = {
      rain: `It is raining gems! Everyone who catches gets ${fmt(amount)}.`,
      mystery: `Open a box for a random prize of up to ${fmt(amount)}.`,
      drop: `${fmt(amount)} just dropped. **First click takes it all!**`,
      math: `First to solve it wins ${fmt(amount)}. One guess each.\n## ${game.question} = ?`,
    }[type];
    const buttons = over ? [] : type === 'math' ? game.choices.map((n) => button(`${id}:${n}`, String(n), ButtonStyle.Primary))
      : [button(`${id}:go`, { rain: '💸 Catch', mystery: '🎁 Open box', drop: '💰 GRAB IT' }[type])];
    return message(type, over ? '🏆 Event Over' : EVENTS[type].title, `${intro}\n\n${when}${list}`, buttons);
  }

  async function end(game) {
    if (!live.delete(game.id)) return;
    clearTimeout(game.timer);
    clearTimeout(game.redraw);
    await game.host.editReply(view(game, true)).catch((error) => console.error('Event error:', error.message));
  }

  async function handleCommand(i) {
    if (!mayHost(i)) throw new GemError('Only moderators and the owner can run events.');
    const type = i.options.getString('type');
    const info = EVENTS[type];
    if (!info) throw new GemError('Pick an event from the list.');
    const typed = i.options.getString('amount');
    const amount = typed ? parseAmount(typed) : info.amount;
    const ping = i.options.getBoolean('ping')
      ? { content: '@here', allowedMentions: { parse: ['everyone'] } } : {};
    console.log(`Event ${type} started by ${i.user.id}${typed ? ` for ${amount}` : ''}.`);

    if (type === 'frenzy') {
      const ends = Date.now() + (i.options.getInteger('minutes') ?? 10) * 60_000;
      store.setMeta('frenzy_ends', ends);
      return i.reply({ ...message(type, '⚡ Chat Frenzy', `Every chat reward is **${BOOST}x** until <t:${Math.ceil(ends / 1000)}:t> (<t:${Math.ceil(ends / 1000)}:R>). Start talking!`), ...ping });
    }
    if (type === 'daily') {
      store.db.prepare('UPDATE users SET last_daily = 0').run();
      return i.reply({ ...message(type, '🎉 Daily Reset', 'Everyone can use **/daily** again right now!'), ...ping });
    }

    const game = { id: crypto.randomUUID(), type, amount, ends: Date.now() + LASTS, winners: new Map(), guessed: new Set(), host: i };
    if (type === 'math') {
      const [a, b, c] = [crypto.randomInt(6, 20), crypto.randomInt(3, 13), crypto.randomInt(2, 50)];
      game.question = `${a} × ${b} + ${c}`;
      game.answer = a * b + c;
      const choices = new Set([game.answer]);
      while (choices.size < 4) choices.add(game.answer + [-10, -a, -2, -1, 1, 2, b, 10][crypto.randomInt(8)]);
      game.choices = [...choices].sort((x, y) => x - y);
    }
    live.set(game.id, game);
    try {
      await i.reply({ ...view(game), ...ping });
    } catch (error) { live.delete(game.id); throw error; }
    game.timer = setTimeout(() => end(game), LASTS);
    game.timer.unref?.();
  }

  async function handle(i) {
    const [, id, pick] = i.customId.split(':');
    const game = live.get(id);
    if (!game || Date.now() >= game.ends) throw new GemError('This event is over.');
    const me = i.user.id;
    if (game.winners.has(me)) throw new GemError('You already got yours!');
    if (game.type === 'math') {
      if (game.guessed.has(me)) throw new GemError('You only get one guess.');
      game.guessed.add(me);
      if (Number(pick) !== game.answer) throw new GemError('Wrong answer!');
    }
    let prize = game.amount;
    if (game.type === 'mystery') prize = crypto.randomInt(Math.max(1, Math.floor(game.amount / 25)), game.amount + 1);
    store.adjust(`event:${id}:${me}`, me, prize);
    game.winners.set(me, prize);
    const single = game.type === 'drop' || game.type === 'math';
    const closing = single ? end(game) : null;
    await i.reply({ embeds: [embed('🎉 You got it!', `You received ${fmt(prize)}.`)], flags: MessageFlags.Ephemeral });
    await closing;
    // refresh the winner list, at most every few seconds
    if (!single && !game.redraw) {
      game.redraw = setTimeout(() => {
        game.redraw = null;
        if (live.has(id)) game.host.editReply(view(game)).catch(() => null);
      }, 3_000);
      game.redraw.unref?.();
    }
  }

  return { commands, handleCommand, handle, chatBoost };
};
