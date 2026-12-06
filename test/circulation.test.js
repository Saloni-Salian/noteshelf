const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const lib = require('../src/library');
const config = require('../src/config');

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 0, 1);

function setup(copies = 1) {
  const db = open(':memory:');
  const user = (name) =>
    Number(
      db
        .prepare('INSERT INTO users (name, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
        .run(name, `${name}@test.dev`, 'x', T0).lastInsertRowid
    );
  const owner = user('owner');
  const amy = user('amy');
  const ben = user('ben');
  const cal = user('cal');
  const set = lib.createSet(db, owner, { title: 'Week 1', course: 'CS101', topic: 'Recursion', copies }, T0);
  lib.addNote(db, owner, set.id, { title: 'Lecture 1', body: 'base case first' }, T0);
  return { db, owner, amy, ben, cal, setId: set.id };
}

const statusOf = (db, userId, setId) => lib.setDetail(db, userId, setId).mine;

test('checkout grants access that expires after the loan period', () => {
  const { db, amy, setId } = setup();
  assert.strictEqual(lib.canRead(db, amy, setId, T0), false);
  const loan = lib.checkout(db, amy, setId, T0);
  assert.strictEqual(loan.due_at, T0 + config.LOAN_MS);
  assert.strictEqual(lib.canRead(db, amy, setId, T0 + HOUR), true);

  // Even before the sweep runs, access is refused once due.
  assert.strictEqual(lib.canRead(db, amy, setId, T0 + config.LOAN_MS), false);

  lib.sweep(db, T0 + config.LOAN_MS + 1);
  const loanRow = db.prepare('SELECT status FROM loans WHERE id = ?').get(loan.id);
  assert.strictEqual(loanRow.status, 'expired');
  const n = db.prepare("SELECT * FROM notifications WHERE user_id = ? AND kind = 'loan_expired'").all(amy);
  assert.strictEqual(n.length, 1);
});

test('note bodies are hidden from non-borrowers', () => {
  const { db, owner, amy, setId } = setup();
  assert.strictEqual(lib.setDetail(db, amy, setId, T0).notes[0].body, undefined);
  assert.strictEqual(lib.setDetail(db, owner, setId, T0).notes[0].body, 'base case first');
  lib.checkout(db, amy, setId, T0);
  assert.strictEqual(lib.setDetail(db, amy, setId, T0).notes[0].body, 'base case first');
});

test('second borrower must hold, and the waitlist is first-come first-served', () => {
  const { db, amy, ben, cal, setId } = setup();
  lib.checkout(db, amy, setId, T0);
  assert.throws(() => lib.checkout(db, ben, setId, T0), /Place a hold/);

  assert.strictEqual(lib.placeHold(db, ben, setId, T0 + 1).position, 1);
  assert.strictEqual(lib.placeHold(db, cal, setId, T0 + 2).position, 2);

  lib.returnLoan(db, amy, setId, T0 + HOUR);
  assert.strictEqual(statusOf(db, ben, setId).relation, 'ready');
  assert.deepStrictEqual(statusOf(db, cal, setId), { relation: 'waiting', position: 1 });

  // The reserved copy cannot be taken by someone further back.
  assert.throws(() => lib.checkout(db, cal, setId, T0 + HOUR), /waitlist/);

  lib.checkout(db, ben, setId, T0 + 2 * HOUR);
  assert.strictEqual(statusOf(db, ben, setId).relation, 'borrowing');
});

test('expiry automatically hands the set to the next person in line', () => {
  const { db, amy, ben, setId } = setup();
  lib.checkout(db, amy, setId, T0);
  lib.placeHold(db, ben, setId, T0 + 1);
  lib.sweep(db, T0 + config.LOAN_MS);
  assert.strictEqual(statusOf(db, amy, setId).relation, 'none');
  assert.strictEqual(statusOf(db, ben, setId).relation, 'ready');
  const n = db.prepare("SELECT * FROM notifications WHERE user_id = ? AND kind = 'hold_ready'").all(ben);
  assert.strictEqual(n.length, 1);
});

test('uncollected holds lapse and pass to the next in line', () => {
  const { db, amy, ben, cal, setId } = setup();
  lib.checkout(db, amy, setId, T0);
  lib.placeHold(db, ben, setId, T0 + 1);
  lib.placeHold(db, cal, setId, T0 + 2);
  lib.returnLoan(db, amy, setId, T0 + HOUR);
  lib.sweep(db, T0 + HOUR + config.HOLD_PICKUP_MS);
  assert.strictEqual(statusOf(db, ben, setId).relation, 'none');
  assert.strictEqual(statusOf(db, cal, setId).relation, 'ready');
});

test('cancelling a ready hold releases the copy to the queue', () => {
  const { db, amy, ben, cal, setId } = setup();
  lib.checkout(db, amy, setId, T0);
  lib.placeHold(db, ben, setId, T0 + 1);
  lib.placeHold(db, cal, setId, T0 + 2);
  lib.returnLoan(db, amy, setId, T0 + HOUR);
  lib.cancelHold(db, ben, setId, T0 + HOUR + 1);
  assert.strictEqual(statusOf(db, cal, setId).relation, 'ready');
});

test('renewal works once, and never while someone is waiting', () => {
  const { db, amy, setId } = setup();
  lib.checkout(db, amy, setId, T0);
  const renewed = lib.renew(db, amy, setId, T0 + HOUR);
  assert.strictEqual(renewed.due_at, T0 + HOUR + config.LOAN_MS);
  assert.throws(() => lib.renew(db, amy, setId, T0 + 2 * HOUR), /limit/);

  const other = setup();
  lib.checkout(other.db, other.amy, other.setId, T0);
  lib.placeHold(other.db, other.ben, other.setId, T0 + 1);
  assert.throws(() => lib.renew(other.db, other.amy, other.setId, T0 + HOUR), /waiting/);
});

test('multiple copies allow simultaneous loans; adding copies serves the waitlist', () => {
  const { db, owner, amy, ben, cal, setId } = setup(2);
  lib.checkout(db, amy, setId, T0);
  lib.checkout(db, ben, setId, T0);
  assert.throws(() => lib.checkout(db, cal, setId, T0), /Place a hold/);
  lib.placeHold(db, cal, setId, T0);
  lib.updateSet(db, owner, setId, { copies: 3 }, T0 + 1);
  assert.strictEqual(statusOf(db, cal, setId).relation, 'ready');
});

test('cannot hold an available set, borrow your own, or edit someone else\'s', () => {
  const { db, owner, amy, setId } = setup();
  assert.throws(() => lib.placeHold(db, amy, setId, T0), /just check it out/);
  assert.throws(() => lib.checkout(db, owner, setId, T0), /own/);
  assert.throws(() => lib.addNote(db, amy, setId, { title: 'x' }, T0), /owner/);
});
