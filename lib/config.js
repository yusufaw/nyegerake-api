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
    chatId: env.SCHEDULED_CHAT_ID,
    scheduledPair: getPair(env.SCHEDULED_LANGUAGE || 'en-id').id,
    cron: env.QUIZ_SCHEDULE || '0 21 * * *',
    timezone: env.QUIZ_TIMEZONE || 'Asia/Jakarta'
  };
}
function mcpUrl(value, name, production = false) {
  let url;
  if (typeof value !== 'string' || value !== value.trim()) throw new Error(`Set ${name} to an absolute URL without surrounding whitespace.`);
  try { url = new URL(value); } catch { throw new Error(`Set ${name} to an absolute URL.`); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && !production))) {
    throw new Error(`${name} requires HTTPS (HTTP loopback is allowed only outside production).`);
  }
  return url;
}
function mcpSettings(env = process.env) {
  if (!env.MCP_ENABLED || env.MCP_ENABLED === 'false') return null;
  if (env.MCP_ENABLED !== 'true') throw new Error('MCP_ENABLED must be true or false.');
  const production = env.NODE_ENV === 'production';
  const publicUrl = mcpUrl(env.MCP_PUBLIC_URL, 'MCP_PUBLIC_URL', production);
  if (publicUrl.pathname !== '/mcp') throw new Error('MCP_PUBLIC_URL must end with /mcp.');
  mcpUrl(env.MCP_OAUTH_ISSUER, 'MCP_OAUTH_ISSUER', production);
  // Issuer comparison is exact, including a provider's choice of trailing slash.
  const issuer = env.MCP_OAUTH_ISSUER;
  const metadataUrl = mcpUrl(env.MCP_OAUTH_METADATA_URL || `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, 'MCP_OAUTH_METADATA_URL', production);
  if (!env.MCP_OWNER_SUBJECT?.trim()) throw new Error('Set MCP_OWNER_SUBJECT to the OAuth owner account subject.');
  const allowedOrigins = [publicUrl.origin];
  for (const origin of (env.MCP_ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)) {
    const url = mcpUrl(origin, 'MCP_ALLOWED_ORIGINS', production);
    if (url.pathname !== '/') throw new Error('MCP_ALLOWED_ORIGINS must contain origins without paths.');
    allowedOrigins.push(url.origin);
  }
  return { publicUrl, issuer, metadataUrl, ownerSubject: env.MCP_OWNER_SUBJECT, allowedOrigins, production };
}
module.exports = { mongoSettings, botSettings, mcpSettings, mcpUrl };
