# AeroBot

AeroBot handles leveling, timers, moderation, welcome messages, reaction roles, logging and social feeds for a Discord server. You set it up with slash commands inside Discord. It keeps everything in one SQLite file, `data/bot.db`.

## Setup (about 15 minutes)

1. Install Node.js 22.13 or newer (the LTS version from nodejs.org works).
2. Go to https://discord.com/developers/applications, click New Application, then open the Bot tab.
   - Click Reset Token and copy the token. Treat it like a password.
   - Under Privileged Gateway Intents, turn on Server Members Intent and Message Content Intent.
3. In this folder, copy `.env.example` to `.env` and paste the token after `DISCORD_TOKEN=`.
4. Install discord.js, the only package the bot needs, and check it:
   ```
   npm ci
   npm audit
   npm audit signatures
   ```
   `npm ci` installs the exact versions listed in `package-lock.json`, and `.npmrc` stops packages from running their own install scripts.
5. Invite the bot. In the developer portal open OAuth2 > URL Generator, tick `bot` and `applications.commands`, then tick these permissions: Manage Roles, Kick Members, Ban Members, Moderate Members, Manage Messages, Read Message History, Send Messages, Embed Links, Add Reactions, View Channels. Open the URL and pick your server.
6. Start it with `npm start`. The slash commands show up in your server right away.
7. In Server Settings > Roles, drag the bot's role above any role it should hand out (level rewards, join roles, reaction roles) and above members it should moderate.

All XP and settings are in the `data` folder, so back it up now and then. Stop the bot before you copy it.

## Run it all day on a Windows PC (about 5 minutes)

Do steps 1 to 3 and 5 above on that PC first. Install Node.js with the Windows installer from nodejs.org and keep the default folder.

1. If the bot is open in a terminal, close it. Two copies would answer every command twice.
2. Right-click Start, open Terminal (Admin) or PowerShell (Admin), and go to the bot's folder: `cd C:\AeroBot`
3. Run `powershell -ExecutionPolicy Bypass -File install-windows.ps1`

The last lines it prints should include "Logged in as". If the token or the intents from step 2 are wrong, they say what to fix. From then on the bot starts when Windows does, before anyone signs in. If it stops for any reason, Windows starts it again within a minute. The script also turns off sleep and hibernation while the PC is plugged in. The bot runs under Local Service, a Windows account with few permissions, instead of your own.

On a Dell OptiPlex, look for AC Recovery in the BIOS (press F2 at the Dell logo) and set it to Power On. The PC then turns itself back on after a power cut.

| To | Do this (commands go in an admin PowerShell) |
|---|---|
| See messages and errors | Open `data\bot.log` |
| Update | Replace the bot's files, keep `.env` and `data`, then run step 3 again |
| Stop until you start it again | `Disable-ScheduledTask AeroBot; Stop-ScheduledTask AeroBot` |
| Start again | `Enable-ScheduledTask AeroBot; Start-ScheduledTask AeroBot` |
| Remove | `Stop-ScheduledTask AeroBot; Unregister-ScheduledTask AeroBot` |

## First things to set

```
/logs channel:#mod-log
/welcome join channel:#welcome message:Welcome {user}, you're member #{count}!
/joinrole add role:@Member
/automod set block_invites:true max_mentions:6
/levels reward-add level:5 role:@Regular
/levels announce channel:#level-ups
```

## Commands

Admin commands are hidden from regular members by default. You can change who sees each one in Server Settings > Integrations.

### Leveling
| Command | What it does |
|---|---|
| `/rank [user]` | Shows level, XP and a progress bar |
| `/leaderboard [page]` | Shows the top members, 10 per page |
| `/xp add/remove/set/reset` | Change someone's XP. Use `set` to carry over levels from another bot |
| `/levels reward-add/reward-remove/rewards` | Roles given at a level. Members keep every reward up to their level |
| `/levels multiplier value [channel or role]` | 2 = double XP, 0 = no XP there, 1 = remove. With no channel or role it applies server-wide. A category multiplier covers its channels, and threads use their parent channel's |
| `/levels multipliers` | Lists the multipliers you've set |
| `/levels announce [channel] [message] [off]` | Where level-ups get posted, and the text. Placeholders: `{user} {username} {level} {server}` |

