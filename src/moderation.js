// Ban, kick, timeout, warn, purge. Every action is logged to the log channel.
import { SlashCommandBuilder, PermissionFlagsBits as P, MessageFlags } from 'discord.js';
import { db, hidden, log, byCommand } from './core.js';

const user = o => o.setName('user').setDescription('Member').setRequired(true);
const reason = o => o.setName('reason').setDescription('Reason').setMaxLength(400);

export const commands = [
  new SlashCommandBuilder().setName('ban').setDescription('Ban a member').setDefaultMemberPermissions(P.BanMembers)
    .addUserOption(user).addStringOption(reason)
    .addIntegerOption(o => o.setName('delete_days').setDescription('Delete their messages from the last N days').setMinValue(0).setMaxValue(7)),
  new SlashCommandBuilder().setName('unban').setDescription('Unban a user').setDefaultMemberPermissions(P.BanMembers)
    .addStringOption(o => o.setName('user_id').setDescription('User ID').setRequired(true)).addStringOption(reason),
  new SlashCommandBuilder().setName('kick').setDescription('Kick a member').setDefaultMemberPermissions(P.KickMembers)
    .addUserOption(user).addStringOption(reason),
  new SlashCommandBuilder().setName('timeout').setDescription('Time out a member').setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption(user).addIntegerOption(o => o.setName('minutes').setDescription('0 removes a timeout').setRequired(true).setMinValue(0).setMaxValue(40320))
    .addStringOption(reason),
  new SlashCommandBuilder().setName('warn').setDescription('Warn a member').setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption(user).addStringOption(o => reason(o).setRequired(true)),
  new SlashCommandBuilder().setName('warnings').setDescription('See a member\'s warnings').setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption(user),
  new SlashCommandBuilder().setName('clearwarnings').setDescription('Clear a member\'s warnings').setDefaultMemberPermissions(P.ModerateMembers)
    .addUserOption(user),
  new SlashCommandBuilder().setName('purge').setDescription('Bulk delete recent messages (under 14 days old)').setDefaultMemberPermissions(P.ManageMessages)
    .addIntegerOption(o => o.setName('count').setDescription('How many').setRequired(true).setMinValue(1).setMaxValue(100))
    .addUserOption(o => o.setName('from').setDescription('Only this member\'s messages')),
];

// Mods can't act on the owner, themselves, or anyone at/above their own top role.
function blocked(i, member, can) {
  if (!member) return null;
  if (member.id === i.user.id) return 'You can\'t do that to yourself.';
  if (member.id === i.guild.ownerId) return 'You can\'t do that to the server owner.';
  if (i.user.id !== i.guild.ownerId && member.roles.highest.position >= i.member.roles.highest.position) return 'Their top role is at or above yours.';
  if (!member[can]) return 'I can\'t do that to them. My role needs to be above theirs, with the right permission.';
  return null;
}

// Runs a ban or unban and marks it, so the event Discord sends back isn't logged a second time.
async function marked(key, action) {
  byCommand.add(key);
  try { await action(); } catch (e) { byCommand.delete(key); throw e; }
}

const tell = (u, text) => u.send(text).catch(() => {}); // DMs closed is fine

