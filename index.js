const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const {
  Client, GatewayIntentBits, Events, MessageFlags, PermissionFlagsBits, SlashCommandBuilder,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const store = require('./database');
const { GemError } = store;
const ranks = require('./ranks');

const { DISCORD_TOKEN, GUILD_ID, PORT } = process.env;
for (const name of ['DISCORD_TOKEN', 'GUILD_ID', 'DICE_CHANNEL_ID', 'COINFLIP_CHANNEL_ID', 'MINES_CHANNEL_ID']) {
  if (!process.env[name]) { console.error(`Missing environment variable: ${name}`); process.exit(1); }
}

// Settings you can change
const CHAT_REWARD = 200_000;
const CHAT_COOLDOWN = 5_000; // set to 0 to pay every single message
const WHEEL = [ // [prize, chances out of 1000]
  [1e6, 500], [2e6, 250], [5e6, 130], [10e6, 70], [25e6, 35], [50e6, 12], [100e6, 3],
];
const DAY = 86_400_000;
const env = (name) => process.env[name]?.trim();
const NO_REWARD = new Set(['DICE_CHANNEL_ID', 'COINFLIP_CHANNEL_ID', 'MINES_CHANNEL_ID', 'GIVEAWAY_CHANNEL_ID', 'LEADERBOARD_CHANNEL_ID'].map(env).filter(Boolean));
const ONLY_IN = { daily: env('DAILY_CHANNEL_ID'), balance: env('BALANCE_CHANNEL_ID') };

const gem = { text: '💎', id: null, url: null };
const fmt = (n) => `${gem.text} **${n.toLocaleString('en-US')}**`;
const embed = (title, text) => new EmbedBuilder().setColor(0x7b2cbf).setTitle(title).setDescription(text).setThumbnail(gem.url)
  .setFooter({ text: 'Gem Hub • Gems have no cash value', iconURL: gem.url ?? undefined });

// Uploads gem.png once as the bot's own emoji, then uses it everywhere.
async function loadGem(app) {
  const image = fs.readFileSync(path.join(__dirname, 'gem.png'));
  const name = `gem_${crypto.createHash('sha1').update(image).digest('hex').slice(0, 8)}`;
  const emojis = await app.emojis.fetch();
  const emoji = emojis.find((e) => e.name === name)
    ?? await app.emojis.create({ attachment: image, name });
  Object.assign(gem, { text: `<:${name}:${emoji.id}>`, id: emoji.id, url: emoji.imageURL({ extension: 'png', size: 128 }) });
}

function leaderboard() {
  const rows = store.top().map((r, n) => `${['🥇', '🥈', '🥉'][n] ?? `**${n + 1}.**`} ${ranks.badge(r.balance)} <@${r.id}>: ${fmt(r.balance)}`);
  return embed('🏆 Richest Members', rows.join('\n') || 'Nobody has gems yet.');
}

// Keeps one message in the leaderboard channel and edits it every minute.
async function startLeaderboard(client) {
  const channelId = env('LEADERBOARD_CHANNEL_ID');
  if (!channelId) return console.log('Live leaderboard off: LEADERBOARD_CHANNEL_ID is not set.');
  const refresh = async () => {
    try {
      const channel = await client.channels.fetch(channelId);
      if (channel.guildId !== GUILD_ID) throw new Error('Channel is not in your server.');
      const payload = { embeds: [leaderboard().setTimestamp()], allowedMentions: { parse: [] } };
      const saved = store.getMeta('board');
      const old = saved ? await channel.messages.fetch(saved).catch(() => null) : null;
      if (old) await old.edit(payload);
      else store.setMeta('board', (await channel.send(payload)).id);
    } catch (error) {
      console.error('Leaderboard error:', error.message);
    }
    setTimeout(refresh, 60_000);
  };
  await refresh();
  console.log('Leaderboard running.');
}

const quiet = { parse: [] };
// Private bot messages are removed after 60 seconds.
const vanish = (i, message) => setTimeout(() => i.deleteReply(message).catch(() => null), 60_000).unref();
const reply = async (i, title, text, isPrivate = true) => {
  await i.reply({ embeds: [embed(title, text)], allowedMentions: quiet, flags: isPrivate ? MessageFlags.Ephemeral : undefined });
  if (isPrivate) vanish(i);
};
const wait = (ms) => `<t:${Math.ceil((Date.now() + ms) / 1000)}:R>`;

function parseAmount(input) {
  const match = /^(\d+(?:\.\d+)?)([kmbt])?$/i.exec(input.trim().replaceAll(',', ''));
  const scale = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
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

const games = require('./games')({ embed, fmt, parseAmount, gem });
const startGiveaways = require('./giveaway')({ embed, fmt });
const announce = require('./announce');

async function handleCommand(i) {
  const name = i.commandName;
  if (ONLY_IN[name] && i.channelId !== ONLY_IN[name]) throw new GemError(`Use /${name} in <#${ONLY_IN[name]}>.`);
  if (['give', 'addgems', 'gamepanel'].includes(name) && !i.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    throw new GemError('Only administrators can use this command.');
  }

  if (name === 'balance') {
    const target = i.options.getUser('member') ?? i.user;
    if (target.bot) throw new GemError('Bots do not have gem balances.');
    return reply(i, 'Gem Balance', `<@${target.id}> has ${fmt(store.user(target.id).balance)}\nRank: ${ranks.label(store.user(target.id).balance)}`);
  }

  if (name === 'daily') {
    let roll = crypto.randomInt(1000);
    const prize = WHEEL.find(([, chance]) => (roll -= chance) < 0)[0];
    const result = store.timedReward('last_daily', i.user.id, prize, DAY);
    if (result.left) return reply(i, '⏳ Daily Wheel', `Come back ${wait(result.left)}.`);
    await reply(i, '🎡 Spinning...', `➡️ ${fmt(WHEEL[0][0])}`);
    for (let f = 1; f <= 5; f++) {
      await new Promise((done) => setTimeout(done, 600));
      await i.editReply({ embeds: [embed('🎡 Spinning...', `➡️ ${fmt(WHEEL[crypto.randomInt(WHEEL.length)][0])}`)] });
    }
    return i.editReply({ embeds: [embed('🎉 Daily Wheel', `The wheel landed on ${fmt(prize)}\nBalance: ${fmt(result.balance)}`)] });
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

  if (name === 'leaderboard') return i.reply({ embeds: [leaderboard()], allowedMentions: quiet });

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
    await games.postPanels(i.client, true);
    return i.editReply('✅ Game panels posted.');
  }
}

async function handleComponent(i) {
  const [type, id] = i.customId.split(':');
  if (type !== 'claim') return games.handle(i);
  const result = store.claim(id, i.user.id);
  await reply(i, '🎁 Claimed', `You received ${fmt(result.amount)}\nBalance: ${fmt(result.balance)}`);
  if (result.remaining === 0) await i.message.edit({ components: [] });
}

const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages];
// Welcoming needs "Server Members Intent" switched on in the Developer Portal.
if (env('WELCOME_CHANNEL_ID')) intents.push(GatewayIntentBits.GuildMembers);
const client = new Client({ intents });

client.on(Events.GuildMemberAdd, async (member) => {
  if (member.guild.id !== GUILD_ID || member.user.bot) return;
  try {
    const channel = await client.channels.fetch(env('WELCOME_CHANNEL_ID'));
    await channel.send({
      content: `Welcome <@${member.id}>!`,
      embeds: [embed('Welcome to Gem Hub!', `💬 Chat to earn gems.\n🎮 Play games with Gem Bot.\n🏆 Compete on the leaderboard.\n🎁 Join giveaways.\n💸 Tip other members.\n\nGet started, build your balance, and have fun! ${gem.text}`)],
      allowedMentions: { users: [member.id] },
    });
  } catch (error) {
    console.error('Welcome failed:', error.message);
  }
  await ranks.apply(member).catch((error) => console.error('Rank update failed:', error.message));
});

client.once(Events.ClientReady, async (ready) => {
  console.log(`Logged in as ${ready.user.tag}`);
  store.refundAll(); // return wagers from games interrupted by a restart
  await loadGem(ready.application).catch((error) => console.error('Gem icon failed. Is gem.png on GitHub?', error.message));
  try {
    await ready.application.commands.set(commands, GUILD_ID);
    console.log('Slash commands registered.');
  } catch (error) {
    console.error('Command registration failed. Check GUILD_ID and that the bot was invited.', error.message);
  }
  try {
    await games.postPanels(ready);
    console.log('Game panels ready.');
  } catch (error) {
    console.error('Game panels failed. Check the three channel IDs and permissions.', error.message);
  }
  startGiveaways(ready);
  ranks.start(ready).catch((error) => console.error('Ranks failed:', error.message));
  await startLeaderboard(ready);
  await announce(ready, gem.text).catch((error) => console.error('Announcement error:', error.message));
});

client.on(Events.InteractionCreate, async (i) => {
  if (i.guildId !== GUILD_ID) return;
  try {
    if (i.isChatInputCommand()) await handleCommand(i);
    else if (i.isButton() || i.isModalSubmit()) await handleComponent(i);
  } catch (error) {
    if (!(error instanceof GemError)) console.error('Interaction error:', error);
    const message = { embeds: [embed('⚠️ Oops', error instanceof GemError ? error.message : 'Something went wrong. Please try again.')], flags: MessageFlags.Ephemeral };
    try {
      if (i.replied || i.deferred) vanish(i, await i.followUp(message));
      else { await i.reply(message); vanish(i); }
    } catch (e) { console.error('Could not reply:', e.message); }
  }
});

client.on(Events.MessageCreate, (message) => {
  if (message.guildId !== GUILD_ID || message.author.bot || message.webhookId || message.system) return;
  if (NO_REWARD.has(message.channelId) || NO_REWARD.has(message.channel?.parentId)) return;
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
