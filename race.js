// A 3 day invite race with a live leaderboard. The top 3 inviters win gems.
const store = require('./database');

const RACE = 'invite-race-1'; // change this name to start a new race
const LENGTH = 3 * 24 * 60 * 60_000;
const PRIZES = [3e9, 1.75e9, 1e9]; // 1st, 2nd, 3rd
const PLACES = ['🥇', '🥈', '🥉'];

// Joins tracked during the race. A tie goes to whoever reached the number first.
const standings = (race) => store.db.prepare(`
  SELECT inviter, COUNT(*) AS joins FROM invite_rewards
  WHERE created_at >= ? AND created_at < ?
  GROUP BY inviter ORDER BY joins DESC, MAX(created_at) ASC LIMIT 10
`).all(race.start, race.ends);

module.exports = ({ embed, fmt }) => async function start(client) {
  const channelId = ['INVITE_RACE_CHANNEL_ID', 'INVITE_REWARDS_CHANNEL_ID', 'LEADERBOARD_CHANNEL_ID']
    .map((name) => process.env[name]?.trim()).find(Boolean);
  if (!channelId) return console.log('Invite race off: no channel ID is set.');

  const load = () => JSON.parse(store.getMeta(RACE) ?? 'null');
  const save = (race) => store.setMeta(RACE, JSON.stringify(race));
  if (!load()) save({ start: Date.now(), ends: Date.now() + LENGTH }); // the clock starts once, restarts do not reset it

  const rows = (race) => standings(race).map((row, n) => {
    const prize = PRIZES[n] ? ` • ${fmt(PRIZES[n])}` : '';
    return `${PLACES[n] ?? `**${n + 1}.**`} <@${row.inviter}>: **${row.joins}** ${Number(row.joins) === 1 ? 'join' : 'joins'}${prize}`;
  }).join('\n');

  function board(race, over) {
    const when = Math.ceil(race.ends / 1000);
    const intro = over ? 'The race is over!' : `Invite the most people to win. Only joins count.\nEnds <t:${when}:F> (<t:${when}:R>).`;
    const prizes = PRIZES.map((prize, n) => `${PLACES[n]} ${fmt(prize)}`).join('\n');
    return embed(over ? '🏁 Invite Race Results' : '🏁 Invite Race', `${intro}\n\n**Prizes**\n${prizes}\n\n**Leaderboard**\n${rows(race) || 'No joins yet.'}`);
  }

  async function tick() {
    const race = load();
    if (race.done) return;
    try {
      const over = Date.now() >= race.ends;
      if (over) { // pay first; each key can only ever pay once
        standings(race).slice(0, PRIZES.length).forEach((row, n) => {
          try { store.adjust(`${RACE}:${row.inviter}`, row.inviter, PRIZES[n]); }
          catch (error) { if (!(error instanceof store.GemError)) throw error; }
        });
      }
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isTextBased() || channel.guildId !== process.env.GUILD_ID) throw new Error('Race channel is invalid.');
      const payload = { embeds: [board(race, over)], allowedMentions: { parse: [] } };
      const old = race.message ? await channel.messages.fetch(race.message).catch(() => null) : null;
      if (old) await old.edit(payload);
      else { race.message = (await channel.send(payload)).id; save(race); }
      if (over) {
        const winners = standings(race).slice(0, PRIZES.length);
        const lines = winners.map((row, n) => `${PLACES[n]} <@${row.inviter}> won ${fmt(PRIZES[n])}`);
        await channel.send({
          content: winners.map((row) => `<@${row.inviter}>`).join(' ') || undefined,
          embeds: [embed('🎊 Invite Race Winners', lines.join('\n') || 'Nobody invited anyone this time.')],
          allowedMentions: { users: winners.map((row) => row.inviter) },
        });
        race.done = true;
        save(race);
        return;
      }
    } catch (error) {
      console.error('Invite race error:', error.message);
    }
    setTimeout(tick, 30_000);
  }

  await tick();
  console.log('Invite race running.');
};