export const handlers = {
  async ban(i) {
    const u = i.options.getUser('user'), why = i.options.getString('reason') ?? 'No reason given';
    const problem = blocked(i, i.options.getMember('user'), 'bannable');
    if (problem) return i.reply(hidden(problem));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await tell(u, `You were banned from **${i.guild.name}**. Reason: ${why}`);
    await marked(`ban ${i.guildId} ${u.id}`, () => i.guild.members.ban(u, { reason: `${i.user.username}: ${why}`, deleteMessageSeconds: (i.options.getInteger('delete_days') ?? 0) * 86400 }));
    await log(i.guild, 'Member banned', `${u} (${u.username}) by ${i.user}\nReason: ${why}`, 0xed4245);
    return i.editReply(`Banned ${u.username}.`);
  },
  async unban(i) {
    const id = i.options.getString('user_id').trim(), why = i.options.getString('reason') ?? 'No reason given';
    if (!/^\d{17,20}$/.test(id)) return i.reply(hidden('That isn\'t a user ID.'));
    await marked(`unban ${i.guildId} ${id}`, () => i.guild.members.unban(id, `${i.user.username}: ${why}`));
    await log(i.guild, 'Member unbanned', `<@${id}> by ${i.user}\nReason: ${why}`, 0x57f287);
    return i.reply(hidden('Unbanned.'));
  },
  async kick(i) {
    const m = i.options.getMember('user'), why = i.options.getString('reason') ?? 'No reason given';
    if (!m) return i.reply(hidden('They aren\'t in the server.'));
    const problem = blocked(i, m, 'kickable');
    if (problem) return i.reply(hidden(problem));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    await tell(m.user, `You were kicked from **${i.guild.name}**. Reason: ${why}`);
    await m.kick(`${i.user.username}: ${why}`);
    await log(i.guild, 'Member kicked', `${m.user} (${m.user.username}) by ${i.user}\nReason: ${why}`, 0xe67e22);
    return i.editReply(`Kicked ${m.user.username}.`);
  },
  async timeout(i) {
    const m = i.options.getMember('user'), mins = i.options.getInteger('minutes'), why = i.options.getString('reason') ?? 'No reason given';
    if (!m) return i.reply(hidden('They aren\'t in the server.'));
    const problem = blocked(i, m, 'moderatable');
    if (problem) return i.reply(hidden(problem));
    await m.timeout(mins ? mins * 60_000 : null, `${i.user.username}: ${why}`);
    await log(i.guild, mins ? 'Member timed out' : 'Timeout removed', `${m.user} by ${i.user}${mins ? ` for ${mins} min` : ''}\nReason: ${why}`, 0xe67e22);
    return i.reply(hidden(mins ? `Timed out ${m.user.username} for ${mins} min.` : `Removed ${m.user.username}'s timeout.`));
  },
  async warn(i) {
    const u = i.options.getUser('user'), why = i.options.getString('reason');
    const problem = blocked(i, i.options.getMember('user'), 'manageable');
    if (problem) return i.reply(hidden(problem));
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    db.prepare('INSERT INTO warnings (guild, user, mod, reason, at) VALUES (?, ?, ?, ?, ?)').run(i.guildId, u.id, i.user.id, why, Date.now());
    const n = db.prepare('SELECT COUNT(*) AS n FROM warnings WHERE guild = ? AND user = ?').get(i.guildId, u.id).n;
    await tell(u, `You were warned in **${i.guild.name}**. Reason: ${why}`);
    await log(i.guild, 'Member warned', `${u} by ${i.user} (warning #${n})\nReason: ${why}`, 0xfee75c);
    return i.editReply(`Warned ${u.username}. They have ${n} warning(s).`);
  },
  async warnings(i) {
    const u = i.options.getUser('user');
    const rows = db.prepare('SELECT mod, reason, at FROM warnings WHERE guild = ? AND user = ? ORDER BY at DESC LIMIT 20').all(i.guildId, u.id);
    return i.reply(hidden(rows.map(r => `<t:${Math.floor(r.at / 1000)}:d> by <@${r.mod}>: ${r.reason}`).join('\n') || `${u.username} has no warnings.`));
  },
  async clearwarnings(i) {
    const u = i.options.getUser('user');
    db.prepare('DELETE FROM warnings WHERE guild = ? AND user = ?').run(i.guildId, u.id);
    await log(i.guild, 'Warnings cleared', `${u} by ${i.user}`);
    return i.reply(hidden('Cleared.'));
  },
  async purge(i) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const count = i.options.getInteger('count'), from = i.options.getUser('from');
    let messages = await i.channel.messages.fetch({ limit: 100 });
    if (from) messages = messages.filter(m => m.author.id === from.id);
    const deleted = await i.channel.bulkDelete([...messages.values()].slice(0, count), true);
    await log(i.guild, 'Messages purged', `${deleted.size} in ${i.channel} by ${i.user}${from ? ` (from ${from})` : ''}`);
    return i.editReply(`Deleted ${deleted.size} message(s).`);
  },
};
