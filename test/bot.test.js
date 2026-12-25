process.env.DB_PATH = ':memory:';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, fill, hidden, usable } from '../src/core.js';
import * as leveling from '../src/leveling.js';
import * as timers from '../src/timers.js';
import * as moderation from '../src/moderation.js';
import * as automod from '../src/automod.js';
import * as logging from '../src/logging.js';
import * as roles from '../src/roles.js';
import * as feeds from '../src/feeds.js';

const modules = [leveling, timers, moderation, automod, logging, roles, feeds];

test('every slash command is valid and has a handler', () => {
  const json = modules.flatMap(m => m.commands).map(c => c.toJSON()); // throws on invalid builders
  const names = json.map(c => c.name);
  assert.equal(new Set(names).size, names.length, 'duplicate command name');
  assert.ok(names.length <= 100);
  const handlers = Object.assign({}, ...modules.map(m => m.handlers));
  for (const n of names) assert.equal(typeof handlers[n], 'function', `no handler for /${n}`);
});

test('levels', () => {
  assert.equal(leveling.xpFor(0), 100);
  assert.deepEqual(leveling.levelInfo(0), { level: 0, into: 0, need: 100 });
  assert.deepEqual(leveling.levelInfo(100), { level: 1, into: 0, need: 155 });
  assert.deepEqual(leveling.levelInfo(254), { level: 1, into: 154, need: 155 });
  assert.equal(leveling.bar(5, 10, 10), '█████░░░░░');
});

test('durations', () => {
  assert.equal(timers.parseDuration('1h30m'), 5400);
  assert.equal(timers.parseDuration('2d 4h'), 187200);
  assert.equal(timers.parseDuration('90s'), 90);
  assert.equal(timers.parseDuration('10'), null);
  assert.equal(timers.parseDuration('5 minutes'), null);
  assert.equal(timers.parseDuration('0m'), null);
});

test('alarm times respect time zones and DST', () => {
  assert.equal(timers.parseWhen('2026-12-24 18:00', 'America/Denver'), Date.UTC(2026, 11, 25, 1, 0)); // MST = UTC-7
  assert.equal(timers.parseWhen('2026-07-04 18:00', 'America/Denver'), Date.UTC(2026, 6, 5, 0, 0)); // MDT = UTC-6
  assert.equal(timers.parseWhen('2026-03-10 09:30', 'UTC'), Date.UTC(2026, 2, 10, 9, 30));
  const now = Date.UTC(2026, 11, 16, 20, 0); // 13:00 in Denver
  assert.equal(timers.parseWhen('14:00', 'America/Denver', now), Date.UTC(2026, 11, 16, 21, 0));
  assert.equal(timers.parseWhen('12:00', 'America/Denver', now), Date.UTC(2026, 11, 17, 19, 0)); // already passed -> tomorrow
  assert.equal(timers.parseWhen('tomorrow', 'UTC'), null);
  assert.equal(timers.parseWhen('2026-13-01 10:00', 'UTC'), null);
  assert.equal(timers.parseWhen('2026-02-30 10:00', 'UTC'), null);
  const beforeDst = Date.UTC(2026, 2, 7, 20, 0); // clocks change overnight in Denver
  assert.equal(timers.parseWhen('12:00', 'America/Denver', beforeDst), Date.UTC(2026, 2, 8, 18, 0));
  assert.ok(timers.validZone('Europe/London'));
  assert.ok(!timers.validZone('Mars/Olympus'));
});

test('automod', () => {
  const cfg = { words: ['badword'], invites: true, links: false, mentions: 5, caps: 70, timeout: 0 };
  assert.equal(automod.violation('this has a BadWord in it', 0, cfg), 'blocked word');
  assert.equal(automod.violation('notabadwordhere', 0, cfg), null);
  assert.equal(automod.violation('ébadword', 0, cfg), null);
  assert.equal(automod.violation('(badword)', 0, cfg), 'blocked word');
  assert.equal(automod.violation('join discord.gg/abc123', 0, cfg), 'invite link');
  assert.equal(automod.violation('see https://example.com', 0, cfg), null);
  assert.equal(automod.violation('see https://example.com', 0, { ...cfg, links: true }), 'link');
  assert.equal(automod.violation('hi all', 5, cfg), 'mass mention');
  assert.equal(automod.violation('WHY IS EVERYONE SO LOUD', 0, cfg), 'too many caps');
  assert.equal(automod.violation('OK', 0, cfg), null);
});

