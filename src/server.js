const path = require('path');
const express = require('express');
const config = require('./config');
const { open } = require('./db');
const lib = require('./library');
const auth = require('./auth');

function createApp(db) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use(auth.loadUser(db));

  // Settle any expiries before answering, so nobody ever sees stale access.
  app.use('/api', (_req, _res, next) => {
    lib.sweep(db);
    next();
  });

  const id = (req, key = 'id') => Number(req.params[key]);

  // ---- Auth ----
  app.post('/api/register', (req, res) => {
    const user = auth.register(db, req.body);
    auth.startSession(db, res, user.id);
    res.status(201).json(auth.publicUser(user));
  });
  app.post('/api/login', (req, res) => {
    const user = auth.login(db, req.body);
    auth.startSession(db, res, user.id);
    res.json(auth.publicUser(user));
  });
  app.post('/api/logout', (req, res) => {
    auth.endSession(db, req, res);
    res.status(204).end();
  });
  app.get('/api/me', (req, res) => {
    if (!req.user) return res.json(null);
    res.json({
      ...auth.publicUser(req.user),
      loanHours: config.LOAN_MS / 3_600_000,
      pickupHours: config.HOLD_PICKUP_MS / 3_600_000,
    });
  });

  app.use('/api', auth.requireUser);

  // ---- Catalogue ----
  app.get('/api/catalogue', (req, res) => {
    const { q, course, topic } = req.query;
    res.json({ sets: lib.listCatalogue(db, req.user.id, { q, course, topic }), facets: lib.facets(db) });
  });
  app.post('/api/sets', (req, res) => res.status(201).json(lib.createSet(db, req.user.id, req.body)));
  app.get('/api/sets/:id', (req, res) => res.json(lib.setDetail(db, req.user.id, id(req))));
  app.patch('/api/sets/:id', (req, res) => res.json(lib.updateSet(db, req.user.id, id(req), req.body)));
  app.delete('/api/sets/:id', (req, res) => {
    lib.deleteSet(db, req.user.id, id(req));
    res.status(204).end();
  });

  // ---- Notes inside a set (owner only) ----
  app.post('/api/sets/:id/notes', (req, res) => res.status(201).json(lib.addNote(db, req.user.id, id(req), req.body)));
  app.put('/api/notes/:id', (req, res) => res.json(lib.updateNote(db, req.user.id, id(req), req.body)));
  app.delete('/api/notes/:id', (req, res) => {
    lib.deleteNote(db, req.user.id, id(req));
    res.status(204).end();
  });

  // ---- Circulation ----
  app.post('/api/sets/:id/checkout', (req, res) => res.status(201).json(lib.checkout(db, req.user.id, id(req))));
  app.post('/api/sets/:id/return', (req, res) => {
    lib.returnLoan(db, req.user.id, id(req));
    res.status(204).end();
  });
  app.post('/api/sets/:id/renew', (req, res) => res.json(lib.renew(db, req.user.id, id(req))));
  app.post('/api/sets/:id/hold', (req, res) => res.status(201).json(lib.placeHold(db, req.user.id, id(req))));
  app.delete('/api/sets/:id/hold', (req, res) => {
    lib.cancelHold(db, req.user.id, id(req));
    res.status(204).end();
  });
  app.get('/api/shelf', (req, res) => res.json(lib.myShelf(db, req.user.id)));

  // ---- Notifications ----
  app.get('/api/notifications', (req, res) => {
    const items = db
      .prepare(
        `SELECT id, set_id AS setId, kind, message, created_at AS createdAt, read_at AS readAt
         FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`
      )
      .all(req.user.id);
    res.json({ items, unread: items.filter((n) => !n.readAt).length });
  });
  app.post('/api/notifications/read', (req, res) => {
    db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(Date.now(), req.user.id);
    res.status(204).end();
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof lib.LibraryError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  });

  return app;
}

if (require.main === module) {
  const db = open(config.DB_PATH);
  // Background sweep so expiries and hold notifications happen even when nobody is browsing.
  setInterval(() => lib.sweep(db), config.SWEEP_INTERVAL_MS).unref();
  createApp(db).listen(config.PORT, () => {
    console.log(`NoteShelf running at http://localhost:${config.PORT}`);
  });
}

module.exports = { createApp };
