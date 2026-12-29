const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder
} = require('discord.js');

const fs = require('fs');

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;
const MEMBER_ROLE_ID = process.env.MEMBER_ROLE_ID;

if (!TOKEN || !CLIENT_ID || !GUILD_ID) {
  throw new Error('Missing bot environment variables.');
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

let database = { users: {} };

if (fs.existsSync('economy.json')) {
  database = JSON.parse(fs.readFileSync('economy.json'));
}

function save() {
  fs.writeFileSync('economy.json', JSON.stringify(database, null, 2));
}

function account(id) {
  if (!database.users[id]) {
    database.users[id] = {
      gems: 0,
      daily: 0,
      lastChat: 0
    };
  }
  return database.users[id];
}

const commands = [
  new SlashCommandBuilder()
    .setName('balance')
    .setDescription('Check your gems'),

  new SlashCommandBuilder()
    .setName('daily')
    .setDescription('Claim your daily gems'),

  new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('View the gem leaderboard'),

  new SlashCommandBuilder()
    .setName('tip')
    .setDescription('Tip another member')
    .addUserOption(option =>
      option.setName('member')
        .setDescription('Member')
        .setRequired(true))
    .addIntegerOption(option =>
      option.setName('amount')
        .setDescription('Amount')
        .setMinValue(1)
        .setRequired(true)),

  new SlashCommandBuilder()
    .setName('coinflip')
    .setDescription('Play a free coin flip'),

  new SlashCommandBuilder()
    .setName('dice')
    .setDescription('Roll a free dice'),

  new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Create a free gem giveaway')
    .addIntegerOption(option =>
      option.setName('amount')
        .setDescription('Gem prize')
        .setMinValue(1)
        .setRequired(true))
];

client.once('ready', async () => {
  console.log(`Gem Bot online as ${client.user.tag}`);

  const rest = new REST({ version: '10' }).setToken(TOKEN);

  await rest.put(
    Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID),
    { body: commands.map(command => command.toJSON()) }
  );

  console.log('Commands registered!');
});

client.on('guildMemberAdd', async member => {
  if (!MEMBER_ROLE_ID) return;

  try {
    await member.roles.add(MEMBER_ROLE_ID);
  } catch (error) {
    console.error('Role assignment failed:', error);
  }
});

client.on('messageCreate', message => {
  if (!message.guild || message.author.bot) return;

  const user = account(message.author.id);
  const now = Date.now();

  if (now - user.lastChat < 60000) return;

  user.gems += 2;
  user.lastChat = now;

  save();
});

client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand()) return;

  const user = account(interaction.user.id);

  if (interaction.commandName === 'balance') {
    return interaction.reply(
      `💎 You have **${user.gems.toLocaleString()} gems**!`
    );
  }

  if (interaction.commandName === 'daily') {
    const now = Date.now();

    if (now - user.daily < 86400000) {
      return interaction.reply({
        content: '⏳ Your daily reward is not ready yet!',
        ephemeral: true
      });
    }

    user.gems += 100;
    user.daily = now;
    save();

    return interaction.reply(
      '💎 You claimed **100 gems**!'
    );
  }

  if (interaction.commandName === 'leaderboard') {
    const top = Object.entries(database.users)
      .sort((a, b) => b[1].gems - a[1].gems)
      .slice(0, 10);

    const lines = await Promise.all(
      top.map(async ([id, data], index) => {
        let name = `User ${id}`;

        try {
          name = (await client.users.fetch(id)).username;
        } catch {}

        return `**${index + 1}.** ${name} — 💎 ${data.gems}`;
      })
    );

    const embed = new EmbedBuilder()
      .setTitle('💎 Gem Hub Leaderboard')
      .setDescription(lines.join('\n') || 'No players yet!')
      .setColor(0x28B8E8);

    return interaction.reply({ embeds: [embed] });
  }

  if (interaction.commandName === 'tip') {
    const target = interaction.options.getUser('member');
    const amount = interaction.options.getInteger('amount');

    if (target.bot || target.id === interaction.user.id) {
      return interaction.reply({
        content: 'You cannot tip yourself or a bot.',
        ephemeral: true
      });
    }

    if (user.gems < amount) {
      return interaction.reply({
        content: 'You do not have enough gems!',
        ephemeral: true
      });
    }

    user.gems -= amount;
    account(target.id).gems += amount;

    save();

    return interaction.reply(
      `💎 ${interaction.user} tipped **${amount} gems** to ${target}!`
    );
  }

  if (interaction.commandName === 'coinflip') {
    const result = Math.random() < 0.5 ? 'Heads' : 'Tails';

    return interaction.reply(
      `🪙 The coin landed on **${result}**!`
    );
  }

  if (interaction.commandName === 'dice') {
    const result = Math.floor(Math.random() * 6) + 1;

    return interaction.reply(
      `🎲 You rolled a **${result}**!`
    );
  }

  if (interaction.commandName === 'giveaway') {
    const amount = interaction.options.getInteger('amount');

    const embed = new EmbedBuilder()
      .setTitle('🎉 GEM HUB GIVEAWAY')
      .setDescription(
        `Prize: **${amount} gems**\nReact with 🎉 to enter!`
      )
      .setColor(0x28B8E8);

    const message = await interaction.channel.send({
      embeds: [embed]
    });

    await message.react('🎉');

    return interaction.reply({
      content: 'Giveaway created!',
      ephemeral: true
    });
  }
});

client.login(TOKEN);
