/* Firstbox cloud connector.
 * The Firstbox page was first built inside Claude, where it talks to `window.claude.use('db' | 'user' | 'downloads')`.
 * Outside Claude (the Mac / Windows app, or a browser) this file provides the same three things on top of Supabase:
 *   db        → documents in the `docs` table (live updates), plus the team list from `members`
 *   user      → the signed-in person and their role
 *   downloads → saves PDFs into Documents/Firstbox on a computer running the app, or a normal download in a browser
 * It also shows the sign-in / create-account screen. */
(function () {
  'use strict';
  if (window.claude) return; // running inside Claude: the platform provides everything
  window.FIRSTBOX_CLOUD = true;

  const cfg = window.FIRSTBOX_CONFIG || {};
  const desktop = window.firstboxDesktop || null;
  const STAFF = ['inventory', 'jobcards', 'sales', 'manager', 'design', 'admin'];
  const ADMIN = ['owner', 'admin'];   // admin = full control, the page treats them like the owner
  const VIRTUAL = ['team', 'requests'];

  let sb = null, session = null, me = null;
  const docs = new Map();          // col -> Map(id -> data)
  const colLoaded = new Map();     // col -> Promise
  const listeners = new Map();     // col -> Set(fn)
  let members = new Map();         // user_id -> row
  let membersLoaded = null;
  let ready, resolveReady;
  ready = new Promise(r => (resolveReady = r));

  const err = (code, message) => Object.assign(new Error(message || code), { code });
  const toMs = t => (t ? new Date(t).getTime() : Date.now());

  // ---------- sign-in screen ----------
  function css() {
    if (document.getElementById('fbc-css')) return;
    const s = document.createElement('style');
    s.id = 'fbc-css';
    s.textContent = `
      #fbc-auth{position:fixed;inset:0;z-index:100;background:#FFF8F3;display:grid;place-items:center;padding:16px;overflow:auto;font-family:"IBM Plex Sans",system-ui,-apple-system,"Segoe UI",sans-serif;color:#1F1A16}
      #fbc-auth .box{width:100%;max-width:400px;background:#fff;border:1px solid #EADFD6;border-top:4px solid #EB6123;border-radius:10px;padding:24px;display:grid;gap:14px;box-shadow:0 10px 30px rgba(31,26,22,.08)}
      #fbc-auth img{height:46px;width:auto;justify-self:start}
      #fbc-auth h1{font-size:20px;margin:0}
      #fbc-auth .tabs{display:flex;gap:6px;background:#F6EEE8;padding:4px;border-radius:8px}
      #fbc-auth .tabs button{flex:1;border:0;background:none;padding:8px;border-radius:6px;font:inherit;font-weight:600;color:#6B6058;cursor:pointer}
      #fbc-auth .tabs button[aria-pressed="true"]{background:#fff;color:#B8470F;box-shadow:0 1px 3px rgba(0,0,0,.08)}
      #fbc-auth label{display:grid;gap:4px;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#6B6058}
      #fbc-auth input{font:inherit;font-size:15px;text-transform:none;letter-spacing:0;color:#1F1A16;padding:10px 12px;border:1px solid #D9CCC2;border-radius:6px;background:#fff}
      #fbc-auth input:focus{outline:2px solid #EB6123;outline-offset:0;border-color:#EB6123}
      #fbc-auth .go{border:0;background:#D9531C;color:#fff;font:inherit;font-weight:700;font-size:15px;padding:11px;border-radius:6px;cursor:pointer}
      #fbc-auth .go:disabled{opacity:.6;cursor:default}
      #fbc-auth .msg{font-size:14px;padding:10px 12px;border-radius:6px;background:#FBF1D2;color:#5C4400}
      #fbc-auth .msg.err{background:#FDE8E6;color:#8A1C12}
      #fbc-auth .note{font-size:13px;color:#6B6058}
      #fbc-signout{border:1px solid #EADFD6;background:#fff;color:#6B6058;border-radius:8px;padding:8px 12px;font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
      #fbc-signout:hover{color:#B8470F;border-color:#EB6123}
      #fbc-net{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:90;background:#1F1A16;color:#fff;padding:10px 16px;border-radius:8px;font:14px "IBM Plex Sans",system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.2)}
      #fbc-net[hidden]{display:none}`;
    document.head.append(s);
  }
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(String(k)));
    return e;
  }
  function logoSrc() { const l = document.getElementById('logo'); return l ? l.src : ''; }

  // Logins are created by the owner (Team & access). Team members sign in with a username;
  // the owner can also use the email address the owner account was made with.
  const loginEmail = v => (v.includes('@') ? v : v.toLowerCase() + '@firstbox.local');
  function showAuth(mode, note) {
    css();
    let root = document.getElementById('fbc-auth');
    if (!root) { root = el('div', { id: 'fbc-auth', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Sign in to Firstbox' }); document.body.append(root); }
    const user = el('input', { type: 'text', autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false', placeholder: 'e.g. ramesh' });
    const pass = el('input', { type: 'password', autocomplete: 'current-password' });
    const msg = el('div', {});
    const btn = el('button', { class: 'go', type: 'submit' }, 'Sign in');
    const say = (t, bad) => msg.replaceChildren(t ? el('div', { class: 'msg' + (bad ? ' err' : '') }, t) : '');
    if (note) say(note.text, note.bad);
    const form = el('form', { style: 'display:grid;gap:12px', novalidate: '' },
      el('label', {}, 'Username (owner: your email)', user),
      el('label', {}, 'Password', pass),
      msg, btn);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const u = user.value.trim(), pw = pass.value;
      if (!u) { say('Enter your username.', true); user.focus(); return; }
      if (!pw) { say('Enter your password.', true); pass.focus(); return; }
      btn.disabled = true; btn.textContent = 'Signing in…';
      try {
        const { error } = await sb.auth.signInWithPassword({ email: loginEmail(u), password: pw });
        if (error) throw error;
        // onAuthStateChange takes it from here.
      } catch (x) {
        const m = String((x && x.message) || x);
        say(/invalid login|invalid credentials/i.test(m) ? 'Username or password is wrong.' :
            /not confirmed/i.test(m) ? 'This login is not active yet. Ask the owner.' :
            /fetch|network/i.test(m) ? 'No internet connection. Connect and try again.' : m, true);
        btn.disabled = false; btn.textContent = 'Sign in';
      }
    });
    root.replaceChildren(el('div', { class: 'box' },
      el('img', { src: logoSrc(), alt: 'Firstbox' }),
      el('h1', {}, 'Sign in to Firstbox'),
      form,
      el('div', { class: 'note' }, 'Team: your username and password are given to you by the owner. Owner: sign in with your full email address.')));
    setTimeout(() => user.focus(), 30);
  }
  function hideAuth() { const r = document.getElementById('fbc-auth'); if (r) r.remove(); }

  function addSignOut() {
    if (document.getElementById('fbc-signout')) return;
    const wrap = document.querySelector('.bar .wrap');
    if (!wrap) return;
    const b = el('button', { id: 'fbc-signout', type: 'button', title: session ? 'Signed in as ' + session.user.email : '' }, 'Sign out');
    b.addEventListener('click', async () => { b.disabled = true; try { await sb.auth.signOut(); } catch (e) {} location.reload(); });
    wrap.append(b);
  }
  function netBanner(on, text) {
    css();
    let b = document.getElementById('fbc-net');
    if (!b) { b = el('div', { id: 'fbc-net', role: 'status' }); b.hidden = true; document.body.append(b); }
    b.textContent = text || 'No internet connection. Changes will not sync until you are back online.';
    b.hidden = !on;
  }
  window.addEventListener('offline', () => netBanner(true));
  window.addEventListener('online', () => { netBanner(false); refreshAll(); });

  // ---------- data ----------
  function emit(col) {
    const set = listeners.get(col);
    if (set) for (const fn of [...set]) { try { fn(); } catch (e) { console.error(e); } }
  }
  // Speed (Jan 2027): every collection is read once. `stamps` keeps when each document was last changed, so after a break in the
  // connection only what really changed is read again (syncChanged), not the whole database.
  const stamps = new Map();        // col -> Map(id -> ms)
  const started = new Map();       // col -> when its first read began
  const waiting = new Map();       // col -> live changes that arrived while it was still being read
  const ms = t => (t ? new Date(t).getTime() : 0);
  async function fetchCol(col, first) {
    const out = new Map(), st = new Map();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('docs').select('id,data,updated_at').eq('col', col).order('id').range(from, from + 999);
      if (error) throw err('unavailable', error.message);
      for (const r of data) { out.set(r.id, r.data); st.set(r.id, ms(r.updated_at)); }
      if (data.length < 1000) break;
    }
    docs.set(col, out); stamps.set(col, st);
    for (const p of waiting.get(col) || []) applyChange(p);
    waiting.delete(col);
    if (!first) emit(col);   // on the first read each listener is told once, by subscribe()
  }
  function loadCol(col) {
    if (!colLoaded.has(col)) { started.set(col, Date.now()); colLoaded.set(col, fetchCol(col, true).catch(e => { colLoaded.delete(col); throw e; })); }
    return colLoaded.get(col);
  }
  // Same content, whatever the order of the fields (the database keeps them in its own order).
  const canon = o => Array.isArray(o) ? '[' + o.map(canon).join() + ']' : o && typeof o === 'object' ? '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + canon(o[k])).join() + '}' : JSON.stringify(o === undefined ? null : o);
  const same = (a, b) => a !== undefined && b !== undefined && canon(a) === canon(b);
  // One live change from the database. Returns false when we already have exactly this (the echo of our own save).
  function applyChange(p) {
    const gone = p.eventType === 'DELETE', row = gone ? p.old : p.new, m = docs.get(row.col), st = stamps.get(row.col);
    if (gone) { if (st) st.delete(row.id); return m.delete(row.id); }
    if (st) st.set(row.id, ms(row.updated_at));
    if (same(m.get(row.id), row.data)) return false;
    m.set(row.id, row.data); return true;
  }
  // These are also written by the server functions, which do not always note the time of the change: read in full.
  const FULL = ['inbox', 'designs', 'config'];
  async function syncChanged(cols) {
    const t0 = Date.now(), light = cols.filter(c => !FULL.includes(c)), seen = new Map(light.map(c => [c, new Map()]));
    await Promise.all(cols.filter(c => FULL.includes(c)).map(c => fetchCol(c)));
    if (!light.length) return;
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('docs').select('col,id,updated_at').in('col', light).order('col').order('id').range(from, from + 999);
      if (error) throw err('unavailable', error.message);
      for (const r of data) seen.get(r.col).set(r.id, ms(r.updated_at));
      if (data.length < 1000) break;
    }
    for (const col of light) {
      const m = docs.get(col), st = stamps.get(col), now = seen.get(col); if (!m || !st) continue;
      let hit = false;
      for (const id of [...m.keys()]) if (!now.has(id) && (st.get(id) || 0) < t0 - 5000) { m.delete(id); st.delete(id); hit = true; }
      const want = [...now].filter(([id, t]) => !m.has(id) || st.get(id) !== t).map(x => x[0]);
      for (let i = 0; i < want.length; i += 80) {
        const { data, error } = await sb.from('docs').select('id,data,updated_at').eq('col', col).in('id', want.slice(i, i + 80));
        if (error) throw err('unavailable', error.message);
        for (const r of data) { st.set(r.id, ms(r.updated_at)); if (!same(m.get(r.id), r.data)) { m.set(r.id, r.data); hit = true; } }
      }
      if (hit) emit(col);
    }
  }
  let memSeq = 0, memTimer = null;
  async function fetchMembers() {
    const mine = ++memSeq;
    const { data, error } = await sb.from('members').select('user_id,email,name,role,created_at,username');
    if (mine !== memSeq) return; // a newer read is on its way
    if (error) throw err('unavailable', error.message);
    members = new Map(data.map(r => [r.user_id, r]));
    if (session) me = members.get(session.user.id) || me;
    emit('team'); emit('requests'); emit('__me');
  }
  function loadMembers() {
    if (!membersLoaded) membersLoaded = fetchMembers().catch(e => { membersLoaded = null; throw e; });
    return membersLoaded;
  }
  // After a break in the connection (or, the first time, for what was read before the live connection stood): bring in what changed.
  async function refreshAll(before) {
    try {
      const cols = [...colLoaded.keys()].filter(c => !before || (started.get(c) || 0) <= before);
      await Promise.all(cols.map(c => colLoaded.get(c).catch(() => {})));
      await Promise.all([syncChanged(cols.filter(c => docs.has(c))), before ? null : fetchMembers()]);
    } catch (e) { /* stay on what we have; the banner explains */ }
  }
  let connected = false;
  let channel = null;
  function startRealtime() {
    if (channel) return;
    channel = sb.channel('firstbox-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, p => {
        const row = p.eventType === 'DELETE' ? p.old : p.new;
        if (!row || !row.col) return;
        if (!docs.has(row.col)) { if (colLoaded.has(row.col)) { if (!waiting.has(row.col)) waiting.set(row.col, []); waiting.get(row.col).push(p); } return; }
        if (applyChange(p)) emit(row.col);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'members' }, () => { clearTimeout(memTimer); memTimer = setTimeout(() => fetchMembers().catch(() => {}), 150); })
      .subscribe(status => {
        if (status === 'SUBSCRIBED') { netBanner(false); refreshAll(connected ? 0 : Date.now()); connected = true; }
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') netBanner(true, 'Live updates paused. Reconnecting…');
      });
  }

  // Team list and access requests come from `members`, shaped like the documents the page expects.
  function virtualDocs(col) {
    const out = new Map();
    for (const r of members.values()) {
      if (col === 'team' && STAFF.includes(r.role)) out.set(r.user_id, { role: r.role, label: r.name || r.username || r.email || '', username: r.username || '', addedAt: toMs(r.created_at) });
      if (col === 'requests' && r.role === 'pending') out.set(r.user_id, { label: r.name || r.email || '', at: toMs(r.created_at) });
    }
    return out;
  }
  function colMap(col) { return VIRTUAL.includes(col) ? virtualDocs(col) : (docs.get(col) || new Map()); }
  const snapDoc = (id, d) => ({ id, exists: d !== undefined, data: () => (d === undefined ? undefined : JSON.parse(JSON.stringify(d))), metadata: { fromCache: false } });

  function subscribe(col, fn, onErr) {
    if (!listeners.has(col)) listeners.set(col, new Set());
    listeners.get(col).add(fn);
    const p = VIRTUAL.includes(col) ? loadMembers() : loadCol(col);
    p.then(fn, e => onErr && onErr(e));
    return () => listeners.get(col).delete(fn);
  }
  function splitPath(path) {
    const i = path.indexOf('/');
    if (i < 1 || path.indexOf('/', i + 1) !== -1) throw err('invalid_argument', 'Bad document path: ' + path);
    return [path.slice(0, i), path.slice(i + 1)];
  }

  async function setDoc(path, data) {
    const [col, id] = splitPath(path);
    if (col === 'team') {
      const { error } = await sb.from('members').update({ role: data.role, name: data.label || null, updated_at: new Date().toISOString() }).eq('user_id', id);
      if (error) throw err('invalid_argument', error.message);
      return fetchMembers();
    }
    if (col === 'requests') {
      const { error } = await sb.rpc('request_access', { p_name: (data && data.label) || '' });
      if (error) throw err('invalid_argument', error.message);
      return fetchMembers();
    }
    const clean = JSON.parse(JSON.stringify(data)), at = new Date().toISOString();
    const { error } = await sb.from('docs').upsert({ col, id, data: clean, updated_at: at }, { onConflict: 'col,id' });
    if (error) throw err(/fetch|network/i.test(error.message) ? 'unavailable' : 'invalid_argument', error.message);
    if (docs.has(col)) { const m = docs.get(col), had = same(m.get(id), clean); stamps.get(col).set(id, ms(at)); if (!had) { m.set(id, clean); emit(col); } }
  }
  async function deleteDoc(path) {
    const [col, id] = splitPath(path);
    if (col === 'team' || col === 'requests') {
      // Declining a request only applies while the person is still waiting (approving also clears the request).
      let q = sb.from('members').update({ role: 'removed', updated_at: new Date().toISOString() }).eq('user_id', id);
      if (col === 'requests') q = q.eq('role', 'pending');
      const { error } = await q;
      if (error) throw err('invalid_argument', error.message);
      return fetchMembers();
    }
    const existed = docs.has(col) && docs.get(col).has(id);
    const { data, error } = await sb.from('docs').delete().eq('col', col).eq('id', id).select('id');
    if (error) throw err('invalid_argument', error.message);
    // The database's rules can quietly refuse a delete (no error, nothing removed): say so instead of pretending.
    if (existed && Array.isArray(data) && !data.length) throw err('permission_denied', 'Not allowed to delete this.');
    if (docs.has(col) && docs.get(col).delete(id)) { stamps.get(col).delete(id); emit(col); }
  }

  const db = Object.freeze({
    collection(col) {
      return {
        onSnapshot(next, onErr) {
          return subscribe(col, () => {
            const m = colMap(col);
            next({ docs: [...m].map(([id, d]) => snapDoc(id, d)), metadata: { fromCache: false } });
          }, onErr);
        }
      };
    },
    doc(path) {
      const [col, id] = splitPath(path);
      return {
        onSnapshot(next, onErr) {
          // A person's own access: team/<me> exists once they have a role; requests/<me> while they wait.
          return subscribe(col, () => next(snapDoc(id, colMap(col).get(id))), onErr);
        },
        set: data => setDoc(path, data),
        delete: () => deleteDoc(path),
        // One document: read only that one (a photo used to bring in every photo), unless its collection is already here.
        async get() {
          if (!VIRTUAL.includes(col) && !colLoaded.has(col)) {
            const { data, error } = await sb.from('docs').select('data').eq('col', col).eq('id', id).maybeSingle();
            if (error) throw err('unavailable', error.message);
            return snapDoc(id, data ? data.data : undefined);
          }
          await (VIRTUAL.includes(col) ? loadMembers() : loadCol(col)); return snapDoc(id, colMap(col).get(id));
        }
      };
    }
  });

  const user = Object.freeze({
    isOwner: async () => !!(me && ADMIN.includes(me.role)),
    canEdit: async () => !!(me && ADMIN.includes(me.role)),
    can: async () => true,
    id: async () => (session ? session.user.id : null),
    me: async () => ({ id: session ? session.user.id : null, name: (me && me.name) || '', role: (me && me.role) || '', email: session ? session.user.email : null, isOwner: !!(me && ADMIN.includes(me.role)), canEdit: !!(me && ADMIN.includes(me.role)), avatarUrl: '', color: '#EB6123' }),
    async profiles(ids) {
      const out = {};
      for (const id of [].concat(ids)) { const r = members.get(id); out[id] = { id, name: r ? (r.name || r.email || '') : '', email: r ? r.email : null, avatarUrl: '', color: '#EB6123', isMe: !!(session && id === session.user.id), guest: false }; }
      return out;
    }
  });

  const downloads = Object.freeze({
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data]);
      if (desktop && desktop.saveFile) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const where = await desktop.saveFile(filename, bytes);
        return { status: 'saved', path: where };
      }
      // Phones (Raj, Dec 2026): a plain download only gives a link there, so hand the file to the phone's share
      // sheet instead — "Save to Files" / Downloads, WhatsApp, Print… If the phone says the tap is too old
      // (the PDF took a moment to make), show a "PDF ready" card whose button opens the share sheet.
      if (onPhone()) {
        const type = blob.type || (/\.pdf$/i.test(filename) ? 'application/pdf' : /\.json$/i.test(filename) ? 'application/json' : 'application/octet-stream');
        const file = new File([blob], filename, { type });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: filename }); return { status: 'saved' }; }
          catch (e) { if (e && e.name === 'AbortError') return { status: 'saved' }; }
          return readyCard(file);
        }
        return readyCard(file, true);
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      return { status: 'saved' };
    }
  });
  function onPhone() {
    try { return matchMedia('(pointer:coarse)').matches && !matchMedia('(pointer:fine)').matches; } catch (e) { return false; }
  }
  function readyCard(file, noShare) {
    return new Promise(done => {
      const old = document.getElementById('fbc-ready'); if (old) old.remove();
      const url = URL.createObjectURL(file);
      const wrap = document.createElement('div'); wrap.id = 'fbc-ready';
      wrap.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(31,26,22,.45);display:flex;align-items:flex-end;justify-content:center;padding:16px';
      const card = document.createElement('div');
      card.style.cssText = 'background:#fff;border-radius:16px;padding:20px;width:100%;max-width:420px;box-shadow:0 12px 32px rgba(0,0,0,.2);font:15px/1.4 system-ui,-apple-system,sans-serif;color:#1F1A16;display:grid;gap:12px';
      const t = document.createElement('div'); t.style.cssText = 'font-weight:700;font-size:17px'; t.textContent = 'Your PDF is ready';
      const n = document.createElement('div'); n.style.cssText = 'color:#6B6058;font-size:13.5px;overflow-wrap:anywhere'; n.textContent = file.name;
      const btn = (label, primary) => { const b = document.createElement(primary ? 'button' : 'a'); b.textContent = label;
        b.style.cssText = 'display:block;text-align:center;text-decoration:none;border-radius:10px;padding:13px;font:inherit;font-weight:600;cursor:pointer;' +
          (primary ? 'background:#EB6123;color:#fff;border:0' : 'background:#fff;color:#1F1A16;border:1px solid #EEE2DA'); return b; };
      const close = () => { wrap.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); };
      const parts = [t, n];
      if (!noShare) { const sh = btn('Save or share PDF', true);
        sh.onclick = async () => { try { await navigator.share({ files: [file], title: file.name }); close(); } catch (e) { if (e && e.name === 'AbortError') return; open.click(); } };
        parts.push(sh); }
      const open = btn(noShare ? 'Open PDF' : 'Open PDF instead', noShare); open.href = url; open.target = '_blank'; open.rel = 'noopener';
      if (noShare) open.setAttribute('download', file.name);
      const x = btn('Close'); x.removeAttribute('href'); x.onclick = close;
      parts.push(open, x);
      card.append(...parts); wrap.append(card);
      wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
      document.body.append(wrap);
      done({ status: 'saved' });   // the page carries on; the card stays until closed
    });
  }

  // Owner tools for Team & access (the database refuses them for anyone else).
  const rpcErr = error => { throw err('invalid_argument', String(error.message || error).replace(/^.*?exception:?\s*/i, '')); };
  window.firstboxTeam = Object.freeze({
    async create(username, password, name, role) {
      const { error } = await sb.rpc('create_member', { p_username: username, p_password: password, p_name: name, p_role: role });
      if (error) rpcErr(error);
      await fetchMembers();
    },
    async setPassword(userId, password) {
      const { error } = await sb.rpc('set_member_password', { p_user: userId, p_password: password });
      if (error) rpcErr(error);
    },
    async remove(userId) {
      const { error } = await sb.rpc('delete_member', { p_user: userId });
      if (error) rpcErr(error);
      await fetchMembers();
    }
  });

  // Client details from a GSTIN, through the database (the service key never reaches the browser). See supabase/gst-lookup.sql.
  // Safety net (Raj, Dec 2026): full backup of every document, and the change history kept by supabase/safety.sql (owner only).
  window.firstboxSafety = Object.freeze({
    async backup(onProgress) {
      const out = [];
      for (let i = 0; ; i += 1000) {
        const { data, error } = await sb.from('docs').select('col,id,data,updated_at').order('col').order('id').range(i, i + 999);
        if (error) rpcErr(error);
        out.push(...(data || [])); if (onProgress) onProgress(out.length);
        if (!data || data.length < 1000) break;
      }
      return out;
    },
    async history(limit) {
      const { data, error } = await sb.from('docs_history').select('hid,col,id,data,op,changed_at,by_name').order('hid', { ascending: false }).range(0, (limit || 300) - 1);
      if (error) throw error;
      return data || [];
    },
    async restore(hid) {
      const { error } = await sb.rpc('restore_doc', { p_hid: hid });
      if (error) rpcErr(error);
    }
  });
  // Client PO from a PDF (Raj, Dec 2026): the po-reader Edge Function reads it with Claude; nothing is saved until "Create PO".
  window.firstboxPo = Object.freeze({
    async read(file) {
      const buf = new Uint8Array(await file.arrayBuffer()); let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      const { data, error } = await sb.functions.invoke('po-reader', { body: { pdf: btoa(bin), name: file.name } });
      if (error) {
        let msg = error.message || 'Could not read the PO';
        try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep the message */ }
        if (/Failed to send a request|not found|404/i.test(msg)) msg = 'The PO reader is not set up yet (deploy po-reader).';
        throw new Error(msg);
      }
      return data && data.po;
    }
  });
  // Enquiry e-mails (Raj, Dec 2026): the lead-intake Edge Function reads the mailbox, sends replies and saves every change to an enquiry.
  const inqCall = async (body) => {
    const { data, error } = await sb.functions.invoke('lead-intake', { body });
    if (error) {
      let msg = 'Could not reach the e-mail service. Check the internet and try again.';
      try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep the message */ }
      throw new Error(msg);
    }
    return data || {};
  };
  window.firstboxLeads = Object.freeze({
    check: (now) => inqCall({ action: 'mail', now: !!now }),
    reply: (id, rid, text) => inqCall({ action: 'reply', id, rid, text }),
    set: (id, o) => inqCall({ action: 'set', id, ...o })
  });
  // AI writes a reply, a person checks and sends it (Raj, Dec 2026): the reply-writer Edge Function only gives back text.
  window.firstboxReply = Object.freeze({
    async write(o) {
      const { data, error } = await sb.functions.invoke('reply-writer', { body: o });
      if (error) {
        let msg = 'Could not reach the writing service. Check the internet and try again.';
        try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep the message */ }
        throw new Error(msg);
      }
      return data || {};
    }
  });
  // Design files in the owner's Google Drive (Raj, Jan 2027): the design-drive Edge Function gives a one-time address, the browser sends the file straight to Google.
  const driveCall = async (body) => {
    const { data, error } = await sb.functions.invoke('design-drive', { body });
    if (error) {
      let msg = 'Could not reach the file service. Check the internet and try again.';
      try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* keep the message */ }
      throw new Error(msg);
    }
    return data || {};
  };
  window.firstboxDrive = Object.freeze({
    status: () => driveCall({ action: 'status' }),
    connect: () => driveCall({ action: 'connect' }),
    disconnect: () => driveCall({ action: 'disconnect' }),
    remove: (design, file) => driveCall({ action: 'remove', design, file }),
    clean: (design) => driveCall({ action: 'clean', design }),
    async upload(info, file, onProgress) {
      const st = await driveCall({ action: 'start', ...info, name: file.name, size: file.size, mime: file.type });
      await new Promise((res, rej) => {
        const x = new XMLHttpRequest(); x.open('PUT', st.url);
        if (x.upload && onProgress) x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
        // Whether it really arrived is asked from Google afterwards (finish), so an unreadable answer here is not a failure by itself.
        x.onload = () => x.status < 400 ? res() : rej(new Error('Google Drive did not accept ' + file.name + '. Try again.'));
        x.onerror = () => res(); x.onabort = () => rej(new Error('The upload was stopped.'));
        x.send(file);
      });
      try { return (await driveCall({ action: 'finish', design: info.design, file: st.file, size: file.size })).file; }
      catch (e) { throw new Error(/no longer|completely/.test(e.message) ? file.name + ' did not upload. Check the internet and try again.' : e.message); }
    }
  });
  window.firstboxGst = Object.freeze({
    async lookup(gstin) {
      const { data, error } = await sb.rpc('gst_lookup', { p_gstin: gstin });
      if (error) rpcErr(error);
      return data;
    },
    async setKey(key) {
      const { error } = await sb.rpc('set_gst_api_key', { p_key: key });
      if (error) rpcErr(error);
    },
    async isSet() {
      const { data, error } = await sb.rpc('gst_key_set');
      if (error) return false;
      return !!data;
    },
    // 'gstinapi' | 'appyflow' | null — null also when the newer database part (gst-lookup.sql, Dec 2026) isn't installed
    async source() {
      const { data, error } = await sb.rpc('gst_key_source');
      if (error) return undefined;
      return data || null;
    }
  });

  // E-way bills through the GSP gstinapi.in (supabase/ewaybill-api.sql). The key and passwords stay in the database.
  window.firstboxEwb = Object.freeze({
    async status() {
      const { data, error } = await sb.rpc('ewb_api_status');
      if (error) return { ready: false, missing: true };
      return data || { ready: false };
    },
    async setup(key, user, pass, test) {
      const { error } = await sb.rpc('set_ewb_api', { p_key: key, p_user: user, p_pass: pass, p_test: test });
      if (error) rpcErr(error);
    },
    async generate(gstin, payload) {
      const { data, error } = await sb.rpc('ewb_generate', { p_gstin: gstin, p_payload: payload });
      if (error) rpcErr(error);
      return data;
    },
    async pdf(gstin, no) {
      const { data, error } = await sb.rpc('ewb_pdf', { p_gstin: gstin, p_no: no });
      if (error) rpcErr(error);
      return data;
    },
    async cancel(gstin, no, reason, remark) {
      const { data, error } = await sb.rpc('ewb_cancel', { p_gstin: gstin, p_no: no, p_reason: reason, p_remark: remark });
      if (error) rpcErr(error);
      return data;
    }
  });

  // E-invoice (IRN) through gstinapi.in — supabase/einvoice-api.sql
  const einvRpc = async (fn, args) => { const { data, error } = await sb.rpc(fn, args); if (error) rpcErr(error); return data; };
  window.firstboxEinv = Object.freeze({
    async status() {
      const { data, error } = await sb.rpc('einv_api_status');
      if (error) return { ready: false, missing: true };
      return data || { ready: false };
    },
    setup: (user, pass) => einvRpc('set_einv_api', { p_user: user, p_pass: pass }),
    generate: (gstin, payload, type) => einvRpc('einv_generate', { p_gstin: gstin, p_payload: payload, p_type: type || 'INV' }),
    cancel: (gstin, irn, reason, remark) => einvRpc('einv_cancel', { p_gstin: gstin, p_irn: irn, p_reason: reason, p_remark: remark }),
    details: (gstin, irn) => einvRpc('einv_details', { p_gstin: gstin, p_irn: irn }),
    test: gstin => einvRpc('einv_test', { p_gstin: gstin })
  });

  window.claude = Object.freeze({
    async use(name) {
      if (!['db', 'user', 'downloads'].includes(name)) return null;
      await ready;
      return name === 'db' ? db : name === 'user' ? user : downloads;
    }
  });

  // ---------- start ----------
  async function signedIn(s) {
    session = s;
    try {
      let { data, error } = await sb.from('members').select('user_id,email,name,role,created_at,username').eq('user_id', s.user.id).maybeSingle();
      // Before supabase/team-logins.sql is run there is no username column: still let the owner in.
      if (error && /username/i.test(error.message || '')) ({ data, error } = await sb.from('members').select('user_id,email,name,role,created_at').eq('user_id', s.user.id).maybeSingle());
      if (error) throw error;
      if (!data) { showAuth('signin', { text: 'Your account is not set up in the database yet. Ask the owner to check the Supabase setup.', bad: true }); return; }
      me = data; members.set(data.user_id, data);
    } catch (e) {
      const m = String((e && e.message) || e || '');
      showAuth('signin', { text: /fetch|network|timeout/i.test(m) || !m ? 'Couldn’t reach the Firstbox database. Check your internet connection and try again.' : 'The Firstbox database gave an error: ' + m, bad: true });
      return;
    }
    hideAuth(); addSignOut(); startRealtime();
    resolveReady();
  }
  function start() {
    css();
    if (!window.supabase || !cfg.url || !cfg.key) {
      showAuth('signin', { text: 'This copy of the app is missing its database settings (config.js).', bad: true });
      return;
    }
    sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'firstbox-auth' } });
    let started = false;
    sb.auth.onAuthStateChange((event, s) => {
      if (s && !started) { started = true; signedIn(s); }
      else if (!s && event === 'SIGNED_OUT') location.reload();
      else if (s) session = s;
    });
    sb.auth.getSession().then(({ data }) => {
      if (data.session) { if (!started) { started = true; signedIn(data.session); } }
      else showAuth('signin', navigator.onLine ? null : { text: 'No internet connection. Connect to sign in.', bad: true });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
