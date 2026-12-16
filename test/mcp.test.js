'use strict';
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const request = require('supertest');
const { temporaryDatabase } = require('../support/testDatabase');
const Model = require('../model/SentencesModel');
const { createApp } = require('../app');
const { mcpSettings } = require('../lib/config');
const { createMcpAuth } = require('../lib/mcpAuth');
let database, issuerServer, apiServer, app, settings, provider, metadata, signingKey, publicKey, jose, clientSDK;
const clients = new Set();
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return `http://127.0.0.1:${server.address().port}`; };
const stop = server => new Promise((resolve, reject) => server?.listening ? server.close(error => error ? reject(error) : resolve()) : resolve());
async function accessToken(overrides = {}, key = signingKey) {
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({
    iss: settings.issuer, sub: 'owner-123', aud: settings.publicUrl.href,
    iat: now, exp: now + 600, scope: 'phrases:read phrases:write', client_id: 'test-client', ...overrides
  }).setProtectedHeader({ alg: 'RS256', kid: 'test-key', typ: 'at+jwt' }).sign(key);
}
async function client(overrides = {}) {
  const token = await accessToken(overrides);
  const instance = new clientSDK.Client({ name: 'nyegerake-test', version: '1.0.0' });
  const transport = new clientSDK.StreamableHTTPClientTransport(settings.publicUrl, { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  clients.add(instance);
  await instance.connect(transport);
  return instance;
}
const call = (instance, name, args = {}) => instance.callTool({ name, arguments: args });
const legacy = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });
async function post(message, token = null) {
  return fetch(settings.publicUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-03-26', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: typeof message === 'string' ? message : JSON.stringify(message)
  });
}
before(async () => {
  database = await temporaryDatabase();
  await Model.createIndexes();
  jose = await import('jose');
  clientSDK = await import('@modelcontextprotocol/client');
  const keys = await jose.generateKeyPair('RS256');
  signingKey = keys.privateKey;
  publicKey = { ...await jose.exportJWK(keys.publicKey), kid: 'test-key', alg: 'RS256', use: 'sig' };
  issuerServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/.well-known/openid-configuration') return res.end(JSON.stringify(metadata));
    if (req.url === '/jwks') return res.end(JSON.stringify({ keys: [publicKey] }));
    res.statusCode = 404; res.end('{}');
  });
  const issuer = `${await listen(issuerServer)}/`;
  metadata = { issuer, authorization_endpoint: `${issuer}authorize`, token_endpoint: `${issuer}token`,
    jwks_uri: `${issuer}jwks`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
    scopes_supported: ['phrases:read', 'phrases:write'], token_endpoint_auth_methods_supported: ['none'] };
  apiServer = http.createServer((req, res) => app(req, res));
  const base = await listen(apiServer);
  settings = mcpSettings({ MCP_ENABLED: 'true', MCP_PUBLIC_URL: `${base}/mcp`, MCP_OAUTH_ISSUER: issuer, MCP_OWNER_SUBJECT: 'owner-123' });
  provider = await createMcpAuth(settings);
  app = createApp({ mcp: { settings, ...provider, requestLimit: 1000 } });
}, { timeout: 25000 });
beforeEach(async () => { await Model.deleteMany({}); });
after(async () => {
  await Promise.all([...clients].map(instance => instance.close()));
  await app?.locals.closeMcp?.();
  await Promise.all([stop(apiServer), stop(issuerServer)]);
  await database?.close();
});

test('MCP settings are opt-in, require owner and secure explicit URLs', () => {
  assert.equal(mcpSettings({}), null);
  assert.equal(mcpSettings({ MCP_ENABLED: 'false' }), null);
  assert.throws(() => mcpSettings({ MCP_ENABLED: 'yes' }));
  const env = { MCP_ENABLED: 'true', MCP_PUBLIC_URL: 'https://phrases.example/mcp', MCP_OAUTH_ISSUER: 'https://issuer.example/', MCP_OWNER_SUBJECT: 'owner' };
  assert.equal(mcpSettings(env).issuer, 'https://issuer.example/');
  assert.equal(mcpSettings({ ...env, MCP_OAUTH_ISSUER: 'https://issuer.example' }).issuer, 'https://issuer.example');
  for (const value of ['', 'http://public.example/mcp', 'https://example.com/other', 'https://user:secret@example.com/mcp', 'https://example.com/mcp?token=x']) {
    assert.throws(() => mcpSettings({ ...env, MCP_PUBLIC_URL: value }));
  }
  assert.throws(() => mcpSettings({ ...env, MCP_OWNER_SUBJECT: '' }));
  assert.throws(() => mcpSettings({ ...env, NODE_ENV: 'production', MCP_OAUTH_ISSUER: 'http://localhost:1234/' }));
  assert.throws(() => mcpSettings({ ...env, MCP_ALLOWED_ORIGINS: 'https://chat.example/path' }));
});

test('disabled MCP leaves routes unavailable and existing routes reachable', async () => {
  await request(createApp()).post('/mcp').expect(404);
  await request(app).get('/').set('Host', 'different.example').expect(200);
  await request(app).get('/admin').expect(503);
});

