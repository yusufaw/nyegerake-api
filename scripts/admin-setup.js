'use strict';
const readline = require('node:readline');
const { Writable } = require('node:stream');
const { randomBytes } = require('node:crypto');
const { readFile, writeFile, rename, chmod } = require('node:fs/promises');
const path = require('node:path');
const { hashPassword } = require('../lib/auth');
async function main() {
  if (!process.stdin.isTTY) throw new Error('Run npm run admin:setup in an interactive terminal.');
  let hidden = false;
  const output = new Writable({ write(chunk, encoding, callback) { if (!hidden) process.stdout.write(chunk); callback(); } });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
  const ask = (prompt, secret = false) => new Promise(resolve => {
    if (secret) { process.stdout.write(prompt); hidden = true; }
    rl.question(secret ? '' : prompt, answer => { if (secret) process.stdout.write('\n'); hidden = false; resolve(answer); });
  });
  try {
    if (await configureAdmin(path.join(__dirname, '..', '.env'), ask)) {
      console.log('Admin credentials saved to .env. Restart the service, then open /admin.');
      console.log('The password itself was not stored. Existing admin sessions will be signed out.');
    } else console.log('Setup cancelled.');
  } finally { rl.close(); }
}
async function configureAdmin(envPath, ask) {
  let text;
  try { text = await readFile(envPath, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; text = ''; }
  if (/^\s*ADMIN_PASSWORD_HASH\s*=\s*["']?scrypt:/m.test(text)) {
    const confirm = await ask('Replace the existing admin credentials and sign out existing sessions? [y/N] ');
    if (confirm.toLowerCase() !== 'y') { return false; }
  }
  const username = (await ask('Admin username [admin]: ')).trim() || 'admin';
  if (!/^[a-zA-Z0-9_.@-]{1,100}$/.test(username)) throw new Error('Use 1–100 letters, numbers, dots, underscores, @, or hyphens for the username.');
  const password = await ask('Admin password (12+ characters, input hidden): ', true);
  const confirm = await ask('Confirm password: ', true);
  if (password !== confirm) throw new Error('Passwords do not match.');
  const values = { ADMIN_USERNAME: username, ADMIN_PASSWORD_HASH: await hashPassword(password), SESSION_SECRET: randomBytes(48).toString('hex') };
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}="${value}"`;
    const pattern = new RegExp(String.raw`^\s*${key}\s*=.*$`, 'gm');
    if (pattern.test(text)) text = text.replace(pattern, line);
    else text += `${text.endsWith('\n') || !text ? '' : '\n'}${line}\n`;
  }
  const temporaryPath = `${envPath}.setup-${process.pid}`;
  await writeFile(temporaryPath, text, { mode: 0o600 });
  await rename(temporaryPath, envPath);
  await chmod(envPath, 0o600);
  return true;
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { configureAdmin };
