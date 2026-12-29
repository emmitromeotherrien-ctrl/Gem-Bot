const http = require('node:http');
const crypto = require('node:crypto');
const {
  Client, GatewayIntentBits, Events, MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const store = require('./database');
const { GemError } = store;

const { DISCORD_TOKEN, GUILD_ID, GAME_CHANNEL_ID, PORT } = process.env;
for (const name of ['DISCORD_TOKEN', 'GUILD_ID', 'GAME_CHANNEL_ID']) {
  if (!process.env[name]) { console.error(`Missing environment variable: ${name}`); process.exit(1); }
}

// Settings you can change
const CHAT_REWARD = 2;
const CHAT_COOLDOWN = 60_000;
const DAILY_REWARD = 500;
const DAY = 86_400_000;
const GAME_COOLDOWN = 30_000;

const GAMES = {
  color: { name: 'Color Prediction', emoji: '🎨', prize: 150, text: 'Pick the color you think will appear.', answers: ['Red', 'Green', 'Purple'] },
  dice: { name: 'Dice', emoji: '🎲', prize: 300, text: 'Guess the dice roll (1 to 6).', answers: ['1', '2', '3', '4', '5', '6'] },
  number: { name: 'Number Guessing', emoji: '🔢', prize: 500, text: 'Guess the secret number (1 to 10).', answers: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] },
};

const selected = new Map(); // userId -> game key
const rounds = new Map(); // userId -> { id, game }

const fmt = (n) => `💎 **${n.toLocaleString('en-US')}**`;
const embed = (title, text) => new EmbedBuilder().setColor(0x7b2cbf).setTitle(title).setDescription(text).setFooter({ text: 'Gem Hub • Gems have no cash value' });
const quiet = { parse: [] };
const reply = (i, title, text, isPrivate = true) =>
  i.reply({ embeds: [embed(title, text)], allowedMentions: quiet, flags: isPrivate ? MessageFlags.Ephemeral : undefined });
const wait = (ms) => `<t:${Math.ceil((Date.now() + ms) / 1000)}:R>`;

function parseAmount(input) {
  const match = /^(\d+(?:\.\d+)?)([kmb])?$/i.exec(input.trim().replaceAll(',', ''));
  const scale = { k: 1e3, m: 1e6, b: 1e9 };
  const value = match ? Number(match[1]) * (match[2] ? scale[match[2].toLowerCase()] : 1) : NaN;
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || rounded <= 0 || Math.abs(value - rounded) > 1e-6) {
    throw new GemError('Invalid amount. Use a positive whole number such as `500`, `1k`, `10k`, `1m`, `100m` or `1b`.');
  }
  return rounded;
}

const amountOption = (o, text = 'Example: 500, 1k, 10m, 1b') => o.setName('amount').setDescription(text).setRequired(true).setMaxLength(24);
const adminCommand = (name, description) => new SlashCommandBuilder().setName(name).setDescription(description).setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

const commands = [
  new SlashCommandBuilder().setName('balance').setDescription('Show a gem balance')
    .addUserOption((o) => o.setName('member').setDescription('Another member')),
  new SlashCommandBuilder().setName('daily').setDescription('Collect your daily gems'),
  new SlashCommandBuilder().setName('tip').setDescription('Send gems to a member')
    .addUserOption((o) => o.setName('member').setDescription('Who to tip').setRequired(true))
    .addStringOption((o) => amountOption(o)),
  new SlashCommandBuilder().setName('leaderboard').setDescription('Show the richest members'),
  adminCommand('give', 'Admin: start a gem giveaway')
    .addStringOption((o) => amountOption(o, 'Gems each winner gets'))
    .addIntegerOption((o) => o.setName('winners').setDescription('How many can claim (default 1)').setMinValue(1).setMaxValue(100)),
  adminCommand('addgems', 'Admin: add or remove gems')
    .addUserOption((o) => o.setName('member').setDescription('Member to adjust').setRequired(true))
    .addStringOption((o) => amountOption(o, 'Example: 10k (or -10k to remove)')),
  adminCommand('gamepanel', 'Admin: repost the game panel'),
].map((c) => c.setDMPermission(false).toJSON());

