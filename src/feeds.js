// Social notifications: posts new YouTube uploads, subreddit posts, Bluesky posts, blogs, anything with an RSS/Atom feed.
import { SlashCommandBuilder, PermissionFlagsBits as P, ChannelType, MessageFlags } from 'discord.js';
import { db, fill, hidden } from './core.js';

const POLL_MS = 10 * 60_000;
const DEFAULT_MSG = 'New post: **{title}**\n{link}';

const decode = s => s.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'').replace(/&amp;/g, '&').trim();

// Newest item of an RSS or Atom feed. shortcut: regex, not a real XML parser; fine for well-formed feeds.
export function latest(xml) {
  const item = xml.match(/<(entry|item)[\s>][\s\S]*?<\/\1>/)?.[0];
  if (!item) return null;
  const title = decode(item.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? '(untitled)');
  const link = decode(item.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? item.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '');
  const id = decode(item.match(/<(id|guid)[^>]*>([\s\S]*?)<\/\1>/)?.[2] ?? link);
  return { id, title, link };
}

// Accepts a YouTube channel ID/URL, r/subreddit, or a plain https feed URL.
export function feedUrl(input) {
  const s = input.trim();
  const yt = s.match(/(?:^|youtube\.com\/channel\/)(UC[\w-]{22})\b/);
  if (yt) return `https://www.youtube.com/feeds/videos.xml?channel_id=${yt[1]}`;
  const sub = s.match(/^\/?r\/(\w{2,21})$/i);
  if (sub) return `https://www.reddit.com/r/${sub[1]}/new/.rss`;
  try { return new URL(s).protocol === 'https:' ? s : null; } catch { return null; }
}

async function fetchLatest(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'discord-server-bot/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return latest((await res.text()).slice(0, 2_000_000));
}

export const commands = [
  new SlashCommandBuilder().setName('feed').setDescription('Post new uploads/posts from YouTube, Reddit, blogs').setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand(s => s.setName('add').setDescription('Follow a feed')
      .addStringOption(o => o.setName('source').setDescription('YouTube channel ID (UC...), r/subreddit, or an https RSS link').setRequired(true))
      .addChannelOption(o => o.setName('channel').setDescription('Where to post').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption(o => o.setName('message').setDescription('Placeholders: {title} {link}. Add a role mention here to ping it').setMaxLength(1000)))
    .addSubcommand(s => s.setName('remove').setDescription('Stop following').addIntegerOption(o => o.setName('id').setDescription('ID from /feed list').setRequired(true)))
    .addSubcommand(s => s.setName('list').setDescription('Followed feeds')),
];

export const handlers = {
  async feed(i) {
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const rows = db.prepare('SELECT id, channel, url FROM feeds WHERE guild = ?').all(i.guildId);
      return i.reply(hidden(rows.map(r => `\`${r.id}\` ${r.url} → <#${r.channel}>`).join('\n') || 'No feeds.'));
    }
    if (sub === 'remove') {
      db.prepare('DELETE FROM feeds WHERE id = ? AND guild = ?').run(i.options.getInteger('id'), i.guildId);
      return i.reply(hidden('Removed.'));
    }
    const url = feedUrl(i.options.getString('source'));
    if (!url) return i.reply(hidden('Give me a YouTube channel ID (starts with UC), r/name, or an https:// feed link.'));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    let item;
    try { item = await fetchLatest(url); } catch (e) { return i.editReply(`Couldn't read that feed (${e.message}).`); }
    db.prepare('INSERT INTO feeds (guild, channel, url, last, message) VALUES (?, ?, ?, ?, ?)')
      .run(i.guildId, i.options.getChannel('channel').id, url, item?.id ?? '', i.options.getString('message') ?? DEFAULT_MSG);
    return i.editReply(`Following. Latest right now: ${item ? item.title : 'nothing yet'}. New posts will show up within 10 minutes.`);
  },
};

export function setup(client) {
  setInterval(async () => {
    for (const f of db.prepare('SELECT * FROM feeds').all()) {
      try {
        const item = await fetchLatest(f.url);
        if (!item || item.id === f.last) continue;
        db.prepare('UPDATE feeds SET last = ? WHERE id = ?').run(item.id, f.id);
        const channel = await client.channels.fetch(f.channel).catch(() => null);
        // Role pings only if the admin wrote one in the template; feed text itself can't ping.
        const roles = [...f.message.matchAll(/<@&(\d+)>/g)].map(m => m[1]);
        await channel?.send({ content: fill(f.message, { title: item.title, link: item.link }), allowedMentions: { roles } });
      } catch (e) { console.error(`feed ${f.id}:`, e.message); }
    }
  }, POLL_MS);
}
