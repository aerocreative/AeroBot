// Countdown timers, alarms/reminders at a set time, presets, per-user time zones.
import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { db, hidden, removed } from './core.js';

const MAX_ACTIVE = 25;
const MAX_AHEAD = 5 * 365 * 86400_000;
const UNITS = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };

// "1h30m", "90s", "2d 4h" -> seconds, or null if anything doesn't parse.
export function parseDuration(text) {
  const clean = text.replace(/\s+/g, '').toLowerCase();
  let total = 0, used = '';
  for (const [all, n, u] of clean.matchAll(/(\d+(?:\.\d+)?)([wdhms])/g)) { total += Number(n) * UNITS[u]; used += all; }
  return used === clean && total > 0 ? Math.round(total) : null;
}

export function validZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// Wall-clock fields of a UTC instant in a time zone.
function partsIn(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(ms).map(x => [x.type, Number(x.value)]));
  return p;
}
const offsetAt = (ms, tz) => { const p = partsIn(ms, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000; };

// "2026-12-24 18:00" or "18:00" (next time it's 18:00) in tz -> UTC ms, or null.
export function parseWhen(text, tz, now = Date.now()) {
  let m = text.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/);
  let y, mo, d, h, mi;
  if (m) [, y, mo, d, h, mi] = m.map(Number);
  else if ((m = text.trim().match(/^(\d{1,2}):(\d{2})$/))) {
    [, h, mi] = m.map(Number);
    ({ year: y, month: mo, day: d } = partsIn(now, tz));
  } else return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(wall).getUTCDate() !== d) return null; // February 30
  const toUtc = w => w - offsetAt(w - offsetAt(w, tz), tz); // second pass lands on the right side of a DST change
  const utc = toUtc(wall);
  return !text.includes('-') && utc <= now ? toUtc(wall + 86400_000) : utc; // time-only that already passed today -> tomorrow
}

const zoneOf = user => db.prepare('SELECT tz FROM timezones WHERE user = ?').get(user)?.tz ?? 'UTC';

