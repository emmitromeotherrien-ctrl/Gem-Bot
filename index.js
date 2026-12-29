JavaScript

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const {
  Client,
  GatewayIntentBits,
  Events,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');

const store = require('./database');
const { GemError } = store;
const ranks = require('./ranks');
const customGiveaways = require('./custom-giveaway');

const {
  DISCORD_TOKEN,
  GUILD_ID,
  PORT
} = process.env;

if (!DISCORD_TOKEN || !GUILD_ID) {
  console.error('Missing DISCORD_TOKEN or GUILD_ID.');
  process.exit(1);
}

const CHAT_REWARD = 200_000;
const CHAT_COOLDOWN = 5_000;
const DAILY_REWARD = 10_000_000;
const INVITE_REWARD = 50_000_000;
const DAY = 86_400_000;

const env = name => process.env[name]?.trim();

const gem = {
  text: '💎',
  id: null,
  url: null
};

const fmt = amount =>
  `${gem.text} **${Number(amount).toLocaleString('en-US')}**`;

const embed = (title, description) =>
  new EmbedBuilder()
    .setColor(0x7b2cbf)
    .setTitle(title)
    .setDescription(description)
    .setThumbnail(gem.url)
    .setFooter({
      text: 'Gem Hub • Gems have no cash value',
      iconURL: gem.url ?? undefined
    });

const quiet = { parse: [] };

const NO_REWARD = new Set(
  [
    'GIVEAWAY_CHANNEL_ID',
    'LEADERBOARD_CHANNEL_ID',
    'INVITE_REWARDS_CHANNEL_ID',
    'ANNOUNCEMENTS_CHANNEL_ID'
  ]
    .map(env)
    .filter(Boolean)
);

const ONLY_IN = {
  daily: env('DAILY_CHANNEL_ID'),
  balance: env('BALANCE_CHANNEL_ID')
};

async function loadGem(application) {
  const image = fs.readFileSync(
    path.join(__dirname, 'gem.png')
  );

  const name = `gem_${crypto
    .createHash('sha1')
    .update(image)
    .digest('hex')
    .slice(0, 8)}`;

  const emojis = await application.emojis.fetch();

  const emoji = emojis.find(item => item.name === name)
    || await application.emojis.create({
      attachment: image,
      name
    });

  gem.text = `<:${name}:${emoji.id}>`;
  gem.id = emoji.id;
  gem.url = emoji.imageURL({
    extension: 'png',
    size: 128
  });

  console.log('Custom gem emoji loaded.');
}

function leaderboard() {
  const rows = store.top().map((member, index) => {
    const place = ['🥇', '🥈', '🥉'][index]
      || `**${index + 1}.**`;

    return `${place} ${ranks.badge(member.balance)} <@${member.id}>: ${fmt(member.balance)}`;
  });

  return embed(
    '🏆 Richest Members',
    rows.join('\n') || 'Nobody has gems yet.'
  );
}

async function startLeaderboard(client) {
  const channelId = env('LEADERBOARD_CHANNEL_ID');

  if (!channelId) {
    console.log('Leaderboard disabled: no channel ID configured.');
    return;
  }

  async function refresh() {
    try {
      const channel = await client.channels.fetch(channelId);

      if (!channel?.isTextBased() || channel.guildId !== GUILD_ID) {
        throw new Error('Leaderboard channel is invalid.');
      }

      const payload = {
        embeds: [leaderboard().setTimestamp()],
        allowedMentions: quiet
      };

      const saved = store.getMeta('board');

      const old = saved
        ? await channel.messages.fetch(saved).catch(() => null)
        : null;

      if (old) {
        await old.edit(payload);
      } else {
        const message = await channel.send(payload);
        store.setMeta('board', message.id);
      }
    } catch (error) {
      console.error('Leaderboard error:', error.message);
    }

    setTimeout(refresh, 60_000);
  }

  await refresh();
  console.log('Live leaderboard started.');
}

const vanish = interaction => {
  setTimeout(
    () => interaction.deleteReply().catch(() => null),
    60_000
  ).unref();
};

async function reply(interaction, title, description, isPrivate = true) {
  await interaction.reply({
    embeds: [embed(title, description)],
    allowedMentions: quiet,
    flags: isPrivate ? MessageFlags.Ephemeral : undefined
  });

  if (isPrivate) vanish(interaction);
}

function parseAmount(input) {
  const match = /^(\d+(?:\.\d+)?)([kmbt])?$/i.exec(
    input.trim().replaceAll(',', '')
  );

  const scale = {
    k: 1e3,
    m: 1e6,
    b: 1e9,
    t: 1e12
  };

  const value = match
    ? Number(match[1]) *
      (match[2] ? scale[match[2].toLowerCase()] : 1)
    : NaN;

  const rounded = Math.round(value);

  if (
    !Number.isSafeInteger(rounded) ||
    rounded <= 0 ||
    Math.abs(value - rounded) > 1e-6
  ) {
    throw new GemError(
      'Enter a positive whole number, such as `500`, `1k`, `10m`, or `1b`.'
    );
  }

  return rounded;
}

const amountOption = (option, description) =>
  option
    .setName('amount')
    .setDescription(description || 'Example: 500, 1k, 10m, 1b')
    .setRequired(true)
    .setMaxLength(24);

const adminCommand = (name, description) =>
  new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setDefaultMemberPermissions(
      PermissionFlagsBits.Administrator
    );

const commands = [
  new SlashCommandBuilder()
    .setName('balance')
    .setDescription('Show a gem balance')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('Another member')
    ),

  new SlashCommandBuilder()
    .setName('daily')
    .setDescription('Collect your daily gems'),

  new SlashCommandBuilder()
    .setName('tip')
    .setDescription('Send gems to a member')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('Who to tip')
        .setRequired(true)
    )
    .addStringOption(option => amountOption(option)),

  new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Show the richest members'),

  adminCommand('give', 'Admin: start a gem giveaway')
    .addStringOption(option =>
      amountOption(option, 'Gems each winner gets')
    )
    .addIntegerOption(option =>
      option
        .setName('winners')
        .setDescription('How many can claim')
        .setMinValue(1)
        .setMaxValue(100)
    ),

  adminCommand('addgems', 'Admin: add or remove gems')
    .addUserOption(option =>
      option
        .setName('member')
        .setDescription('Member to adjust')
        .setRequired(true)
    )
    .addStringOption(option =>
      amountOption(option, 'Example: 10k or -10k to remove')
    ),

  ...customGiveaways.commands
].map(command =>
  command.setDMPermission(false).toJSON()
);

