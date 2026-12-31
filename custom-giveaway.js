const crypto = require('node:crypto');
const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  EmbedBuilder
} = require('discord.js');

const store = require('./database');
const db = store.db;

const PREFIX = 'custom-giveaway:';
const MAX_DURATION = 7 * 24 * 60 * 60 * 1000;
const DELETE_AFTER_END = 60 * 1000;
const timers = new Map();
const watching = new Set();
const UPDATE_EVERY = 5_000;

db.exec(`
CREATE TABLE IF NOT EXISTS custom_giveaways (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  winners INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  ended INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS custom_giveaway_entries (
  giveaway_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (giveaway_id, user_id)
);

CREATE TABLE IF NOT EXISTS reward_balances (
  user_id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0)
);
`);

function parseAmount(input) {
  const match = /^(\d+(?:\.\d+)?)([kmbt])?$/i.exec(
    input.trim().replaceAll(',', '')
  );

  if (!match) {
    throw new Error('Enter an amount like 500, 1k, 10m, or 1b.');
  }

  const scales = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
  const value = Number(match[1]) *
    (match[2] ? scales[match[2].toLowerCase()] : 1);

  const amount = Math.round(value);

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error('Enter a valid positive whole-number prize.');
  }

  return amount;
}

function parseDuration(input) {
  const match = /^(\d+)(s|m|h|d)$/i.exec(input.trim());

  if (!match) {
    throw new Error('Use a duration like 30s, 10m, 2h, or 1d.');
  }

  const units = {
    s: 1000,
    m: 60000,
    h: 3600000,
    d: 86400000
  };

  const duration = Number(match[1]) * units[match[2].toLowerCase()];

  if (
    !Number.isSafeInteger(duration) ||
    duration < 30000 ||
    duration > MAX_DURATION
  ) {
    throw new Error('Duration must be between 30 seconds and 7 days.');
  }

  return duration;
}

