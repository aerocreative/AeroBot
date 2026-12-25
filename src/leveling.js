// XP for chatting, levels, role rewards, multipliers, rank and leaderboard.
import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits as P, ChannelType } from 'discord.js';
import { db, getSetting, setSetting, fill, hidden, removed, roleProblem, usable } from './core.js';

const COOLDOWN_MS = 60_000;
const MAX_XP = 1e9; // about level 840; keeps totals far from numbers SQLite can't hand back
const DEFAULT_LEVELUP = 'GG {user}, you just reached **level {level}**!';

// XP needed to go from level l to l+1.
export const xpFor = l => 5 * l * l + 50 * l + 100;

export function levelInfo(xp) {
  let level = 0;
  while (xp >= xpFor(level)) xp -= xpFor(level++);
  return { level, into: xp, need: xpFor(level) };
}

export const bar = (n, d, width = 20) => '█'.repeat(Math.round((n / d) * width)).padEnd(width, '░');

const getXp = (guild, user) => db.prepare('SELECT xp, last FROM xp WHERE guild = ? AND user = ?').get(guild, user) ?? { xp: 0, last: 0 };
const clamp = xp => Math.min(MAX_XP, Math.max(0, xp));
const putXp = (guild, user, xp, last) =>
  db.prepare('INSERT INTO xp VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET xp = excluded.xp, last = excluded.last').run(guild, user, clamp(xp), last);

function multiplier(message) {
  let m = 1;
  const ch = message.channel;
  for (const r of db.prepare('SELECT kind, target, value FROM multipliers WHERE guild = ?').all(message.guildId)) {
    if (r.kind === 'global'
      // parentId covers threads (parent channel) and normal channels (their category)
      || (r.kind === 'channel' && (r.target === ch.id || r.target === ch.parentId || r.target === ch.parent?.parentId))
      || (r.kind === 'role' && message.member?.roles.cache.has(r.target))) m *= r.value;
  }
  return m;
}

async function syncRewards(member, level) {
  const rewards = db.prepare('SELECT level, role FROM level_roles WHERE guild = ?').all(member.guild.id);
  const add = usable(member.guild, rewards.filter(r => r.level <= level && !member.roles.cache.has(r.role)).map(r => r.role));
  const remove = usable(member.guild, rewards.filter(r => r.level > level && member.roles.cache.has(r.role)).map(r => r.role));
  if (add.length) await member.roles.add(add, 'Level reward').catch(console.error);
  if (remove.length) await member.roles.remove(remove, 'Level reward').catch(console.error);
}

async function changed(member, oldXp, newXp, channel) {
  const before = levelInfo(oldXp).level, after = levelInfo(newXp).level;
  if (before === after || !member) return;
  await syncRewards(member, after);
  if (after < before) return;
  const target = getSetting(member.guild.id, 'levelup_channel');
  if (target === 'off') return;
  const dest = target ? await member.guild.channels.fetch(target).catch(() => null) : channel;
  const text = fill(getSetting(member.guild.id, 'levelup_message', DEFAULT_LEVELUP), {
    user: `<@${member.id}>`, username: member.user.username, level: after, server: member.guild.name,
  });
  await dest?.send({ content: text, allowedMentions: { users: [member.id] } }).catch(console.error);
}

export async function onMessage(message) {
  if (message.author.bot || !message.inGuild() || message.system) return;
  const row = getXp(message.guildId, message.author.id);
  const now = Date.now();
  if (now - row.last < COOLDOWN_MS) return;
  const gain = Math.round((15 + Math.random() * 10) * multiplier(message));
  if (gain <= 0) return;
  putXp(message.guildId, message.author.id, row.xp + gain, now);
  await changed(message.member, row.xp, row.xp + gain, message.channel);
}