Members earn 15 to 25 XP for a message, at most once a minute. Level n to n+1 takes 5n² + 50n + 100 XP.

### Timers
| Command | What it does |
|---|---|
| `/timer start duration [title] [ping]` | Countdown, e.g. `10m`, `1h30m`, `2d`. The limit is 5 years |
| `/timer alarm when [title] [description] [ping]` | Goes off at `2026-12-24 18:00` or the next `18:00`, in your time zone. Use the description for reminders |
| `/timer timezone zone` | e.g. `America/Denver`. Alarms use UTC until you set this |
| `/timer preset-save / preset / presets / preset-delete` | Save timers you run often |
| `/timer list`, `/timer cancel id` | See and cancel running timers. Mods can cancel anyone's |

Timers survive restarts. If the bot was off when one was due, it fires as soon as the bot is back and says it was late. Pinging a role needs the Mention @everyone permission.

### Moderation
`/ban`, `/unban`, `/kick`, `/timeout`, `/warn`, `/warnings`, `/clearwarnings`, `/purge count [from]`

Mods can't act on the owner, on themselves, or on anyone whose top role is at or above theirs. Members who are banned, kicked or warned get a DM with the reason, if their DMs are open. Every action goes to the log channel.

### Auto-mod
`/automod show` and `/automod set` with any of: `blocked_words` (comma separated, `none` to clear), `block_invites`, `block_links`, `max_mentions`, `max_caps_percent`, `timeout_minutes`. It checks edited messages too. Anyone with Manage Messages is exempt. The bot deletes a message that breaks a rule, logs it, and posts a note to the sender that disappears after 5 seconds.

### Welcome, join roles, reaction roles
| Command | What it does |
|---|---|
| `/welcome join [channel] [message]` | Welcome message. Fill in only the message to change the text, or leave both empty to turn it off. Placeholders: `{user} {username} {server} {count}` |
| `/welcome leave [channel] [message]` | Goodbye message, same options |
| `/joinrole add/remove/list` | Roles every new member gets. With membership screening on, they get them after accepting the rules |
| `/reactionrole add message emoji role` | Paste a message link. The bot adds the reaction. Members click it to get the role and click again to lose it |
| `/reactionrole remove/list` | Unlinks an emoji, or lists the links |

### Logging
`/logs [channel]` logs deleted and edited messages, joins, leaves, bans and all mod actions. Leave the channel empty to turn it off.

### Social feeds
`/feed add source channel [message]` follows a YouTube channel (its ID, which starts with `UC`, or its `/channel/UC...` link), a subreddit (`r/3Dprinting`), or any https RSS/Atom link (blogs, Bluesky profiles at `https://bsky.app/profile/NAME/rss`, Mastodon at `https://INSTANCE/@NAME.rss`). It checks every 10 minutes and posts up to 5 new items per feed each time. Put a role mention in the message to ping that role. `/feed list` and `/feed remove id` manage them.

To find a YouTube channel ID, open the channel page, click "more" in the description, then Share channel > Copy channel ID.

## Not included

The bots AeroBot replaces can do these things. AeroBot can't, to keep it small.

- Image rank cards. `/rank` uses an embed with a text progress bar. Image cards need a native canvas package.
- Web dashboard. Everything is set with slash commands.
- Twitch live alerts. Twitch needs a developer app and API keys.
- Importing a leaderboard automatically from another bot. Use `/xp set` per member.
- Daily "top chatter" role, scheduled level resets, ignoring other bots' command prefixes, and the option to keep only the highest level reward.
- Catching spaced-out or leetspeak versions of blocked words.

## Tests

`npm test` checks the level math, durations, time zones (including daylight saving), auto-mod rules and feed reading. It also checks that every slash command is valid and has code behind it. GitHub runs these tests on every push, along with a test of the Windows setup script.
