'use strict';
require('dotenv').config();
const cron = require('node-cron');
const MongoStore = require('connect-mongo');
const { connectDatabase, mongoose } = require('./lib/db');
const { botSettings, mcpSettings } = require('./lib/config');
const { createMcpAuth } = require('./lib/mcpAuth');
const { adminSettings } = require('./lib/auth');
const { createApp } = require('./app');
const { createBot } = require('./service/BotService');
const Model = require('./model/SentencesModel');
async function main() {
  const auth = adminSettings();
  const mcpConfig = mcpSettings();
  const mcp = mcpConfig ? { settings: mcpConfig, ...await createMcpAuth(mcpConfig) } : null;
  const config = botSettings();
  if (config) {
    if (!cron.validate(config.cron)) throw new Error('Invalid quiz schedule.');
    new Intl.DateTimeFormat('en', { timeZone: config.timezone });
  }
  await connectDatabase();
  // Partial index protects all new/normalized rows without modifying legacy data.
  await Model.createIndexes();
  const store = auth ? MongoStore.create({ client: mongoose.connection.getClient(), dbName: mongoose.connection.name, collectionName: 'admin_sessions' }) : undefined;
  store?.on('error', error => console.error('Session store error:', error.name));
  const app = createApp({ auth, sessionStore: store, mcp, production: process.env.NODE_ENV === 'production', trustProxy: process.env.TRUST_PROXY === '1' });
  const server = app.listen(process.env.PORT || 3000, () => console.log(`Service running at http://localhost:${process.env.PORT || 3000}`));
  const running = config ? createBot(config) : null;
  const jobs = [];
  if (running) {
    // launch() remains pending while long polling is active; don't await it here.
    running.bot.launch().catch(error => console.error('Bot could not start:', error.description || error.name));
    if (config.chatId) jobs.push(cron.schedule(config.cron, () => running.sendQuiz(config.chatId).catch(error => console.error('Scheduled quiz failed:', error.name)), { timezone: config.timezone }));
  }
  console.log(`Telegram bot ${running ? 'enabled' : 'disabled'}. Admin ${auth ? 'enabled at /admin' : 'disabled (credentials not configured)'}.`);
  console.log(`MCP ${mcp ? 'enabled at /mcp' : 'disabled'}.`);
  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    jobs.forEach(job => job.stop());
    try { running?.bot.stop(); } catch { /* Not yet polling. */ }
    const httpClosed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await app.locals.closeMcp?.();
    await httpClosed;
    await mongoose.disconnect();
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return { app, server, shutdown };
}
if (require.main === module) main().catch(error => { console.error('Startup failed:', error.name, error.name === 'MongoServerSelectionError' ? 'Check the MongoDB connection.' : error.message); process.exitCode = 1; mongoose.disconnect(); });
module.exports = { main };
