// Posts an update in the announcements channel after new GitHub changes are deployed.
const store = require('./database');

const REPO = 'emmitromeotherrien-ctrl/Gem-Bot';
const AREAS = {
  'games.js': '🎮 Games have been updated.',
  'art.js': '🎲 Dice and coin visuals have changed.',
  'sprites.bin': '🎲 Dice and coin visuals have changed.',
  'giveaway.js': '🎁 Giveaways have been updated.',
  'index.js': '💬 Commands, rewards or the leaderboard have been updated.',
  'database.js': '🗄️ Balance storage has been updated.',
  'gem.png': '✨ The gem icon has changed.',
};

async function github(url) {
  const response = await fetch(`https://api.github.com/repos/${REPO}/${url}`, { headers: { 'User-Agent': 'GemBot' } });
  if (!response.ok) throw Object.assign(new Error(`GitHub answered ${response.status}`), { status: response.status });
  return response.json();
}

// Notes typed into GitHub's commit box. GitHub's automatic messages are skipped.
const notes = (commits) => commits.flatMap((c) => c.commit.message.split('\n'))
  .map((line) => line.replace(/^[-*•]\s*/, '').trim())
  .filter((line) => line && !/^((add files via upload)$|(update|create|delete|rename) \S+$|merge )/i.test(line));

module.exports = async function announce(client, gemText) {
  const channelId = process.env.ANNOUNCEMENTS_CHANNEL_ID?.trim();
  if (!channelId) return console.log('Announcements off: ANNOUNCEMENTS_CHANNEL_ID is not set.');
  const { sha } = await github('commits/main');
  const last = store.getMeta('commit');
  if (last && last !== sha) {
    const change = await github(`compare/${last}...${sha}`).catch((error) => {
      if (error.status === 404) return null;
      throw error;
    });
    if (change?.files?.length) {
      const written = notes(change.commits).map((line) => `✅ ${line}`);
      const lines = written.length ? written : [...new Set(change.files.map((f) => AREAS[f.filename] ?? '🔧 Behind-the-scenes improvements.'))];
      const channel = await client.channels.fetch(channelId);
      if (channel.guildId !== process.env.GUILD_ID) throw new Error('Channel is not in your server.');
      await channel.send({
        content: `${gemText} **GEM HUB UPDATE!**\n\nHere's what's new:\n\n${lines.join('\n').slice(0, 1700)}\n\n${gemText} **Have fun in Gem Hub!**\n\n@everyone`,
        allowedMentions: { parse: ['everyone'] },
      });
    }
  }
  store.setMeta('commit', sha);
  console.log('Announcements ready.');
};
