// Server log: deleted/edited messages, joins, leaves, bans. Mod actions also land here (see core.log).
import { SlashCommandBuilder, PermissionFlagsBits as P, ChannelType, Events } from 'discord.js';
import { setSetting, hidden, log } from './core.js';

export const commands = [
  new SlashCommandBuilder().setName('logs').setDescription('Pick the log channel').setDefaultMemberPermissions(P.ManageGuild)
    .addChannelOption(o => o.setName('channel').setDescription('Leave empty to turn logging off').addChannelTypes(ChannelType.GuildText)),
];

export const handlers = {
  async logs(i) {
    const ch = i.options.getChannel('channel');
    setSetting(i.guildId, 'log_channel', ch?.id);
    return i.reply(hidden(ch ? `Logging to ${ch}.` : 'Logging off.'));
  },
};

export function setup(client) {
  client.on(Events.MessageDelete, m => {
    if (!m.guild || m.author?.bot || m.partial) return; // partial = sent before the bot cached it, content unknown
    log(m.guild, 'Message deleted', `${m.author} in ${m.channel}\n>>> ${m.content || '(no text)'}`, 0xed4245);
  });
  client.on(Events.MessageUpdate, (before, after) => {
    if (!after.guild || after.author?.bot || before.partial || before.content === after.content) return;
    log(after.guild, 'Message edited', `${after.author} in ${after.channel} · [jump](${after.url})\n**Before:** ${before.content || '(no text)'}\n**After:** ${after.content || '(no text)'}`);
  });
  client.on(Events.GuildMemberAdd, m => log(m.guild, 'Member joined', `${m.user} (${m.user.username})\nAccount created <t:${Math.floor(m.user.createdTimestamp / 1000)}:R>`, 0x57f287));
  client.on(Events.GuildMemberRemove, m => log(m.guild, 'Member left', `${m.user} (${m.user.username})`, 0x99aab5));
  client.on(Events.GuildBanAdd, b => log(b.guild, 'Ban', `${b.user} (${b.user.username})`, 0xed4245));
  client.on(Events.GuildBanRemove, b => log(b.guild, 'Unban', `${b.user} (${b.user.username})`, 0x57f287));
}
