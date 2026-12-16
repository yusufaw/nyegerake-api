'use strict';
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { createMcpHandler } = require('@modelcontextprotocol/server');
const { toNodeHandler } = require('@modelcontextprotocol/node');
const { mcpAuthMetadataRouter, requireBearerAuth, hostHeaderValidation, getOAuthProtectedResourceMetadataUrl } = require('@modelcontextprotocol/express');
const { createPhraseMcpServer } = require('../lib/mcp');
const { SCOPES } = require('../lib/mcpAuth');

function createMcpRouter({ settings, metadata, verifier, service, requestLimit = 120 }) {
  const router = express.Router();
  const handler = createMcpHandler(() => createPhraseMcpServer(service), {
    legacy: 'stateless', maxRequestBodySize: 16384,
    onerror: error => console.error('MCP protocol failed:', error.name)
  });
  const nodeHandler = toNodeHandler(handler, { maxRequestBodySize: 16384 });
  router.use((req, res, next) => {
    if (!['/mcp', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server'].includes(req.path.replace(/\/$/, ''))) return next('router');
    next();
  });
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.use(hostHeaderValidation([settings.publicUrl.hostname]));
  router.use(mcpAuthMetadataRouter({
    oauthMetadata: metadata, resourceServerUrl: settings.publicUrl, scopesSupported: SCOPES,
    resourceName: 'Nyegerake phrase libraries',
    dangerouslyAllowInsecureIssuerUrl: !settings.production && settings.issuer.startsWith('http:')
  }));
  router.all('/mcp', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin !== undefined && !settings.allowedOrigins.includes(origin)) {
      return res.status(403).json({ error: 'Origin is not allowed.' });
    }
    if (origin) {
      res.set('Access-Control-Allow-Origin', origin);
      res.vary('Origin');
      res.set('Access-Control-Expose-Headers', 'WWW-Authenticate, MCP-Protocol-Version');
    }
    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID');
      return res.status(204).end();
    }
    next();
  }, rateLimit({
    windowMs: 60000, limit: requestLimit, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: 'Too many MCP requests. Try again shortly.' })
  }), requireBearerAuth({
    verifier, requiredScopes: ['phrases:read'], expectedResource: settings.publicUrl,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(settings.publicUrl)
  }), (req, res, next) => { nodeHandler(req, res).catch(next); });
  return { router, close: () => handler.close() };
}
module.exports = { createMcpRouter };
