// Single-page frontend. Hash routes: #/catalogue, #/set/:id, #/shelf, #/new
const app = document.getElementById('app');
const state = { me: null, filter: { course: '', topic: '', q: '' } };

// ---------- helpers ----------
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') {
    state.me = null;
    renderAuth();
  }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

let toastTimer;
function toast(msg, isError = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' err' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

function duration(ms) {
  if (ms <= 0) return 'now';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 72) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
const fmtDate = (t) =>
  new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const ago = (t) => {
  const d = Date.now() - t;
  return d < 60000 ? 'just now' : duration(d) + ' ago';
};

const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 9V7A5 5 0 0 0 7 7v2H5v13h14V9Zm-8-2a3 3 0 0 1 6 0v2H9Z"/></svg>';

// Live countdowns: any element with data-until updates itself; when one hits zero the view refreshes.
setInterval(() => {
  let expired = false;
  document.querySelectorAll('[data-until]').forEach((el) => {
    const left = Number(el.dataset.until) - Date.now();
    el.textContent = duration(left);
    if (left <= 0) expired = true;
  });
  if (expired) route();
}, 15000);

// ---------- availability badges ----------
function statusPills(s) {
  const pills = [];
  const m = s.mine;
  if (m.relation === 'owner') pills.push('<span class="pill plain">Yours</span>');
  if (m.relation === 'borrowing') pills.push(`<span class="pill ok">Borrowed · <span data-until="${m.dueAt}">${duration(m.dueAt - Date.now())}</span> left</span>`);
  if (m.relation === 'ready') pills.push('<span class="pill ok">Ready for you</span>');
  if (m.relation === 'waiting') pills.push(`<span class="pill hold">#${m.position} in line</span>`);
  if (m.relation === 'none' || m.relation === 'owner') {
    if (s.available > 0) pills.push(`<span class="pill ok">Available${s.copies > 1 ? ` · ${s.available}/${s.copies}` : ''}</span>`);
    else if (s.nextReturn) pills.push(`<span class="pill warn">On loan · back in ${duration(s.nextReturn - Date.now())}</span>`);
    else pills.push('<span class="pill warn">Reserved</span>');
  }
  if (s.waiting > 0 && m.relation !== 'waiting') pills.push(`<span class="pill hold">${s.waiting} waiting</span>`);
  return pills.join('');
}

function card(s) {
  return `<a class="card" href="#/set/${s.id}">
    <span class="callno">${esc(s.course)} · ${esc(s.topic)}</span>
    <h3>${esc(s.title)}</h3>
    <span class="meta">${s.noteCount} note${s.noteCount === 1 ? '' : 's'} · shared by ${esc(s.ownerName)}</span>
    <div class="foot">${statusPills(s)}</div>
  </a>`;
}

// ---------- auth ----------
function renderAuth(mode = 'login') {
  document.getElementById('topbar').hidden = true;
  app.innerHTML = `<div class="auth"><div>
    <div class="auth-brand">
      <h1>NoteShelf</h1>
      <p>Share course notes with friends, one short loan at a time.</p>
    </div>
    <div class="panel">
      <div class="tabs">
        <button data-mode="login" class="${mode === 'login' ? 'on' : ''}">Sign in</button>
        <button data-mode="register" class="${mode === 'register' ? 'on' : ''}">Create account</button>
      </div>
      <form id="auth-form">
        ${mode === 'register' ? '<label for="name">Name</label><input id="name" name="name" autocomplete="name" required>' : ''}
        <label for="email">Email</label>
        <input id="email" name="email" type="email" autocomplete="email" required>
        <label for="password">Password</label>
        <input id="password" name="password" type="password" minlength="8"
          autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" required>
        <div class="error" id="auth-error"></div>
        <button class="btn primary" style="width:100%">${mode === 'login' ? 'Sign in' : 'Create account'}</button>
      </form>
    </div>
  </div></div>`;
  app.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => renderAuth(b.dataset.mode)));
  app.querySelector('#auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    try {
      await api(mode === 'login' ? '/login' : '/register', { method: 'POST', body });
      await boot();
    } catch (err) {
      document.getElementById('auth-error').textContent = err.message;
    }
  };
}

