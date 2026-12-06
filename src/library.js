// Circulation rules: catalogue, loans, holds and the waitlist.
// Every function takes `now` so the clock can be controlled in tests.
const config = require('./config');

class LibraryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function notify(db, userId, setId, kind, message, now) {
  db.prepare(
    'INSERT INTO notifications (user_id, set_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(userId, setId, kind, message, now);
}

function getSetRow(db, setId) {
  const set = db.prepare('SELECT * FROM note_sets WHERE id = ?').get(setId);
  if (!set) throw new LibraryError(404, 'Note set not found');
  return set;
}

// Copies not on loan and not reserved for someone collecting a hold.
function availableCopies(db, set) {
  const { loans } = db
    .prepare("SELECT COUNT(*) AS loans FROM loans WHERE set_id = ? AND status = 'active'")
    .get(set.id);
  const { ready } = db
    .prepare("SELECT COUNT(*) AS ready FROM holds WHERE set_id = ? AND status = 'ready'")
    .get(set.id);
  return set.copies - loans - ready;
}

// Hand freed copies to the front of the waitlist, oldest hold first.
function advanceQueue(db, setId, now) {
  const set = getSetRow(db, setId);
  let free = availableCopies(db, set);
  const nextHold = db.prepare(
    "SELECT * FROM holds WHERE set_id = ? AND status = 'waiting' ORDER BY placed_at, id LIMIT 1"
  );
  while (free > 0) {
    const hold = nextHold.get(setId);
    if (!hold) break;
    const pickupBy = now + config.HOLD_PICKUP_MS;
    db.prepare("UPDATE holds SET status = 'ready', ready_at = ?, pickup_by = ? WHERE id = ?").run(
      now,
      pickupBy,
      hold.id
    );
    notify(
      db,
      hold.user_id,
      setId,
      'hold_ready',
      `Your hold on "${set.title}" is ready. Check it out before ${new Date(pickupBy).toLocaleString()}.`,
      now
    );
    free--;
  }
}

// Expire overdue loans and uncollected holds, then refill from the waitlists.
// Called on every request and on a timer, so expiry needs no manual action.
const sweep = (db, now = Date.now()) =>
  db.transaction(() => {
    const touched = new Set();

    const overdue = db
      .prepare(
        `SELECT l.*, s.title FROM loans l JOIN note_sets s ON s.id = l.set_id
         WHERE l.status = 'active' AND l.due_at <= ?`
      )
      .all(now);
    for (const loan of overdue) {
      db.prepare("UPDATE loans SET status = 'expired', ended_at = due_at WHERE id = ?").run(loan.id);
      notify(db, loan.borrower_id, loan.set_id, 'loan_expired', `Your loan of "${loan.title}" has expired.`, now);
      touched.add(loan.set_id);
    }

    const lapsed = db
      .prepare(
        `SELECT h.*, s.title FROM holds h JOIN note_sets s ON s.id = h.set_id
         WHERE h.status = 'ready' AND h.pickup_by <= ?`
      )
      .all(now);
    for (const hold of lapsed) {
      db.prepare("UPDATE holds SET status = 'lapsed', ended_at = ? WHERE id = ?").run(now, hold.id);
      notify(
        db,
        hold.user_id,
        hold.set_id,
        'hold_lapsed',
        `Your hold on "${hold.title}" lapsed because it wasn't collected in time.`,
        now
      );
      touched.add(hold.set_id);
    }

    for (const { set_id } of db.prepare("SELECT DISTINCT set_id FROM holds WHERE status = 'waiting'").all()) {
      touched.add(set_id);
    }
    for (const setId of touched) advanceQueue(db, setId, now);
  })();

function activeLoan(db, userId, setId) {
  return db
    .prepare("SELECT * FROM loans WHERE set_id = ? AND borrower_id = ? AND status = 'active'")
    .get(setId, userId);
}

function openHold(db, userId, setId) {
  return db
    .prepare("SELECT * FROM holds WHERE set_id = ? AND user_id = ? AND status IN ('waiting', 'ready')")
    .get(setId, userId);
}

function holdPosition(db, hold) {
  if (hold.status === 'ready') return 0;
  const { ahead } = db
    .prepare(
      `SELECT COUNT(*) AS ahead FROM holds WHERE set_id = ? AND status = 'waiting'
       AND (placed_at < ? OR (placed_at = ? AND id < ?))`
    )
    .get(hold.set_id, hold.placed_at, hold.placed_at, hold.id);
  return ahead + 1;
}

function canRead(db, userId, setId, now = Date.now()) {
  const set = getSetRow(db, setId);
  if (set.owner_id === userId) return true;
  const loan = activeLoan(db, userId, setId);
  return Boolean(loan && loan.due_at > now);
}

// ---- Circulation actions ----

const checkout = (db, userId, setId, now = Date.now()) =>
  db.transaction(() => {
    const set = getSetRow(db, setId);
    if (set.owner_id === userId) throw new LibraryError(400, 'You own this set, no need to borrow it');
    if (activeLoan(db, userId, setId)) throw new LibraryError(409, 'You already have this set checked out');

    const hold = openHold(db, userId, setId);
    if (hold && hold.status === 'ready') {
      db.prepare("UPDATE holds SET status = 'fulfilled', ended_at = ? WHERE id = ?").run(now, hold.id);
    } else if (availableCopies(db, set) <= 0) {
      throw new LibraryError(409, hold ? 'You are still on the waitlist' : 'All copies are out. Place a hold to join the waitlist.');
    } else if (hold) {
      // A copy is free and this person was waiting: let them skip straight to borrowing.
      db.prepare("UPDATE holds SET status = 'fulfilled', ended_at = ? WHERE id = ?").run(now, hold.id);
    }

    const dueAt = now + config.LOAN_MS;
    const { lastInsertRowid } = db
      .prepare('INSERT INTO loans (set_id, borrower_id, checked_out_at, due_at) VALUES (?, ?, ?, ?)')
      .run(setId, userId, now, dueAt);
    return db.prepare('SELECT * FROM loans WHERE id = ?').get(lastInsertRowid);
  })();

const returnLoan = (db, userId, setId, now = Date.now()) =>
  db.transaction(() => {
    const loan = activeLoan(db, userId, setId);
    if (!loan) throw new LibraryError(404, 'You do not have this set checked out');
    db.prepare("UPDATE loans SET status = 'returned', ended_at = ? WHERE id = ?").run(now, loan.id);
    advanceQueue(db, setId, now);
  })();

const renew = (db, userId, setId, now = Date.now()) =>
  db.transaction(() => {
    const loan = activeLoan(db, userId, setId);
    if (!loan) throw new LibraryError(404, 'You do not have this set checked out');
    if (loan.renewals >= config.MAX_RENEWALS) throw new LibraryError(409, 'Renewal limit reached');
    const { waiting } = db
      .prepare("SELECT COUNT(*) AS waiting FROM holds WHERE set_id = ? AND status = 'waiting'")
      .get(setId);
    if (waiting > 0) throw new LibraryError(409, 'Someone is waiting for this set, so it cannot be renewed');
    const dueAt = now + config.LOAN_MS;
    db.prepare('UPDATE loans SET due_at = ?, renewals = renewals + 1 WHERE id = ?').run(dueAt, loan.id);
    return { ...loan, due_at: dueAt, renewals: loan.renewals + 1 };
  })();

const placeHold = (db, userId, setId, now = Date.now()) =>
  db.transaction(() => {
    const set = getSetRow(db, setId);
    if (set.owner_id === userId) throw new LibraryError(400, 'You own this set');
    if (activeLoan(db, userId, setId)) throw new LibraryError(409, 'You already have this set checked out');
    if (openHold(db, userId, setId)) throw new LibraryError(409, 'You already have a hold on this set');
    if (availableCopies(db, set) > 0) throw new LibraryError(409, 'A copy is available, just check it out');
    const { lastInsertRowid } = db
      .prepare('INSERT INTO holds (set_id, user_id, placed_at) VALUES (?, ?, ?)')
      .run(setId, userId, now);
    const hold = db.prepare('SELECT * FROM holds WHERE id = ?').get(lastInsertRowid);
    return { ...hold, position: holdPosition(db, hold) };
  })();

const cancelHold = (db, userId, setId, now = Date.now()) =>
  db.transaction(() => {
    const hold = openHold(db, userId, setId);
    if (!hold) throw new LibraryError(404, 'You have no hold on this set');
    db.prepare("UPDATE holds SET status = 'cancelled', ended_at = ? WHERE id = ?").run(now, hold.id);
    if (hold.status === 'ready') advanceQueue(db, setId, now);
  })();

// ---- Owner actions ----

function cleanSetFields(fields) {
  const out = {};
  for (const key of ['title', 'course', 'topic', 'description']) {
    if (fields[key] !== undefined) out[key] = String(fields[key]).trim();
  }
  if (fields.copies !== undefined) {
    const copies = Number(fields.copies);
    if (!Number.isInteger(copies) || copies < 1 || copies > 50) {
      throw new LibraryError(400, 'Copies must be a whole number from 1 to 50');
    }
    out.copies = copies;
  }
  for (const key of ['title', 'course', 'topic']) {
    if (out[key] === '') throw new LibraryError(400, `${key[0].toUpperCase() + key.slice(1)} is required`);
  }
  return out;
}

function createSet(db, ownerId, fields, now = Date.now()) {
  const f = cleanSetFields(fields);
  if (!f.title || !f.course || !f.topic) throw new LibraryError(400, 'Title, course and topic are required');
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO note_sets (owner_id, title, course, topic, description, copies, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(ownerId, f.title, f.course, f.topic, f.description || '', f.copies || 1, now);
  return getSetRow(db, lastInsertRowid);
}

function requireOwner(db, userId, setId) {
  const set = getSetRow(db, setId);
  if (set.owner_id !== userId) throw new LibraryError(403, 'Only the owner can change this set');
  return set;
}

const updateSet = (db, userId, setId, fields, now = Date.now()) =>
  db.transaction(() => {
    requireOwner(db, userId, setId);
    const f = cleanSetFields(fields);
    const keys = Object.keys(f);
    if (keys.length) {
      db.prepare(`UPDATE note_sets SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({
        ...f,
        id: setId,
      });
    }
    // Extra copies may let waiting friends in straight away.
    advanceQueue(db, setId, now);
    return getSetRow(db, setId);
  })();

function deleteSet(db, userId, setId) {
  requireOwner(db, userId, setId);
  db.prepare('DELETE FROM note_sets WHERE id = ?').run(setId);
}

function cleanNote(fields) {
  const title = String(fields.title || '').trim();
  const body = String(fields.body || '');
  if (!title) throw new LibraryError(400, 'Note title is required');
  return { title, body };
}

function addNote(db, userId, setId, fields, now = Date.now()) {
  requireOwner(db, userId, setId);
  const { title, body } = cleanNote(fields);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO notes (set_id, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(setId, title, body, now, now);
  return db.prepare('SELECT * FROM notes WHERE id = ?').get(lastInsertRowid);
}

function noteOwnedBy(db, userId, noteId) {
  const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(noteId);
  if (!note) throw new LibraryError(404, 'Note not found');
  requireOwner(db, userId, note.set_id);
  return note;
}

function updateNote(db, userId, noteId, fields, now = Date.now()) {
  noteOwnedBy(db, userId, noteId);
  const { title, body } = cleanNote(fields);
  db.prepare('UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = ?').run(title, body, now, noteId);
  return db.prepare('SELECT * FROM notes WHERE id = ?').get(noteId);
}

function deleteNote(db, userId, noteId) {
  noteOwnedBy(db, userId, noteId);
  db.prepare('DELETE FROM notes WHERE id = ?').run(noteId);
}

// ---- Read models for the UI ----

// Summary of a set as seen by `userId`: availability plus their own relationship to it.
function describeSet(db, set, userId) {
  const loans = db
    .prepare("SELECT due_at FROM loans WHERE set_id = ? AND status = 'active' ORDER BY due_at")
    .all(set.id);
  const { ready } = db
    .prepare("SELECT COUNT(*) AS ready FROM holds WHERE set_id = ? AND status = 'ready'")
    .get(set.id);
  const { waiting } = db
    .prepare("SELECT COUNT(*) AS waiting FROM holds WHERE set_id = ? AND status = 'waiting'")
    .get(set.id);
  const { noteCount } = db.prepare('SELECT COUNT(*) AS noteCount FROM notes WHERE set_id = ?').get(set.id);
  const owner = db.prepare('SELECT name FROM users WHERE id = ?').get(set.owner_id);

  let mine = { relation: 'none' };
  if (set.owner_id === userId) {
    mine = { relation: 'owner' };
  } else {
    const loan = activeLoan(db, userId, set.id);
    const hold = openHold(db, userId, set.id);
    if (loan) {
      mine = {
        relation: 'borrowing',
        dueAt: loan.due_at,
        renewals: loan.renewals,
        canRenew: loan.renewals < config.MAX_RENEWALS && waiting === 0,
      };
    } else if (hold && hold.status === 'ready') {
      mine = { relation: 'ready', pickupBy: hold.pickup_by };
    } else if (hold) {
      mine = { relation: 'waiting', position: holdPosition(db, hold) };
    }
  }

  return {
    id: set.id,
    title: set.title,
    course: set.course,
    topic: set.topic,
    description: set.description,
    copies: set.copies,
    ownerId: set.owner_id,
    ownerName: owner ? owner.name : 'Unknown',
    createdAt: set.created_at,
    noteCount,
    onLoan: loans.length,
    reserved: ready,
    waiting,
    available: Math.max(0, set.copies - loans.length - ready),
    nextReturn: loans.length ? loans[0].due_at : null,
    mine,
  };
}

function listCatalogue(db, userId, { q, course, topic } = {}) {
  const where = [];
  const params = {};
  if (course) {
    where.push('course = @course');
    params.course = course;
  }
  if (topic) {
    where.push('topic = @topic');
    params.topic = topic;
  }
  if (q) {
    where.push(
      `(title LIKE @q OR description LIKE @q OR course LIKE @q OR topic LIKE @q
        OR id IN (SELECT set_id FROM notes WHERE title LIKE @q))`
    );
    params.q = `%${q}%`;
  }
  const sql = `SELECT * FROM note_sets ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY course COLLATE NOCASE, topic COLLATE NOCASE, title COLLATE NOCASE`;
  return db.prepare(sql).all(params).map((s) => describeSet(db, s, userId));
}

function facets(db) {
  const rows = db
    .prepare('SELECT course, topic, COUNT(*) AS n FROM note_sets GROUP BY course, topic ORDER BY course, topic')
    .all();
  const courses = {};
  for (const r of rows) (courses[r.course] = courses[r.course] || []).push({ topic: r.topic, count: r.n });
  return courses;
}

function setDetail(db, userId, setId, now = Date.now()) {
  const set = getSetRow(db, setId);
  const summary = describeSet(db, set, userId);
  const readable = canRead(db, userId, setId, now);
  const notes = db
    .prepare(
      `SELECT id, title, ${readable ? 'body,' : ''} created_at AS createdAt, updated_at AS updatedAt
       FROM notes WHERE set_id = ? ORDER BY created_at, id`
    )
    .all(setId);
  const detail = { ...summary, readable, notes };
  if (set.owner_id === userId) {
    detail.circulation = {
      loans: db
        .prepare(
          `SELECT u.name, l.checked_out_at AS checkedOutAt, l.due_at AS dueAt FROM loans l
           JOIN users u ON u.id = l.borrower_id WHERE l.set_id = ? AND l.status = 'active' ORDER BY l.due_at`
        )
        .all(setId),
      holds: db
        .prepare(
          `SELECT u.name, h.status, h.placed_at AS placedAt, h.pickup_by AS pickupBy FROM holds h
           JOIN users u ON u.id = h.user_id WHERE h.set_id = ? AND h.status IN ('waiting', 'ready')
           ORDER BY h.status = 'ready' DESC, h.placed_at, h.id`
        )
        .all(setId),
    };
  }
  return detail;
}

function myShelf(db, userId) {
  const byId = (id) => describeSet(db, getSetRow(db, id), userId);
  const loans = db
    .prepare("SELECT set_id FROM loans WHERE borrower_id = ? AND status = 'active' ORDER BY due_at")
    .all(userId)
    .map((r) => byId(r.set_id));
  const holds = db
    .prepare(
      `SELECT set_id FROM holds WHERE user_id = ? AND status IN ('waiting', 'ready')
       ORDER BY status = 'ready' DESC, placed_at`
    )
    .all(userId)
    .map((r) => byId(r.set_id));
  const owned = db
    .prepare('SELECT id FROM note_sets WHERE owner_id = ? ORDER BY created_at DESC')
    .all(userId)
    .map((r) => byId(r.id));
  const history = db
    .prepare(
      `SELECT l.set_id AS setId, s.title, s.course, l.checked_out_at AS checkedOutAt, l.ended_at AS endedAt, l.status
       FROM loans l JOIN note_sets s ON s.id = l.set_id
       WHERE l.borrower_id = ? AND l.status != 'active' ORDER BY l.ended_at DESC LIMIT 20`
    )
    .all(userId);
  return { loans, holds, owned, history };
}

module.exports = {
  LibraryError,
  sweep,
  canRead,
  checkout,
  returnLoan,
  renew,
  placeHold,
  cancelHold,
  createSet,
  updateSet,
  deleteSet,
  addNote,
  updateNote,
  deleteNote,
  listCatalogue,
  facets,
  setDetail,
  myShelf,
};
