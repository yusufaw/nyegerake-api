'use strict';
const express = require('express');
const crypto = require('node:crypto');
const { rateLimit } = require('express-rate-limit');
const { verifyPassword, safeEqual } = require('../lib/auth');
const { FLAGS, PAIRS, InputError, getPair, validatePhrase, parseBulk } = require('../lib/phrases');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const saveSession = req => new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
const regenerate = req => new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
const friendlyError = error => {
  if (error instanceof InputError) return error.message;
  if (error.code === 11000) return 'A phrase already exists in this language pair. Review the list before retrying.';
  if (error.name === 'ValidationError') return 'Check the phrase and meaning, then try again.';
  throw error;
};
module.exports = function createAdminRouter({ service, auth, loginLimit }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    req.session.csrf ||= crypto.randomBytes(32).toString('hex');
    res.locals.csrf = req.session.csrf;
    res.locals.authenticated = req.session.admin === auth.username;
    res.locals.pairs = PAIRS;
    res.locals.flags = FLAGS;
    next();
  });
  router.use((req, res, next) => {
    if (req.method === 'POST' && !safeEqual(req.body._csrf, req.session.csrf)) {
      return res.status(403).render('admin/error', { title: 'Please reload the page', message: 'Your form has expired. Reload the page and try again.' });
    }
    next();
  });
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, limit: loginLimit, standardHeaders: 'draft-7', legacyHeaders: false,
    skipSuccessfulRequests: true,
    handler: (req, res) => res.status(429).render('admin/login', { title: 'Sign in', error: 'Too many attempts. Try again in 15 minutes.', username: req.body.username || '' })
  });
  router.get('/login', (req, res) => {
    if (res.locals.authenticated) return res.redirect('/admin');
    res.render('admin/login', { title: 'Sign in', error: '', username: '' });
  });
  router.post('/login', loginLimiter, wrap(async (req, res) => {
    const passwordMatches = await verifyPassword(req.body.password, auth.passwordHash);
    if (!safeEqual(req.body.username, auth.username) || !passwordMatches) {
      return res.status(401).render('admin/login', { title: 'Sign in', error: 'The username or password is incorrect.', username: typeof req.body.username === 'string' ? req.body.username : '' });
    }
    await regenerate(req);
    req.session.admin = auth.username;
    req.session.csrf = crypto.randomBytes(32).toString('hex');
    await saveSession(req);
    res.redirect(303, '/admin');
  }));
  router.use((req, res, next) => res.locals.authenticated ? next() : res.redirect(303, '/admin/login'));
  router.post('/logout', wrap(async (req, res) => {
    await new Promise((resolve, reject) => req.session.destroy(error => error ? reject(error) : resolve()));
    res.clearCookie('nyegerake.sid', { path: '/admin' });
    res.redirect(303, '/admin/login');
  }));
  router.use((req, res, next) => {
    try {
      req.pair = getPair(req.method === 'POST' ? req.body.pair : req.query.pair);
      res.locals.pair = req.pair;
      next();
    } catch (error) {
      res.status(400).render('admin/error', { title: 'Unknown language pair', message: error.message });
    }
  });
  const pairUrl = req => `/admin?pair=${req.pair.id}`;
  router.get('/', wrap(async (req, res) => {
    const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
    const listing = await service.listSentences(req.pair.id, search, page);
    const counts = await Promise.all(PAIRS.map(async pair => ({ ...pair, count: (await service.listSentences(pair.id, '', 1)).total })));
    const message = req.session.notice || '';
    delete req.session.notice;
    res.render('admin/dashboard', { title: 'Phrase library', ...listing, counts, search, message });
  }));
  router.get('/new', (req, res) => res.render('admin/form', { title: 'Add a phrase', entry: { phrase: '', meaning: '' }, editing: false, error: '', again: true, message: req.query.saved === '1' ? 'Phrase saved. Ready for the next one.' : '' }));
  router.post('/new', wrap(async (req, res) => {
    try {
      await service.addNewSentence(validatePhrase(req.body, req.pair.id), req.pair.id);
      if (req.body.again === '1') return res.redirect(303, `/admin/new?pair=${req.pair.id}&saved=1`);
      req.session.notice = 'Phrase added.';
      await saveSession(req);
      res.redirect(303, pairUrl(req));
    } catch (error) {
      res.status(400).render('admin/form', { title: 'Add a phrase', entry: req.body, editing: false, error: friendlyError(error), again: req.body.again === '1', message: '' });
    }
  }));
  router.get('/bulk', (req, res) => res.render('admin/bulk', { title: 'Add in bulk', text: '', preview: null, error: '' }));
  router.post('/bulk/preview', wrap(async (req, res) => {
    try {
      if (req.body.edit === '1') return res.render('admin/bulk', { title: 'Add in bulk', text: req.body.text || '', preview: null, error: '' });
      const preview = parseBulk(req.body.text, req.pair.id);
      await service.assertNoDuplicates(preview, req.pair.id);
      res.render('admin/bulk', { title: 'Review your phrases', text: req.body.text, preview, error: '' });
    } catch (error) {
      res.status(400).render('admin/bulk', { title: 'Add in bulk', text: req.body.text || '', preview: null, error: friendlyError(error) });
    }
  }));
  router.post('/bulk/save', wrap(async (req, res) => {
    try {
      // Revalidate on save: the preview is not a trusted source of data.
      const entries = parseBulk(req.body.text, req.pair.id);
      await service.addBulkSentences(entries, req.pair.id);
      req.session.notice = `${entries.length} phrases added.`;
      await saveSession(req);
      res.redirect(303, pairUrl(req));
    } catch (error) {
      res.status(400).render('admin/bulk', { title: 'Add in bulk', text: req.body.text || '', preview: null, error: friendlyError(error) });
    }
  }));
  router.get('/:id/edit', wrap(async (req, res) => {
    const entry = await service.getById(req.params.id, req.pair.id);
    if (!entry) return res.status(404).render('admin/error', { title: 'Phrase not found', message: 'This phrase may have been deleted or belongs to a different language pair.' });
    res.render('admin/form', { title: 'Edit phrase', entry, editing: true, error: '', again: false, message: '' });
  }));
  router.post('/:id/edit', wrap(async (req, res) => {
    try {
      const entry = await service.updateSentence(req.params.id, validatePhrase(req.body, req.pair.id), req.pair.id);
      if (!entry) return res.status(404).render('admin/error', { title: 'Phrase not found', message: 'This phrase no longer exists in this language pair.' });
      req.session.notice = 'Phrase updated.';
      await saveSession(req);
      res.redirect(303, pairUrl(req));
    } catch (error) {
      res.status(400).render('admin/form', { title: 'Edit phrase', entry: { ...req.body, _id: req.params.id }, editing: true, error: friendlyError(error), again: false, message: '' });
    }
  }));
  router.get('/:id/delete', wrap(async (req, res) => {
    const entry = await service.getById(req.params.id, req.pair.id);
    if (!entry) return res.status(404).render('admin/error', { title: 'Phrase not found', message: 'This phrase no longer exists in this language pair.' });
    res.render('admin/delete', { title: 'Delete phrase?', entry });
  }));
  router.post('/:id/delete', wrap(async (req, res) => {
    const removed = await service.removeSentence(req.params.id, req.pair.id);
    if (!removed) return res.status(404).render('admin/error', { title: 'Phrase not found', message: 'This phrase no longer exists in this language pair.' });
    req.session.notice = 'Phrase deleted.';
    await saveSession(req);
    res.redirect(303, pairUrl(req));
  }));
  return router;
};