// ---------- catalogue ----------
async function renderCatalogue() {
  const { course, topic, q } = state.filter;
  const params = new URLSearchParams(Object.entries({ course, topic, q }).filter(([, v]) => v));
  const data = await api('/catalogue?' + params);

  const facetHtml = Object.entries(data.facets)
    .map(([c, topics]) => {
      const total = topics.reduce((n, t) => n + t.count, 0);
      return `<li><button class="course ${course === c && !topic ? 'on' : ''}" data-course="${esc(c)}">${esc(c)}<span class="count">${total}</span></button></li>
        ${topics
          .map(
            (t) => `<li><button class="topic ${course === c && topic === t.topic ? 'on' : ''}" data-course="${esc(c)}" data-topic="${esc(t.topic)}">${esc(t.topic)}<span class="count">${t.count}</span></button></li>`
          )
          .join('')}`;
    })
    .join('');

  const heading = topic ? `${course} · ${topic}` : course || 'All notes';
  app.innerHTML = `
    <div class="page-head">
      <div><h1>${esc(heading)}</h1><p>Borrow a set for ${state.me.loanHours} hours. If it's out, place a hold and we'll tell you when it's your turn.</p></div>
      <a class="btn primary" href="#/new">+ Add notes</a>
    </div>
    <div class="catalogue">
      <aside class="facets">
        <h3>Courses</h3>
        <ul><li><button class="${!course ? 'on' : ''}" data-course="">All courses</button></li>${facetHtml}</ul>
      </aside>
      <section>
        <input class="search" id="search" type="search" placeholder="Search titles, topics, note headings…" value="${esc(q)}">
        <div class="cards">${data.sets.map(card).join('') || '<div class="empty">Nothing on the shelves here yet.</div>'}</div>
      </section>
    </div>`;

  app.querySelectorAll('.facets button').forEach(
    (b) =>
      (b.onclick = () => {
        state.filter.course = b.dataset.course;
        state.filter.topic = b.dataset.topic || '';
        renderCatalogue();
      })
  );
  let t;
  const search = app.querySelector('#search');
  search.oninput = () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      state.filter.q = search.value.trim();
      await renderCatalogue();
      const s = app.querySelector('#search');
      s.focus();
      s.setSelectionRange(s.value.length, s.value.length);
    }, 250);
  };
}

