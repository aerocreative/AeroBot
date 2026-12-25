// Welcome/leave messages, roles on join, reaction roles.
import { SlashCommandBuilder, PermissionFlagsBits as P, ChannelType, Events } from 'discord.js';
import { db, getSetting, setSetting, fill, hidden, removed, roleProblem, usable } from './core.js';

const vars = m => ({ user: `<@${m.id}>`, username: m.user.username, server: m.guild.name, count: m.guild.memberCount });

// "<:name:123>" -> "123", "👍" -> "👍"
export const emojiKey = text => text.trim().match(/^<a?:\w+:(\d+)>$/)?.[1] ?? text.trim();

const greet = (kind, def) => s => s.setName(kind).setDescription(`Set the ${kind} message (no channel and no message = off)`)
  .addChannelOption(o => o.setName('channel').setDescription('Where to post').addChannelTypes(ChannelType.GuildText))
  .addStringOption(o => o.setName('message').setDescription(`Placeholders: {user} {username} {server} {count}. Default: ${def}`).setMaxLength(1500));

export const commands = [
  new SlashCommandBuilder().setName('welcome').setDescription('Welcome and goodbye messages').setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand(greet('join', 'Welcome {user}!'))
    .addSubcommand(greet('leave', '{username} left.')),
  new SlashCommandBuilder().setName('joinrole').setDescription('Roles given to everyone who joins').setDefaultMemberPermissions(P.ManageRoles)
    .addSubcommand(s => s.setName('add').setDescription('Add a join role').addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand(s => s.setName('remove').setDescription('Remove a join role').addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand(s => s.setName('list').setDescription('List join roles')),
  new SlashCommandBuilder().setName('reactionrole').setDescription('Members react to get a role').setDefaultMemberPermissions(P.ManageRoles)
    .addSubcommand(s => s.setName('add').setDescription('Link an emoji on a message to a role')
      .addStringOption(o => o.setName('message').setDescription('Message link (right click > Copy Message Link)').setRequired(true))
      .addStringOption(o => o.setName('emoji').setDescription('The emoji').setRequired(true))
      .addRoleOption(o => o.setName('role').setDescription('Role').setRequired(true)))
    .addSubcommand(s => s.setName('remove').setDescription('Unlink an emoji')
      .addStringOption(o => o.setName('message').setDescription('Message link').setRequired(true))
      .addStringOption(o => o.setName('emoji').setDescription('The emoji').setRequired(true)))
    .addSubcommand(s => s.setName('list').setDescription('List reaction roles')),
];

export const handlers = {
  async welcome(i) {
    const kind = i.options.getSubcommand(), ch = i.options.getChannel('channel'), msg = i.options.getString('message');
    if (ch || !msg) setSetting(i.guildId, `${kind}_channel`, ch?.id); // a new message alone keeps the channel
    if (msg) setSetting(i.guildId, `${kind}_message`, msg);
    const now = getSetting(i.guildId, `${kind}_channel`), name = kind === 'join' ? 'Welcome' : 'Goodbye';
    return i.reply(hidden(now ? `${name} messages go to <#${now}>.` : `${name} messages are off.${msg ? ' Your message is saved. Pick a channel to turn them on.' : ''}`));
  },

  async joinrole(i) {
    const sub = i.options.getSubcommand(), role = i.options.getRole('role');
    if (sub === 'list') {
      const rows = db.prepare('SELECT role FROM join_roles WHERE guild = ?').all(i.guildId);
      return i.reply(hidden(rows.map(r => `<@&${r.role}>`).join('\n') || 'No join roles.'));
    }
    if (sub === 'remove') {
      return i.reply(removed(db.prepare('DELETE FROM join_roles WHERE guild = ? AND role = ?').run(i.guildId, role.id)));
    }
    const problem = roleProblem(i, role);
    if (problem) return i.reply(hidden(problem));
    db.prepare('INSERT OR IGNORE INTO join_roles VALUES (?, ?)').run(i.guildId, role.id);
    return i.reply(hidden(`New members will get ${role}.`));
  },

  async reactionrole(i) {
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const rows = db.prepare('SELECT message, emoji, role FROM reaction_roles WHERE guild = ?').all(i.guildId);
      return i.reply(hidden(rows.map(r => `${/^\d+$/.test(r.emoji) ? `<:e:${r.emoji}>` : r.emoji} → <@&${r.role}> (message ${r.message})`).join('\n') || 'No reaction roles.'));
    }
    const link = i.options.getString('message').match(/channels\/(\d+)\/(\d+)\/(\d+)/);
    if (!link || link[1] !== i.guildId) return i.reply(hidden('Paste a message link from this server.'));
    const emoji = emojiKey(i.options.getString('emoji'));
    if (sub === 'remove') {
      return i.reply(removed(db.prepare('DELETE FROM reaction_roles WHERE guild = ? AND message = ? AND emoji = ?').run(i.guildId, link[3], emoji)));
    }
    const role = i.options.getRole('role');
    const problem = roleProblem(i, role);
    if (problem) return i.reply(hidden(problem));
    const channel = await i.guild.channels.fetch(link[2]).catch(() => null);
    const message = await channel?.messages.fetch(link[3]).catch(() => null);
    if (!message) return i.reply(hidden('I can\'t see that message. Check I have access to the channel.'));
    try { await message.react(emoji); } catch { return i.reply(hidden('I couldn\'t react with that emoji. Use a standard emoji or one from this server.')); }
    db.prepare('INSERT INTO reaction_roles VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET role = excluded.role').run(i.guildId, message.id, emoji, role.id);
    return i.reply(hidden(`Reacting with that emoji now gives ${role}.`));
  },
};

async function reaction(r, user, add) {
  if (user.bot) return;
  if (r.partial) r = await r.fetch().catch(() => null);
  if (!r?.message.guild) return;
  const row = db.prepare('SELECT role FROM reaction_roles WHERE message = ? AND emoji = ?').get(r.message.id, r.emoji.id ?? r.emoji.name);
  if (!row) return;
  const member = await r.message.guild.members.fetch(user.id).catch(() => null);
  await member?.roles[add ? 'add' : 'remove'](row.role, 'Reaction role').catch(console.error);
}

const joinRoles = guild => usable(guild, db.prepare('SELECT role FROM join_roles WHERE guild = ?').all(guild.id).map(r => r.role));

export function setup(client) {
  client.on(Events.GuildMemberAdd, async m => {
    const roles = joinRoles(m.guild);
    if (roles.length && !m.pending) await m.roles.add(roles, 'Join role').catch(console.error);
    const ch = getSetting(m.guild.id, 'join_channel');
    if (ch) (await m.guild.channels.fetch(ch).catch(() => null))?.send({ content: fill(getSetting(m.guild.id, 'join_message', 'Welcome {user}!'), vars(m)), allowedMentions: { users: [m.id] } }).catch(console.error);
  });
  // Servers with membership screening: give join roles once the member accepts the rules.
  client.on(Events.GuildMemberUpdate, async (before, after) => {
    if (!before.pending || after.pending) return;
    const roles = joinRoles(after.guild);
    if (roles.length) await after.roles.add(roles, 'Join role').catch(console.error);
  });
  client.on(Events.GuildMemberRemove, async m => {
    const ch = getSetting(m.guild.id, 'leave_channel');
    if (ch) (await m.guild.channels.fetch(ch).catch(() => null))?.send({ content: fill(getSetting(m.guild.id, 'leave_message', '{username} left.'), vars(m)), allowedMentions: { parse: [] } }).catch(console.error);
  });
  client.on(Events.MessageReactionAdd, (r, u) => reaction(r, u, true));
  client.on(Events.MessageReactionRemove, (r, u) => reaction(r, u, false));
}
