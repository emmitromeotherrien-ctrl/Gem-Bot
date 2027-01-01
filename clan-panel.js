// The clans channel: a panel with buttons, and the private menus they open.
const {
  MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, UserSelectMenuBuilder,
} = require('discord.js');

const { panelCard } = require('./banner');
const PAGE = 10;
const INVITE_LASTS = 24 * 60 * 60_000;
const MODES = { open: 'Anyone can join', apply: 'Apply to join', invite: 'Invite only' };

module.exports = (clans) => {
  const {
    card, fmt, parseAmount, textChannel, clanChannel, MAX_SLOTS, PLACES,
    db, store, GemError, together, clanById, clanOf, membersOf, slots, slotPrice, ranking, join, remove, disband, buySlot,
  } = clans;

  const button = (id, label, style = ButtonStyle.Secondary, disabled = false) =>
    new ButtonBuilder().setCustomId(`clan:${id}`).setLabel(label).setStyle(style).setDisabled(disabled);
  const row = (...items) => new ActionRowBuilder().addComponents(...items);
  const menu = (id, hint, options) => row(new StringSelectMenuBuilder().setCustomId(`clan:${id}`).setPlaceholder(hint).addOptions(options));
  const emojiOf = (icon) => {
    const custom = /^<a?:\w+:(\d+)>$/.exec(icon);
    return custom ? { id: custom[1] } : { name: icon };
  };
  const tag = (clan) => `${clan.icon} **${clan.name}**`;
  const rules = (clan) => `${MODES[clan.mode]}${clan.mingems ? ` • needs ${fmt(clan.mingems)}` : ''}`;
  // A button on the public panel opens a private message; buttons inside that message replace it.
  const show = (i, title, text, components = []) => (i.message?.flags?.has(MessageFlags.Ephemeral)
    ? i.update({ ...card(title, text, components), content: '' })
    : i.reply({ ...card(title, text, components), flags: MessageFlags.Ephemeral }));
  const modal = (i, id, title, label, hint, min, max) => i.showModal(new ModalBuilder().setCustomId(`clan:${id}`).setTitle(title).addComponents(
    row(new TextInputBuilder().setCustomId('value').setLabel(label).setPlaceholder(hint).setStyle(TextInputStyle.Short).setRequired(true).setMinLength(min).setMaxLength(max))));

  // ---------- the panel ----------
  let client = null;
  let queue = Promise.resolve();

  function panel() {
    const top = ranking().slice(0, 10).map((c, n) => `${PLACES[n] ?? `**${n + 1}.**`} ${tag(c)} (${c.members}/${slots(c)}): ${fmt(c.gems)}`);
    return panelCard('clans', 'CLANS', 'TEAM UP AND CLIMB THE BOARD', [
      `### 🏆 Top Clans\n${top.join('\n') || 'No clans yet. Be the first!'}`, null,
      row(button('create', '✨ Create', ButtonStyle.Success), button('find', '🔎 Find', ButtonStyle.Primary), button('mine', '🛡️ My Clan', ButtonStyle.Primary)),
      row(button('upgrade', '➕ Upgrade'), button('settings', '⚙️ Settings'), button('leave', '🚪 Leave', ButtonStyle.Danger)),
      '-# Win clan wars to split prizes with your team',
    ]);
  }

  // Updates the panel. bottom = send it again so it sits under newer messages.
  function refresh(bottom = false) {
    queue = queue.then(async () => {
      const channel = await textChannel(client, await clanChannel(client));
      const saved = store.getMeta('clan_panel');
      const old = saved && !bottom ? await channel.messages.fetch(saved).catch(() => null) : null;
      if (old?.flags?.has(MessageFlags.IsComponentsV2)) return old.edit({ ...panel(), attachments: [] });
      const message = await channel.send(panel());
      store.setMeta('clan_panel', message.id);
      if (saved) await channel.messages.delete(saved).catch(() => null);
    }).catch((error) => console.error('Clan panel error:', error.message));
    return queue;
  }

  async function start(discord) {
    client = discord;
    const id = await clanChannel(client);
    let waiting = false;
    client.on('messageCreate', (message) => { // keep the panel under the chat
      if (message.channelId !== id || message.author.id === client.user.id || waiting) return;
      waiting = true;
      setTimeout(() => { waiting = false; refresh(true); }, 4_000);
    });
    await refresh(true);
    const tick = () => setTimeout(() => refresh().then(tick), 60_000);
    tick();
  }

  // ---------- creating a clan and picking icons ----------
  function checkName(name) {
    if (!/^[A-Za-z]{4,5}$/.test(name)) throw new GemError('Clan names must be 4 or 5 letters, with no numbers or spaces. Press Create to try again.');
    if (db.prepare('SELECT 1 FROM clans WHERE name = ?').get(name)) throw new GemError(`**${name}** is taken. Press Create and pick a different name.`);
  }

  async function emojiList(i) {
    const emojis = [...(await i.guild.emojis.fetch()).values()].filter((e) => e.available !== false);
    return emojis.map((e) => ({ id: e.id, name: e.name, text: `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` }));
  }

  // name is the new clan's name, or "-" when an owner is changing their icon
  async function icons(i, name, page) {
    const all = await emojiList(i);
    const list = all.length ? all.map((e) => ({ label: e.name, value: e.id, emoji: { id: e.id } })) : [{ label: 'Shield', value: 'shield', emoji: { name: '🛡️' } }];
    const pages = Math.ceil(list.length / 25);
    const parts = [menu(`pick:${name}`, 'Choose a clan icon', list.slice(page * 25, page * 25 + 25))];
    if (pages > 1) parts.push(row(button(`icons:${name}:${page - 1}`, '◀', ButtonStyle.Secondary, page <= 0), button(`icons:${name}:${page + 1}`, '▶', ButtonStyle.Secondary, page >= pages - 1)));
    return show(i, '🎨 Pick an Icon', name === '-' ? 'Choose your new clan icon.' : `**${name}** is free! Choose an icon to finish.`, parts);
  }

  // ---------- finding and joining ----------
  function find(i, page = 0, search = '') {
    const list = ranking().filter((c) => c.name.toLowerCase().includes(search.toLowerCase()));
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    const at = Math.min(Math.max(page, 0), pages - 1);
    const shown = list.slice(at * PAGE, at * PAGE + PAGE);
    const lines = shown.map((c) => `${tag(c)} • ${c.members}/${slots(c)} • ${rules(c)}`);
    const parts = [];
    if (shown.length) parts.push(menu('view', 'Open a clan', shown.map((c) => ({ label: c.name, value: String(c.id), emoji: emojiOf(c.icon), description: `${c.members}/${slots(c)} members • ${MODES[c.mode]}` }))));
    parts.push(row(button(`page:${at - 1}:${search}`, '◀', ButtonStyle.Secondary, at <= 0), button(`page:${at + 1}:${search}`, '▶', ButtonStyle.Secondary, at >= pages - 1), button('search', '🔍 Search', ButtonStyle.Primary)));
    return show(i, '🔎 Find a Clan', `${search ? `Results for **${search}**\n` : ''}${lines.join('\n') || 'No clans found.'}\n\nPage ${at + 1} of ${pages}`, parts);
  }

  function details(clan) {
    const list = membersOf(clan.id).map((user) => `${user === clan.owner ? '👑' : '•'} <@${user}>: ${fmt(store.user(user).balance)}`);
    const all = ranking();
    const place = all.findIndex((c) => c.id === clan.id);
    return `${tag(clan)}\nRank **#${place + 1}** • Total ${fmt(all[place]?.gems ?? 0)}\n${rules(clan)}\nMembers **${list.length}/${slots(clan)}**\n\n${list.join('\n')}`;
  }

  function view(i, clan) {
    const mine = clanOf(i.user.id);
    const full = membersOf(clan.id).length >= slots(clan);
    const label = full ? 'Clan full' : { open: 'Join', apply: 'Apply', invite: 'Invite only' }[clan.mode];
    const parts = [row(button(`join:${clan.id}`, label, ButtonStyle.Success, Boolean(mine) || full || clan.mode === 'invite'), button('page:0:', 'Back'))];
    return show(i, '🛡️ Clan', details(clan), parts);
  }

  // Checks everything that can stop someone getting into a clan
  function mayJoin(user, clan) {
    if (clanOf(user)) throw new GemError('Already in a clan. Leave it first.');
    if (membersOf(clan.id).length >= slots(clan)) throw new GemError('That clan is full.');
  }
  const meets = (user, clan) => {
    if (store.user(user).balance < clan.mingems) throw new GemError(`This clan needs ${fmt(clan.mingems)} to join.`);
  };

  const announce = async (content, title, text, components) => {
    const channel = await textChannel(client, await clanChannel(client));
    await channel.send({ content, ...card(title, text, components), allowedMentions: { users: [content.replace(/\D/g, '')] } });
  };

  function owned(user) {
    const clan = clanOf(user);
    if (!clan) throw new GemError('You are not in a clan.');
    if (clan.owner !== user) throw new GemError('Only the clan owner can do that.');
    return clan;
  }

  // ---------- owner settings ----------
  function settings(i, clan, note = '') {
    const waiting = db.prepare('SELECT COUNT(*) AS n FROM clan_applications WHERE clan = ?').get(clan.id).n;
    return show(i, '⚙️ Clan Settings', `${note}${tag(clan)}\nJoining: **${MODES[clan.mode]}**\nGems needed: ${fmt(clan.mingems)}`, [
      menu('mode', 'Who can join?', Object.entries(MODES).map(([value, label]) => ({ value, label, default: value === clan.mode }))),
      row(button('min', 'Gems needed'), button('icons:-:0', 'Change icon')),
      row(button('invite', 'Invite', ButtonStyle.Success), button('kicklist', 'Remove member', ButtonStyle.Danger), button('apps', `Applications (${waiting})`, ButtonStyle.Primary)),
    ]);
  }

  const names = async (i, users) => {
    const found = await i.guild.members.fetch({ user: users }).catch(() => new Map());
    return users.map((user) => ({ value: user, label: (found.get(user)?.displayName ?? user).slice(0, 100) }));
  };

  // ---------- every clan button, menu and pop-up ----------
  async function handle(i) {
    const [, action, a, b] = i.customId.split(':');
    const me = i.user.id;
    const value = i.values?.[0];
    const typed = () => i.fields.getTextInputValue('value').trim();

    if (action === 'create') {
      if (clanOf(me)) throw new GemError('Leave your clan before starting another.');
      return modal(i, 'named', 'Create a Clan', 'Clan name (4 or 5 letters)', 'GEMS', 4, 5);
    }
    if (action === 'named') { const name = typed(); checkName(name); return icons(i, name, 0); }
    if (action === 'icons') { if (a === '-') owned(me); return icons(i, a, Number(b)); }
    if (action === 'pick') {
      const icon = (await emojiList(i)).find((e) => e.id === value)?.text ?? '🛡️';
      if (a === '-') {
        const clan = owned(me);
        db.prepare('UPDATE clans SET icon = ? WHERE id = ?').run(icon, clan.id);
        refresh();
        return settings(i, clanById(clan.id), 'Icon changed.\n\n');
      }
      together(() => { // the name is checked again, in case someone took it while you were choosing
        if (clanOf(me)) throw new GemError('Leave your clan before starting another.');
        checkName(a);
        join(me, Number(db.prepare('INSERT INTO clans (name, owner, icon) VALUES (?, ?, ?)').run(a, me, icon).lastInsertRowid));
      });
      refresh();
      return show(i, '🎉 Clan Created', `${icon} **${a}** is yours.\nPeople can apply to join. Change that in ⚙️ Settings.`);
    }

    if (action === 'find') return find(i);
    if (action === 'page') return find(i, Number(a), b);
    if (action === 'search') return modal(i, 'searched', 'Find a Clan', 'Clan name', 'Type part of the name', 1, 5);
    if (action === 'searched') return find(i, 0, typed().replace(/[^A-Za-z]/g, ''));
    if (action === 'mine') {
      const clan = clanOf(me);
      if (!clan) throw new GemError('You are not in a clan. Press Create or Find.');
      return show(i, '🛡️ My Clan', details(clan));
    }

    if (action === 'upgrade') {
      const clan = owned(me);
      if (slots(clan) >= MAX_SLOTS) throw new GemError(`Clans can have ${MAX_SLOTS} members at most.`);
      return show(i, '➕ Buy a Member Slot', `${tag(clan)} goes from ${slots(clan)} to ${slots(clan) + 1} slots.\nYou pay ${fmt(slotPrice(clan))}.`,
        [row(button(`slot:${clan.id}:${clan.extra}`, 'Buy slot', ButtonStyle.Success), button('cancel', 'Cancel'))]);
    }
    if (action === 'slot') {
      const clan = owned(me);
      if (clan.id !== Number(a) || clan.extra !== Number(b) || slots(clan) >= MAX_SLOTS) throw new GemError('That offer is old. Press Upgrade again.');
      const price = slotPrice(clan);
      buySlot(`clan-slot:${i.id}`, me, clan.id, price);
      refresh();
      return show(i, '➕ Slot Bought', `${tag(clan)} now has **${slots(clan) + 1}** slots.\nYou paid ${fmt(price)}.`);
    }

    if (action === 'leave') {
      const clan = clanOf(me);
      if (!clan) throw new GemError('You are not in a clan.');
      const owner = clan.owner === me;
      return show(i, owner ? '⚠️ Warning: This Deletes Your Clan' : 'Leave Clan?',
        owner ? `You own ${tag(clan)}. If you leave, **the clan is deleted** for all members, along with any slots it bought. This cannot be undone.` : `Leave ${tag(clan)}?`,
        [row(button(`leaveyes:${clan.id}:${owner ? 'delete' : 'leave'}`, owner ? 'Continue and delete' : 'Leave', ButtonStyle.Danger), button('cancel', 'Cancel'))]);
    }
    if (action === 'leaveyes') {
      const clan = clanOf(me);
      if (clan?.id !== Number(a) || (clan.owner === me) !== (b === 'delete')) throw new GemError('That is out of date. Press Leave again.');
      if (b === 'delete') disband(clan.id); else remove(me, clan.id);
      refresh();
      return show(i, b === 'delete' ? '🗑️ Clan Deleted' : '👋 You Left', `${tag(clan)}`);
    }
    if (action === 'cancel') return show(i, 'Cancelled', 'Nothing changed.');

    if (action === 'view') {
      const clan = clanById(value);
      if (!clan) throw new GemError('That clan no longer exists.');
      return view(i, clan);
    }
    if (action === 'join') {
      const clan = clanById(a);
      if (!clan) throw new GemError('That clan no longer exists.');
      mayJoin(me, clan);
      meets(me, clan);
      if (clan.mode === 'invite') throw new GemError('That clan is invite only.');
      if (clan.mode === 'open') {
        together(() => join(me, clan.id));
        refresh();
        return show(i, '🎉 Joined', `You are now in ${tag(clan)}.`);
      }
      if (!db.prepare('INSERT OR IGNORE INTO clan_applications VALUES (?, ?)').run(clan.id, me).changes) throw new GemError('You already applied to this clan.');
      await show(i, '📨 Application Sent', `The owner of ${tag(clan)} can now accept you.`);
      return announce(`<@${clan.owner}>`, '📨 Clan Application', `<@${me}> wants to join ${tag(clan)}.`,
        [row(button(`appyes:${clan.id}:${me}`, 'Accept', ButtonStyle.Success), button(`appno:${clan.id}:${me}`, 'Decline'))]);
    }

    if (action === 'appyes' || action === 'appno') {
      const clan = owned(me);
      if (clan.id !== Number(a) || !db.prepare('SELECT 1 FROM clan_applications WHERE clan = ? AND user = ?').get(clan.id, b)) throw new GemError('That application is gone.');
      if (action === 'appyes') together(() => { mayJoin(b, clan); join(b, clan.id); });
      else db.prepare('DELETE FROM clan_applications WHERE clan = ? AND user = ?').run(clan.id, b);
      refresh();
      return i.update(card('📨 Application', action === 'appyes' ? `<@${b}> joined ${tag(clan)}!` : `<@${b}> was not accepted into ${tag(clan)}.`));
    }

    if (action === 'accept' || action === 'decline') {
      const clan = clanById(a);
      const invite = clan && db.prepare('SELECT * FROM clan_invites WHERE clan = ? AND user = ?').get(clan.id, me);
      if (!invite || invite.expires < Date.now()) throw new GemError('This invite is not for you, or it has expired.');
      if (action === 'accept') together(() => { mayJoin(me, clan); join(me, clan.id); });
      else db.prepare('DELETE FROM clan_invites WHERE clan = ? AND user = ?').run(clan.id, me);
      refresh();
      return i.update({ ...card('📨 Clan Invite', `<@${me}> ${action === 'accept' ? 'joined' : 'declined'} ${tag(clan)}.`), content: '' });
    }

    // everything below is for owners
    const clan = owned(me);
    if (action === 'settings') return settings(i, clan);
    if (action === 'mode') {
      if (!MODES[value]) throw new GemError('Pick a join setting.');
      db.prepare('UPDATE clans SET mode = ? WHERE id = ?').run(value, clan.id);
      return settings(i, clanById(clan.id), 'Saved.\n\n');
    }
    if (action === 'min') return modal(i, 'minset', 'Gems Needed to Join', 'Gems (0 for no requirement)', '0, 500m, 1b', 1, 24);
    if (action === 'minset') {
      const amount = typed() === '0' ? 0 : parseAmount(typed());
      db.prepare('UPDATE clans SET mingems = ? WHERE id = ?').run(amount, clan.id);
      return settings(i, clanById(clan.id), 'Saved.\n\n');
    }
    if (action === 'invite') {
      return show(i, '📨 Invite', 'Choose who to invite.', [row(new UserSelectMenuBuilder().setCustomId('clan:invited').setPlaceholder('Pick a member'))]);
    }
    if (action === 'invited') {
      const target = i.users.get(value);
      if (!target || target.bot || !i.members.get(value)) throw new GemError('Pick a person in this server.');
      mayJoin(value, clan);
      db.prepare('INSERT OR REPLACE INTO clan_invites VALUES (?, ?, ?)').run(clan.id, value, Date.now() + INVITE_LASTS);
      await show(i, '📨 Invite Sent', `<@${value}> was invited.`);
      return announce(`<@${value}>`, '📨 Clan Invite', `<@${me}> invited you to join ${tag(clan)}. This invite lasts 24 hours.`,
        [row(button(`accept:${clan.id}`, 'Accept', ButtonStyle.Success), button(`decline:${clan.id}`, 'Decline'))]);
    }
    if (action === 'kicklist') {
      const others = membersOf(clan.id).filter((user) => user !== me);
      if (!others.length) throw new GemError('There is nobody to remove.');
      return show(i, '🚪 Remove a Member', 'Choose who to remove.', [menu('kick', 'Pick a member', await names(i, others))]);
    }
    if (action === 'kick') {
      if (value === me || clanOf(value)?.id !== clan.id) throw new GemError('That person is not in your clan.');
      remove(value, clan.id);
      refresh();
      return settings(i, clan, `<@${value}> was removed.\n\n`);
    }
    if (action === 'apps') {
      const waiting = db.prepare('SELECT user FROM clan_applications WHERE clan = ? LIMIT 25').all(clan.id).map((r) => r.user);
      if (!waiting.length) throw new GemError('No applications right now.');
      return show(i, '📨 Applications', 'Choose an applicant.', [menu('app', 'Pick an applicant', await names(i, waiting))]);
    }
    if (action === 'app') {
      return show(i, '📨 Application', `<@${value}> has ${fmt(store.user(value).balance)}.`,
        [row(button(`appyes:${clan.id}:${value}`, 'Accept', ButtonStyle.Success), button(`appno:${clan.id}:${value}`, 'Decline', ButtonStyle.Danger))]);
    }
  }

  return { start, handle, panel };
};
