'use strict';
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { temporaryDatabase } = require('../support/testDatabase');
const request = require('supertest');
const MongoStore = require('connect-mongo');
const { mongoose } = require('../lib/db');
const Model = require('../model/SentencesModel');
const service = require('../service/SentencesService');
const preferences = require('../service/BotPreferenceService');
const PreferenceModel = require('../model/BotPreferenceModel');
const { createApp } = require('../app');
const { hashPassword, verifyPassword, adminSettings } = require('../lib/auth');
const { parseBulk, getPair } = require('../lib/phrases');
const { botSettings } = require('../lib/config');
const { createBot, buildBlankedPhrase, normalize } = require('../service/BotService');
const { migrate } = require('../scripts/migrate-phrases');
let database, auth, store;
before(async () => {
  database = await temporaryDatabase();
  await Model.createIndexes();
  auth = { username: 'admin', passwordHash: await hashPassword('test-password-long-enough'), secret: 'a-test-only-secret-that-is-more-than-32-characters' };
  store = MongoStore.create({ client: mongoose.connection.getClient(), dbName: mongoose.connection.name, collectionName: 'admin_sessions' });
}, { timeout: 25000 });
beforeEach(async () => { await Model.deleteMany({}); await PreferenceModel.deleteMany({}); });
after(async () => { await database?.close(); });
const token = response => {
  const match = response.text.match(/name="_csrf" value="([a-f0-9]+)"/);
  assert.ok(match, 'Page must contain a CSRF token'); return match[1];
};
function client(options = {}) { return request.agent(createApp({ auth, sessionStore: store, ...options })); }
async function login(agent) {
  const page = await agent.get('/admin/login').expect(200);
  await agent.post('/admin/login').type('form').send({ _csrf: token(page), username: auth.username, password: 'test-password-long-enough' }).expect(303).expect('Location', '/admin');
  return agent.get('/admin').expect(200);
}
async function seed(pair = 'nl-en') {
  return service.addBulkSentences([
    { phrase: 'Goedemorgen', meaning: 'Good morning' }, { phrase: 'Dank je wel', meaning: 'Thank you' },
    { phrase: 'Tot ziens', meaning: 'Goodbye' }, { phrase: 'Hoe gaat het?', meaning: 'How are you?' }
  ], pair);
}
test('password hashing rejects weak passwords and verifies credentials', async () => {
  assert.ok(await verifyPassword('test-password-long-enough', auth.passwordHash));
  assert.equal(await verifyPassword('incorrect', auth.passwordHash), false);
  await assert.rejects(hashPassword('short'));
  assert.equal(adminSettings({}), null);
  assert.throws(() => adminSettings({ ADMIN_USERNAME: 'admin' }));
});
test('root and legacy API stay compatible; admin can be disabled', async () => {
  const app = createApp();
  await request(app).get('/').expect(200, 'nyegerake service is running');
  const privacy = await request(app).get('/privacy').expect(200).expect('Content-Type', /html/);
  assert.match(privacy.text, /https:\/\/t.me\/ucup_aw/);
  assert.equal(privacy.headers['set-cookie'], undefined);
  await request(app).get('/admin').expect(503);
  await request(app).get('/today').expect(404);
  await Model.collection.insertOne({ phrase: 'Good morning', indonesian: 'Selamat pagi' });
  await seed('nl-en');
  const response = await request(app).get('/today').expect(200);
  assert.deepEqual(response.body, { phrase: 'Good morning', indonesian: 'Selamat pagi' });
});
test('login rotates session, protects forms, and logout revokes access', async () => {
  const agent = client();
  await agent.get('/admin').expect(303).expect('Location', '/admin/login');
  await agent.get('/admin/new').expect(303);
  await agent.post('/admin/new').type('form').send({ phrase: 'Forged', meaning: 'No' }).expect(403);
  const loginPage = await agent.get('/admin/login').expect(200);
  const csrf = token(loginPage);
  await agent.post('/admin/login').type('form').send({ _csrf: csrf, username: 'admin', password: 'wrong' }).expect(401);
  const signedIn = await agent.post('/admin/login').type('form').send({ _csrf: csrf, username: 'admin', password: 'test-password-long-enough' }).expect(303);
  const cookie = signedIn.headers['set-cookie'].join(';');
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Lax/);
  const dashboard = await agent.get('/admin').expect(200);
  assert.notEqual(token(dashboard), csrf);
  await agent.post('/admin/new').type('form').send({ _csrf: csrf, pair: 'nl-en', phrase: 'No', meaning: 'Stale' }).expect(403);
  const otherAgent = client();
  const otherToken = token(await otherAgent.get('/admin/login').expect(200));
  await otherAgent.post('/admin/bulk/save').type('form').send({ _csrf: otherToken, pair: 'nl-en', text: 'No - Access' }).expect(303).expect('Location', '/admin/login');
  await agent.post('/admin/logout').type('form').send({ _csrf: token(dashboard) }).expect(303);
  await agent.get('/admin').expect(303);
  assert.equal(await Model.countDocuments(), 0);
});
test('login limits repeated failed attempts', async () => {
  const agent = client({ loginLimit: 2 });
  const csrf = token(await agent.get('/admin/login'));
  for (let i = 0; i < 2; i++) await agent.post('/admin/login').type('form').send({ _csrf: csrf, username: 'admin', password: 'wrong' }).expect(401);
  await agent.post('/admin/login').type('form').send({ _csrf: csrf, username: 'admin', password: 'wrong' }).expect(429);
});
test('mobile forms add, retain invalid input, edit, confirm deletion, and isolate pairs', async () => {
  const agent = client(); await login(agent);
  let page = await agent.get('/admin/new?pair=nl-en').expect(200);
  assert.match(page.text, /name="viewport"/);
  let csrf = token(page);
  page = await agent.post('/admin/new').type('form').send({ _csrf: csrf, pair: 'nl-en', phrase: 'Goedemorgen', meaning: '' }).expect(400);
  assert.match(page.text, /Goedemorgen/);
  await agent.post('/admin/new').type('form').send({ _csrf: csrf, pair: 'nl-en', phrase: 'Goedemorgen', meaning: 'Good morning', again: '1' }).expect(303).expect('Location', '/admin/new?pair=nl-en&saved=1');
  const entry = await Model.findOne({ phraseLanguage: 'nl' });
  await agent.get(`/admin/${entry.id}/edit?pair=de-en`).expect(404);
  await agent.post(`/admin/${entry.id}/edit`).type('form').send({ _csrf: csrf, pair: 'de-en', phrase: 'Wrong library', meaning: 'Wrong' }).expect(404);
  await agent.post(`/admin/${entry.id}/edit`).type('form').send({ _csrf: csrf, pair: 'nl-en', phrase: 'Goedemorgen!', meaning: 'Good morning!' }).expect(303);
  assert.equal((await service.getById(entry.id, 'nl-en')).meaning, 'Good morning!');
  await agent.get(`/admin/${entry.id}/delete?pair=nl-en`).expect(200);
  assert.equal(await Model.countDocuments(), 1);
  await agent.post(`/admin/${entry.id}/delete`).type('form').send({ _csrf: csrf, pair: 'nl-en' }).expect(303);
  assert.equal(await Model.countDocuments(), 0);
});
test('Dutch–German library supports admin entry, bulk import, editing and deletion', async () => {
  const agent = client(); const dashboard = await login(agent); const csrf = token(dashboard);
  const pair = 'nl-de', phrase = 'Goedemorgen', meaning = 'Guten Morgen';
  assert.ok(dashboard.text.includes(`/admin?pair=${pair}`));
  const form = await agent.get(`/admin/new?pair=${pair}`).expect(200);
  assert.ok(form.text.includes(`placeholder="e.g. ${phrase}"`));
  assert.ok(form.text.includes(`placeholder="e.g. ${meaning}"`));
  const bulk = await agent.get(`/admin/bulk?pair=${pair}`).expect(200);
  assert.ok(bulk.text.includes(`${phrase} - ${meaning}`));
  await agent.post('/admin/new').type('form').send({ _csrf: csrf, pair, phrase, meaning }).expect(303);
  const entry = (await service.listSentences(pair)).entries[0];
  await agent.get(`/admin/${entry._id}/edit?pair=${pair}`).expect(200);
  await agent.get(`/admin/${entry._id}/edit?pair=nl-en`).expect(404);
  await agent.post(`/admin/${entry._id}/edit`).type('form').send({ _csrf: csrf, pair, phrase, meaning: `${meaning}!` }).expect(303);
  assert.equal((await service.getById(String(entry._id), pair)).meaning, `${meaning}!`);
  const text = 'Dank je wel - Vielen Dank';
  await agent.post('/admin/bulk/preview').type('form').send({ _csrf: csrf, pair, text }).expect(200);
  await agent.post('/admin/bulk/save').type('form').send({ _csrf: csrf, pair, text }).expect(303);
  assert.equal((await service.listSentences(pair)).total, 2);
  await agent.post(`/admin/${entry._id}/delete`).type('form').send({ _csrf: csrf, pair }).expect(303);
  assert.equal((await service.listSentences(pair)).total, 1);
});
test('bulk preview validates every line, edits original text, and saves only on confirmation', async () => {
  const agent = client(); const dashboard = await login(agent); const csrf = token(dashboard);
  await agent.post('/admin/bulk/preview').type('form').send({ _csrf: csrf, pair: 'de-en', text: 'Guten Morgen - Good morning\nBad line' }).expect(400);
  assert.equal(await Model.countDocuments(), 0);
  const text = 'Guten Morgen - Good morning\nVielen Dank - Thank you';
  const preview = await agent.post('/admin/bulk/preview').type('form').send({ _csrf: csrf, pair: 'de-en', text }).expect(200);
  assert.match(preview.text, /2 phrases ready/); assert.equal(await Model.countDocuments(), 0);
  const editing = await agent.post('/admin/bulk/preview').type('form').send({ _csrf: csrf, pair: 'de-en', text, edit: '1' }).expect(200);
  assert.match(editing.text, /id="bulk-text"/); assert.match(editing.text, /Vielen Dank/);
  await agent.post('/admin/bulk/save').type('form').send({ _csrf: csrf, pair: 'de-en', text }).expect(303);
  assert.equal(await Model.countDocuments({ phraseLanguage: 'de' }), 2);
  await agent.post('/admin/bulk/save').type('form').send({ _csrf: csrf, pair: 'de-en', text }).expect(400);
  assert.equal(await Model.countDocuments(), 2);
  assert.throws(() => parseBulk('A - B\na - C', 'nl-en'), /more than once/);
  assert.throws(() => parseBulk('a - b\n'.repeat(101), 'nl-en'), /100/);
});
test('all language libraries isolate sampling, distractors, counts and search', async () => {
  for (const pair of ['en-id', 'nl-en', 'de-en', 'nl-de']) await seed(pair);
  const listing = await service.listSentences('nl-en', 'Goedemorgen');
  assert.equal(listing.total, 1);
  assert.equal((await service.listSentences('nl-en', '.*')).total, 0);
  for (const pair of ['en-id', 'nl-en', 'de-en', 'nl-de']) {
    const [row] = await service.getOneSentence(pair);
    assert.equal(row.phraseLanguage, getPair(pair).phraseLanguage);
    assert.equal(row.meaningLanguage, getPair(pair).meaningLanguage);
    for (const field of ['meaning', 'phrase']) {
      const alternatives = await service.getSentencesExcept(row, pair, field);
      assert.equal(alternatives.length, 3);
      assert.ok(alternatives.every(item => item.phraseLanguage === row.phraseLanguage && item.meaningLanguage === row.meaningLanguage && String(item._id) !== String(row._id)));
    }
  }
});
test('duplicates are normalized per pair, with a unique database index', async () => {
  await service.addNewSentence({ phrase: ' Danke  schön ', meaning: 'Thank you' }, 'de-en');
  await assert.rejects(service.addNewSentence({ phrase: 'danke schön', meaning: 'Thanks' }, 'de-en'), /already exists/);
  await service.addNewSentence({ phrase: 'danke schön', meaning: 'Thanks' }, 'nl-en');
  assert.equal(await Model.countDocuments(), 2);
});
test('pagination and escaped HTML work in the dashboard', async () => {
  await service.addBulkSentences(Array.from({ length: 25 }, (_, i) => ({ phrase: `Phrase ${i}`, meaning: `Meaning ${i}` })), 'nl-en');
  await service.addNewSentence({ phrase: '<script>alert(1)</script>', meaning: '<img src=x>' }, 'nl-en');
  const listing = await service.listSentences('nl-en', '', 2);
  assert.equal(listing.entries.length, 6); assert.equal(listing.pages, 2);
  const agent = client(); await login(agent);
  const page = await agent.get('/admin?pair=nl-en').expect(200);
  assert.ok(!page.text.includes('<script>alert(1)</script>'));
  assert.match(page.text, /&lt;script&gt;/);
  await agent.get('/admin?pair=invalid').expect(400);
});
test('migration dry run is non-mutating and apply is repeatable, preserving IDs and dates', async () => {
  const date = new Date('2025-01-01');
  const { insertedId } = await Model.collection.insertOne({ phrase: 'Good morning', indonesian: 'Selamat pagi', created_at: date });
  const dry = await migrate(); assert.equal(dry.updated, 1);
  assert.equal((await Model.collection.findOne({ _id: insertedId })).meaning, undefined);
  await migrate({ apply: true });
  const row = await Model.collection.findOne({ _id: insertedId });
  assert.equal(row.meaning, 'Selamat pagi'); assert.equal(row.phraseLanguage, 'en');
  assert.equal(row.created_at.getTime(), date.getTime()); assert.equal(row.indonesian, 'Selamat pagi');
  assert.equal((await migrate({ apply: true })).updated, 0);
});
test('migration rejects existing duplicates before making any changes', async () => {
  await Model.collection.insertMany([{ phrase: 'Hello', indonesian: 'Halo' }, { phrase: 'hello', indonesian: 'Hai' }]);
  await assert.rejects(migrate({ apply: true }), /Duplicate records/);
  assert.equal(await Model.countDocuments({ meaning: { $exists: true } }), 0);
});
function plainTelegramText(text) {
  return text.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function fakeBot() {
  const commands = new Map(), handlers = new Map(), sent = [];
  const bot = { command(name, fn) { commands.set(name, fn); }, on(name, fn) { handlers.set(name, fn); }, catch() {}, telegram: { async sendMessage(chatId, text, options) { sent.push({ chatId, text, options }); return { message_id: sent.length }; } } };
  return { bot, commands, handlers, sent };
}
function context(text, from = 42) {
  const replies = [], edited = [], editedOptions = [], answered = [];
  return { chat: { id: 10 }, from: { id: from }, message: { text }, replies, edited, editedOptions, answered,
    async reply(text, options) { replies.push({ text, options }); }, async editMessageText(text, options) { edited.push(text); editedOptions.push(options); }, async answerCbQuery(text) { answered.push(text); } };
}
test('only the main bot token is used', async () => {
  assert.equal(botSettings({ BOTS_ENABLED: 'false', MBOT_TOKEN: 'token' }), null);
  assert.equal(botSettings({ DUTCH_BOT_TOKEN: 'unused' }), null);
  const config = botSettings({ MBOT_TOKEN: 'main', DUTCH_BOT_TOKEN: 'unused', GERMAN_BOT_TOKEN: 'unused' });
  assert.equal(config.token, 'main');
  assert.equal(config.scheduledPair, 'en-id');
  assert.throws(() => botSettings({ MBOT_TOKEN: 'main', SCHEDULED_LANGUAGE: 'invalid' }));
});
test('quiz callbacks are short, language-scoped, checked and consumed once', async t => {
  t.mock.method(Math, 'random', () => 0.8);
  await seed('nl-en'); await service.addNewSentence({ phrase: 'Guten Morgen', meaning: 'German only' }, 'de-en');
  await preferences.setLanguage(42, 'nl-en');
  const fake = fakeBot(); const runtime = createBot({ token: 'test' }, { bot: fake.bot });
  await runtime.sendQuiz(10, { userId: 42 });
  const quiz = fake.sent[0]; assert.match(quiz.text, /English meaning/);
  const buttons = quiz.options.reply_markup.inline_keyboard.flat();
  assert.equal(buttons.length, 4); assert.ok(buttons.every(button => Buffer.byteLength(button.callback_data) <= 64));
  assert.ok(!quiz.text.includes('German only'));
  const source = plainTelegramText(quiz.text).split('\n\n')[1];
  const row = await Model.findOne({ phrase: source, phraseLanguage: 'nl' });
  const correct = buttons.find(button => plainTelegramText(quiz.text).split('\n\n').slice(2, -1).includes(`${button.text}. ${row.meaning}`));
  const ctx = context(''); ctx.callbackQuery = { data: correct.callback_data, message: { message_id: 1 } };
  await fake.handlers.get('callback_query')(ctx);
  assert.match(ctx.edited[0], new RegExp(row.meaning));
  await fake.handlers.get('callback_query')(ctx); assert.equal(ctx.edited.length, 1); assert.match(ctx.answered[1], /expired/);
});
test('reverse quizzes use source-language answers for every pair', async t => {
  t.mock.method(Math, 'random', () => 0.2);
  for (const pair of ['en-id', 'nl-en', 'de-en', 'nl-de']) {
    await seed(pair); const fake = fakeBot();
    await preferences.setLanguage(42, pair);
    await createBot({ token: 'test' }, { bot: fake.bot }).sendQuiz(10, { userId: 42 });
    assert.match(fake.sent[0].text, new RegExp(getPair(pair).source + ' translation'));
    const answers = plainTelegramText(fake.sent[0].text).split('\n\n').slice(2, -1).map(option => option.slice(3));
    assert.equal(answers.length, 4);
    assert.ok(answers.every(answer => ['Goedemorgen', 'Dank je wel', 'Tot ziens', 'Hoe gaat het?'].includes(answer)));
  }
});
test('long quiz options remain complete in the message in both directions', async t => {
  const entries = Array.from({ length: 4 }, (_, index) => ({
    phrase: `${index} ${'lange Nederlandse zin '.repeat(25)}`.slice(0, 500),
    meaning: `${index} ${'a long English translation '.repeat(25)}`.slice(0, 500)
  }));
  await service.addBulkSentences(entries, 'nl-en');
  await preferences.setLanguage(42, 'nl-en');
  for (const [random, field] of [[0.8, 'meaning'], [0.2, 'phrase']]) {
    t.mock.method(Math, 'random', () => random);
    const fake = fakeBot();
    await createBot({ token: 'test' }, { bot: fake.bot }).sendQuiz(10, { userId: 42 });
    const quiz = fake.sent[0];
    const buttons = quiz.options.reply_markup.inline_keyboard;
    assert.equal(buttons.length, 1);
    assert.deepEqual(buttons[0].map(button => button.text), ['A', 'B', 'C', 'D']);
    assert.ok(quiz.text.length <= 4096);
    const options = plainTelegramText(quiz.text).split('\n\n').slice(2, -1);
    assert.equal(options.length, 4);
    for (const entry of entries) assert.ok(options.some(option => option.slice(3) === entry[field]));
    t.mock.restoreAll();
  }
});
test('empty and small bot libraries respond gracefully', async () => {
  await preferences.setLanguage(10, 'de-en');
  const fake = fakeBot(); const runtime = createBot({ token: 'test' }, { bot: fake.bot });
  await runtime.sendQuiz(10); assert.match(fake.sent[0].text, /empty/);
  await service.addNewSentence({ phrase: 'Guten Tag', meaning: 'Hello' }, 'de-en');
  await runtime.sendQuiz(10); assert.match(fake.sent[1].text, /at least two/);
});
test('fillblank supports Unicode, retries, reveal and per-user state', async t => {
  t.mock.method(Math, 'random', () => 0);
  for (const pair of ['en-id', 'nl-en', 'de-en', 'nl-de']) {
    await service.addNewSentence({ phrase: 'Überraschung', meaning: 'Surprise' }, pair);
    await preferences.setLanguage(42, pair);
    const fake = fakeBot(); createBot({ token: 'test' }, { bot: fake.bot });
    const start = context('/fillblank'); await fake.commands.get('fillblank')(start);
    const data = start.replies[0].options.reply_markup.inline_keyboard[0][0].callback_data;
    const other = context('', 99); other.callbackQuery = { data }; await fake.handlers.get('callback_query')(other); assert.match(other.answered[0], /another learner/);
    const wrong = context('wrong'); await fake.handlers.get('text')(wrong); assert.match(wrong.replies[0].text, /Try again/);
    const correct = context(' ÜBERRASCHUNG! '); await fake.handlers.get('text')(correct); assert.match(correct.replies[0].text, /Surprise/);
    const oldReveal = context(''); oldReveal.callbackQuery = { data }; await fake.handlers.get('callback_query')(oldReveal); assert.match(oldReveal.answered[0], /expired/);
    const next = context('/fillblank'); await fake.commands.get('fillblank')(next);
    next.callbackQuery = { data: next.replies[0].options.reply_markup.inline_keyboard[0][0].callback_data };
    await fake.handlers.get('callback_query')(next); assert.match(next.edited[0], /missing word was/);
  }
  assert.equal(normalize(' ÜBERRASCHUNG! '), 'überraschung');
  assert.equal(buildBlankedPhrase('het huis', 'nl').answer, 'huis');
});

test('admin setup preserves configuration, hashes passwords and can cancel replacement', async () => {
  const { mkdtemp, writeFile, readFile, stat, rm } = require('node:fs/promises');
  const path = require('node:path');
  const os = require('node:os');
  const { configureAdmin } = require('../scripts/admin-setup');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'nyegerake-setup-test-'));
  const envPath = path.join(directory, '.env');
  try {
    await writeFile(envPath, 'MONGO_DB_NAME="keep_this_database"\nBOTS_ENABLED=false\nADMIN_USERNAME=""\nADMIN_PASSWORD_HASH=""\nSESSION_SECRET=""\n');
    const answers = ['owner', 'a-new-long-password', 'a-new-long-password'];
    assert.equal(await configureAdmin(envPath, async () => answers.shift()), true);
    const text = await readFile(envPath, 'utf8');
    assert.match(text, /MONGO_DB_NAME="keep_this_database"/);
    assert.match(text, /BOTS_ENABLED=false/);
    assert.match(text, /ADMIN_USERNAME="owner"/);
    assert.ok(!text.includes('a-new-long-password'));
    const hash = text.match(/ADMIN_PASSWORD_HASH="([^"]+)"/)[1];
    assert.equal(await verifyPassword('a-new-long-password', hash), true);
    assert.equal((await stat(envPath)).mode & 0o777, 0o600);
    assert.equal(await configureAdmin(envPath, async () => 'n'), false);
    assert.equal(await readFile(envPath, 'utf8'), text);
    const replacements = ['y', 'new-owner', 'replacement-long-password', 'replacement-long-password'];
    await configureAdmin(envPath, async () => replacements.shift());
    const changed = await readFile(envPath, 'utf8');
    assert.equal(changed.match(/^ADMIN_USERNAME=/gm).length, 1);
    assert.match(changed, /ADMIN_USERNAME="new-owner"/);
    assert.notEqual(changed.match(/SESSION_SECRET="([^"]+)"/)[1], text.match(/SESSION_SECRET="([^"]+)"/)[1]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('start and language commands display all pairs with the current selection', async () => {
  const fake = fakeBot(); createBot({ token: 'test' }, { bot: fake.bot });
  for (const command of ['start', 'language']) {
    const ctx = context('/' + command);
    await fake.commands.get(command)(ctx);
    assert.match(plainTelegramText(ctx.replies[0].text), /Current: 🇬🇧 English → 🇮🇩 Indonesian/);
    const buttons = ctx.replies[0].options.reply_markup.inline_keyboard.flat();
    assert.equal(buttons.length, 4);
    assert.deepEqual(buttons.map(button => button.callback_data), ['language:42:en-id', 'language:42:nl-en', 'language:42:de-en', 'language:42:nl-de']);
  }
});
async function chooseLanguage(fake, userId, pair) {
  const ctx = context('', userId);
  ctx.callbackQuery = { data: `language:${userId}:${pair}` };
  await fake.handlers.get('callback_query')(ctx);
  return ctx;
}
test('language selection is personal, persistent, and cannot be changed by another learner', async () => {
  const fake = fakeBot(); createBot({ token: 'test' }, { bot: fake.bot });
  const chosen = await chooseLanguage(fake, 42, 'nl-en');
  assert.match(plainTelegramText(chosen.edited[0]), /🇳🇱 Dutch → 🇬🇧 English/);
  assert.equal((await preferences.getLanguage(42)).id, 'nl-en');
  assert.equal((await preferences.getLanguage(99)).id, 'en-id');
  const forged = context('', 99); forged.callbackQuery = { data: 'language:42:de-en' };
  await fake.handlers.get('callback_query')(forged);
  assert.match(forged.answered[0], /your own language/);
  assert.equal((await preferences.getLanguage(42)).id, 'nl-en');
  const invalid = await chooseLanguage(fake, 42, 'invalid');
  assert.match(invalid.answered[0], /unavailable/);
  assert.equal((await preferences.getLanguage(42)).id, 'nl-en');
  const restarted = fakeBot(); createBot({ token: 'test' }, { bot: restarted.bot });
  const ctx = context('/start'); await restarted.commands.get('start')(ctx);
  assert.match(plainTelegramText(ctx.replies[0].text), /Current: 🇳🇱 Dutch → 🇬🇧 English/);
  assert.equal((await PreferenceModel.findById('42').lean()).pair, 'nl-en');
});
test('two learners in one chat get their own language for quizzes and blanks', async t => {
  t.mock.method(Math, 'random', () => 0.2);
  await seed('nl-en'); await seed('de-en');
  const fake = fakeBot(); createBot({ token: 'test' }, { bot: fake.bot });
  await chooseLanguage(fake, 42, 'nl-en'); await chooseLanguage(fake, 99, 'de-en');
  for (const [user, language] of [[42, 'Dutch'], [99, 'German']]) {
    const quiz = context('/quiz', user); quiz.chat.id = -10;
    await fake.commands.get('quiz')(quiz);
    const row = fake.sent.at(-1);
    assert.match(row.text, new RegExp(language + ' translation'));
    const button = row.options.reply_markup.inline_keyboard[0][0];
    const wrongOwner = context('', user === 42 ? 99 : 42); wrongOwner.chat.id = -10;
    wrongOwner.callbackQuery = { data: button.callback_data, message: { message_id: fake.sent.length } };
    await fake.handlers.get('callback_query')(wrongOwner);
    assert.match(wrongOwner.answered[0], /another learner/);
    const blank = context('/fillblank', user); blank.chat.id = -10;
    await fake.commands.get('fillblank')(blank);
    assert.match(blank.replies[0].text, new RegExp('missing ' + language + ' word'));
  }
});
test('switching languages cancels only that learner’s unfinished questions', async () => {
  await seed('nl-en'); await seed('de-en');
  const fake = fakeBot(); createBot({ token: 'test' }, { bot: fake.bot });
  await chooseLanguage(fake, 42, 'nl-en'); await chooseLanguage(fake, 99, 'de-en');
  await fake.commands.get('quiz')(context('/quiz', 42));
  const oldQuizData = fake.sent[0].options.reply_markup.inline_keyboard[0][0].callback_data;
  const blank = context('/fillblank', 42); await fake.commands.get('fillblank')(blank);
  const oldBlankData = blank.replies[0].options.reply_markup.inline_keyboard[0][0].callback_data;
  const otherBlank = context('/fillblank', 99); await fake.commands.get('fillblank')(otherBlank);
  await chooseLanguage(fake, 42, 'de-en');
  const oldQuiz = context('', 42); oldQuiz.callbackQuery = { data: oldQuizData, message: { message_id: 1 } };
  await fake.handlers.get('callback_query')(oldQuiz); assert.match(oldQuiz.answered[0], /expired/);
  const oldBlank = context('', 42); oldBlank.callbackQuery = { data: oldBlankData };
  await fake.handlers.get('callback_query')(oldBlank); assert.match(oldBlank.answered[0], /expired/);
  const otherReveal = context('', 99); otherReveal.callbackQuery = { data: otherBlank.replies[0].options.reply_markup.inline_keyboard[0][0].callback_data };
  await fake.handlers.get('callback_query')(otherReveal); assert.match(otherReveal.edited[0], /missing word was/);
  const restartedBlank = context('/fillblank', 42); await fake.commands.get('fillblank')(restartedBlank);
  assert.match(restartedBlank.replies[0].text, /missing German word/);
});
test('removed phrase-entry commands cannot write through Telegram', async () => {
  const { bot } = createBot({ token: '123:test' });
  bot.botInfo = { id: 1, is_bot: true, first_name: 'Test', username: 'development_bot' };
  const texts = ['/add Hoi - Hi', '/add@development_bot Hallo - Hello', '/bulk\nHallo - Hello\nDanke - Thank you', '/bulk@development_bot\nHoi - Hi'];
  for (const [index, text] of texts.entries()) {
    await bot.handleUpdate({
      update_id: index + 1,
      message: {
        message_id: index + 1, date: Math.floor(Date.now() / 1000),
        chat: { id: 42, type: 'private' }, from: { id: 42, is_bot: false, first_name: 'Learner' },
        text, entities: [{ offset: 0, length: text.split(/\s/u)[0].length, type: 'bot_command' }]
      }
    });
  }
  assert.equal(await Model.countDocuments(), 0);
});
test('scheduled private quizzes use saved preferences and group quizzes use the configured pair', async t => {
  t.mock.method(Math, 'random', () => 0.2);
  for (const pair of ['en-id', 'nl-en', 'de-en', 'nl-de']) await seed(pair);
  await preferences.setLanguage(42, 'nl-en');
  const fake = fakeBot(); const runtime = createBot({ token: 'test', scheduledPair: 'de-en' }, { bot: fake.bot });
  await runtime.sendQuiz(42); assert.match(fake.sent[0].text, /Dutch translation/);
  await runtime.sendQuiz(-10); assert.match(fake.sent[1].text, /German translation/);
  await runtime.sendQuiz(99); assert.match(fake.sent[2].text, /English translation/);
});


test('quiz styling safely preserves authored HTML characters and answer mapping', async t => {
  const entries = Array.from({ length: 4 }, (_, index) => ({
    phrase: `${index} <b>Dutch & more</b>`, meaning: `${index} <i>English & more</i>`
  }));
  await service.addBulkSentences(entries, 'nl-en');
  await preferences.setLanguage(42, 'nl-en');
  for (const [random, field, route] of [[0.8, 'meaning', '🇳🇱 Dutch → 🇬🇧 English'], [0.2, 'phrase', '🇬🇧 English → 🇳🇱 Dutch']]) {
    t.mock.method(Math, 'random', () => random);
    const fake = fakeBot(); createBot({ token: 'test' }, { bot: fake.bot });
    await fake.commands.get('quiz')(context('/quiz'));
    const quiz = fake.sent[0];
    assert.equal(quiz.options.parse_mode, 'HTML');
    assert.match(quiz.text, /<b>A\.<\/b>/);
    assert.match(quiz.text, /&amp;/);
    assert.ok(quiz.text.includes(route));
    assert.match(quiz.text, /<i>Tap a letter below to answer\.<\/i>/);
    const visible = plainTelegramText(quiz.text);
    const prompt = visible.split('\n\n')[1];
    const row = await Model.findOne({ [field === 'meaning' ? 'phrase' : 'meaning']: prompt });
    const correct = quiz.options.reply_markup.inline_keyboard.flat().find(button => visible.split('\n\n').slice(2, -1).includes(`${button.text}. ${row[field]}`));
    assert.ok(correct);
    for (const entry of entries) assert.ok(visible.includes(entry[field]));
    assert.ok(!quiz.text.includes('<b>Dutch & more</b>'));
    assert.ok(!quiz.text.includes('<i>English & more</i>'));
    const answer = context(''); answer.callbackQuery = { data: correct.callback_data, message: { message_id: 1 } };
    await fake.handlers.get('callback_query')(answer);
    assert.equal(answer.editedOptions[0].parse_mode, 'HTML');
    assert.match(answer.edited[0], /^✅ <b>/);
    assert.ok(plainTelegramText(answer.edited[0]).includes(row.phrase));
    assert.ok(plainTelegramText(answer.edited[0]).includes(row.meaning));
    assert.match(answer.edited[0], /&lt;b&gt;Dutch &amp; more&lt;\/b&gt;/);
    t.mock.restoreAll();
  }
});
test('fillblank hints, retries, reveal and feedback use safe HTML styling', async () => {
  await service.addNewSentence({ phrase: 'R&D', meaning: '<research> & development' }, 'nl-en');
  await preferences.setLanguage(42, 'nl-en');
  const fake = fakeBot(); createBot({ token: 'test' }, { bot: fake.bot });
  const question = context('/fillblank'); await fake.commands.get('fillblank')(question);
  assert.equal(question.replies[0].options.parse_mode, 'HTML');
  assert.match(question.replies[0].text, /🇳🇱 <b>___<\/b>/);
  assert.match(question.replies[0].text, /🇬🇧 <i>&lt;research&gt; &amp; development<\/i>/);
  const retry = context('incorrect'); await fake.handlers.get('text')(retry);
  assert.equal(retry.replies[0].options.parse_mode, 'HTML');
  const reveal = context(''); reveal.callbackQuery = { data: question.replies[0].options.reply_markup.inline_keyboard[0][0].callback_data };
  await fake.handlers.get('callback_query')(reveal);
  assert.equal(reveal.editedOptions[0].parse_mode, 'HTML');
  assert.match(reveal.edited[0], /R&amp;D/);
  await fake.commands.get('fillblank')(context('/fillblank'));
  const correct = context('R&D'); await fake.handlers.get('text')(correct);
  assert.equal(correct.replies[0].options.parse_mode, 'HTML');
  assert.match(correct.replies[0].text, /🇳🇱 <b>R&amp;D<\/b>/);
});