// ---------- set detail ----------
function statusPanel(s) {
  const m = s.mine;
  const loanMs = state.me.loanHours * 3600000;
  let body = '';
  if (m.relation === 'owner') {
    body = `<div class="big-status">You own this set</div>
      <p class="meta">${s.onLoan} of ${s.copies} cop${s.copies === 1 ? 'y' : 'ies'} on loan${s.waiting ? ` · ${s.waiting} waiting` : ''}.</p>`;
  } else if (m.relation === 'borrowing') {
    const left = m.dueAt - Date.now();
    const pct = Math.max(0, Math.min(100, (left / loanMs) * 100));
    body = `<div class="big-status">Access ends in <span class="countdown" data-until="${m.dueAt}">${duration(left)}</span></div>
      <div class="meter"><span style="width:${pct}%"></span></div>
      <p class="meta">Expires ${fmtDate(m.dueAt)}.</p>
      <div class="btn-row">
        <button class="btn" data-act="return">Return early</button>
        ${m.canRenew ? `<button class="btn" data-act="renew">Renew ${state.me.loanHours}h</button>` : ''}
      </div>
      ${!m.canRenew ? `<p class="hint" style="margin-top:10px">${s.waiting ? 'Someone is waiting, so this can’t be renewed.' : 'Renewal already used.'}</p>` : ''}`;
  } else if (m.relation === 'ready') {
    body = `<div class="big-status">Your hold is ready</div>
      <p>A copy is reserved for you until ${fmtDate(m.pickupBy)} (<span data-until="${m.pickupBy}">${duration(m.pickupBy - Date.now())}</span> left).</p>
      <div class="btn-row">
        <button class="btn primary" data-act="checkout">Check out for ${state.me.loanHours}h</button>
        <button class="btn" data-act="cancel">Cancel hold</button>
      </div>`;
  } else if (m.relation === 'waiting') {
    body = `<div class="big-status">#${m.position} on the waitlist</div>
      <p>${s.nextReturn ? `Next copy is due back in ${duration(s.nextReturn - Date.now())}.` : 'A copy is reserved for the person ahead of you.'}
      We'll notify you when it's your turn, then you'll have ${state.me.pickupHours}h to check it out.</p>
      <button class="btn" data-act="cancel">Leave waitlist</button>`;
  } else if (s.available > 0) {
    body = `<div class="big-status">Available</div>
      <p>Check out to read every note in this set for ${state.me.loanHours} hours. Access ends automatically.</p>
      <button class="btn primary" data-act="checkout">Check out for ${state.me.loanHours}h</button>`;
  } else {
    body = `<div class="big-status">All copies are out</div>
      <p>${s.nextReturn ? `Due back in ${duration(s.nextReturn - Date.now())}` : 'Reserved for someone on the waitlist'}${s.waiting ? `, with ${s.waiting} already waiting` : ''}.</p>
      <button class="btn primary" data-act="hold">Place a hold</button>`;
  }
  return `<aside class="panel status-panel">
    <h3>Circulation</h3>${body}
    <ul class="facts">
      <li><span>Course</span><span>${esc(s.course)}</span></li>
      <li><span>Topic</span><span>${esc(s.topic)}</span></li>
      <li><span>Copies</span><span>${s.copies}</span></li>
      <li><span>Shared by</span><span>${esc(s.ownerName)}</span></li>
    </ul>
  </aside>`;
}

function ownerTools(s) {
  const c = s.circulation;
  return `<div class="panel" style="margin-top:20px">
    <h2>Who has it</h2>
    ${
      c.loans.length || c.holds.length
        ? `<table><thead><tr><th>Friend</th><th>Status</th><th>Until</th></tr></thead><tbody>
          ${c.loans.map((l) => `<tr><td>${esc(l.name)}</td><td><span class="pill ok">On loan</span></td><td>${fmtDate(l.dueAt)}</td></tr>`).join('')}
          ${c.holds
            .map(
              (h, i) =>
                `<tr><td>${esc(h.name)}</td><td>${h.status === 'ready' ? '<span class="pill ok">Collecting</span>' : `<span class="pill hold">Waiting #${i + 1 - c.holds.filter((x) => x.status === 'ready').length}</span>`}</td><td>${h.pickupBy ? fmtDate(h.pickupBy) : '—'}</td></tr>`
            )
            .join('')}
        </tbody></table>`
        : '<p class="meta">Nobody has borrowed this set right now.</p>'
    }
  </div>
  <details class="panel" style="margin-top:20px">
    <summary><strong>Edit set details</strong></summary>
    <form id="edit-set" style="margin-top:14px">
      <label>Title</label><input name="title" value="${esc(s.title)}" required>
      <div class="grid-2">
        <div><label>Course</label><input name="course" value="${esc(s.course)}" required></div>
        <div><label>Topic</label><input name="topic" value="${esc(s.topic)}" required></div>
      </div>
      <label>Description</label><input name="description" value="${esc(s.description)}">
      <label>Copies</label><input name="copies" type="number" min="1" max="50" value="${s.copies}">
      <p class="hint">How many friends can borrow this set at the same time.</p>
      <div class="btn-row"><button class="btn primary">Save</button><button type="button" class="btn danger" data-act="delete">Delete set</button></div>
    </form>
  </details>`;
}

