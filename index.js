'use strict';
require('dotenv').config();
const cron = require('node-cron');
const MongoStore = require('connect-mongo');
const { connectDatabase, mongoose } = require('./lib/db');
const { botSettings } = require('./lib/config');
const { adminSettings } = require('./lib/auth');
const { createApp } = require('./app');
const { createBot } = require('./service/BotService');
const Model = require('./model/SentencesModel');
async function main() {
  const auth = adminSettings();
  const configs = botSettings();
  for (const config of configs) {
    if (!cron.validate(config.cron)) throw new Error(`Invalid quiz schedule for ${config.pair}.`);
    new Intl.DateTimeFormat('en', { timeZone: config.timezone });
  }
  await connectDatabase();
  // Partial index protects all new/normalized rows without modifying legacy data.
  await Model.createIndexes();
  const store = auth ? MongoStore.create({ client: mongoose.connection.getClient(), dbName: mongoose.connection.name, collectionName: 'admin_sessions' }) : undefined;
  store?.on('error', error => console.error('Session store error:', error.name));
  const app = createApp({ auth, sessionStore: store, production: process.env.NODE_ENV === 'production', trustProxy: process.env.TRUST_PROXY === '1' });
  const server = app.listen(process.env.PORT || 3000, () => console.log(`Service running at http://localhost:${process.env.PORT || 3000}`));
  const running = configs.map(config => ({ ...createBot(config), config }));
  const jobs = [];
  for (const entry of running) {
    // launch() remains pending while long polling is active; don't await it here.
    entry.bot.launch().catch(error => console.error(`Bot ${entry.config.pair} could not start:`, error.description || error.name));
    if (entry.config.chatId) jobs.push(cron.schedule(entry.config.cron, () => entry.sendQuiz(entry.config.chatId).catch(error => console.error(`Scheduled quiz ${entry.config.pair} failed:`, error.name)), { timezone: entry.config.timezone }));
  }
  console.log(`${running.length} Telegram bot(s) configured. Admin ${auth ? 'enabled at /admin' : 'disabled (credentials not configured)'}.`);
  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    jobs.forEach(job => job.stop());
    running.forEach(entry => { try { entry.bot.stop(); } catch { /* Not yet polling. */ } });
    server.close();
    await mongoose.disconnect();
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return { app, server, shutdown };
}
if (require.main === module) main().catch(error => { console.error('Startup failed:', error.name, error.name === 'MongoServerSelectionError' ? 'Check the MongoDB connection.' : error.message); process.exitCode = 1; mongoose.disconnect(); });
module.exports = { main };