export const commands = [
  new SlashCommandBuilder().setName('rank').setDescription('Show your level and XP')
    .addUserOption(o => o.setName('user').setDescription('Someone else')),
  new SlashCommandBuilder().setName('leaderboard').setDescription('Top members by XP')
    .addIntegerOption(o => o.setName('page').setDescription('Page number').setMinValue(1)),
  new SlashCommandBuilder().setName('xp').setDescription('Change a member\'s XP').setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand(s => s.setName('add').setDescription('Give XP').addUserOption(o => o.setName('user').setDescription('Member').setRequired(true)).addIntegerOption(o => o.setName('amount').setDescription('XP').setRequired(true).setMinValue(1)))
    .addSubcommand(s => s.setName('remove').setDescription('Take XP').addUserOption(o => o.setName('user').setDescription('Member').setRequired(true)).addIntegerOption(o => o.setName('amount').setDescription('XP').setRequired(true).setMinValue(1)))
    .addSubcommand(s => s.setName('set').setDescription('Set exact XP (use this to carry over a leaderboard)').addUserOption(o => o.setName('user').setDescription('Member').setRequired(true)).addIntegerOption(o => o.setName('amount').setDescription('XP').setRequired(true).setMinValue(0)))
    .addSubcommand(s => s.setName('reset').setDescription('Reset to zero').addUserOption(o => o.setName('user').setDescription('Member').setRequired(true))),
  new SlashCommandBuilder().setName('levels').setDescription('Leveling settings').setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand(s => s.setName('reward-add').setDescription('Give a role at a level')
      .addIntegerOption(o => o.setName('level').setDescription('Level').setRequired(true).setMinValue(1))
      .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand(s => s.setName('reward-remove').setDescription('Stop giving a role').addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand(s => s.setName('rewards').setDescription('List role rewards'))
    .addSubcommand(s => s.setName('multiplier').setDescription('Change XP rate. 0 = no XP, 1 = normal (removes it), 2 = double')
      .addNumberOption(o => o.setName('value').setDescription('Multiplier').setRequired(true).setMinValue(0).setMaxValue(10))
      .addChannelOption(o => o.setName('channel').setDescription('Channel or category (leave empty with no role for server-wide)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildCategory, ChannelType.GuildForum, ChannelType.GuildAnnouncement))
      .addRoleOption(o => o.setName('role').setDescription('Members with this role')))
    .addSubcommand(s => s.setName('multipliers').setDescription('List XP multipliers'))
    .addSubcommand(s => s.setName('announce').setDescription('Where and how level-ups are announced')
      .addChannelOption(o => o.setName('channel').setDescription('Fixed channel (empty = the channel they leveled in)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption(o => o.setName('message').setDescription('Placeholders: {user} {username} {level} {server}').setMaxLength(1000))
      .addBooleanOption(o => o.setName('off').setDescription('Turn announcements off'))),
];

const top = (guild, offset) => db.prepare('SELECT user, xp FROM xp WHERE guild = ? AND xp > 0 ORDER BY xp DESC LIMIT 10 OFFSET ?').all(guild, offset);

export const handlers = {
  async rank(i) {
    const user = i.options.getUser('user') ?? i.user;
    const { xp } = getXp(i.guildId, user.id);
    const info = levelInfo(xp);
    const position = db.prepare('SELECT COUNT(*) AS n FROM xp WHERE guild = ? AND xp > ?').get(i.guildId, xp).n + 1;
    const member = await i.guild.members.fetch(user.id).catch(() => null);
    await i.reply({ embeds: [new EmbedBuilder()
      .setAuthor({ name: member?.displayName ?? user.username, iconURL: user.displayAvatarURL() })
      .setColor(member?.displayColor || 0x5865f2)
      .setDescription(`**Level ${info.level}** · Rank #${position}\n\`${bar(info.into, info.need)}\` ${info.into} / ${info.need} XP\nTotal: ${xp} XP`)] });
  },

  async leaderboard(i) {
    const page = i.options.getInteger('page') ?? 1;
    const rows = top(i.guildId, (page - 1) * 10);
    if (!rows.length) return i.reply(hidden('Nobody on that page yet.'));
    const lines = rows.map((r, n) => `**#${(page - 1) * 10 + n + 1}** <@${r.user}> · Level ${levelInfo(r.xp).level} · ${r.xp} XP`);
    await i.reply({ embeds: [new EmbedBuilder().setTitle(`${i.guild.name} leaderboard`).setDescription(lines.join('\n')).setFooter({ text: `Page ${page}` }).setColor(0x5865f2)] });
  },

  async xp(i) {
    const user = i.options.getUser('user');
    const amount = i.options.getInteger('amount') ?? 0;
    const old = getXp(i.guildId, user.id);
    const next = clamp({ add: old.xp + amount, remove: old.xp - amount, set: amount, reset: 0 }[i.options.getSubcommand()]);
    putXp(i.guildId, user.id, next, old.last);
    await i.reply(hidden(`${user} now has ${next} XP (level ${levelInfo(next).level}).`));
    const member = await i.guild.members.fetch(user.id).catch(() => null);
    await changed(member, old.xp, next, null);
  },

  async levels(i) {
    const g = i.guildId;
    switch (i.options.getSubcommand()) {
      case 'reward-add': {
        const role = i.options.getRole('role');
        const problem = roleProblem(i, role);
        if (problem) return i.reply(hidden(problem));
        db.prepare('INSERT INTO level_roles VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET level = excluded.level').run(g, i.options.getInteger('level'), role.id);
        return i.reply(hidden(`${role} will be given at level ${i.options.getInteger('level')}. Members get it on their next level-up.`));
      }
      case 'reward-remove':
        return i.reply(removed(db.prepare('DELETE FROM level_roles WHERE guild = ? AND role = ?').run(g, i.options.getRole('role').id)));
      case 'rewards': {
        const rows = db.prepare('SELECT level, role FROM level_roles WHERE guild = ? ORDER BY level').all(g);
        return i.reply(hidden(rows.map(r => `Level ${r.level}: <@&${r.role}>`).join('\n') || 'No role rewards yet.'));
      }
      case 'multiplier': {
        const value = i.options.getNumber('value');
        const channel = i.options.getChannel('channel'), role = i.options.getRole('role');
        if (channel && role) return i.reply(hidden('Pick a channel or a role, not both.'));
        const [kind, target] = channel ? ['channel', channel.id] : role ? ['role', role.id] : ['global', g];
        if (value === 1) db.prepare('DELETE FROM multipliers WHERE guild = ? AND kind = ? AND target = ?').run(g, kind, target);
        else db.prepare('INSERT INTO multipliers VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(g, kind, target, value);
        return i.reply(hidden(`XP multiplier for ${channel ?? role ?? 'the whole server'} is now ${value}x.`));
      }
      case 'multipliers': {
        const rows = db.prepare('SELECT kind, target, value FROM multipliers WHERE guild = ?').all(g);
        const name = r => r.kind === 'channel' ? `<#${r.target}>` : r.kind === 'role' ? `<@&${r.target}>` : 'Whole server';
        return i.reply(hidden(rows.map(r => `${name(r)}: ${r.value}x`).join('\n') || 'Everything is at 1x.'));
      }
      case 'announce': {
        const channel = i.options.getChannel('channel'), message = i.options.getString('message');
        if (i.options.getBoolean('off')) setSetting(g, 'levelup_channel', 'off');
        else if (channel || !message) setSetting(g, 'levelup_channel', channel?.id); // a new message alone keeps the channel
        if (message) setSetting(g, 'levelup_message', message);
        return i.reply(hidden('Level-up announcements updated.'));
      }
    }
  },
};