test('OAuth discovery advertises this resource and prompts unauthenticated clients', async () => {
  const response = await post(legacy('tools/list'));
  assert.equal(response.status, 401);
  assert.match(response.headers.get('www-authenticate'), /resource_metadata=/);
  const resource = await (await fetch(new URL('/.well-known/oauth-protected-resource/mcp', settings.publicUrl))).json();
  assert.equal(resource.resource, settings.publicUrl.href);
  assert.deepEqual(resource.authorization_servers, [settings.issuer]);
  assert.deepEqual(resource.scopes_supported, ['phrases:read', 'phrases:write']);
  const discovery = await (await fetch(new URL('/.well-known/oauth-authorization-server', settings.publicUrl))).json();
  assert.equal(discovery.issuer, settings.issuer);
});

test('discovery rejects an unexpected issuer or a provider without PKCE', async () => {
  const original = metadata;
  try {
    metadata = { ...original, issuer: 'https://other.example/' };
    await assert.rejects(createMcpAuth(settings), /issuer does not match/);
    metadata = { ...original, code_challenge_methods_supported: ['plain'] };
    await assert.rejects(createMcpAuth(settings), /PKCE S256/);
  } finally { metadata = original; }
});

test('JWT validation rejects wrong owner, issuer, audience, signature, expiration, and excessive lifetime', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const overrides of [
    { sub: 'another-owner' }, { iss: 'https://other.example/' }, { aud: 'https://other.example/mcp' },
    { exp: now - 1 }, { exp: now + 901 }, { iat: now + 30 }, { iat: now - 1000, exp: now + 10 },
    { scope: null }, { exp: undefined }, { iat: undefined }
  ]) {
    const response = await post(legacy('tools/list'), await accessToken(overrides));
    assert.equal(response.status, 401, JSON.stringify(overrides));
  }
  const other = await jose.generateKeyPair('RS256');
  assert.equal((await post(legacy('tools/list'), await accessToken({}, other.privateKey))).status, 401);
  assert.equal((await post(legacy('tools/list'), 'malformed')).status, 401);
  assert.equal(await Model.countDocuments(), 0);
});

test('read scope is required and a read-only token cannot add entries', async () => {
  const response = await post(legacy('tools/list'), await accessToken({ scope: 'phrases:write' }));
  assert.equal(response.status, 403);
  assert.match(response.headers.get('www-authenticate'), /phrases:read/);
  const reader = await client({ scope: 'phrases:read' });
  const listing = await call(reader, 'list_language_pairs');
  assert.equal(listing.structuredContent.pairs.length, 4);
  await assert.rejects(call(reader, 'add_entry', { pair: 'nl-en', phrase: 'Nee', meaning: 'No' }), /403|scope|permission/i);
  assert.equal(await Model.countDocuments(), 0);
});

test('SDK client discovers schemas and adds/searches every language pair', async () => {
  const owner = await client();
  const tools = await owner.listTools();
  assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ['add_entry', 'list_language_pairs', 'search_entries']);
  assert.equal(tools.tools.find(tool => tool.name === 'add_entry').annotations.readOnlyHint, false);
  assert.equal(tools.tools.find(tool => tool.name === 'search_entries').annotations.readOnlyHint, true);
  for (const pair of ['en-id', 'nl-en', 'de-en', 'nl-de']) {
    const added = await call(owner, 'add_entry', { pair, phrase: ' Good morning ', meaning: ' Greeting ' });
    assert.equal(added.isError, undefined);
    assert.equal(added.structuredContent.phrase, 'Good morning');
    assert.equal(added.structuredContent.pair, pair);
    assert.match(added.structuredContent.id, /^[a-f\d]{24}$/);
    const found = await call(owner, 'search_entries', { pair, query: 'greeting' });
    assert.equal(found.structuredContent.total, 1);
    assert.deepEqual(found.structuredContent.entries[0], added.structuredContent);
    assert.equal(found.structuredContent.entries[0].phraseKey, undefined);
  }
  assert.equal((await Model.findOne({ phraseLanguage: 'en' })).indonesian, 'Greeting');
});

test('invalid arguments and normalized duplicates never overwrite a phrase', async () => {
  const owner = await client();
  for (const args of [
    { phrase: 'Hello', meaning: 'Hi' }, { pair: 'en-de', phrase: 'Hello', meaning: 'Hi' },
    { pair: 'nl-en', phrase: ' ', meaning: 'Hi' }, { pair: 'nl-en', phrase: 'x'.repeat(501), meaning: 'Hi' },
    { pair: 'nl-en', phrase: 'Hi', meaning: 'x'.repeat(501) },
    { pair: 'nl-en', phrase: 'Hi', meaning: 'Hello', arbitrary: 'ignored?' }
  ]) {
    const response = await call(owner, 'add_entry', args);
    assert.equal(response.isError, true);
  }
  await call(owner, 'add_entry', { pair: 'nl-en', phrase: 'Goedemorgen', meaning: 'Good morning' });
  const duplicate = await call(owner, 'add_entry', { pair: 'nl-en', phrase: 'ＧＯＥＤＥＭＯＲＧＥＮ', meaning: 'Changed' });
  assert.equal(duplicate.isError, true);
  assert.equal(JSON.parse(duplicate.content[0].text).code, 'DUPLICATE_ENTRY');
  assert.equal(await Model.countDocuments(), 1);
  assert.equal((await Model.findOne()).meaning, 'Good morning');
});