function schedule(i, due, title, description, ping) {
  if (!(due - Date.now() <= MAX_AHEAD)) return i.reply(hidden('That\'s too far away. The limit is 5 years.'));
  if (ping && ping.startsWith('<@&') && !i.memberPermissions.has(P.MentionEveryone))
    return i.reply(hidden('You need the Mention @everyone permission to ping a role.'));
  const active = db.prepare('SELECT COUNT(*) AS n FROM events WHERE guild = ? AND user = ?').get(i.guildId, i.user.id).n;
  if (active >= MAX_ACTIVE) return i.reply(hidden(`You already have ${MAX_ACTIVE} running. Cancel one with /timer cancel.`));
  const { lastInsertRowid: id } = db.prepare('INSERT INTO events (guild, channel, user, due, title, description, ping) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(i.guildId, i.channelId, i.user.id, due, title, description, ping);
  const t = Math.floor(due / 1000);
  return i.reply({ embeds: [new EmbedBuilder().setColor(0x57f287).setTitle(`⏳ ${title}`)
    .setDescription(`${description ? description + '\n\n' : ''}Ends <t:${t}:R> (<t:${t}:f>)`).setFooter({ text: `ID ${id}` })] });
}

const mention = i => { const o = i.options.get('ping'); return o?.role ? `<@&${o.role.id}>` : o?.user ? `<@${o.user.id}>` : null; };

const pingOpt = o => o.setName('ping').setDescription('Who to ping when it ends (you are always pinged)');
export const commands = [
  new SlashCommandBuilder().setName('timer').setDescription('Timers, alarms and reminders')
    .addSubcommand(s => s.setName('start').setDescription('Start a countdown')
      .addStringOption(o => o.setName('duration').setDescription('e.g. 10m, 1h30m, 2d').setRequired(true))
      .addStringOption(o => o.setName('title').setDescription('What it is for').setMaxLength(200))
      .addMentionableOption(pingOpt))
    .addSubcommand(s => s.setName('alarm').setDescription('Go off at a date and time in your time zone (also works as a reminder)')
      .addStringOption(o => o.setName('when').setDescription('YYYY-MM-DD HH:MM or HH:MM (24 hour)').setRequired(true))
      .addStringOption(o => o.setName('title').setDescription('Title').setMaxLength(200))
      .addStringOption(o => o.setName('description').setDescription('Details').setMaxLength(1500))
      .addMentionableOption(pingOpt))
    .addSubcommand(s => s.setName('list').setDescription('Running timers in this server'))
    .addSubcommand(s => s.setName('cancel').setDescription('Cancel a timer').addIntegerOption(o => o.setName('id').setDescription('ID from /timer list').setRequired(true)))
    .addSubcommand(s => s.setName('timezone').setDescription('Set your time zone for alarms').addStringOption(o => o.setName('zone').setDescription('e.g. America/Denver, Europe/London').setRequired(true)))
    .addSubcommand(s => s.setName('preset-save').setDescription('Save a timer you use a lot')
      .addStringOption(o => o.setName('name').setDescription('Preset name').setRequired(true).setMaxLength(50))
      .addStringOption(o => o.setName('duration').setDescription('e.g. 25m').setRequired(true))
      .addStringOption(o => o.setName('title').setDescription('Title').setMaxLength(200))
      .addMentionableOption(pingOpt))
    .addSubcommand(s => s.setName('preset').setDescription('Start a saved preset').addStringOption(o => o.setName('name').setDescription('Preset name').setRequired(true)))
    .addSubcommand(s => s.setName('presets').setDescription('List your presets'))
    .addSubcommand(s => s.setName('preset-delete').setDescription('Delete a preset').addStringOption(o => o.setName('name').setDescription('Preset name').setRequired(true))),
];

export const handlers = {
  async timer(i) {
    const o = i.options;
    switch (o.getSubcommand()) {
      case 'start': {
        const secs = parseDuration(o.getString('duration'));
        if (!secs) return i.reply(hidden('I couldn\'t read that duration. Try something like `10m`, `1h30m` or `2d`.'));
        return schedule(i, Date.now() + secs * 1000, o.getString('title') ?? 'Timer', null, mention(i));
      }
      case 'alarm': {
        const tz = zoneOf(i.user.id);
        const due = parseWhen(o.getString('when'), tz);
        if (!due) return i.reply(hidden('Use `YYYY-MM-DD HH:MM` or `HH:MM`, 24 hour.'));
        if (due <= Date.now()) return i.reply(hidden('That time has already passed.'));
        if (tz === 'UTC' && !db.prepare('SELECT 1 FROM timezones WHERE user = ?').get(i.user.id))
          i.user.send('Your alarm used UTC. Set your own zone with /timer timezone.').catch(() => {});
        return schedule(i, due, o.getString('title') ?? 'Alarm', o.getString('description'), mention(i));
      }
      case 'list': {
        const rows = db.prepare('SELECT id, user, due, title FROM events WHERE guild = ? ORDER BY due LIMIT 25').all(i.guildId);
        return i.reply(hidden(rows.map(r => `\`${r.id}\` **${r.title}** by <@${r.user}> · <t:${Math.floor(r.due / 1000)}:R>`).join('\n') || 'Nothing running.'));
      }
      case 'cancel': {
        const row = db.prepare('SELECT user FROM events WHERE id = ? AND guild = ?').get(o.getInteger('id'), i.guildId);
        if (!row) return i.reply(hidden('No timer with that ID here.'));
        if (row.user !== i.user.id && !i.memberPermissions.has(P.ManageMessages)) return i.reply(hidden('That one isn\'t yours.'));
        db.prepare('DELETE FROM events WHERE id = ?').run(o.getInteger('id'));
        return i.reply(hidden('Cancelled.'));
      }
      case 'timezone': {
        const tz = o.getString('zone').trim();
        if (!validZone(tz)) return i.reply(hidden('Unknown zone. Use a name like `America/Denver` (list: https://en.wikipedia.org/wiki/List_of_tz_database_time_zones).'));
        db.prepare('INSERT INTO timezones VALUES (?, ?) ON CONFLICT DO UPDATE SET tz = excluded.tz').run(i.user.id, tz);
        return i.reply(hidden(`Time zone set to ${tz}.`));
      }
      case 'preset-save': {
        const secs = parseDuration(o.getString('duration'));
        if (!secs) return i.reply(hidden('I couldn\'t read that duration.'));
        db.prepare('INSERT INTO presets VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET seconds = excluded.seconds, title = excluded.title, ping = excluded.ping')
          .run(i.guildId, i.user.id, o.getString('name'), secs, o.getString('title') ?? o.getString('name'), mention(i));
        return i.reply(hidden(`Saved. Start it with \`/timer preset ${o.getString('name')}\`.`));
      }
      case 'preset': {
        const p = db.prepare('SELECT * FROM presets WHERE guild = ? AND user = ? AND name = ?').get(i.guildId, i.user.id, o.getString('name'));
        if (!p) return i.reply(hidden('No preset with that name. See /timer presets.'));
        return schedule(i, Date.now() + p.seconds * 1000, p.title, null, p.ping);
      }
      case 'presets': {
        const rows = db.prepare('SELECT name, seconds FROM presets WHERE guild = ? AND user = ?').all(i.guildId, i.user.id);
        return i.reply(hidden(rows.map(r => `**${r.name}**: ${r.seconds}s`).join('\n') || 'No presets yet.'));
      }
      case 'preset-delete':
        return i.reply(removed(db.prepare('DELETE FROM presets WHERE guild = ? AND user = ? AND name = ?').run(i.guildId, i.user.id, o.getString('name'))));
    }
  },
};

export function setup(client) {
  setInterval(async () => {
    if (!client.isReady()) return; // offline: leave them due until the bot is back
    for (const e of db.prepare('SELECT * FROM events WHERE due <= ?').all(Date.now())) {
      // Delete first so a crash can't fire it twice. No row means it was cancelled, or a slow earlier check already sent it.
      if (!db.prepare('DELETE FROM events WHERE id = ?').run(e.id).changes) continue;
      const channel = await client.channels.fetch(e.channel).catch(() => null);
      const late = Date.now() - e.due > 60_000 ? `\n(Went off late, the bot was offline at <t:${Math.floor(e.due / 1000)}:f>.)` : '';
      const roles = e.ping?.startsWith('<@&') ? [e.ping.slice(3, -1)] : [];
      const users = [e.user, ...(e.ping?.startsWith('<@&') ? [] : e.ping ? [e.ping.slice(2, -1)] : [])];
      await channel?.send({
        content: `⏰ <@${e.user}> ${e.ping && e.ping !== `<@${e.user}>` ? e.ping : ''}`.trim(),
        embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle(e.title).setDescription((e.description ?? 'Time\'s up!') + late)],
        allowedMentions: { users: [...new Set(users)], roles } /* Discord refuses repeats */,
      }).catch(console.error);
    }
  }, 5000);
}
