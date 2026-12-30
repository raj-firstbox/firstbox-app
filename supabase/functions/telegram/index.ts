// Firstbox: the owner works with his assistant on Telegram (Raj, Dec 2026) — Supabase Edge Function "telegram".
//
// Same assistant as in the app: ../_shared/core.js is the app's own code (made from web/firstbox.html by tools/make-core.mjs), so numbers, rules, doubts and
// PDFs are the same. From Telegram (checked by the secret header) only the ONE linked private chat is answered. His message is kept as asktg/<id>; the reply is
// sent with a button for every card (m:<card> makes it and sends the PDF, d:<card> drops it). Diary entries are saved at once (r: removes them).
// Reminders: a diary line with remind is sent at its time. Postgres calls {action:'tick'} when one is due (supabase/telegram-reminders.sql, every minute; it needs no login
// because it only sends what is due to the linked chat). Buttons under it: n: done, h: in an hour, t: tomorrow 10 am. config/telegramTick = last call.
// A card he has not pressed is a waiting draft {n, name, input, state:'wait'} on the reply, which the app also shows as a card. The conversation is in
// config/telegramChat, the link in config/telegram {chat, user, name, bot, code, codeAt, at}; config/telegramLock lets one message work at a time.
// From the app (owner login): {action: 'status' | 'connect' | 'off'}.
// Secrets: TELEGRAM_BOT_TOKEN (from @BotFather, Raj types it in Supabase himself), ANTHROPIC_API_KEY. Optional: ANTHROPIC_ASSISTANT_MODEL.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import * as PDFLib from 'npm:pdf-lib@1.17.1';
import { step } from '../_shared/claude.ts';
import { core, LOGO_SRC } from '../_shared/core.js';

const env = (k: string, d = '') => Deno.env.get(k) ?? d;
const TOKEN = env('TELEGRAM_BOT_TOKEN').trim(), WAIT = Number(env('TELEGRAM_WAIT_MS', '2500'));
const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const hook = async () => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(TOKEN + ':firstbox-hook')))].map((b) => b.toString(16).padStart(2, '0')).join('');
const uid = () => Date.now().toString(36) + crypto.randomUUID().replace(/-/g, '').slice(0, 6);
const india = (ms: number) => new Date(ms + 19800000).toISOString();   // India time, whatever the server's clock zone

