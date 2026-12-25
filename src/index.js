import { Client, GatewayIntentBits as I, Partials, Events } from 'discord.js';
import { hidden } from './core.js';
import * as leveling from './leveling.js';
import * as timers from './timers.js';
import * as moderation from './moderation.js';
import * as automod from './automod.js';
import * as logging from './logging.js';
import * as roles from './roles.js';
import * as feeds from './feeds.js';

const modules = [leveling, timers, moderation, automod, logging, roles, feeds];

if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN is missing. Copy .env.example to .env and paste your bot token in.');
  process.exit(1);
}

const client = new Client({
  intents: [I.Guilds, I.GuildMembers, I.GuildMessages, I.MessageContent, I.GuildMessageReactions, I.GuildModeration],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User, Partials.GuildMember],
  allowedMentions: { parse: ['users'] }, // nothing the bot says can ping @everyone or a role unless a feature allows it explicitly
});

const handlers = Object.assign({}, ...modules.map(m => m.handlers));
const commands = modules.flatMap(m => m.commands).map(c => c.toJSON());

// Commands are registered per server so changes show up instantly.
const register = guild => guild.commands.set(commands).catch(e => console.error(`Couldn't register commands in ${guild.name}:`, e.message));

client.once(Events.ClientReady, async c => {
  await Promise.all(c.guilds.cache.map(register));
  console.log(`Logged in as ${c.user.tag} in ${c.guilds.cache.size} server(s).`);
});
client.on(Events.GuildCreate, register);

client.on(Events.InteractionCreate, async i => {
  if (!i.isChatInputCommand() || !i.inGuild()) return;
  try {
    await handlers[i.commandName](i);
  } catch (e) {
    console.error(`/${i.commandName}:`, e);
    const msg = hidden(`Something went wrong: ${e.message}`);
    await (i.replied ? i.followUp(msg) : i.deferred ? i.editReply({ content: msg.content }) : i.reply(msg)).catch(() => {});
  }
});

client.on(Events.MessageCreate, async m => {
  try {
    if (!(await automod.onMessage(m))) await leveling.onMessage(m);
  } catch (e) { console.error('message:', e); }
});

for (const m of modules) m.setup?.(client);

const HELP = [
  [/disallowed intents/i, 'Discord refused the connection. In the developer portal, open the Bot tab and turn on Server Members Intent and Message Content Intent.'],
  [/invalid token|authentication failed/i, 'Discord refused the token. In the developer portal, open the Bot tab, click Reset Token and paste the new one into .env.'],
];
const quit = e => {
  console.error(HELP.find(([pattern]) => pattern.test(e?.message))?.[1] ?? e);
  process.exit(1);
};
process.on('uncaughtException', quit); // discord.js reports refused connections here, not through login()
client.login(process.env.DISCORD_TOKEN).catch(quit);