function entryButton(id, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PREFIX}${id}`)
      .setLabel('Enter Giveaway')
      .setEmoji('🎉')
      .setStyle(ButtonStyle.Success)
      .setDisabled(disabled)
  );
}

async function finishGiveaway(client, id) {
  const giveaway = db.prepare(
    'SELECT * FROM custom_giveaways WHERE id = ?'
  ).get(id);

  if (!giveaway || giveaway.ended) return;

  if (Date.now() < giveaway.ends_at) {
    schedule(client, giveaway);
    return;
  }

  const entries = db.prepare(
    'SELECT user_id FROM custom_giveaway_entries WHERE giveaway_id = ?'
  ).all(id).map(row => row.user_id);

  const winners = [];

  while (entries.length && winners.length < giveaway.winners) {
    const index = crypto.randomInt(entries.length);
    winners.push(entries.splice(index, 1)[0]);
  }

  db.transaction(() => {
    const result = db.prepare(
      'UPDATE custom_giveaways SET ended = 1 WHERE id = ? AND ended = 0'
    ).run(id);

    if (!result.changes) return;

    for (const userId of winners) {
      db.prepare(
        'INSERT OR IGNORE INTO reward_balances (user_id) VALUES (?)'
      ).run(userId);

      const current = db.prepare(
        'SELECT balance FROM reward_balances WHERE user_id = ?'
      ).get(userId).balance;

      const next = current + giveaway.amount;

      if (!Number.isSafeInteger(next)) {
        throw new Error(`Reward balance limit reached for ${userId}`);
      }

      db.prepare(
        'UPDATE reward_balances SET balance = ? WHERE user_id = ?'
      ).run(next, userId);
    }
  })();

  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);

  const channel = await client.channels.fetch(giveaway.channel_id)
    .catch(() => null);

  if (!channel?.isTextBased()) return;

  // This winner message is never deleted.
  if (winners.length) {
    const mentions = winners.map(user => `<@${user}>`).join(' ');
    await channel.send({
      content: mentions,
      embeds: [{
        color: 0x7b2cbf,
        title: '🏆 Giveaway Winner',
        description: `${mentions} won **${giveaway.amount.toLocaleString('en-US')} reward gems**` +
          `${winners.length > 1 ? ' each' : ''} in a giveaway hosted by <@${giveaway.host_id}>!`
      }],
      allowedMentions: { users: winners.slice(0, 100) }
    }).catch(error => console.error('Winner message failed:', error.message));
  }

  const message = await channel.messages.fetch(giveaway.message_id)
    .catch(() => null);

  if (!message) return;

  const total = `**Entries:** ${entryCount(id)}\n\n`;
  const description = total + (winners.length
    ? `${winners.map(user => `<@${user}>`).join('\n')}\n\n` +
      `Each winner received ${giveaway.amount.toLocaleString('en-US')} reward gems!`
    : 'Nobody entered this giveaway.');

  await message.edit({
    embeds: [{
      color: 0x7b2cbf,
      title: '🎊 Giveaway Ended',
      description
    }],
    components: [entryButton(id, true)],
    allowedMentions: { parse: [] }
  });

  // Delete the ended giveaway message after 60 seconds.
  setTimeout(async () => {
    try {
      await message.delete();
      console.log(`Deleted ended giveaway ${id}.`);
    } catch (error) {
      console.error(`Could not delete ended giveaway ${id}:`, error);
    }
  }, DELETE_AFTER_END);
}

const entryCount = (id) => db.prepare(
  'SELECT COUNT(*) AS count FROM custom_giveaway_entries WHERE giveaway_id = ?'
).get(id).count;

function timeLeft(ms) {
  const s = Math.ceil(ms / 1000);
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

// Keeps the entry count and countdown on the giveaway message up to date.
async function watch(client, id) {
  if (watching.has(id)) return;
  watching.add(id);
  const row = () => db.prepare('SELECT * FROM custom_giveaways WHERE id = ?').get(id);
  let message = null;

  const update = async () => {
    try {
      let giveaway = row();
      if (!giveaway || giveaway.ended || Date.now() >= giveaway.ends_at) return watching.delete(id);

      if (!message) {
        const channel = await client.channels.fetch(giveaway.channel_id);
        message = await channel.messages.fetch(giveaway.message_id);
        giveaway = row(); // it may have ended while we were fetching
        if (giveaway.ended) return watching.delete(id);
      }

      const old = message.embeds[0].description;
      const next = old
        .replace(/^\*\*Entries:\*\*.*$/m, `**Entries:** ${entryCount(id)}`)
        .replace(/^(Ends |\*\*Time left:).*$/m, `**Time left:** ${timeLeft(giveaway.ends_at - Date.now())} (ends <t:${Math.ceil(giveaway.ends_at / 1000)}:T>)`);

      if (next !== old) {
        message = await message.edit({
          embeds: [EmbedBuilder.from(message.embeds[0]).setDescription(next)],
          allowedMentions: { parse: [] }
        });
      }
    } catch (error) {
      if (error.code === 10008) return watching.delete(id); // message was deleted
      console.error('Giveaway countdown failed:', error.message);
    }

    setTimeout(update, UPDATE_EVERY).unref?.();
  };

  await update();
}

function schedule(client, giveaway) {
  watch(client, giveaway.id);
  if (timers.has(giveaway.id)) return;

  const delay = Math.max(0, giveaway.ends_at - Date.now());

  const timer = setTimeout(() => {
    timers.delete(giveaway.id);

    finishGiveaway(client, giveaway.id).catch(error => {
      console.error('Custom giveaway ending failed:', error);
    });
  }, delay);

  timer.unref?.();
  timers.set(giveaway.id, timer);
}

const commands = [
  new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Moderator: create a custom community giveaway')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption(option =>
      option.setName('prize')
        .setDescription('Prize per winner, e.g. 10m')
        .setRequired(true)
        .setMaxLength(24)
    )
    .addIntegerOption(option =>
      option.setName('winners')
        .setDescription('Number of random winners')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(100)
    )
    .addStringOption(option =>
      option.setName('duration')
        .setDescription('Examples: 30s, 10m, 2h, 1d')
        .setRequired(true)
        .setMaxLength(10)
    )
    .setDMPermission(false),

  new SlashCommandBuilder()
    .setName('rewardbalance')
    .setDescription('Check your separate giveaway reward balance')
    .setDMPermission(false)
];

async function handleCommand(interaction, { embed, fmt }) {
  if (interaction.commandName === 'rewardbalance') {
    const row = db.prepare(
      'SELECT balance FROM reward_balances WHERE user_id = ?'
    ).get(interaction.user.id);

    const balance = row?.balance ?? 0;

    return interaction.reply({
      embeds: [
        embed(
          '🎁 Giveaway Reward Balance',
          `You have **${balance.toLocaleString('en-US')}** reward gems.\n\nThese rewards are separate from your regular gem balance.`
        )
      ],
      flags: MessageFlags.Ephemeral
    });
  }

  if (interaction.commandName !== 'giveaway') return false;

  if (!interaction.memberPermissions?.has(
    PermissionFlagsBits.ManageMessages
  )) {
    throw new Error('You need Manage Messages permission to create giveaways.');
  }

  const amount = parseAmount(
    interaction.options.getString('prize')
  );

  const winners = interaction.options.getInteger('winners');
  const duration = parseDuration(
    interaction.options.getString('duration')
  );

  if (!interaction.channel?.isTextBased()) {
    throw new Error('Use this command in a server text channel.');
  }

  const id = interaction.id;
  const endsAt = Date.now() + duration;

  const message = await interaction.reply({
    embeds: [
      embed(
        '🎉 Custom Gem Giveaway',
        `**Prize per winner:** ${fmt(amount)}\n` +
        `**Winners:** ${winners}\n` +
        `**Entries:** 0\n` +
        `**Hosted by:** <@${interaction.user.id}>\n\n` +
        `Press the button below to enter!\n` +
        `Ends <t:${Math.ceil(endsAt / 1000)}:R>.`
      )
    ],
    components: [entryButton(id)],
    allowedMentions: { parse: [] },
    fetchReply: true
  });

  db.prepare(`
    INSERT INTO custom_giveaways
    (id, channel_id, message_id, host_id, amount, winners, ends_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    interaction.channelId,
    message.id,
    interaction.user.id,
    amount,
    winners,
    endsAt
  );

  schedule(interaction.client, {
    id,
    ends_at: endsAt
  });

  return true;
}