// INVITE TRACKING

const inviteCache = new Map();

async function refreshInvites(guild) {
  const invites = await guild.invites.fetch();
  const snapshot = new Map();

  for (const invite of invites.values()) {
    snapshot.set(invite.code, {
      uses: invite.uses ?? 0,
      inviter: invite.inviter?.id ?? null
    });
  }

  inviteCache.set(guild.id, snapshot);
  return snapshot;
}

async function initializeInvites(client) {
  const guild = await client.guilds.fetch(GUILD_ID);

  try {
    await refreshInvites(guild);
    console.log('Invite tracking initialized.');
  } catch (error) {
    console.error(
      'Could not load server invites. Check Manage Server permission:',
      error.message
    );
  }
}

async function findUsedInvite(member) {
  const guild = member.guild;
  const previous = inviteCache.get(guild.id) || new Map();

  try {
    const current = await guild.invites.fetch();

    const used = [...current.values()].filter(invite => {
      const oldUses = previous.get(invite.code)?.uses ?? 0;
      return (invite.uses ?? 0) > oldUses;
    });

    await refreshInvites(guild);

    if (used.length !== 1) return null;

    return used[0];
  } catch (error) {
    console.error('Invite lookup failed:', error.message);
    return null;
  }
}

async function startInvitePanel(client) {
  const channelId = env('INVITE_REWARDS_CHANNEL_ID');

  if (!channelId) {
    console.log('Invite panel disabled: channel ID missing.');
    return;
  }

  try {
    const channel = await client.channels.fetch(channelId);

    if (!channel?.isTextBased() || channel.guildId !== GUILD_ID) {
      throw new Error('Invite rewards channel is invalid.');
    }

    const button = new ButtonBuilder()
      .setCustomId('invite_stats')
      .setLabel('Check My Invites')
      .setEmoji('📨')
      .setStyle(ButtonStyle.Primary);

    const payload = {
      embeds: [
        embed(
          '📨 Invite Rewards',
          `Invite people to Gem Hub and earn ${fmt(INVITE_REWARD)} for each successfully tracked join!\n\n` +
          'Press the button below to check your successful joins and total gems earned.'
        )
      ],
      components: [
        new ActionRowBuilder().addComponents(button)
      ],
      allowedMentions: quiet
    };

    const saved = store.getMeta('invite_panel');

    const old = saved
      ? await channel.messages.fetch(saved).catch(() => null)
      : null;

    if (old) {
      await old.edit(payload);
    } else {
      const message = await channel.send(payload);
      store.setMeta('invite_panel', message.id);
    }

    console.log('Invite rewards panel ready.');
  } catch (error) {
    console.error('Invite panel error:', error.message);
  }
}