async function tg(method: string, body: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({})); if (!j.ok) throw new Error(j.description || 'Telegram answered ' + r.status); return j.result;
}
const get = async (col: string, id: string) => { const { data } = await sb.from('docs').select('data').eq('col', col).eq('id', id).maybeSingle(); return (data as any)?.data || null; };
const put = async (col: string, id: string, data: any) => { const { error } = await sb.from('docs').upsert({ col, id, data, updated_at: new Date().toISOString() }); if (error) throw new Error(error.message); };
const del = async (col: string, id: string) => { await sb.from('docs').delete().eq('col', col).eq('id', id); };
async function all(col: string) { const out: any[] = []; for (let f = 0; f < 50000; f += 1000) { const { data, error } = await sb.from('docs').select('id, data').eq('col', col).order('id').range(f, f + 999); if (error) throw new Error('The app data could not be read.'); out.push(...(data || [])); if ((data || []).length < 1000) break; } return out as { id: string; data: any }[]; }
const kb = (rows: { t: string; d: string }[]) => ({ inline_keyboard: rows.map((b) => [{ text: b.t.slice(0, 60), callback_data: b.d }]) });
const say = (chat: number, text: string, buttons?: { t: string; d: string }[]) => tg('sendMessage', { chat_id: chat, text: text.slice(0, 4000) || '…', ...(buttons?.length ? { reply_markup: kb(buttons) } : {}) });
async function sendPdf(chat: number, name: string, bytes: Uint8Array) {
  const f = new FormData(); f.append('chat_id', String(chat)); f.append('document', new Blob([bytes], { type: 'application/pdf' }), name);
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendDocument`, { method: 'POST', body: f, signal: AbortSignal.timeout(30000) }), j = await r.json().catch(() => ({})); if (!j.ok) throw new Error(j.description || 'Telegram ' + r.status);
}

// One message or button at a time, so two never work on the same card or take the same number.
async function locked<R>(work: () => Promise<R>): Promise<R> {
  const row = { col: 'config', id: 'telegramLock' }; let got = false;
  for (let i = 0; i < 280 && !got; i++) {
    const { data: l } = await sb.from('docs').select('data, updated_at').eq('col', row.col).eq('id', row.id).maybeSingle() as any, val = { ...row, data: { until: Date.now() + 160000 }, updated_at: new Date().toISOString() };
    if (!l) got = !(await sb.from('docs').insert(val)).error;
    else if (!(l.data?.until > Date.now())) { const { data } = await sb.from('docs').update(val).eq('col', row.col).eq('id', row.id).eq('updated_at', l.updated_at).select('id'); got = !!data?.length; }
    if (!got) await new Promise((r) => setTimeout(r, 500));
  }
  if (!got) throw new Error('busy');
  try { return await work(); } finally { await put(row.col, row.id, { until: 0 }).catch(() => {}); }
}

// ----- the app's code, running here -----
type Node = { tag: string; a: any; kids: any[] };
const h = (tag: string, a: any, ...kids: any[]): Node => ({ tag, a: a || {}, kids: kids.flat(9).filter((k) => k != null && k !== false && k !== '') });
const textOf = (n: any): string => {
  if (n == null || n === false) return ''; if (Array.isArray(n)) return n.map(textOf).filter(Boolean).join('\n'); if (typeof n !== 'object') return String(n);
  const k = n.kids; if (n.tag === 'input') return n.a.checked ? '☑ ' : '☐ ';
  if (n.tag === 'label' || n.tag === 'p' || n.tag === 'span' || n.tag === 'b') return k.map(textOf).join('');
  if (k.length === 2 && k[0].tag === 'span' && k[1].tag === 'b') return textOf(k[0]) + ': ' + textOf(k[1]);
  if (k.length === 2 && k[1].tag === 'b' && k[0].tag === 'div') return textOf(k[0]) + '\n= ' + textOf(k[1]);
  return k.map(textOf).filter(Boolean).join('\n');
};
const MAPS: Record<string, string> = { invoices: 'bills', payments: 'payments', billItems: 'billItems', clients: 'clients', purchases: 'purchases', supPayments: 'supPays', suppliers: 'suppliers', orders: 'orders', poRates: 'poRates', samples: 'samples', jobcards: 'cards', tmpCards: 'tmpCards', leads: 'leads', leadIndex: 'leadIndex', priceBook: 'priceBook', pastwork: 'past', diary: 'diary', accounts: 'accounts', expenses: 'expenses', journals: 'journals', inbox: 'inbox', stock: 'stock', jobs: 'jobs', rates: 'rates', asktg: 'tg' };
const NEW_ONLY = new Set(['invoices', 'samples', 'tmpCards', 'orders', 'diary']);   // a number that exists is never overwritten by a new record
const NAMES: Record<string, string> = { pi: 'draft_proforma', invoice: 'draft_invoice', po: 'draft_po', job: 'draft_job_card', sample: 'draft_sample', todo: 'draft_todo', client: 'draft_client_update' };

async function openApp() {
  const timers = new Map<number, () => void>(), writes: Promise<unknown>[] = []; let tn = 0, bad = '';
  const flush = async (path: string, f: () => any) => { const [col, id] = path.split('/'), data = JSON.parse(JSON.stringify(f())); let error: any;
    if (NEW_ONLY.has(col) && !known.has(path)) ({ error } = await sb.from('docs').insert({ col, id, data, updated_at: new Date().toISOString() })); else ({ error } = await sb.from('docs').upsert({ col, id, data, updated_at: new Date().toISOString() }));
    if (error) { bad = error.message || 'error'; console.error('telegram save', path, bad); return false; } known.add(path); return true; };
  const later = (path: string, f: () => any) => { writes.push(flush(path, f)); };
  const known = new Set<string>(), today = () => india(Date.now()).slice(0, 10);
  const C: any = core({
    h, $: (q: string) => q === '#logo' ? { src: LOGO_SRC } : null, go: () => {}, flush, scheduleSave: later, pageSave: later, removeDoc: async (path: string) => { const [c, id] = path.split('/'); await del(c, id); return true; }, today, LOGO: () => LOGO_SRC, loadPdfLib: async () => PDFLib, lastBackup: () => Date.now(),
    dyTime: (t: number) => t ? india(t).slice(11, 16) : '', dyAddDays: (n: number) => india(Date.now() + n * 86400000).slice(0, 10),
    setTimeout: (f: () => void) => { timers.set(++tn, f); return tn; }, clearTimeout: (n: number) => timers.delete(n),
    window: { scrollTo() {}, PDFLib, firstboxAsk: { step: (q: any) => step({ ...q, telegram: true }) } },
    document: { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, activeElement: null, createElementNS: () => ({}) }, localStorage: { getItem: () => null, setItem() {} },
  }), S = C.S;
  const [mem, cfg, billing, lists, ...cols] = await Promise.all([sb.from('members').select('user_id, name, role'), get('config', 'defaults'), get('shared', 'billing'), get('shared', 'lists'), ...Object.keys(MAPS).map(all)]) as any[];
  Object.keys(MAPS).forEach((col, i) => { S[MAPS[col]] = new Map(cols[i].map((d: any) => { known.add(col + '/' + d.id); return [d.id, col === 'poRates' ? d.data : { ...d.data, id: d.id }]; })); });
  const me = (mem.data || []).find((x: any) => x.role === 'owner') || {}, team = (mem.data || []).filter((x: any) => ['inventory', 'jobcards', 'sales', 'manager', 'admin'].includes(x.role));
  S.waLeads = new Map(); for (const [id, x] of S.leads) { if (C.waHidden(x)) { S.waLeads.set(id, x); S.leads.delete(id); } else if (!x.stage || C.STAGE_MAP[x.stage]) x.stage = C.STAGE_MAP[x.stage] || 'req'; }
  for (const x of S.inbox.values()) { if (x.status === 'added') x.status = 'client'; if (x.status === 'ignored') x.status = 'closed'; }
  S.settings = { ...S.settings, ...(cfg || {}) }; S.billing = billing; S.shared = lists || {}; S.team = new Map(team.map((x: any) => [x.user_id, { role: x.role, label: x.name || '', id: x.user_id }]));
  Object.assign(S, { role: 'owner', trueOwner: true, onServer: true, clock: () => india(Date.now()).slice(11, 16), myId: me.user_id || '', myName: String(me.name || 'Raj').trim().split(/[\s,–-]+/)[0], db: { doc: (p: string) => ({ get: async () => { const [c, id] = p.split('/'), d = await get(c, id); return { exists: !!d, data: () => d }; } }) }, view: 'home' });
  for (const k of [...Object.keys(S.loaded), ...Object.values(MAPS)]) S.loaded[k] = true;

  // the conversation so far
  const st = await get('config', 'telegramChat') || {}, a = S.ask = { log: [], msgs: st.msgs || [], events: st.events || [], cards: [] as any[], busy: false, text: '', say: '', turn: st.turn || 0, doubt: st.doubt || 0 };
  for (let i = 1; i <= (st.count || 0); i++) a.cards.push({ id: i, state: 'replaced', smp: new Set() });
  for (const c of st.cards || []) a.cards[c.id - 1] = { ...c, smp: new Set(c.smp || []) };
  if (st.at && Date.now() - st.at > 36 * 3600000) { a.msgs = []; for (const c of a.cards) if (c.state === 'open') a.events.push('Card ' + c.id + ' (' + NAMES[c.kind] + ') from earlier is still open: ' + JSON.stringify(c.input)); }
  const draft = (c: any) => c.tg && ((S.tg.get(c.tg.id) || {}).drafts || []).find((d: any) => d.n === c.tg.n);
  for (const c of a.cards) { const d = c.state === 'open' && draft(c); if (d && d.state !== 'wait') { c.state = d.state; a.events.push('Card ' + c.id + ' was ' + (d.state === 'done' ? 'finished' : d.state) + ' in the app'); } }
  for (const x of [...S.tg.values()].sort((p: any, q: any) => p.at - q.at)) for (const d of x.drafts || []) if (d.state === 'wait' && !a.cards.some((c) => c.tg && c.tg.id === x.id && c.tg.n === d.n)) {   // prepared before the buttons existed
    const n = a.cards.length; await C.askTool(d.name, { ...d.input, _tg: { id: x.id, n: d.n }, _doubts: [] }).catch(() => {}); if (a.cards.length > n) a.events.push('Card ' + a.cards.length + ' (' + d.name + ') from earlier is still open: ' + JSON.stringify(d.input)); }
  for (const x of S.tg.values()) if (x.rem && x.at > (st.at || 0)) a.events.push('Reminder sent to him: ' + x.text);
  a.log.length = 0;
  const settle = async () => { for (let i = 0; i < 5 && (timers.size || writes.length); i++) { const t = [...timers.values()]; timers.clear(); t.forEach((f) => f()); await Promise.all(writes.splice(0)); await new Promise((r) => setTimeout(r, 0)); } const b = bad; bad = ''; return b; };
  const keep = async () => {
    const m = a.msgs; while (JSON.stringify(m).length > 60000) { const k = m.findIndex((x: any, i: number) => i > 0 && x.role === 'user' && typeof x.content === 'string'); if (k < 1) break; m.splice(0, k); }
    await put('config', 'telegramChat', JSON.parse(JSON.stringify({ msgs: m, events: a.events, turn: a.turn, doubt: a.doubt, at: Date.now(), count: a.cards.length, cards: [...a.cards.filter((c) => c.w && c.state === 'done').slice(-20), ...a.cards.filter((c) => c.state === 'open')].map((c) => ({ ...c, smp: [...c.smp] })) })));
  };
  return { C, S, a, settle, keep, today };
}
type App = Awaited<ReturnType<typeof openApp>>;

const cardText = ({ C }: App, c: any) => { const K = C.ASK_CARDS[c.kind]; return [K.title(c).toUpperCase(), textOf(K.body(c)), c.doubts?.length ? 'Please check: ' + c.doubts.join(' ') : '', K.miss?.(c) ? 'Not complete yet. ' + K.miss(c) + ' Write it here.' : ''].filter(Boolean).join('\n\n'); };
const cardKeys = ({ C }: App, c: any) => { const K = C.ASK_CARDS[c.kind]; return [...(K.miss?.(c) ? [] : [{ t: c.kind === 'invoice' ? 'Make the invoice' : K.btn(c), d: 'm:' + c.id }]), { t: 'Drop it', d: 'd:' + c.id }]; };
async function pdfOf({ C, S }: App, type: string, id: string): Promise<[string, Uint8Array] | null> {
  if (type === 'temp_job_card') { const t = S.tmpCards.get(id); return t && [C.pdfName('Temporary job card ' + t.no + ' ' + (t.party || '')), await C.buildTmpPdf(t)]; }
  if (type === 'sample') { const s = S.samples.get(id); return s && [C.pdfName('Sample ' + s.id + ' ' + (s.client || '')), await C.buildSamplePdf(s)]; }
  const b = S.bills.get(id); return b && [C.billFileName(b), await C.buildBillPdf(b)];
}
const pdfTo = async (app: App, chat: number, type: string, id: string) => { try { const p = await pdfOf(app, type, id); if (p) await sendPdf(chat, p[0], p[1]); } catch (e) { console.error('telegram pdf', (e as Error).message); await say(chat, 'The PDF could not be sent here. You can download it in the app.'); } };

async function answer(chat: number, mine: string) {
  await new Promise((r) => setTimeout(r, WAIT));   // several messages typed one after the other get one reply
  await locked(async () => {
    const id = uid(), out: any = { who: 'app', at: Date.now(), text: '', drafts: [], saved: [] }; let app: App | null = null, open: { id: string; data: any }[] = [], opts: string[] = [], pdfs: any[] = [], cards: any[] = [];
    try {
      const log = await all('asktg'); open = log.filter((x) => x.data.who === 'me' && !x.data.ans && Date.now() - x.data.at < 900000).sort((a, b) => a.data.at - b.data.at || a.id.localeCompare(b.id));
      if (!open.some((x) => x.id === mine)) return;   // answered together with a later message
      tg('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {});
      app = await openApp(); const { C, a, S } = app, had = new Map(a.cards.map((c) => [c, c.state])), n0 = a.cards.length;
      await C.askSend(open.map((x) => x.data.text).join('\n'));
      const mineLog = a.log.filter((x: any) => x.who === 'app'); out.bad = mineLog.some((x: any) => x.bad) || undefined;
      for (const c of a.cards.slice(n0)) if (c.w && c.state === 'done') out.saved.push({ ids: c.w.ids, head: c.w.head, text: c.w.text.split('\n').slice(0, 2).join(': ').replace(': • ', ': ') + (c.w.ids.length > 1 ? ' and ' + (c.w.ids.length - 1) + ' more' : ''), full: c.w.text });
      cards = a.cards.slice(n0).filter((c) => c.state === 'open');
      for (const [c, was] of had) if (was === 'open' && c.state === 'replaced') C.tgSettle(c, 'replaced');
      for (const c of cards) { const i = { ...c.input }; for (const k of ['replaces', '_tg', '_doubts']) delete i[k]; c.input = i; c.tg = { id, n: c.id }; out.drafts.push({ n: c.id, name: NAMES[c.kind], input: i, state: 'wait' }); }
      out.text = mineLog.map((x: any) => x.text).filter(Boolean).join('\n\n').trim(); opts = mineLog.flatMap((x: any) => x.opts || []); pdfs = mineLog.filter((x: any) => x.pdf).map((x: any) => x.pdf);
      if (out.bad) out.text += '\n\nYour message is kept. ' + (/credit|billing/i.test(out.text) ? 'The AI account may be out of money.' : 'You can send it again in a minute.');
      if (out.saved.length) { if (/^(noted|saved|done)\.?$/i.test(out.text)) out.text = ''; out.text = 'Noted in your diary:\n\n' + out.saved.map((x: any) => x.full).join('\n\n') + (out.text ? '\n\n' + out.text : '') + (out.saved.some((x: any) => /\nReminder: /.test(x.full)) && !await get('config', 'telegramTick') ? '\n\nReminders are not switched on yet, so no message will come. The one-time step is in the app: chat, Telegram.' : ''); for (const x of out.saved) delete x.full; }
      if (await app.settle()) out.text += '\n\nSomething could not be saved. Please check it in the app.';
      S.tg.set(id, { ...out, id });
    } catch (e) { console.error('telegram', (e as Error).message); out.bad = true; out.text = 'This did not work just now. Your message is kept in the app. Send it again in a minute.'; }
    if (!out.text) out.text = cards.length ? 'Please check.' : out.saved.length ? 'Saved.' : 'I did not understand that. Please say it again.';
    if (opts.length) out.opts = opts;
    await put('asktg', id, out); await Promise.all(open.map((x) => put('asktg', x.id, { ...x.data, ans: true }))); if (app) await app.keep();
    await say(chat, out.text, opts.length ? opts.map((t, k) => ({ t, d: 'o:' + id + ':' + k })) : out.saved.map((s: any, k: number) => ({ t: 'Remove: ' + s.text, d: 'r:' + id + ':' + k })));
    if (app) { for (const c of cards) await say(chat, cardText(app, c), cardKeys(app, c)); for (const p of pdfs) await pdfTo(app, chat, p.type, p.id); }
  });
}

// He pressed a button under a card: make it (and send the PDF) or drop it.
async function press(chat: number, message: number, k: string, n: number) {
  const keys = (rows: any[]) => tg('editMessageReplyMarkup', { chat_id: chat, message_id: message, reply_markup: kb(rows) }).catch(() => {});
  await locked(async () => {
    const app = await openApp(), { C, S, a } = app, c = a.cards[n - 1]; if (!c) return;
    if (c.state !== 'open') { await keys([]); await say(chat, 'This one is already finished or was changed. Nothing more was made.'); await app.keep(); return; }
    let text = ''; const title = C.ASK_CARDS[c.kind].title(c);
    if (k === 'd') { c.state = 'dropped'; C.tgSettle(c, 'dropped'); a.events.push('Card ' + n + ' was dropped by Raj'); text = title + ' dropped. Nothing was saved.'; }
    else {
      tg('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {}); await keys([]);
      try { if (C.ASK_CARDS[c.kind].miss?.(c)) a.log.push({ bad: true, text: C.ASK_CARDS[c.kind].miss(c) }); else await C.ASK_CARDS[c.kind].make(c); } catch (e) { console.error('telegram make', (e as Error).message); }
    }
    const failed = await app.settle();
    if (k === 'm') {
      const no = c.bill ? S.bills.get(c.bill) : null;
      if (c.state !== 'done') { text = a.log.filter((x: any) => x.bad).map((x: any) => x.text).join(' ').replace('Check your internet and press', 'Press') || 'That did not work. Nothing was made. Press the button again.'; await keys(cardKeys(app, c)); }
      else text = (no ? (no.type === 'invoice' ? 'Tax invoice ' : 'PI ') + no.no + ' made for ' + no.client.name + '.' + (no.type === 'invoice' ? ' Add transport and packing in the app before the goods go.' : '') : c.tmp ? 'Job card ' + c.tmp + ' made for ' + S.tmpCards.get(c.tmp).party + '.' : c.smpId ? 'Sample ' + c.smpId + ' made for ' + S.samples.get(c.smpId).client + '.' + (S.samples.get(c.smpId).holdPay ? ' It is paid, so it goes to the floor after the payment.' : '') : title + ' saved.') + (failed ? ' Part of it could not be saved. Please check it in the app.' : '');
    }
    await app.keep(); await put('asktg', uid(), { who: 'app', at: Date.now(), text, drafts: [], saved: [] }); await say(chat, text);
    if (k === 'm' && c.state === 'done') { if (c.bill) await pdfTo(app, chat, 'bill', c.bill); else if (c.tmp) await pdfTo(app, chat, 'temp_job_card', c.tmp); else if (c.smpId) await pdfTo(app, chat, 'sample', c.smpId); }
  });
}

// ----- reminders -----
async function tick() {
  await put('config', 'telegramTick', { at: Date.now() });
  const link = await get('config', 'telegram') || {}; if (!link.chat) return;
  const now = india(Date.now()).slice(0, 16), docs = await all('diary'), by = new Map(docs.map((d) => [d.id, d.data])), groups = new Map<string, any[]>();
  for (const d of docs) if (d.data.remind && d.data.remind <= now && !d.data.reminded && !d.data.done) { const k = d.data.remind + '|' + (d.data.parent || d.id); groups.set(k, [...(groups.get(k) || []), d]); }
  for (const g of groups.values()) {
    const mine: any[] = [];   // claimed one by one, so two calls at the same time never send it twice
    for (const d of g) { const { data: row } = await sb.from('docs').select('data, updated_at').eq('col', 'diary').eq('id', d.id).maybeSingle() as any; if (!row || row.data.reminded) continue;
      const { data } = await sb.from('docs').update({ col: 'diary', id: d.id, data: { ...row.data, reminded: Date.now() }, updated_at: new Date().toISOString() }).eq('col', 'diary').eq('id', d.id).eq('updated_at', row.updated_at).select('id'); if (data?.length) mine.push(d); }
    if (!mine.length) continue;
    const head = by.get(mine[0].data.parent), id = uid(), text = 'Reminder\n' + (head ? head.text + '\n' : '') + mine.map((d) => (head ? '• ' : '') + d.data.text).join('\n');
    try { await put('asktg', id, { who: 'app', at: Date.now(), text, rem: mine.map((d) => d.id), drafts: [], saved: [] }); await say(link.chat, text, [{ t: 'Done', d: 'n:' + id }, { t: 'Remind me in 1 hour', d: 'h:' + id }, { t: 'Tomorrow, 10 am', d: 't:' + id }]); }
    catch (e) { console.error('telegram reminder', (e as Error).message); for (const d of mine) await put('diary', d.id, d.data); await del('asktg', id); }
  }
}
async function reminded(chat: number, message: number, k: string, id: string) {
  const x = await get('asktg', id); if (!x?.rem || x.did) return; x.did = k; await put('asktg', id, x); await tg('editMessageReplyMarkup', { chat_id: chat, message_id: message, reply_markup: kb([]) }).catch(() => {});
  const at = k === 'h' ? india(Date.now() + 3600000).slice(0, 16) : india(Date.now() + 86400000).slice(0, 10) + 'T10:00'; let n = 0;
  for (const i of x.rem) { const d = await get('diary', i); if (!d) continue; n++; if (k === 'n') d.done = { at: Date.now() }; else { d.remind = at; delete d.reminded; } d.updatedAt = Date.now(); await put('diary', i, d); }
  await say(chat, !n ? 'This was removed from your diary.' : k === 'n' ? 'Ticked in your diary.' : 'I will remind you ' + (k === 'h' ? 'at ' + at.slice(11) + '.' : 'tomorrow at 10 am.'));
}

async function fromTelegram(u: any) {
  const cb = u.callback_query, m = cb ? cb.message : u.message, from = (cb || m)?.from, chat = m?.chat; if (!m || !from || chat?.type !== 'private') return;
  const link = await get('config', 'telegram') || {}, text = String(m.text || '').trim();
  if (!cb && /^\/start\b/.test(text)) {
    const code = text.split(/\s+/)[1] || '';
    if (link.code && code === link.code && Date.now() - link.codeAt < 1800000) {
      await put('config', 'telegram', { bot: link.bot, chat: chat.id, user: from.id, name: [from.first_name, from.last_name].filter(Boolean).join(' '), at: Date.now() });
      await say(chat.id, 'Connected to your Firstbox app. Write to me here any time: things to remember, questions about your business, or work such as a PI, a sample or a job card. I show you what I prepared with a button; when you press it, it is made and the PDF comes here.');
    } else await say(chat.id, link.chat === chat.id && link.user === from.id ? 'You are already connected. Just write to me.' : 'This is a private assistant. To connect, use the button in the Firstbox app.');
    return;
  }
  if (link.chat !== chat.id || link.user !== from.id) return;   // anyone else: no answer at all
  let mine = text || String(m.caption || '').trim();
  if (cb) {
    await tg('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
    const [k, id, ix] = String(cb.data || '').split(':'); if (k === 'm' || k === 'd') return press(chat.id, m.message_id, k, Number(id)); if (k === 'n' || k === 'h' || k === 't') return reminded(chat.id, m.message_id, k, id);
    const d = await get('asktg', id); if (!d) return;
    if (k === 'r') { const s = (d.saved || [])[Number(ix)]; if (!s || s.gone) return; for (const x of s.ids || [s.id]) await del('diary', x); if (s.head && !(await all('diary')).some((x) => x.data.parent === s.head)) await del('diary', s.head); s.gone = true; await put('asktg', id, d);
      const left = d.saved.map((x: any, i: number) => ({ x, i })).filter((y: any) => !y.x.gone);
      await tg('editMessageReplyMarkup', { chat_id: chat.id, message_id: m.message_id, reply_markup: { inline_keyboard: left.map((y: any) => [{ text: ('Remove: ' + y.x.text).slice(0, 60), callback_data: 'r:' + id + ':' + y.i }]) } }).catch(() => {});
      await say(chat.id, 'Removed: ' + s.text); return; }
    mine = (d.opts || [])[Number(ix)] || ''; if (!mine || d.picked) return; d.picked = mine; await put('asktg', id, d);
    await tg('editMessageReplyMarkup', { chat_id: chat.id, message_id: m.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {}); await say(chat.id, '✓ ' + mine).catch(() => {});
  } else if (!text) {
    await say(chat.id, (m.voice || m.audio ? 'I cannot listen to voice notes. Use the mic on your keyboard, it types what you say.' : 'I can only read typed messages, not photos or files.') + (mine ? ' I will read the text you wrote with it.' : '')); if (!mine) return;
  }
  const id = 'u' + u.update_id, { error } = await sb.from('docs').insert({ col: 'asktg', id, data: { who: 'me', at: Date.now(), text: mine.slice(0, 4000) } });
  if (error) { if (error.code === '23505') return; await say(chat.id, 'This could not be saved. Please send it again.'); return; }   // 23505: Telegram sent the same message twice
  await answer(chat.id, id);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const secret = req.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (secret !== null) {
    if (!TOKEN || secret !== await hook()) return json({ error: 'No' }, 401);
    const u = await req.json().catch(() => null), work = u ? fromTelegram(u).catch((e) => console.error('telegram', e.message)) : Promise.resolve();
    const rt = (globalThis as any).EdgeRuntime; if (rt?.waitUntil) rt.waitUntil(work); else await work;
    return json({ ok: true });
  }
  const body = await req.json().catch(() => ({})) as any;
  if (body.action === 'tick') { await tick(); return json({ ok: true }); }
  const { data: u } = await sb.auth.getUser((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''));
  if (!u?.user) return json({ error: 'Please sign in again.' }, 401);
  const { data: mem } = await sb.from('members').select('role').eq('user_id', u.user.id).maybeSingle();
  if (!mem || (mem as any).role !== 'owner') return json({ error: 'Only the owner can use this.' }, 403);
  const { action } = body, link = await get('config', 'telegram') || {};
  if (!TOKEN) return json({ ready: false });
  try {
    if (action === 'connect') {
      const me = await tg('getMe', {}), code = crypto.randomUUID().replace(/-/g, '');
      await tg('setWebhook', { url: env('SUPABASE_URL') + '/functions/v1/telegram', secret_token: await hook(), allowed_updates: ['message', 'callback_query'], drop_pending_updates: !link.chat });
      await put('config', 'telegram', { ...link, bot: me.username, code, codeAt: Date.now() });
      return json({ ready: true, url: 'https://t.me/' + me.username + '?start=' + code });
    }
    if (action === 'off') { await tg('deleteWebhook', { drop_pending_updates: true }); await put('config', 'telegram', {}); return json({ ready: true, linked: false }); }
  } catch (e) { return json({ error: /unauthorized|not found/i.test((e as Error).message) ? 'Telegram does not accept the bot token. Copy it again from BotFather into Supabase.' : 'Telegram: ' + (e as Error).message }, 502); }
  return json({ ready: true, linked: !!link.chat, name: link.name || '', bot: link.bot || '', reminders: !!await get('config', 'telegramTick') });
});
