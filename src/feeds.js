// Social notifications: posts new YouTube uploads, subreddit posts, Bluesky posts, blogs, anything with an RSS/Atom feed.
import { SlashCommandBuilder, PermissionFlagsBits as P, ChannelType, MessageFlags } from 'discord.js';
import { db, fill, hidden, removed, cut } from './core.js';

const POLL_MS = 10 * 60_000;
const MAX_POSTS = 5; // per feed per check, so a burst can't flood the channel
const DEFAULT_MSG = 'New post: **{title}**\n{link}';

const decode = s => s.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, '\'').replace(/&#(x?)([\da-f]+);/gi, (m, hex, n) => { try { return String.fromCodePoint(parseInt(n, hex ? 16 : 10)); } catch { return m; } })
  .replace(/&amp;/g, '&').trim();

// Up to 50 newest items of an RSS or Atom feed, newest first. shortcut: regex, not a real XML parser; fine for well-formed feeds.
export const items = xml => [...xml.matchAll(/<(entry|item)[\s>][\s\S]*?<\/\1>/g)].slice(0, 50).map(m => parseItem(m[0]));

function parseItem(item) {
  const title = decode(item.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? '(untitled)');
  const links = [...item.matchAll(/<link\b[^>]*>/g)].map(m => m[0]).filter(l => /href=/.test(l));
  const best = links.find(l => /rel=["']alternate["']/.test(l)) ?? links.find(l => !/rel=/.test(l)) ?? links[0];
  const link = decode(best?.match(/href=(["'])(.*?)\1/)?.[2] ?? item.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '');
  const id = decode(item.match(/<(id|guid)[^>]*>([\s\S]*?)<\/\1>/)?.[2] ?? link);
  return { id, title, link };
}

// `last` is a JSON list of post IDs already seen. Older databases hold only the newest ID.
export function unseen(list, last) {
  if (last.startsWith('[')) { const seen = new Set(JSON.parse(last)); return list.filter(x => !seen.has(x.id)); }
  if (!last) return list;
  return list.slice(0, Math.max(0, list.findIndex(x => x.id === last)));
}
export const remember = (list, last) =>
  JSON.stringify([...new Set([...list.map(x => x.id), ...(last.startsWith('[') ? JSON.parse(last) : [])])].slice(0, 200));

// Accepts a YouTube channel ID/URL, r/subreddit, or a plain https feed URL.
export function feedUrl(input) {
  const s = input.trim();
  const yt = s.match(/(?:^|youtube\.com\/channel\/)(UC[\w-]{22})\b/);
  if (yt) return `https://www.youtube.com/feeds/videos.xml?channel_id=${yt[1]}`;
  const sub = s.match(/^\/?r\/(\w{2,21})$/i);
  if (sub) return `https://www.reddit.com/r/${sub[1]}/new/.rss`;
  try { return new URL(s).protocol === 'https:' ? s : null; } catch { return null; }
}

async function fetchItems(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'discord-server-bot/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return items((await res.text()).slice(0, 2_000_000));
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
      return i.reply(removed(db.prepare('DELETE FROM feeds WHERE id = ? AND guild = ?').run(i.options.getInteger('id'), i.guildId)));
    }
    const url = feedUrl(i.options.getString('source'));
    if (!url) return i.reply(hidden('Give me a YouTube channel ID (starts with UC), r/name, or an https:// feed link.'));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    let list;
    try { list = await fetchItems(url); } catch (e) { return i.editReply(`Couldn't read that feed (${e.message}).`); }
    db.prepare('INSERT INTO feeds (guild, channel, url, last, message) VALUES (?, ?, ?, ?, ?)')
      .run(i.guildId, i.options.getChannel('channel').id, url, remember(list, ''), i.options.getString('message') ?? DEFAULT_MSG);
    return i.editReply(`Following. Latest right now: ${list.length ? cut(list[0].title, 300) : 'nothing yet'}. New posts will show up within 10 minutes.`);
  },
};

export function setup(client) {
  setInterval(async () => {
    if (!client.isReady()) return; // offline: pick the posts up next time
    for (const f of db.prepare('SELECT * FROM feeds').all()) {
      try {
        const list = await fetchItems(f.url);
        if (!list.length) continue;
        const fresh = unseen(list, f.last).slice(0, MAX_POSTS).reverse(); // oldest first
        db.prepare('UPDATE feeds SET last = ? WHERE id = ?').run(remember(list, f.last), f.id);
        if (!fresh.length) continue;
        const channel = await client.channels.fetch(f.channel).catch(() => null);
        // Role pings only if the admin wrote one in the template; feed text itself can't ping.
        const roles = [...new Set([...f.message.matchAll(/<@&(\d+)>/g)].map(m => m[1]))];
        for (const { title, link } of fresh) await channel?.send({ content: cut(fill(f.message, { title: cut(title, 300), link }), 2000), allowedMentions: { roles } });
      } catch (e) { console.error(`feed ${f.id}:`, e.message); }
    }
  }, POLL_MS);
}