function noteForm(n = {}) {
  return `<form class="panel note-form" data-note="${n.id || ''}" style="margin-bottom:12px">
    <label>Note title</label><input name="title" value="${esc(n.title)}" placeholder="e.g. Lecture 7: Trees" required>
    <label>Content</label><textarea name="body" placeholder="Paste or write your notes here…">${esc(n.body)}</textarea>
    <div class="btn-row"><button class="btn primary">${n.id ? 'Save note' : 'Add note'}</button>
    ${n.id ? '<button type="button" class="btn" data-cancel>Cancel</button><button type="button" class="btn danger" data-del>Delete</button>' : ''}</div>
  </form>`;
}

async function renderSet(id) {
  const s = await api('/sets/' + id);
  const isOwner = s.mine.relation === 'owner';
  const notesHtml = s.readable
    ? s.notes
        .map(
          (n) => `<article class="panel note" data-id="${n.id}">
          <header><h3>${esc(n.title)}</h3>${isOwner ? `<button class="link-btn" data-edit="${n.id}">Edit</button>` : ''}</header>
          <div class="body">${esc(n.body)}</div></article>`
        )
        .join('') || '<p class="meta">No notes in this set yet.</p>'
    : `<div class="locked-banner">Contents are visible to borrowers only. Here's what's inside:</div>
       ${s.notes.map((n) => `<div class="panel note locked">${LOCK}${esc(n.title)}</div>`).join('') || '<p class="meta">This set is empty.</p>'}`;

  app.innerHTML = `<a class="back" href="#/catalogue">← Back to catalogue</a>
    <div class="detail">
      <section>
        <span class="callno">${esc(s.course)} · ${esc(s.topic)}</span>
        <h1>${esc(s.title)}</h1>
        ${s.description ? `<p class="meta">${esc(s.description)}</p>` : ''}
        <h2 style="margin-top:24px">${s.noteCount} note${s.noteCount === 1 ? '' : 's'}</h2>
        <div id="notes">${notesHtml}</div>
        ${isOwner ? `<h2 style="margin-top:24px">Add a note</h2>${noteForm()}${ownerTools(s)}` : ''}
      </section>
      ${statusPanel(s)}
    </div>`;

  const act = async (fn, msg) => {
    try {
      await fn();
      if (msg) toast(msg);
      renderSet(id);
      refreshNotifications();
    } catch (e) {
      toast(e.message, true);
    }
  };
  const handlers = {
    checkout: () => act(() => api(`/sets/${id}/checkout`, { method: 'POST' }), `Checked out for ${state.me.loanHours} hours`),
    return: () => act(() => api(`/sets/${id}/return`, { method: 'POST' }), 'Returned, thanks!'),
    renew: () => act(() => api(`/sets/${id}/renew`, { method: 'POST' }), 'Loan renewed'),
    hold: () => act(() => api(`/sets/${id}/hold`, { method: 'POST' }), 'Hold placed. We’ll let you know when it’s your turn.'),
    cancel: () => act(() => api(`/sets/${id}/hold`, { method: 'DELETE' }), 'Hold cancelled'),
    delete: async () => {
      if (!confirm('Delete this set and all its notes? Borrowers and waitlisted friends will lose access.')) return;
      await api(`/sets/${id}`, { method: 'DELETE' });
      toast('Set deleted');
      location.hash = '#/shelf';
    },
  };
  app.querySelectorAll('[data-act]').forEach((b) => (b.onclick = () => handlers[b.dataset.act]()));

  if (!isOwner) return;
  app.querySelector('#edit-set').onsubmit = (e) => {
    e.preventDefault();
    act(() => api(`/sets/${id}`, { method: 'PATCH', body: Object.fromEntries(new FormData(e.target)) }), 'Saved');
  };
  const wireNoteForm = (form) => {
    form.onsubmit = (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(form));
      const noteId = form.dataset.note;
      act(
        () => (noteId ? api(`/notes/${noteId}`, { method: 'PUT', body }) : api(`/sets/${id}/notes`, { method: 'POST', body })),
        noteId ? 'Note saved' : 'Note added'
      );
    };
    const cancel = form.querySelector('[data-cancel]');
    if (cancel) cancel.onclick = () => renderSet(id);
    const del = form.querySelector('[data-del]');
    if (del) del.onclick = () => confirm('Delete this note?') && act(() => api(`/notes/${form.dataset.note}`, { method: 'DELETE' }), 'Note deleted');
  };
  app.querySelectorAll('.note-form').forEach(wireNoteForm);
  app.querySelectorAll('[data-edit]').forEach(
    (b) =>
      (b.onclick = () => {
        const n = s.notes.find((x) => x.id === Number(b.dataset.edit));
        const article = b.closest('article');
        article.outerHTML = noteForm(n);
        wireNoteForm(app.querySelector(`.note-form[data-note="${n.id}"]`));
      })
  );
}

