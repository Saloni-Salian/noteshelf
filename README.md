# NoteShelf

Course notes shared the way a library lends books.

- **Catalogue**: owners add *note sets* (a bundle of individual notes) filed by **course** and **topic**. Anyone signed in can browse the catalogue and see each set's table of contents.
- **Checkout**: a friend borrows a set for a short loan period (48 hours by default). Note contents are readable only while the loan is active, and access **expires automatically**.
- **Holds and waitlist**: when every copy is out, others place a hold and join a first-come, first-served queue. When a copy comes back (returned early or expired), the next person is notified and has a pickup window (24h by default) to check it out before the hold lapses and passes down the line.
- **Copies**: an owner can let more than one friend borrow at once. Raising the copy count serves the waitlist straight away.
- **Renewals**: one renewal per loan, and only when nobody is waiting.

## Stack

| Layer | Choice |
| --- | --- |
| Frontend | Vanilla JS single-page app (`public/`), hash routing, no build step |
| Backend | Node.js + Express (`src/server.js`) |
| Database | SQLite via `better-sqlite3` (`library.db`) |
| Auth | Email + password (bcrypt), httpOnly session cookie backed by a `sessions` table |
| Notifications | In-app notification feed (bell icon), polled every 30s |
| Expiry | A `sweep()` runs before every API request and every 60s in the background |

The circulation rules all live in `src/library.js`. Every function takes `now`, so the tests in `test/` can fast-forward the clock.

## Run it

Requires Node 18+ (tested on 22.3).

```bash
npm install
```

```bash
npm run seed
```

```bash
npm start
```

Then open http://localhost:3000. The seed creates three demo accounts, `ava@example.test`, `ben@example.test` and `cleo@example.test`, all with password `library-demo`. Ben has Ava's recursion notes on loan and Cleo is waiting for them.

```bash
npm test
```

## Configuration

| Env var | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `./library.db` | SQLite file |
| `LOAN_HOURS` | `48` | Loan period |
| `HOLD_PICKUP_HOURS` | `24` | Time to collect a ready hold |
| `MAX_RENEWALS` | `1` | Renewals per loan |

## API

All routes are under `/api` and need a session except register/login/me.

| Method | Path | |
| --- | --- | --- |
| POST | `/register`, `/login`, `/logout` | Auth |
| GET | `/catalogue?q=&course=&topic=` | Sets plus course/topic facets |
| POST | `/sets` | Create a set (owner) |
| GET / PATCH / DELETE | `/sets/:id` | Detail; edit or delete (owner) |
| POST | `/sets/:id/notes` | Add a note (owner) |
| PUT / DELETE | `/notes/:id` | Edit or delete a note (owner) |
| POST | `/sets/:id/checkout`, `/return`, `/renew` | Loans |
| POST / DELETE | `/sets/:id/hold` | Place or cancel a hold |
| GET | `/shelf` | My loans, holds, sets and history |
| GET / POST | `/notifications`, `/notifications/read` | Notification feed |

## Next steps

- Email or push notifications: everything already goes through `notify()` in `src/library.js`, so that's the one place to add a mailer.
- Groups or friend lists, so a catalogue is shared with specific people rather than every account.
- Rich-text or file attachments for notes.
