// Firstbox: design files in the owner's Google Drive (Raj, Jan 2027) — Edge Function "design-drive".
//
//   GET  ?code&state                       Google comes back here after the owner presses Connect.
//   POST {action}, with a Firstbox login:
//     status                               → {ready (keys saved), connected, again, email*, used*, limit*}   * owner / admin only
//     connect | disconnect                 owner / admin. connect → {url} of Google's permission page
//     start  {design, client, title, name, size, mime}  → {url, file}: the browser sends the file straight to Google with this one-time address
//     finish {design, file, size}          → {file:{id, name, size, url}}: checks it arrived and gives it a view link
//     remove {design, file}                moves one file of that design to the Drive bin
//
// Permission asked from Google: drive.file only — the app sees nothing in the Drive except what it put there itself.
// Files open with "anyone with the link can view", so designers, salespeople and the client need no Google login.
// Secrets: GOOGLE_DRIVE_CLIENT_ID, GOOGLE_DRIVE_CLIENT_SECRET. The key Google gives after Connect is kept in public.design_drive,
// which no login can read (supabase/design-team.sql).

import { createClient } from 'jsr:@supabase/supabase-js@2';

const env = (k: string, d = '') => (Deno.env.get(k) ?? d).trim();
const APP = env('APP_URL', 'https://raj-firstbox.github.io/firstbox-app/');
const SELF = env('SUPABASE_URL') + '/functions/v1/design-drive';
const SCOPE = 'https://www.googleapis.com/auth/drive.file', MAX = 2 * 1024 ** 3, API = 'https://www.googleapis.com/drive/v3';
const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
class Bad extends Error { constructor(m: string, public status = 400) { super(m); } }
const clean = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const okId = (v: unknown) => { const s = String(v ?? ''); if (!/^[A-Za-z0-9_-]{4,80}$/.test(s)) throw new Bad('Something is missing. Please try again.'); return s; };

type Store = { refresh?: string; state?: string; stateAt?: number; root?: string; email?: string; again?: boolean };
const load = async (): Promise<Store> => { const { data, error } = await sb.from('design_drive').select('data').eq('id', 'main').maybeSingle(); if (error) throw new Bad('The database part is not set up yet: run design-team.sql in Supabase.', 503); return (data?.data || {}) as Store; };
const save = async (s: Store) => { const { error } = await sb.from('design_drive').upsert({ id: 'main', data: s }); if (error) throw error; };
const keys = () => ({ id: env('GOOGLE_DRIVE_CLIENT_ID'), secret: env('GOOGLE_DRIVE_CLIENT_SECRET') });

const askToken = async (p: Record<string, string>) => {
  const k = keys(), r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: k.id, client_secret: k.secret, ...p }) });
  return { ok: r.ok, body: await r.json().catch(() => ({})) };
};
let cache: { from: string; token: string; until: number } | null = null;
async function token(s: Store): Promise<string> {
  if (!s.refresh) throw new Bad('Google Drive is not connected yet.', 409);
  if (cache && cache.from === s.refresh && cache.until > Date.now()) return cache.token;
  const t = await askToken({ grant_type: 'refresh_token', refresh_token: s.refresh });
  if (!t.ok) {
    console.error('token', t.body?.error);
    if (t.body?.error === 'invalid_grant') { await save({ ...s, again: true }); throw new Bad('Google Drive has to be connected again. The owner can do it on the Design team page.', 409); }
    throw new Bad('Google Drive did not answer. Try again in a minute.', 502);
  }
  cache = { from: s.refresh, token: t.body.access_token, until: Date.now() + (Number(t.body.expires_in || 3600) - 120) * 1000 };
  return cache.token;
}
async function g(tok: string, url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: 'Bearer ' + tok, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) } });
  if (!r.ok) {
    const e = await r.json().catch(() => ({})), why = e?.error?.errors?.[0]?.reason || '';
    console.error('drive', r.status, why, e?.error?.message);
    if (why === 'storageQuotaExceeded') throw new Bad('The Google Drive is full. Free some space in it, then try again.', 507);
    if (r.status === 404) throw new Bad('That file is no longer in Google Drive.', 404);
    if (why === 'accessNotConfigured') throw new Bad('The Google Drive API is not switched on in the Google project.', 502);
    throw new Bad('Google Drive refused this. Try again in a minute.', 502);
  }
  return r;
}
// A folder the app made earlier, found by the mark it carries; otherwise a new one.
async function folder(tok: string, key: string, value: string, name: string, parent?: string): Promise<string> {
  const q = `mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='${key}' and value='${value.replace(/[\\']/g, '')}' }` + (parent ? ` and '${parent}' in parents` : '');
  const f = (await (await g(tok, API + '/files?pageSize=1&fields=files(id)&q=' + encodeURIComponent(q))).json()).files?.[0];
  if (f) return f.id;
  return (await (await g(tok, API + '/files?fields=id', { method: 'POST', body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', appProperties: { [key]: value.replace(/[\\']/g, '') }, ...(parent ? { parents: [parent] } : {}) }) })).json()).id;
}
const back = (q: string) => new Response(null, { status: 302, headers: { Location: APP + '?drive=' + q + '#designs' } });

