'use strict';
function mongoSettings(env = process.env) {
  if (!env.MONGO_URL || !env.MONGO_DB_NAME) throw new Error('Set MONGO_URL and MONGO_DB_NAME before starting the service.');
  return { url: env.MONGO_URL, dbName: env.MONGO_DB_NAME };
}
function botSettings(env = process.env) {
  if (env.BOTS_ENABLED === 'false') return [];
  const definitions = [
    { pair: 'en-id', token: env.MBOT_TOKEN, chatId: env.SCHEDULED_CHAT_ID, cron: env.QUIZ_SCHEDULE },
    { pair: 'nl-en', token: env.DUTCH_BOT_TOKEN, chatId: env.DUTCH_CHAT_ID, cron: env.DUTCH_QUIZ_SCHEDULE },
    { pair: 'de-en', token: env.GERMAN_BOT_TOKEN, chatId: env.GERMAN_CHAT_ID, cron: env.GERMAN_QUIZ_SCHEDULE }
  ].filter(config => config.token).map(config => ({
    ...config, adminId: env.ADMIN_SENDER_ID, cron: config.cron || '0 21 * * *', timezone: env.QUIZ_TIMEZONE || 'Asia/Jakarta'
  }));
  if (new Set(definitions.map(config => config.token)).size !== definitions.length) throw new Error('Each Telegram bot must have a different token.');
  return definitions;
}
module.exports = { mongoSettings, botSettings };
