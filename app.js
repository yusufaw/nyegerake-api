'use strict';
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const createAdminRouter = require('./routes/admin');
const defaultService = require('./service/SentencesService');
const { createMcpRouter } = require('./routes/mcp');
function createApp({ service = defaultService, auth = null, sessionStore, production = false, trustProxy = false, loginLimit = 10, mcp = null } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.use(helmet({ strictTransportSecurity: production ? undefined : false, contentSecurityPolicy: { directives: { 'upgrade-insecure-requests': production ? [] : null } } }));
  app.use('/admin/assets', express.static(path.join(__dirname, 'public/admin'), { maxAge: '1h' }));
  if (mcp) {
    const runtime = createMcpRouter({ ...mcp, service });
    app.use(runtime.router);
    app.locals.closeMcp = runtime.close;
  }
  app.get('/', (req, res) => res.type('text').send('nyegerake service is running'));
  app.get('/privacy', (req, res) => res.sendFile(path.join(__dirname, 'public/privacy.html')));
  app.get('/today', async (req, res, next) => {
    try {
      const [row] = await service.getOneSentence('en-id');
      if (!row) return res.status(404).json({ error: 'No phrases available.' });
      res.json({ phrase: row.phrase, indonesian: row.meaning });
    } catch (error) { next(error); }
  });
  if (auth) {
    if (!sessionStore) throw new Error('The admin requires an explicit session store.');
    app.use('/admin', express.urlencoded({ extended: false, limit: '128kb', parameterLimit: 20 }), session({
      name: 'nyegerake.sid', secret: auth.secret, store: sessionStore,
      resave: false, saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax', secure: production, maxAge: 12 * 60 * 60 * 1000, path: '/admin' }
    }), createAdminRouter({ service, auth, loginLimit }));
  } else {
    app.use('/admin', (req, res) => res.status(503).type('text').send('Admin is disabled. Configure the admin credentials and session secret to enable it.'));
  }
  app.use((req, res) => res.status(404).type('text').send('Page not found.'));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    console.error('Request failed:', error.name);
    if (req.path.startsWith('/admin')) return res.status(error.status || 500).render('admin/error', { title: 'Something went wrong', authenticated: false, csrf: '', message: error.status === 413 ? 'This submission is too large. Paste up to 100 phrases at a time.' : 'Unable to complete this request. Please go back and try again.' });
    res.status(500).json({ error: 'Unable to complete this request.' });
  });
  return app;
}
module.exports = { createApp };