// ---------- shelf ----------
async function renderShelf() {
  const d = await api('/shelf');
  const row = (s, extra) => `<div class="row">
      <div class="grow"><a class="title" href="#/set/${s.id}">${esc(s.title)}</a>
      <div class="meta">${esc(s.course)} · ${esc(s.topic)} · ${esc(s.ownerName)}</div></div>
      ${extra}</div>`;

  const loans = d.loans
    .map((s) => row(s, `<span class="pill ok">Ends in <span data-until="${s.mine.dueAt}">${duration(s.mine.dueAt - Date.now())}</span></span><a class="btn" href="#/set/${s.id}">Read</a>`))
    .join('');
  const holds = d.holds
    .map((s) =>
      row(
        s,
        s.mine.relation === 'ready'
          ? `<span class="pill ok">Ready · collect within <span data-until="${s.mine.pickupBy}">${duration(s.mine.pickupBy - Date.now())}</span></span><a class="btn primary" href="#/set/${s.id}">Collect</a>`
          : `<span class="pill hold">#${s.mine.position} in line</span>`
      )
    )
    .join('');
  const owned = d.owned
    .map((s) => row(s, `${statusPills(s)}<span class="meta">${s.noteCount} note${s.noteCount === 1 ? '' : 's'}</span>`))
    .join('');
  const history = d.history
    .map(
      (h) => `<tr><td><a href="#/set/${h.setId}">${esc(h.title)}</a></td><td>${esc(h.course)}</td>
        <td>${fmtDate(h.checkedOutAt)}</td><td>${h.status === 'expired' ? 'Expired' : 'Returned'} ${ago(h.endedAt)}</td></tr>`
    )
    .join('');

  const empty = (msg) => `<div class="empty panel">${msg}</div>`;
  app.innerHTML = `
    <div class="page-head"><div><h1>My shelf</h1><p>What you're reading, waiting for, and lending out.</p></div></div>
    <div class="section"><h2>On loan <span class="pill plain">${d.loans.length}</span></h2>
      <div class="row-list">${loans || empty('Nothing checked out. <a href="#/catalogue">Browse the catalogue</a>.')}</div></div>
    <div class="section"><h2>Holds <span class="pill plain">${d.holds.length}</span></h2>
      <div class="row-list">${holds || empty('You’re not waiting on anything.')}</div></div>
    <div class="section"><h2>Notes I share <span class="pill plain">${d.owned.length}</span></h2>
      <div class="row-list">${owned || empty('You haven’t shared any notes yet. <a href="#/new">Add a set</a>.')}</div></div>
    ${history ? `<div class="section"><h2>History</h2><div class="panel"><table><thead><tr><th>Set</th><th>Course</th><th>Borrowed</th><th>Ended</th></tr></thead><tbody>${history}</tbody></table></div></div>` : ''}`;
}

