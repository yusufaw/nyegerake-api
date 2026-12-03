'use strict';
const readline = require('node:readline');
const { Writable } = require('node:stream');
const { hashPassword } = require('../lib/auth');
let hidden = false;
const output = new Writable({ write(chunk, encoding, callback) { if (!hidden) process.stdout.write(chunk); callback(); } });
const rl = readline.createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
const ask = prompt => new Promise(resolve => { process.stdout.write(prompt); hidden = true; rl.question('', answer => { hidden = false; process.stdout.write('\n'); resolve(answer); }); });
(async () => {
  const password = await ask('New admin password (12+ characters, input hidden): ');
  const confirmation = await ask('Confirm password: ');
  if (password !== confirmation) throw new Error('Passwords do not match.');
  const hash = await hashPassword(password);
  console.log(`Add this line to .env:\nADMIN_PASSWORD_HASH="${hash}"`);
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => rl.close());
