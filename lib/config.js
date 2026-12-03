'use strict';
const { getPair } = require('./phrases');
function mongoSettings(env = process.env) {
  if (!env.MONGO_URL || !env.MONGO_DB_NAME) throw new Error('Set MONGO_URL and MONGO_DB_NAME before starting the service.');
  return { url: env.MONGO_URL, dbName: env.MONGO_DB_NAME };
}
function botSettings(env = process.env) {
  if (env.BOTS_ENABLED === 'false' || !env.MBOT_TOKEN) return null;
  return {
    token: env.MBOT_TOKEN,
    adminId: env.ADMIN_SENDER_ID,
    chatId: env.SCHEDULED_CHAT_ID,
    scheduledPair: getPair(env.SCHEDULED_LANGUAGE || 'en-id').id,
    cron: env.QUIZ_SCHEDULE || '0 21 * * *',
    timezone: env.QUIZ_TIMEZONE || 'Asia/Jakarta'
  };
}
module.exports = { mongoSettings, botSettings };