async function updateMemberRank(client, userId) {
  try {
    const guild = await client.guilds.fetch(GUILD_ID);
    const member = await guild.members.fetch(userId);
    await ranks.apply(member);
  } catch (error) {
    if (error.code !== 10007 && error.code !== 10013) {
      console.error('Member rank update failed:', error.message);
    }
  }
}

// COMMANDS

async function handleCommand(interaction) {
  const name = interaction.commandName;

  if (name === 'giveaway' || name === 'rewardbalance') {
    return customGiveaways.handleCommand(interaction, {
      embed,
      fmt
    });
  }

  if (
    ONLY_IN[name] &&
    interaction.channelId !== ONLY_IN[name]
  ) {
    throw new GemError(
      `Use /${name} in <#${ONLY_IN[name]}>.`
    );
  }

  if (
    ['give', 'addgems'].includes(name) &&
    !interaction.memberPermissions?.has(
      PermissionFlagsBits.Administrator
    )
  ) {
    throw new GemError('Only administrators can use this command.');
  }

  if (name === 'balance') {
    const target =
      interaction.options.getUser('member') || interaction.user;

    if (target.bot) {
      throw new GemError('Bots do not have gem balances.');
    }

    const balance = store.user(target.id).balance;

    return reply(
      interaction,
      '💎 Gem Balance',
      `<@${target.id}> has ${fmt(balance)}\nRank: ${ranks.label(balance)}`
    );
  }

  if (name === 'daily') {
    const result = store.timedReward(
      'last_daily',
      interaction.user.id,
      DAILY_REWARD,
      DAY
    );

    if (result.left) {
      const timestamp = Math.ceil(
        (Date.now() + result.left) / 1000
      );

      return reply(
        interaction,
        '⏳ Daily Reward',
        `You can collect again <t:${timestamp}:R>.`
      );
    }

    await updateMemberRank(interaction.client, interaction.user.id);

    return reply(
      interaction,
      '🎁 Daily Reward Collected',
      `You received ${fmt(DAILY_REWARD)}!\nYour balance is now ${fmt(result.balance)}.`
    );
  }

  if (name === 'tip') {
    const target = interaction.options.getUser('member');

    if (target.id === interaction.user.id) {
      throw new GemError('You cannot tip yourself.');
    }

    if (target.bot) {
      throw new GemError('You cannot tip bots.');
    }

    if (!interaction.options.getMember('member')) {
      throw new GemError('That person is not in this server.');
    }

    const amount = parseAmount(
      interaction.options.getString('amount')
    );

    const left = store.tip(
      interaction.id,
      interaction.user.id,
      target.id,
      amount
    );

    await updateMemberRank(interaction.client, interaction.user.id);
    await updateMemberRank(interaction.client, target.id);

    return reply(
      interaction,
      '💜 Gems Sent',
      `<@${interaction.user.id}> tipped <@${target.id}> ${fmt(amount)}.\nSender balance: ${fmt(left)}.`,
      false
    );
  }

  if (name === 'leaderboard') {
    return interaction.reply({
      embeds: [leaderboard()],
      allowedMentions: quiet
    });
  }

  if (name === 'give') {
    const amount = parseAmount(
      interaction.options.getString('amount')
    );

    const winners =
      interaction.options.getInteger('winners') ?? 1;

    store.createGiveaway(
      interaction.id,
      amount,
      winners
    );

    const button = new ButtonBuilder()
      .setCustomId(`claim:${interaction.id}`)
      .setLabel('Claim')
      .setEmoji('🎁')
      .setStyle(ButtonStyle.Success);

    return interaction.reply({
      embeds: [
        embed(
          '🎉 Gem Giveaway',
          `The first **${winners}** member(s) to press Claim receive ${fmt(amount)} each!`
        )
      ],
      components: [
        new ActionRowBuilder().addComponents(button)
      ]
    });
  }

  if (name === 'addgems') {
    const target = interaction.options.getUser('member');

    if (target.bot) {
      throw new GemError('Bots cannot hold gems.');
    }

    const text = interaction.options.getString('amount').trim();
    const remove = text.startsWith('-');
    const amount = parseAmount(remove ? text.slice(1) : text);

    const balance = store.adjust(
      interaction.id,
      target.id,
      remove ? -amount : amount
    );

    await updateMemberRank(interaction.client, target.id);

    return reply(
      interaction,
      '🛠️ Balance Updated',
      `${remove ? 'Removed' : 'Added'} ${fmt(amount)} ${remove ? 'from' : 'to'} <@${target.id}>.\nNew balance: ${fmt(balance)}.`
    );
  }
}