test('templates and emoji', () => {
  assert.equal(fill('{user} hit {level} {nope}', { user: 'A', level: 3 }), 'A hit 3 {nope}');
  assert.equal(roles.emojiKey('<:blob:123456789>'), '123456789');
  assert.equal(roles.emojiKey('<a:dance:42>'), '42');
  assert.equal(roles.emojiKey(' 👍 '), '👍');
});

test('feeds', () => {
  assert.equal(feeds.feedUrl('UCBJycsmduvYEL83R_U4JriQ'), 'https://www.youtube.com/feeds/videos.xml?channel_id=UCBJycsmduvYEL83R_U4JriQ');
  assert.equal(feeds.feedUrl('https://www.youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ'), 'https://www.youtube.com/feeds/videos.xml?channel_id=UCBJycsmduvYEL83R_U4JriQ');
  assert.equal(feeds.feedUrl('r/3Dprinting'), 'https://www.reddit.com/r/3Dprinting/new/.rss');
  assert.equal(feeds.feedUrl('http://insecure.example/feed'), null);
  assert.equal(feeds.feedUrl('file:///etc/passwd'), null);
  const atom = '<feed><entry><id>yt:video:abc</id><title>New &amp; cool</title><link rel="alternate" href="https://youtu.be/abc"/></entry><entry><id>old</id></entry></feed>';
  assert.deepEqual(feeds.items(atom)[0], { id: 'yt:video:abc', title: 'New & cool', link: 'https://youtu.be/abc' });
  const rss = '<rss><channel><title>Blog</title><item><title><![CDATA[Post <1>]]></title><link>https://b.example/1</link><guid>g1</guid></item></channel></rss>';
  assert.deepEqual(feeds.items(rss)[0], { id: 'g1', title: 'Post <1>', link: 'https://b.example/1' });
  assert.deepEqual(feeds.items('<rss></rss>'), []);
  const blogger = "<entry><id>1</id><title type='text'>It&#8217;s &#x1F600; out</title><link rel='replies' href='https://b.example/comments'/><link rel='alternate' href='https://b.example/post'/></entry>";
  assert.deepEqual(feeds.items(blogger), [{ id: '1', title: 'It’s 😀 out', link: 'https://b.example/post' }]);
});

test('feeds post each new item once', () => {
  const list = (...ids) => ids.map(id => ({ id }));
  const ids = (l, last) => feeds.unseen(l, last).map(x => x.id);
  const seen = feeds.remember(list('b', 'a'), '');
  assert.deepEqual(ids(list('d', 'c', 'b', 'a'), seen), ['d', 'c']);
  assert.deepEqual(ids(list('a'), seen), []); // the newest post was deleted, so the one before it isn't new
  assert.deepEqual(ids(list('b', 'a'), feeds.remember(list('a'), seen)), []);
  assert.deepEqual(ids(list('c', 'b', 'a'), 'b'), ['c']); // database from an older version
  assert.deepEqual(ids(list('c'), 'gone'), []);
});

test('replies fit in one Discord message', () => {
  assert.equal(hidden('x'.repeat(5000)).content.length, 2000);
  assert.equal(hidden('short').content, 'short');
});

test('deleted and out-of-reach roles are skipped', () => {
  const guild = { roles: { cache: new Map([['ok', { editable: true }], ['above', { editable: false }]]) } };
  assert.deepEqual(usable(guild, ['ok', 'above', 'deleted']), ['ok']);
});

test('timers wait while offline and fire once', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const sent = [], client = { ready: false, isReady() { return this.ready; }, channels: { fetch: async () => ({ send: async m => { sent.push(m); } }) } };
  timers.setup(client);
  db.prepare('INSERT INTO events (guild, channel, user, due, title, ping) VALUES (?, ?, ?, ?, ?, ?)').run('g', 'c', 'u', 1, 'One', '<@u>');
  db.prepare('INSERT INTO events (guild, channel, user, due, title) VALUES (?, ?, ?, ?, ?)').run('g', 'c', 'u', 2, 'Two');
  const settle = () => new Promise(setImmediate);
  t.mock.timers.tick(5000); await settle();
  assert.equal(sent.length, 0);
  client.ready = true;
  t.mock.timers.tick(5000); t.mock.timers.tick(5000); await settle();
  assert.deepEqual(sent.map(m => m.embeds[0].data.title).sort(), ['One', 'Two']);
  assert.deepEqual(sent[0].allowedMentions.users, ['u']);
});
