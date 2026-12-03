'use strict';
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { connectDatabase, mongoose } = require('../lib/db');
async function temporaryDatabase() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'nyegerake-test-'));
  let mongod;
  async function close() {
    await mongoose.disconnect();
    if (mongod && mongod.exitCode === null) await new Promise(resolve => { mongod.once('exit', resolve); mongod.kill('SIGTERM'); });
    await rm(directory, { recursive: true, force: true });
  }
  try {
    const port = await new Promise((resolve, reject) => {
      const server = net.createServer(); server.on('error', reject);
      server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
    });
    mongod = spawn(process.env.MONGOD_BIN || 'mongod', ['--dbpath', directory, '--port', String(port), '--bind_ip', '127.0.0.1', '--nounixsocket'], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error('Test MongoDB did not start: ' + output)), 15000);
      const read = chunk => { output += chunk; if (/waiting for connections|Waiting for connections/.test(output)) { clearTimeout(timeout); resolve(); } };
      mongod.stdout.on('data', read); mongod.stderr.on('data', read);
      mongod.on('error', error => { clearTimeout(timeout); reject(error); });
      mongod.on('exit', code => { clearTimeout(timeout); reject(new Error(`Test MongoDB exited ${code}: ${output}`)); });
    });
    await connectDatabase({ MONGO_URL: `mongodb://127.0.0.1:${port}`, MONGO_DB_NAME: 'nyegerake_test' });
    return { close };
  } catch (error) { await close(); throw error; }
}
module.exports = { temporaryDatabase };
