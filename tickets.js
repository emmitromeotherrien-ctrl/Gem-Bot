// Private tickets opened from the buy server gems channel.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const store = require('./database');
const { panelCard } = require('./banner');
const { db, GemError } = store;

db.exec('CREATE TABLE IF NOT EXISTS tickets (channel TEXT PRIMARY KEY, user TEXT NOT NULL UNIQUE)');

module.exports = ({ embed }) => {
  const opening = new Set();
  const button = (id, label, style) => new ButtonBuilder().setCustomId(`ticket:${id}`).setLabel(label).setStyle(style);
  const card = (title, text, ...buttons) => ({ embeds: [embed(title, text)], components: buttons.length ? [new ActionRowBuilder().addComponents(...buttons)] : [], allowedMentions: { parse: [] } });
  const staffRole = () => process.env.TICKET_STAFF_ROLE_ID?.trim();

  async function open(i) {
    const me = i.user.id;
    if (opening.has(me)) throw new GemError('Your ticket is being made.');
    opening.add(me);
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const guild = i.guild;
      const saved = db.prepare('SELECT channel FROM tickets WHERE user = ?').get(me);
      if (saved && await guild.channels.fetch(saved.channel).catch(() => null)) {
        return await i.editReply(card('🎫 Ticket', `You already have a ticket: <#${saved.channel}>`));
      }
      const talk = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles];
      const allow = [{ id: me, type: 1, allow: talk }, { id: guild.ownerId, type: 1, allow: talk }, { id: i.client.user.id, type: 1, allow: talk }];
      if (staffRole()) allow.push({ id: staffRole(), type: 0, allow: talk });
      const unique = [...new Map(allow.map((entry) => [entry.id, entry])).values()]; // the owner may be the buyer
      let channel;
      try {
        channel = await guild.channels.create({
          name: `ticket-${i.user.username}`.slice(0, 90),
          type: 0,
          parent: i.channel?.parentId ?? null,
          permissionOverwrites: [{ id: guild.id, type: 0, deny: [PermissionFlagsBits.ViewChannel] }, ...unique],
        });
      } catch (error) {
        console.error('Ticket error:', error.message);
        return await i.editReply(card('⚠️ Oops', 'I could not make the ticket. The bot needs the Manage Channels permission.'));
      }
      db.prepare('INSERT OR REPLACE INTO tickets VALUES (?, ?)').run(channel.id, me);
      await channel.send({
        content: `<@${me}> <@${guild.ownerId}>${staffRole() ? ` <@&${staffRole()}>` : ''}`,
        ...card('🎫 Your Ticket', `Thanks <@${me}>! Tell us what you want to buy and wait for staff.`, button('close', '🔒 Close ticket', ButtonStyle.Danger)),
        allowedMentions: { users: [...new Set([me, guild.ownerId])], roles: staffRole() ? [staffRole()] : [] },
      });
      return await i.editReply(card('🎫 Ticket Created', `Head to <#${channel.id}>.`));
    } finally { opening.delete(me); }
  }

  function mayClose(i) {
    const ticket = db.prepare('SELECT * FROM tickets WHERE channel = ?').get(i.channelId);
    const staff = staffRole() && i.member?.roles?.cache?.has(staffRole());
    if (!ticket) throw new GemError('This is not an open ticket.');
    if (ticket.user !== i.user.id && i.user.id !== i.guild.ownerId && !staff && !i.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      throw new GemError('Only the buyer or staff can close this ticket.');
    }
  }

  async function handle(i) {
    const action = i.customId.split(':')[1];
    if (action === 'open') return open(i);
    mayClose(i);
    if (action === 'close') {
      return i.reply({ ...card('🔒 Close Ticket?', 'This deletes the channel and its messages.', button('confirm', 'Delete ticket', ButtonStyle.Danger)), flags: MessageFlags.Ephemeral });
    }
    await i.deferUpdate();
    db.prepare('DELETE FROM tickets WHERE channel = ?').run(i.channelId);
    await i.channel.delete();
  }

  // Posts the "open a ticket" message once in the buy server gems channel.
  async function start(client) {
    let id = process.env.TICKET_CHANNEL_ID?.trim();
    if (!id) {
      const guild = await client.guilds.fetch(process.env.GUILD_ID);
      id = [...(await guild.channels.fetch()).values()].find((c) => c?.type === 0 && /buy.*gem/.test(c.name.toLowerCase().replace(/[^a-z]/g, '')))?.id;
    }
    if (!id) return console.log('Tickets off: no buy server gems channel found. Set TICKET_CHANNEL_ID.');
    const channel = await client.channels.fetch(id);
    const payload = panelCard('tickets', 'BUY SERVER GEMS', 'PRIVATE TICKET WITH STAFF', [
      '### 🎫 Need help buying?\nPress the button. A private channel opens that only you and staff can see.',
      new ActionRowBuilder().addComponents(button('open', '🎫 Open ticket', ButtonStyle.Success)),
    ]);
    const saved = store.getMeta('ticket_panel');
    const old = saved ? await channel.messages.fetch(saved).catch(() => null) : null;
    if (old?.flags?.has(MessageFlags.IsComponentsV2)) await old.edit({ ...payload, attachments: [] });
    else {
      store.setMeta('ticket_panel', (await channel.send(payload)).id);
      await old?.delete().catch(() => null);
    }
    console.log('Tickets ready.');
  }

  return { handle, start: (client) => start(client).catch((error) => console.error('Tickets failed:', error.message)) };
};