test('concurrent duplicate saves produce exactly one entry', async () => {
  const owner = await client();
  const other = await client();
  const args = { pair: 'de-en', phrase: 'Guten Morgen', meaning: 'Good morning' };
  const results = await Promise.all([call(owner, 'add_entry', args), call(other, 'add_entry', args)]);
  assert.equal(results.filter(row => row.isError).length, 1);
  assert.equal(await Model.countDocuments(), 1);
});

test('search respects pagination, pair boundaries, legacy records and argument limits', async () => {
  await Model.collection.insertOne({ phrase: 'Legacy', indonesian: 'Old meaning' });
  const service = require('../service/SentencesService');
  await service.addBulkSentences(Array.from({ length: 21 }, (_, index) => ({ phrase: `Phrase ${index}`, meaning: 'Test' })), 'nl-en');
  const owner = await client();
  const second = await call(owner, 'search_entries', { pair: 'nl-en', page: 2 });
  assert.equal(second.structuredContent.entries.length, 1);
  assert.equal(second.structuredContent.total, 21);
  const old = await call(owner, 'search_entries', { pair: 'en-id', query: 'Old meaning' });
  assert.equal(old.structuredContent.entries[0].meaning, 'Old meaning');
  assert.equal(old.structuredContent.entries[0].createdAt, null);
  for (const args of [{ pair: 'nl-en', page: 0 }, { pair: 'nl-en', page: 1.5 }, { pair: 'nl-en', query: 'x'.repeat(101) }]) {
    assert.equal((await call(owner, 'search_entries', args)).isError, true);
  }
});

test('legacy Streamable HTTP clients can initialize, list and save', async () => {
  const token = await accessToken();
  const initialized = await post(legacy('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'legacy-test', version: '1' } }), token);
  assert.equal(initialized.status, 200);
  const listed = await post(legacy('tools/list', {}), token);
  assert.equal(listed.status, 200);
  assert.match(await listed.text(), /add_entry/);
  const saved = await post(legacy('tools/call', { name: 'add_entry', arguments: { pair: 'nl-en', phrase: 'Dag', meaning: 'Bye' } }), token);
  assert.equal(saved.status, 200);
  assert.equal(await Model.countDocuments(), 1);
  const denied = await post(legacy('tools/call', { name: 'add_entry', arguments: { pair: 'nl-en', phrase: 'Unauthorized', meaning: 'No' } }), await accessToken({ scope: 'phrases:read' }));
  assert.equal(denied.status, 403);
  assert.equal(await Model.countDocuments(), 1);
});

test('tool failures never expose database details and unique-index conflicts use duplicate errors', async () => {
  const failure = new Error('private database connection information');
  let simulated = failure;
  const failing = createApp({
    service: { addNewSentence: async () => { throw simulated; } },
    mcp: { settings, ...provider }
  });
  const original = app;
  app = failing;
  try {
    const owner = await client();
    const args = { pair: 'nl-en', phrase: 'Dag', meaning: 'Bye' };
    const failed = await call(owner, 'add_entry', args);
    assert.equal(failed.isError, true);
    assert.equal(JSON.parse(failed.content[0].text).code, 'INTERNAL_ERROR');
    assert.doesNotMatch(JSON.stringify(failed), /private database/);
    simulated = Object.assign(new Error('database duplicate key details'), { code: 11000 });
    const duplicate = await call(owner, 'add_entry', args);
    assert.equal(JSON.parse(duplicate.content[0].text).code, 'DUPLICATE_ENTRY');
    await owner.close();
    clients.delete(owner);
  } finally { app = original; await failing.locals.closeMcp(); }
});

test('transport rejects bad host, cross-origin requests, invalid JSON and large bodies', async () => {
  await request(app).post('/mcp').set('Host', 'evil.example').expect(403);
  const token = await accessToken();
  const blocked = await fetch(settings.publicUrl, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
  assert.equal(blocked.status, 403);
  const allowed = await fetch(settings.publicUrl, { method: 'OPTIONS', headers: { Origin: settings.publicUrl.origin } });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), settings.publicUrl.origin);
  assert.equal((await post('{invalid', token)).status, 400);
  assert.equal((await post(JSON.stringify({ payload: 'x'.repeat(17000) }), token)).status, 413);
  const working = await client();
  assert.equal((await call(working, 'list_language_pairs')).structuredContent.pairs.length, 4);
});

test('MCP endpoint rate limits repeated requests', async () => {
  const limited = createApp({ mcp: { settings, ...provider, requestLimit: 2 } });
  try {
    for (let index = 0; index < 2; index++) await request(limited).post('/mcp').expect(401);
    await request(limited).post('/mcp').expect(429);
  } finally { await limited.locals.closeMcp(); }
});
