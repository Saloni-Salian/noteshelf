// Demo data: three friends, a few note sets, one already on loan with a waitlist.
// Demo accounts (local testing only): ava@example.test, ben@example.test, cleo@example.test
// all with password "library-demo".
const fs = require('fs');
const config = require('./config');
const { open } = require('./db');
const auth = require('./auth');
const lib = require('./library');

const PASSWORD = 'library-demo';

for (const suffix of ['', '-wal', '-shm']) fs.rmSync(config.DB_PATH + suffix, { force: true });
const db = open(config.DB_PATH);

const ava = auth.register(db, { name: 'Ava', email: 'ava@example.test', password: PASSWORD });
const ben = auth.register(db, { name: 'Ben', email: 'ben@example.test', password: PASSWORD });
const cleo = auth.register(db, { name: 'Cleo', email: 'cleo@example.test', password: PASSWORD });

function set(owner, fields, notes) {
  const s = lib.createSet(db, owner.id, fields);
  for (const [title, body] of notes) lib.addNote(db, owner.id, s.id, { title, body });
  return s;
}

const recursion = set(
  ava,
  { title: 'Recursion & induction', course: 'CS 101', topic: 'Recursion', description: 'Weeks 3–4 lecture notes with worked examples.' },
  [
    ['Lecture 5: Base cases', 'Every recursive function needs a base case that stops the recursion.\n\nfactorial(0) = 1\nfactorial(n) = n * factorial(n - 1)'],
    ['Lecture 6: Structural induction', 'To prove P holds for every list: prove P([]) and show P(xs) ⇒ P(x:xs).'],
  ]
);
set(
  ava,
  { title: 'Big-O cheat sheet', course: 'CS 101', topic: 'Complexity', copies: 2 },
  [['Common growth rates', 'O(1) < O(log n) < O(n) < O(n log n) < O(n²) < O(2ⁿ)']]
);
set(
  ben,
  { title: 'Supply & demand', course: 'ECON 110', topic: 'Markets', description: 'Diagrams described in words, plus the exam formula list.' },
  [
    ['Equilibrium', 'Equilibrium price is where quantity supplied equals quantity demanded.'],
    ['Elasticity', 'PED = %ΔQd / %ΔP. |PED| > 1 means elastic.'],
  ]
);
set(
  cleo,
  { title: 'Cell biology midterm review', course: 'BIO 120', topic: 'Cells' },
  [['Organelles', 'Mitochondria: ATP production. Ribosomes: protein synthesis. Golgi: packaging and shipping.']]
);

// Ben has Ava's recursion notes out; Cleo is waiting for them.
lib.checkout(db, ben.id, recursion.id);
lib.placeHold(db, cleo.id, recursion.id);

console.log(`Seeded ${config.DB_PATH}. Sign in as ava@, ben@ or cleo@example.test with password "${PASSWORD}".`);