function panel() {
  const lines = Object.values(GAMES).map((g) => `${g.emoji} **${g.name}**: win ${fmt(g.prize)}`);
  return {
    embeds: [embed('💎 Gem Hub Arcade', `Free to play. Your gems are never taken.\n\n${lines.join('\n')}\n\n**1.** Choose a game\n**2.** Press **Play**`)],
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('select').setPlaceholder('Choose a game')
        .addOptions(Object.entries(GAMES).map(([value, g]) => ({ label: g.name, value, emoji: g.emoji })))),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('play').setLabel('Play').setEmoji('💎').setStyle(ButtonStyle.Primary)),
    ],
  };
}

async function postPanel(client, forceNew = false) {
  const channel = await client.channels.fetch(GAME_CHANNEL_ID);
  if (!channel?.isTextBased() || channel.guildId !== GUILD_ID) throw new Error('GAME_CHANNEL_ID is not a text channel in your server.');
  const saved = store.getMeta('panel');
  const old = saved ? await channel.messages.fetch(saved).catch(() => null) : null;
  if (old && !forceNew) return old.edit(panel());
  const message = await channel.send(panel());
  store.setMeta('panel', message.id);
  if (old) await old.delete().catch(() => null);
  return message;
}

async function handleCommand(i) {
  const name = i.commandName;
  if (['give', 'addgems', 'gamepanel'].includes(name) && !i.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    throw new GemError('Only administrators can use this command.');
  }

  if (name === 'balance') {
    const target = i.options.getUser('member') ?? i.user;
    if (target.bot) throw new GemError('Bots do not have gem balances.');
    return reply(i, '💎 Gem Balance', `<@${target.id}> has ${fmt(store.user(target.id).balance)}`);
  }

  if (name === 'daily') {
    const result = store.timedReward('last_daily', i.user.id, DAILY_REWARD, DAY);
    if (result.left) return reply(i, '⏳ Daily Reward', `Come back ${wait(result.left)}.`);
    return reply(i, '🎁 Daily Reward', `You collected ${fmt(DAILY_REWARD)}\nBalance: ${fmt(result.balance)}`);
  }

  if (name === 'tip') {
    const target = i.options.getUser('member');
    if (target.id === i.user.id) throw new GemError('You cannot tip yourself.');
    if (target.bot) throw new GemError('You cannot tip bots.');
    if (!i.options.getMember('member')) throw new GemError('That person is not in this server.');
    const amount = parseAmount(i.options.getString('amount'));
    const left = store.tip(i.id, i.user.id, target.id, amount);
    return reply(i, '💜 Gems Sent', `<@${i.user.id}> tipped <@${target.id}> ${fmt(amount)}\nSender balance: ${fmt(left)}`, false);
  }

  if (name === 'leaderboard') {
    const rows = store.top().map((r, n) => `${['🥇', '🥈', '🥉'][n] ?? `**${n + 1}.**`} <@${r.id}>: ${fmt(r.balance)}`);
    return reply(i, '🏆 Richest Members', rows.join('\n') || 'Nobody has gems yet.', false);
  }

  if (name === 'give') {
    const amount = parseAmount(i.options.getString('amount'));
    const winners = i.options.getInteger('winners') ?? 1;
    store.createGiveaway(i.id, amount, winners);
    const button = new ButtonBuilder().setCustomId(`claim:${i.id}`).setLabel('Claim').setEmoji('🎁').setStyle(ButtonStyle.Success);
    return i.reply({
      embeds: [embed('🎉 Gem Giveaway', `The first **${winners}** member(s) to press Claim get ${fmt(amount)} each!`)],
      components: [new ActionRowBuilder().addComponents(button)],
    });
  }

  if (name === 'addgems') {
    const target = i.options.getUser('member');
    if (target.bot) throw new GemError('Bots cannot hold gems.');
    const text = i.options.getString('amount').trim();
    const remove = text.startsWith('-');
    const amount = parseAmount(remove ? text.slice(1) : text);
    const balance = store.adjust(i.id, target.id, remove ? -amount : amount);
    return reply(i, '🛠️ Balance Updated', `${remove ? 'Removed' : 'Added'} ${fmt(amount)} ${remove ? 'from' : 'to'} <@${target.id}>\nNew balance: ${fmt(balance)}`);
  }

  if (name === 'gamepanel') {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await postPanel(i.client, true);
    return i.editReply('✅ Game panel posted.');
  }
}