// BUTTONS

async function handleComponent(interaction) {
  if (interaction.customId.startsWith('custom-giveaway:')) {
    return customGiveaways.handleButton(interaction);
  }

  if (interaction.customId === 'invite_stats') {
    const stats = store.inviteStats(interaction.user.id);

    return reply(
      interaction,
      '📨 Your Invite Statistics',
      `**Successful joins:** ${stats.count}\n\n` +
      `**Total gems earned:** ${fmt(stats.earned)}\n\n` +
      `**Reward per join:** ${fmt(INVITE_REWARD)}`
    );
  }

  if (interaction.customId.startsWith('claim:')) {
    const giveawayId = interaction.customId.slice('claim:'.length);
    const result = store.claim(giveawayId, interaction.user.id);

    await reply(
      interaction,
      '🎁 Giveaway Claimed',
      `You received ${fmt(result.amount)}!\nYour balance: ${fmt(result.balance)}.`
    );

    await updateMemberRank(interaction.client, interaction.user.id);

    if (result.remaining === 0) {
      await interaction.message.edit({ components: [] });
    }

    return;
  }
}

// BOT CLIENT

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildInvites
  ]
});

// WELCOME MESSAGES AND INVITE REWARDS

client.on(Events.GuildMemberAdd, async member => {
  if (member.guild.id !== GUILD_ID || member.user.bot) return;

  let welcomeExtra = '';

  const usedInvite = await findUsedInvite(member);

  if (usedInvite?.inviter?.id) {
    const result = store.rewardInvite(
      usedInvite.inviter.id,
      member.id,
      INVITE_REWARD
    );

    if (result.awarded) {
      welcomeExtra =
        `\n\n🎉 Invited by <@${usedInvite.inviter.id}>! They earned ${fmt(INVITE_REWARD)}.`;

      await updateMemberRank(client, usedInvite.inviter.id);
    }
  }

  try {
    const channelId = env('WELCOME_CHANNEL_ID');

    if (channelId) {
      const channel = await client.channels.fetch(channelId);

      if (channel?.isTextBased() && channel.guildId === GUILD_ID) {
        await channel.send({
          content: `Welcome <@${member.id}>!`,
          embeds: [
            embed(
              '💎 Welcome to Gem Hub!',
              `We're glad you're here!\n\n` +
              `💬 Chat to earn gems.\n` +
              `🎁 Collect your daily reward.\n` +
              `🏆 Climb the rank ladder.\n` +
              `📨 Invite friends to earn invite rewards.\n` +
              `💸 Tip other members.\n\n` +
              `Head into the server and get started!${welcomeExtra}`
            )
          ],
          allowedMentions: {
            users: [member.id],
            parse: []
          }
        });
      }
    }
  } catch (error) {
    console.error('Welcome message failed:', error.message);
  }

  await ranks.apply(member).catch(error => {
    console.error('New member rank failed:', error.message);
  });
});

