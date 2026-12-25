// Shared storage and helpers used by every feature module.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { EmbedBuilder, MessageFlags } from 'discord.js';

if (!process.env.DB_PATH) mkdirSync('data', { recursive: true });
export const db = new DatabaseSync(process.env.DB_PATH ?? 'data/bot.db');
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL; -- far fewer disk flushes; a power cut can lose the last few writes but not damage the file
CREATE TABLE IF NOT EXISTS settings (guild TEXT, key TEXT, value TEXT, PRIMARY KEY (guild, key));
CREATE TABLE IF NOT EXISTS xp (guild TEXT, user TEXT, xp INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (guild, user));
CREATE TABLE IF NOT EXISTS level_roles (guild TEXT, level INTEGER, role TEXT, PRIMARY KEY (guild, role));
CREATE TABLE IF NOT EXISTS multipliers (guild TEXT, kind TEXT, target TEXT, value REAL, PRIMARY KEY (guild, kind, target));
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, user TEXT, due INTEGER, title TEXT, description TEXT, ping TEXT);
CREATE TABLE IF NOT EXISTS presets (guild TEXT, user TEXT, name TEXT, seconds INTEGER, title TEXT, ping TEXT, PRIMARY KEY (guild, user, name));
CREATE TABLE IF NOT EXISTS timezones (user TEXT PRIMARY KEY, tz TEXT);
CREATE TABLE IF NOT EXISTS warnings (id INTEGER PRIMARY KEY, guild TEXT, user TEXT, mod TEXT, reason TEXT, at INTEGER);
CREATE TABLE IF NOT EXISTS reaction_roles (guild TEXT, message TEXT, emoji TEXT, role TEXT, PRIMARY KEY (message, emoji));
CREATE TABLE IF NOT EXISTS join_roles (guild TEXT, role TEXT, PRIMARY KEY (guild, role));
CREATE TABLE IF NOT EXISTS feeds (id INTEGER PRIMARY KEY, guild TEXT, channel TEXT, url TEXT, last TEXT, message TEXT);
`);

export const getSetting = (guild, key, fallback = null) =>
  db.prepare('SELECT value FROM settings WHERE guild = ? AND key = ?').get(guild, key)?.value ?? fallback;

export function setSetting(guild, key, value) {
  if (value == null) db.prepare('DELETE FROM settings WHERE guild = ? AND key = ?').run(guild, key);
  else db.prepare('INSERT INTO settings VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(guild, key, String(value));
}

// "{user} hit level {level}" -> fills known placeholders, leaves unknown ones alone.
export const fill = (template, vars) => template.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);

export const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// Discord refuses messages over 2000 characters, so long lists get cut short.
export const hidden = content => ({ content: cut(content, 2000), flags: MessageFlags.Ephemeral });

// Reply for a remove command, from the result of its DELETE.
export const removed = result => hidden(result.changes ? 'Removed.' : 'Nothing matched, so nothing was removed.');

// Roles the bot can still hand out. One deleted or out-of-reach role would make Discord refuse the whole batch.
export const usable = (guild, ids) => ids.filter(id => guild.roles.cache.get(id)?.editable);

// Bans and unbans made with a command, so the server log doesn't list them twice.
export const byCommand = new Set();

export async function log(guild, title, description, color = 0x5865f2) {
  const id = getSetting(guild.id, 'log_channel');
  if (!id) return;
  const channel = await guild.channels.fetch(id).catch(() => null);
  await channel?.send({ embeds: [new EmbedBuilder().setTitle(title).setDescription(cut(description, 4000)).setColor(color).setTimestamp()] }).catch(console.error);
}

// Stops someone with Manage Roles from handing out a role above their own (or one the bot can't give).
export function roleProblem(interaction, role) {
  if (role.managed || role.id === interaction.guild.id) return 'That role is managed by Discord or an integration, so it can\'t be handed out.';
  if (role.position >= interaction.guild.members.me.roles.highest.position) return 'That role is above my highest role. Move my role higher in Server Settings > Roles.';
  if (interaction.user.id !== interaction.guild.ownerId && role.position >= interaction.member.roles.highest.position) return 'That role is at or above your highest role.';
  return null;
}
