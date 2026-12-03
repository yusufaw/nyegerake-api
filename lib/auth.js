'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) throw new Error('Use a password between 12 and 1024 characters.');
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await scrypt(password, salt, 64);
  return `scrypt:${salt}:${key.toString('hex')}`;
}
function validHash(hash) { return typeof hash === 'string' && /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(hash); }
async function verifyPassword(password, hash) {
  if (!validHash(hash) || typeof password !== 'string' || password.length > 1024) return false;
  const [, salt, expected] = hash.split(':');
  const key = await scrypt(password, salt, 64);
  return crypto.timingSafeEqual(key, Buffer.from(expected, 'hex'));
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const first = crypto.createHash('sha256').update(a).digest();
  const second = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(first, second);
}
function adminSettings(env = process.env) {
  const values = [env.ADMIN_USERNAME, env.ADMIN_PASSWORD_HASH, env.SESSION_SECRET];
  if (values.every(value => !value)) return null;
  if (!values.every(Boolean) || !validHash(env.ADMIN_PASSWORD_HASH) || env.SESSION_SECRET.length < 32) {
    throw new Error('Configure ADMIN_USERNAME, a valid ADMIN_PASSWORD_HASH, and a SESSION_SECRET of at least 32 characters.');
  }
  return { username: env.ADMIN_USERNAME, passwordHash: env.ADMIN_PASSWORD_HASH, secret: env.SESSION_SECRET };
}
module.exports = { hashPassword, verifyPassword, safeEqual, adminSettings };