async function callback(u: URL) {
  const s = await load(), st = u.searchParams.get('state') || '';
  if (!st || st !== s.state || Date.now() - Number(s.stateAt || 0) > 15 * 60000) return back('late');
  const code = u.searchParams.get('code'); delete s.state; delete s.stateAt;
  if (!code) { await save(s); return back('no'); }
  const t = await askToken({ grant_type: 'authorization_code', code, redirect_uri: SELF });
  if (!t.ok || !t.body.refresh_token || !String(t.body.scope || '').includes(SCOPE)) { console.error('connect', t.body?.error, t.body?.scope); await save(s); return back('fail'); }
  const me = await (await g(t.body.access_token, API + '/about?fields=user(emailAddress)')).json().catch(() => ({})), email = me?.user?.emailAddress || '';
  await save({ refresh: t.body.refresh_token, email, ...(s.email === email && s.root ? { root: s.root } : {}) }); cache = null;
  return back('ok');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method === 'GET') return await callback(new URL(req.url));
    if (req.method !== 'POST') throw new Bad('Method not allowed', 405);
    const { data: u } = await sb.auth.getUser((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''));
    if (!u?.user) throw new Bad('Please sign in again.', 401);
    const { data: mem } = await sb.from('members').select('role').eq('user_id', u.user.id).maybeSingle();
    const role = mem?.role || '', own = role === 'owner' || role === 'admin';
    if (!own && !['design', 'sales'].includes(role)) throw new Bad('This login can’t use design files.', 403);
    const b = await req.json().catch(() => ({})) as Record<string, unknown>, k = keys(), ready = !!(k.id && k.secret);

    if (b.action === 'status') {
      const s = await load(), out: Record<string, unknown> = { ready, connected: ready && !!s.refresh && !s.again, again: !!s.again };
      if (own && out.connected) {
        try { const a = await (await g(await token(s), API + '/about?fields=storageQuota(limit,usage)')).json(); Object.assign(out, { email: s.email, used: Number(a.storageQuota?.usage || 0), limit: Number(a.storageQuota?.limit || 0) }); }
        catch (e) { const n = await load(); Object.assign(out, { connected: !n.again, again: !!n.again, email: s.email, problem: e instanceof Bad ? e.message : 'Google Drive did not answer.' }); }
      }
      return json(out);
    }
    if (b.action === 'connect') {
      if (!own) throw new Bad('Only the owner can connect Google Drive.', 403);
      if (!ready) throw new Bad('The two Google keys are not saved in Supabase yet.', 409);
      const s = await load(); s.state = crypto.randomUUID() + crypto.randomUUID(); s.stateAt = Date.now(); await save(s);
      return json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: k.id, redirect_uri: SELF, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state: s.state }) });
    }
    if (b.action === 'disconnect') {
      if (!own) throw new Bad('Only the owner can do this.', 403);
      const s = await load(); if (s.refresh) await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: s.refresh }) }).catch(() => null);
      await save({ email: s.email, root: s.root }); cache = null; return json({ ok: true });
    }

    // Files: only for a design this login may work on. A new one is not in the database yet (owner, or a salesperson asking for a KLD).
    const design = okId(b.design);
    const { data: d } = await sb.from('docs').select('data').eq('col', 'designs').eq('id', design).maybeSingle();
    if (!own && (d ? role === 'sales' && d.data?.salesId !== u.user.id : role !== 'sales')) throw new Bad('This design is with someone else.', 403);
    const s = await load(), tok = await token(s);

    if (b.action === 'start') {
      const size = Number(b.size), name = clean(b.name, 180) || 'File'; if (!(size > 0)) throw new Bad('This file is empty.'); if (size > MAX) throw new Bad('This file is over 2 GB. Share it as a link instead.');
      const client = clean(d?.data?.client || b.client, 80) || 'No client', title = clean(b.title, 90) || 'Design', ck = [...client.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')].slice(0, 30).join('') || 'none';
      const root = await folder(tok, 'fbxRoot', '1', 'Firstbox designs'), cf = await folder(tok, 'fbxClient', ck, client, root), df = await folder(tok, 'fbxDesign', design, title, cf);
      const id = (await (await g(tok, API + '/files/generateIds?count=1&space=drive&type=files')).json()).ids[0];
      const mime = /^[\w.+-]+\/[\w.+-]+$/.test(String(b.mime || '')) ? String(b.mime) : 'application/octet-stream', origin = req.headers.get('Origin');
      // the browser's own address goes along, so Google lets that page send the file itself
      const r = await g(tok, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', { method: 'POST', headers: { 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(size), ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify({ id, name, parents: [df], appProperties: { fbxFile: design } }) });
      const url = r.headers.get('location'); if (!url) throw new Bad('Google Drive did not accept the file. Try again.', 502);
      return json({ url, file: id });
    }
    const file = okId(b.file), f = await (await g(tok, API + '/files/' + file + '?fields=id,name,size,trashed,appProperties,webViewLink')).json();
    if (f.appProperties?.fbxFile !== design) throw new Bad('That file belongs to another design.', 403);
    if (b.action === 'finish') {
      if (f.trashed || (Number(b.size) > 0 && Number(f.size) !== Number(b.size))) throw new Bad('The file did not arrive completely. Please try again.', 409);
      await g(tok, API + '/files/' + file + '/permissions?fields=id', { method: 'POST', body: JSON.stringify({ role: 'reader', type: 'anyone' }) });
      return json({ file: { id: f.id, name: f.name, size: Number(f.size || 0), url: f.webViewLink || 'https://drive.google.com/file/d/' + f.id + '/view' } });
    }
    if (b.action === 'remove') { await g(tok, API + '/files/' + file + '?fields=id', { method: 'PATCH', body: JSON.stringify({ trashed: true }) }); return json({ ok: true }); }
    throw new Bad('Unknown action');
  } catch (e) {
    if (e instanceof Bad) return json({ error: e.message }, e.status);
    console.error(e); return json({ error: 'Something went wrong with Google Drive. Try again in a minute.' }, 500);
  }
});