// ---------- new set ----------
async function renderNew() {
  const { facets } = await api('/catalogue');
  const courses = Object.keys(facets);
  const topics = [...new Set(Object.values(facets).flat().map((t) => t.topic))];
  app.innerHTML = `<div class="narrow">
    <h1>Add notes to the catalogue</h1>
    <p class="meta">Create a set, then add individual notes to it. Friends borrow the whole set for ${state.me.loanHours} hours.</p>
    <form class="panel" id="new-set" style="margin-top:18px">
      <label for="title">Set title</label><input id="title" name="title" placeholder="e.g. Midterm 1 review" required>
      <div class="grid-2">
        <div><label for="course">Course</label><input id="course" name="course" list="courses" placeholder="e.g. CS 101" required></div>
        <div><label for="topic">Topic</label><input id="topic" name="topic" list="topics" placeholder="e.g. Recursion" required></div>
      </div>
      <datalist id="courses">${courses.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <datalist id="topics">${topics.map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
      <label for="description">Description <span class="meta">(optional)</span></label>
      <input id="description" name="description" placeholder="What's covered, which lectures…">
      <label for="copies">Copies</label><input id="copies" name="copies" type="number" min="1" max="50" value="1">
      <p class="hint">How many friends can borrow at once. Keep it at 1 for classic library-style lending.</p>
      <label for="first-title">First note</label><input id="first-title" name="noteTitle" placeholder="Note title">
      <textarea name="noteBody" placeholder="Note content (you can add more notes after creating the set)"></textarea>
      <button class="btn primary">Create set</button>
    </form></div>`;
  app.querySelector('#new-set').onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const s = await api('/sets', { method: 'POST', body: f });
      if (f.noteTitle.trim()) await api(`/sets/${s.id}/notes`, { method: 'POST', body: { title: f.noteTitle, body: f.noteBody } });
      toast('Added to the catalogue');
      location.hash = `#/set/${s.id}`;
    } catch (err) {
      toast(err.message, true);
    }
  };
}

// ---------- notifications ----------
async function refreshNotifications() {
  if (!state.me) return;
  try {
    const { items, unread } = await api('/notifications');
    const count = document.getElementById('bell-count');
    count.textContent = unread;
    count.hidden = unread === 0;
    document.getElementById('notif-panel').innerHTML = items.length
      ? items
          .map(
            (n) => `<div class="notif ${n.readAt ? '' : 'unread'}" data-set="${n.setId || ''}">${esc(n.message)}<time>${ago(n.createdAt)}</time></div>`
          )
          .join('')
      : '<div class="empty">No notifications yet.</div>';
  } catch {
    /* signed out */
  }
}
setInterval(refreshNotifications, 30000);

document.getElementById('bell').onclick = async (e) => {
  e.stopPropagation();
  const panel = document.getElementById('notif-panel');
  panel.hidden = !panel.hidden;
  e.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden && !document.getElementById('bell-count').hidden) {
    await api('/notifications/read', { method: 'POST' });
    document.getElementById('bell-count').hidden = true;
  }
};
document.getElementById('notif-panel').onclick = (e) => {
  const n = e.target.closest('.notif');
  if (n && n.dataset.set) location.hash = `#/set/${n.dataset.set}`;
};
document.addEventListener('click', (e) => {
  if (!e.target.closest('.bell-wrap')) document.getElementById('notif-panel').hidden = true;
});
document.getElementById('logout').onclick = async () => {
  await api('/logout', { method: 'POST' });
  state.me = null;
  renderAuth();
};

// ---------- routing ----------
async function route() {
  if (!state.me) return renderAuth();
  const [, view, id] = location.hash.split('/');
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === (view || 'catalogue')));
  document.getElementById('notif-panel').hidden = true;
  try {
    if (view === 'set' && id) await renderSet(id);
    else if (view === 'shelf') await renderShelf();
    else if (view === 'new') await renderNew();
    else await renderCatalogue();
  } catch (e) {
    if (!state.me) return; // session ended; the sign-in screen is already showing
    app.innerHTML = `<div class="empty">${esc(e.message)}. <a href="#/catalogue">Back to catalogue</a></div>`;
  }
}
window.addEventListener('hashchange', route);

async function boot() {
  state.me = await api('/me');
  if (!state.me) return renderAuth();
  document.getElementById('topbar').hidden = false;
  document.getElementById('who').textContent = state.me.name;
  refreshNotifications();
  route();
}
boot();