function startRound(i) {
  const key = selected.get(i.user.id);
  if (!key) throw new GemError('Choose a game from the menu first.');
  const result = store.timedReward('last_game', i.user.id, 0, GAME_COOLDOWN);
  if (result.left) throw new GemError(`Slow down! You can play again ${wait(result.left)}.`);

  const game = GAMES[key];
  const id = crypto.randomUUID();
  rounds.set(i.user.id, { id, game });
  const buttons = game.answers.map((a, n) => new ButtonBuilder().setCustomId(`guess:${id}:${n}`).setLabel(a).setStyle(ButtonStyle.Secondary));
  const rows = [];
  for (let n = 0; n < buttons.length; n += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(n, n + 5)));
  return i.reply({ embeds: [embed(`${game.emoji} ${game.name}`, `${game.text}\nPrize: ${fmt(game.prize)}`)], components: rows, flags: MessageFlags.Ephemeral });
}

function finishRound(i, id, choice) {
  const round = rounds.get(i.user.id);
  if (!round || round.id !== id) throw new GemError('This round has expired. Press **Play** to start a new one.');
  rounds.delete(i.user.id); // one guess per round
  const { game } = round;
  const answer = crypto.randomInt(game.answers.length);
  const won = answer === Number(choice);
  const balance = won ? store.adjust(i.id, i.user.id, game.prize) : store.user(i.user.id).balance;
  const text = `You picked **${game.answers[choice]}**. The result was **${game.answers[answer]}**.\n\n` +
    (won ? `🎉 You won ${fmt(game.prize)}!` : 'No prize this time. You lost nothing.') + `\nBalance: ${fmt(balance)}`;
  return i.update({ embeds: [embed(won ? '✨ You Win!' : '💨 Not This Time', text)], components: [] });
}

async function handleComponent(i) {
  if (i.customId === 'select') {
    selected.set(i.user.id, i.values[0]);
    return reply(i, '✅ Game Selected', `**${GAMES[i.values[0]].name}** is ready. Press **Play** on the panel.`);
  }
  if (i.customId === 'play') return startRound(i);
  const [type, id, choice] = i.customId.split(':');
  if (type === 'guess') return finishRound(i, id, choice);
  if (type === 'claim') {
    const result = store.claim(id, i.user.id);
    await reply(i, '🎁 Claimed', `You received ${fmt(result.amount)}\nBalance: ${fmt(result.balance)}`);
    if (result.remaining === 0) await i.message.edit({ components: [] });
  }
}

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages] });

client.once(Events.ClientReady, async (ready) => {
  console.log(`Logged in as ${ready.user.tag}`);
  try {
    await ready.application.commands.set(commands, GUILD_ID);
    console.log('Slash commands registered.');
  } catch (error) {
    console.error('Command registration failed. Check GUILD_ID and that the bot was invited.', error.message);
  }
  try {
    await postPanel(ready);
    console.log('Game panel ready.');
  } catch (error) {
    console.error('Game panel failed. Check GAME_CHANNEL_ID and channel permissions.', error.message);
  }
});

client.on(Events.InteractionCreate, async (i) => {
  if (i.guildId !== GUILD_ID) return;
  try {
    if (i.isChatInputCommand()) await handleCommand(i);
    else if (i.isButton() || i.isStringSelectMenu()) await handleComponent(i);
  } catch (error) {
    if (!(error instanceof GemError)) console.error('Interaction error:', error);
    const message = { embeds: [embed('⚠️ Oops', error instanceof GemError ? error.message : 'Something went wrong. Please try again.')], flags: MessageFlags.Ephemeral };
    await (i.replied || i.deferred ? i.followUp(message) : i.reply(message)).catch((e) => console.error('Could not reply:', e.message));
  }
});

client.on(Events.MessageCreate, (message) => {
  if (message.guildId !== GUILD_ID || message.author.bot || message.webhookId || message.system) return;
  try {
    store.timedReward('last_chat', message.author.id, CHAT_REWARD, CHAT_COOLDOWN);
  } catch (error) {
    console.error('Chat reward error:', error.message);
  }
});

client.on(Events.Error, (error) => console.error('Discord error:', error.message));
process.on('unhandledRejection', (error) => console.error('Unhandled error:', error));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => { await client.destroy(); store.db.close(); process.exit(0); });
}

// Some hosts require an open web port. Only starts if the host sets PORT.
if (PORT) http.createServer((req, res) => res.end('Gem Bot is running')).listen(PORT);

client.login(DISCORD_TOKEN).catch((error) => { console.error('Login failed. Check DISCORD_TOKEN.', error.message); process.exit(1); });
