// Auto-moderation: blocked words, invites, links, mass mentions, caps. Mods (Manage Messages) are exempt.
import { SlashCommandBuilder, PermissionFlagsBits as P, Events } from 'discord.js';
import { getSetting, setSetting, hidden, log } from './core.js';

const DEFAULTS = { words: [], invites: false, links: false, mentions: 0, caps: 0, timeout: 0 };
const config = guild => ({ ...DEFAULTS, ...JSON.parse(getSetting(guild, 'automod', '{}')) });
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Returns the reason a message breaks the rules, or null.
export function violation(text, mentionCount, cfg) {
  // shortcut: whole-word match only, so "s p a c e d" or leetspeak gets through; add a normalizer if that becomes a problem
  if (cfg.words.some(w => new RegExp(`(?<![\\p{L}\\p{N}_])${escape(w)}(?![\\p{L}\\p{N}_])`, 'iu').test(text))) return 'blocked word';
  if (cfg.invites && /(discord\.gg|discord(app)?\.com\/invite)\/\S+/i.test(text)) return 'invite link';
  if (cfg.links && /https?:\/\/\S+/i.test(text)) return 'link';
  if (cfg.mentions && mentionCount >= cfg.mentions) return 'mass mention';
  if (cfg.caps) {
    const letters = text.replace(/[^a-z]/gi, '');
    if (letters.length >= 10 && (letters.replace(/[^A-Z]/g, '').length / letters.length) * 100 >= cfg.caps) return 'too many caps';
  }
  return null;
}

// Returns true if the message was removed (so it shouldn't earn XP).
export async function onMessage(message) {
  if (message.author.bot || !message.inGuild() || !message.member) return false;
  if (message.member.permissions.has(P.ManageMessages)) return false;
  const cfg = config(message.guildId);
  const why = violation(message.content, message.mentions.users.size + message.mentions.roles.size, cfg);
  if (!why) return false;
  const deleted = await message.delete().then(() => true, e => { console.error('automod:', e.message); return false; });
  const note = deleted && await message.channel.send({ content: `${message.author}, your message was removed (${why}).`, allowedMentions: { users: [message.author.id] } }).catch(() => null);
  if (note) setTimeout(() => note.delete().catch(() => {}), 5000);
  if (cfg.timeout && message.member.moderatable) await message.member.timeout(cfg.timeout * 60_000, `Automod: ${why}`).catch(console.error);
  await log(message.guild, 'Automod', `${message.author} in ${message.channel}: ${why}${deleted ? '' : ' (I couldn\'t delete it, check my Manage Messages permission)'}${cfg.timeout ? ` (timed out ${cfg.timeout} min)` : ''}\n>>> ${message.content.slice(0, 1500)}`, 0xed4245);
  return true;
}

export const commands = [
  new SlashCommandBuilder().setName('automod').setDescription('Auto-moderation settings').setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand(s => s.setName('show').setDescription('Show current settings'))
    .addSubcommand(s => s.setName('set').setDescription('Change settings (only the ones you fill in)')
      .addStringOption(o => o.setName('blocked_words').setDescription('Comma separated. Send "none" to clear').setMaxLength(2000))
      .addBooleanOption(o => o.setName('block_invites').setDescription('Remove Discord invite links'))
      .addBooleanOption(o => o.setName('block_links').setDescription('Remove all links'))
      .addIntegerOption(o => o.setName('max_mentions').setDescription('Remove messages with this many mentions (0 = off)').setMinValue(0).setMaxValue(50))
      .addIntegerOption(o => o.setName('max_caps_percent').setDescription('Remove mostly-caps messages (0 = off)').setMinValue(0).setMaxValue(100))
      .addIntegerOption(o => o.setName('timeout_minutes').setDescription('Also time out the sender (0 = off)').setMinValue(0).setMaxValue(10080))),
];

export const handlers = {
  async automod(i) {
    const cfg = config(i.guildId);
    if (i.options.getSubcommand() === 'set') {
      const o = i.options, words = o.getString('blocked_words');
      if (words != null) cfg.words = words.trim().toLowerCase() === 'none' ? [] : words.split(',').map(w => w.trim()).filter(Boolean);
      cfg.invites = o.getBoolean('block_invites') ?? cfg.invites;
      cfg.links = o.getBoolean('block_links') ?? cfg.links;
      cfg.mentions = o.getInteger('max_mentions') ?? cfg.mentions;
      cfg.caps = o.getInteger('max_caps_percent') ?? cfg.caps;
      cfg.timeout = o.getInteger('timeout_minutes') ?? cfg.timeout;
      setSetting(i.guildId, 'automod', JSON.stringify(cfg));
    }
    return i.reply(hidden([
      `Blocked words: ${cfg.words.length ? '||' + cfg.words.join(', ') + '||' : 'none'}`,
      `Invites blocked: ${cfg.invites ? 'yes' : 'no'}`,
      `All links blocked: ${cfg.links ? 'yes' : 'no'}`,
      `Max mentions: ${cfg.mentions || 'off'}`,
      `Max caps: ${cfg.caps ? cfg.caps + '%' : 'off'}`,
      `Timeout on hit: ${cfg.timeout ? cfg.timeout + ' min' : 'off'}`,
    ].join('\n')));
  },
};

export function setup(client) {
  client.on(Events.MessageUpdate, (before, after) => {
    if (after.partial || before.content === after.content) return; // link previews also count as updates
    onMessage(after).catch(e => console.error('automod:', e));
  });
}