async function handleButton(interaction) {
  if (!interaction.customId.startsWith(PREFIX)) return false;

  const id = interaction.customId.slice(PREFIX.length);

  if (interaction.user.bot) {
    throw new Error('Bots cannot enter giveaways.');
  }

  const giveaway = db.prepare(
    'SELECT * FROM custom_giveaways WHERE id = ?'
  ).get(id);

  if (!giveaway || giveaway.ended || Date.now() >= giveaway.ends_at) {
    throw new Error('This giveaway has ended.');
  }

  const result = db.prepare(`
    INSERT OR IGNORE INTO custom_giveaway_entries
    (giveaway_id, user_id)
    VALUES (?, ?)
  `).run(id, interaction.user.id);

  if (!result.changes) {
    throw new Error('You have already entered this giveaway.');
  }

  const count = entryCount(id);

  await interaction.reply({
    content: `🎉 You're entered! There are now ${count} entries.`,
    flags: MessageFlags.Ephemeral
  });

  return true;
}

function start(client) {
  const active = db.prepare(
    'SELECT * FROM custom_giveaways WHERE ended = 0'
  ).all();

  for (const giveaway of active) {
    schedule(client, giveaway);
  }

  console.log(`Loaded ${active.length} active custom giveaway(s).`);
}

module.exports = {
  commands,
  handleCommand,
  handleButton,
  start
};