// INVITE CACHE UPDATES

client.on(Events.InviteCreate, async invite => {
  if (invite.guild?.id !== GUILD_ID) return;

  try {
    await refreshInvites(invite.guild);
  } catch (error) {
    console.error('Invite cache update failed:', error.message);
  }
});

client.on(Events.InviteDelete, async invite => {
  if (invite.guild?.id !== GUILD_ID) return;

  try {
    await refreshInvites(invite.guild);
  } catch (error) {
    console.error('Invite cache update failed:', error.message);
  }
});

// STARTUP

client.once(Events.ClientReady, async ready => {
  console.log(`Logged in as ${ready.user.tag}`);

  try {
    await loadGem(ready.application);
  } catch (error) {
    console.error(
      'Gem emoji failed. Check gem.png and application emoji permissions:',
      error.message
    );
  }

  try {
    await ready.application.commands.set(commands, GUILD_ID);
    console.log('Slash commands registered.');
  } catch (error) {
    console.error('Command registration failed:', error.message);
  }

  await initializeInvites(ready);

  try {
    await ranks.start(ready);
  } catch (error) {
    console.error('Rank setup failed:', error.message);
  }

  await startLeaderboard(ready);
  await startInvitePanel(ready);

  try {
    const startGiveaways = require('./giveaway')({
      embed,
      fmt
    });

    startGiveaways(ready);
  } catch (error) {
    console.error('Automatic giveaways failed:', error.message);
  }

  try {
    customGiveaways.start(ready);
  } catch (error) {
    console.error('Custom giveaways failed:', error.message);
  }

  try {
    const announce = require('./announce');
    await announce(ready, gem.text);
  } catch (error) {
    console.error('Announcement error:', error.message);
  }
});

// INTERACTIONS

client.on(Events.InteractionCreate, async interaction => {
  if (interaction.guildId !== GUILD_ID) return;

  try {
    if (interaction.isChatInputCommand()) {
      await handleCommand(interaction);
    } else if (interaction.isButton()) {
      await handleComponent(interaction);
    }
  } catch (error) {
    if (!(error instanceof GemError)) {
      console.error('Interaction error:', error);
    }

    const message = {
      embeds: [
        embed(
          '⚠️ Oops',
          error instanceof GemError
            ? error.message
            : error.message || 'Something went wrong. Please try again.'
        )
      ],
      flags: MessageFlags.Ephemeral,
      allowedMentions: quiet
    };

    try {
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(message);
      } else {
        await interaction.reply(message);
      }

      vanish(interaction);
    } catch (replyError) {
      console.error('Could not reply:', replyError.message);
    }
  }
});

// CHAT REWARDS

client.on(Events.MessageCreate, async message => {
  if (
    message.guildId !== GUILD_ID ||
    message.author.bot ||
    message.webhookId ||
    message.system
  ) {
    return;
  }

  if (
    NO_REWARD.has(message.channelId) ||
    NO_REWARD.has(message.channel?.parentId)
  ) {
    return;
  }

  try {
    const result = store.timedReward(
      'last_chat',
      message.author.id,
      CHAT_REWARD,
      CHAT_COOLDOWN
    );

    if (!result.left) {
      await ranks.apply(message.member);
    }
  } catch (error) {
    console.error('Chat reward error:', error.message);
}
});

// ERROR HANDLING

client.on(Events.Error, error => {
  console.error('Discord error:', error.message);
});

process.on('unhandledRejection', error => {
  console.error('Unhandled error:', error);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await client.destroy();
    store.db.close();
    process.exit(0);
  });
}

// FADEHOST WEB PORT

if (PORT) {
  http.createServer((request, response) => {
    response.end('Gem Bot is running.');
  }).listen(PORT);
}

// DISCORD LOGIN

client.login(DISCORD_TOKEN).catch(error => {
  console.error('Login failed:', error);
  process.exit(1);
});
