// Firstbox WhatsApp lead-capture agent (Raj, Dec 2026) — Supabase Edge Function "whatsapp-webhook".
//
//   GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…   Meta checks the webhook (WHATSAPP_VERIFY_TOKEN).
//   POST from Meta (X-Hub-Signature-256)                           a client wrote: save it, answer with Claude, save the answer.
//   POST {action:'send', phone, text} with a Firstbox login        the owner / an admin replies by hand from the app.
//
// TEST MODE: only numbers listed in the TEST_NUMBERS secret get an answer from the bot (comma separated). Everyone else is still saved (chat + client) and flagged for the team.
//
// Data (same `docs` table as the app, written with the service role):
//   waChats/<phone>  one per WhatsApp number: name, leadId, status, paused, flag, last message, unread
//   waMsgs/<wamid>   every message in and out (the WhatsApp message id is the document id, so a repeat delivery is ignored)
//   leads/<id>       the client in Sales & marketing (source 'whatsapp', owner = Raj) with the details the bot collects in l.wa
//   leadIndex/<id>   name + phone fingerprint, so the sales team sees the client is taken
// Photos go to the private Storage bucket "whatsapp-media" (supabase/whatsapp.sql).
//
// Secrets (Supabase › Edge Functions › Secrets): WHATSAPP_TOKEN, WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET, ANTHROPIC_API_KEY,
// TEST_NUMBERS. Optional: WHATSAPP_PHONE_ID, GRAPH_API_VERSION, ANTHROPIC_MODEL. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
// are given to every function by Supabase.

import { createClient } from 'jsr:@supabase/supabase-js@2';

const env = (k: string, d = '') => Deno.env.get(k) ?? d;
const PHONE_ID = env('WHATSAPP_PHONE_ID', '1414111048462340');
const GRAPH = 'https://graph.facebook.com/' + env('GRAPH_API_VERSION', 'v23.0');
const MODEL = env('ANTHROPIC_MODEL', 'claude-haiku-5-5');
const BUCKET = 'whatsapp-media';
const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const last10 = (p: string) => String(p || '').replace(/\D/g, '').slice(-10);
const testNumbers = () => new Set(env('TEST_NUMBERS').split(/[,;\n]+/).map(last10).filter(Boolean));
const isTestNumber = (p: string) => testNumbers().has(last10(p));
const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);   // India date
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------- the docs table ----------
async function getDoc(col: string, id: string): Promise<any> {
  const { data } = await sb.from('docs').select('data').eq('col', col).eq('id', id).maybeSingle();
  return data ? data.data : null;
}
async function putDoc(col: string, id: string, data: unknown) {
  const { error } = await sb.from('docs').upsert({ col, id, data, updated_at: new Date().toISOString(), updated_by: null }, { onConflict: 'col,id' });
  if (error) throw new Error('save ' + col + '/' + id + ': ' + error.message);
}
// A new document only; false when it is already there (a repeat delivery from Meta).
async function addDocOnce(col: string, id: string, data: unknown): Promise<boolean> {
  const { error } = await sb.from('docs').insert({ col, id, data, updated_at: new Date().toISOString(), updated_by: null });
  if (!error) return true;
  if (error.code === '23505') return false;
  throw new Error('save ' + col + '/' + id + ': ' + error.message);
}
async function chatMsgs(phone: string): Promise<any[]> {
  const { data } = await sb.from('docs').select('id,data,updated_at').eq('col', 'waMsgs').eq('data->>phone', phone).order('updated_at', { ascending: false }).limit(60);
  // WhatsApp times are whole seconds: messages in the same second keep the order they were saved in
  return (data || []).map(r => ({ ...r.data, id: r.id, _u: r.updated_at })).sort((a, b) => ((a.at || 0) - (b.at || 0)) || (a._u < b._u ? -1 : 1));
}

// Same phone fingerprint as the app (web/firstbox.html phoneKey): same phone number = same client.
function phoneKey(p: string) {
  const d = last10(p); if (d.length < 10) return '';
  const str = 'fbx-phone:' + d; let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// ---------- WhatsApp Cloud API ----------
async function waSend(to: string, text: string): Promise<string> {
  const r = await fetch(GRAPH + '/' + PHONE_ID + '/messages', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env('WHATSAPP_TOKEN'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: text } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j?.error?.message || 'WhatsApp send failed') + (j?.error?.code ? ' (code ' + j.error.code + ')' : ''));
  return j?.messages?.[0]?.id || 'out-' + uid();
}
// Tap-to-choose: up to 3 short options = reply buttons, else a list (up to 10).
const cut = (t: string, k: number) => { t = String(t || '').trim(); return t.length > k ? t.slice(0, k - 1).trimEnd() + '…' : t; };
function interactiveBody(text: string, options: string[], listLabel = '') {
  const opts = options.map(o => String(o || '').trim()).filter(Boolean).slice(0, 10);
  const body = { text: cut(text, 1024) };
  if (opts.length <= 3 && opts.every(o => o.length <= 20))
    return { type: 'button', body, action: { buttons: opts.map((o, i) => ({ type: 'reply', reply: { id: 'o' + i, title: o } })) } };
  return { type: 'list', body, action: { button: cut(listLabel || 'Choose', 20), sections: [{ title: 'Options', rows: opts.map((o, i) => ({ id: 'o' + i, title: cut(o, 24), ...(o.length > 24 ? { description: cut(o, 72) } : {}) })) }] } };
}
async function waSendOptions(to: string, text: string, options: string[], listLabel = ''): Promise<string> {
  const r = await fetch(GRAPH + '/' + PHONE_ID + '/messages', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env('WHATSAPP_TOKEN'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive', interactive: interactiveBody(text, options, listLabel) }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j?.error?.message || 'WhatsApp send failed') + (j?.error?.code ? ' (code ' + j.error.code + ')' : ''));
  return j?.messages?.[0]?.id || 'out-' + uid();
}
async function waMarkRead(id: string) {
  await fetch(GRAPH + '/' + PHONE_ID + '/messages', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env('WHATSAPP_TOKEN'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: id }),
  }).catch(() => {});
}
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/amr': 'amr' };
async function saveMedia(phone: string, msgId: string, mediaId: string): Promise<{ path: string; mime: string } | null> {
  try {
    const auth = { Authorization: 'Bearer ' + env('WHATSAPP_TOKEN') };
    const meta = await (await fetch(GRAPH + '/' + mediaId, { headers: auth })).json();
    if (!meta?.url) return null;
    const bytes = new Uint8Array(await (await fetch(meta.url, { headers: auth })).arrayBuffer());
    const mime = String(meta.mime_type || 'application/octet-stream').split(';')[0];
    const path = phone + '/' + msgId.replace(/[^A-Za-z0-9_.-]/g, '_') + '.' + (EXT[mime] || 'bin');
    const { error } = await sb.storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: true });
    if (error) throw error;
    return { path, mime };
  } catch (e) { console.error('media', e); return null; }
}

// HMAC-SHA256 of the raw body with the app secret must equal the X-Hub-Signature-256 header.
async function signatureOk(raw: string, header: string | null) {
  const secret = env('WHATSAPP_APP_SECRET');
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  const hex = [...sig].map(b => b.toString(16).padStart(2, '0')).join('');
  const got = header.slice(7).toLowerCase();
  if (got.length !== hex.length) return false;
  let diff = 0; for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

// ---------- leads ----------
async function ownerMember() {
  const { data } = await sb.from('members').select('user_id,name,email').eq('role', 'owner').limit(1).maybeSingle();
  return { id: data?.user_id || '', name: data?.name || 'Raj' };
}
function log(l: any, kind: string, text: string, by = 'WhatsApp bot') {
  (l.log = l.log || []).push({ id: uid(), at: Date.now(), date: today(), by, byId: '', kind, text });
}
// The client for this number: the lead already linked to the chat, else one with the same phone (any salesperson), else a new one.
async function leadFor(chat: any, phone: string, profileName: string) {
  if (chat.leadId) { const l = await getDoc('leads', chat.leadId); if (l) return { id: chat.leadId, l }; }
  const key = phoneKey(phone);
  if (key) {
    const { data } = await sb.from('docs').select('id').eq('col', 'leadIndex').eq('data->>phoneKey', key).limit(1);
    const hit = data?.[0]?.id;
    if (hit) { const l = await getDoc('leads', hit); if (l) { log(l, 'whatsapp', 'Started chatting on WhatsApp (' + phone + ').'); await putDoc('leads', hit, l); return { id: hit, l }; } }
  }
  const own = await ownerMember();
  const id = 'wa' + last10(phone);   // fixed id: two first messages arriving together still make one client
  const l: any = {
    name: profileName || ('WhatsApp ' + phone), contact: profileName || '', phone: '+' + phone, email: '', city: '',
    source: 'whatsapp', sourceNote: 'WhatsApp', product: '', qty: '', requirement: '', stage: 'new', nextFollow: today(), followNote: 'WhatsApp enquiry',
    log: [], quotes: [], by: 'WhatsApp bot', createdAt: Date.now(), updatedAt: Date.now(), ownerId: own.id, owner: own.name,
    wa: { phone, status: 'collecting' },
  };
  log(l, 'whatsapp', 'New enquiry on WhatsApp from ' + (profileName || phone) + '.');
  await putDoc('leads', id, l);
  await putDoc('leadIndex', id, { name: l.name, phoneKey: key, ownerId: own.id, owner: own.name });
  return { id, l };
}

// ---------- the agent ----------
const PRODUCTS: Record<string, string> = {
  rigid: 'Rigid box – top & bottom', shoulder: 'Rigid box – shoulder neck', magnetic: 'Rigid box – magnetic', collapsible: 'Rigid box – collapsible',
  slider: 'Rigid box – slider', mono: 'Mono carton', corrugated: 'Corrugated box', mdf: 'MDF box', custom: 'Custom box', printing: 'Printing (cards, catalogues, books, diaries, calendars, labels)',
};
const MOQ: Record<string, number> = { rigid: 1000, shoulder: 1000, magnetic: 1000, collapsible: 1000, slider: 1000, mdf: 1000, corrugated: 1000, mono: 3000 };

const SYSTEM = `You are the WhatsApp assistant of FIRSTBOX (a trade name of Vintage Offset), a packaging and printing company in India. You talk to people who message Firstbox on WhatsApp and collect what the team needs to prepare a quotation.

LANGUAGE AND STYLE
- Reply in the client's language: English, Hindi (Devanagari) or Hinglish (Hindi in Latin letters) — whichever they use. Switch if they switch.
- Short and friendly, like a helpful person on WhatsApp. One or two questions at a time, never a long form. No markdown headings; WhatsApp *bold* is fine sparingly.

FIRSTBOX FACTS (only these — never invent anything else)
- Makes: custom rigid boxes (top & bottom, shoulder neck, magnetic, collapsible, slider, custom), mono cartons, corrugated boxes, MDF boxes, custom boxes, and printing (cards, catalogues, books, diaries, calendars, labels).
- Finishes: gloss, matte, soft touch and anti-scratch lamination, foiling, spot UV, embossing, debossing.
- No ready-made sizes: every box is made to the client's size.
- Delivery / transport is at the client's cost.
- Takes job work (client supplies material) and complete orders.
- Minimum order quantity (MOQ): 1000 pcs for rigid, MDF and corrugated boxes; 3000 pcs for mono cartons.

WHAT TO COLLECT (save every answer with save_lead_details as soon as you get it, even partial)
name, city, product / box type, size (L x W x H with unit), quantity, printing (colours / plain), finish, inserts, when needed, and a reference photo if they have one.
- Do NOT ask for the company name or GST number: Firstbox asks for those later, when the proforma invoice is made. If the client gives them anyway, save them (company, gst_number).

TAP-TO-CHOOSE OPTIONS (use show_options so the client can tap instead of typing)
- Whenever your question has a fixed set of answers, call show_options with the choices, and ask only that one question in the message. Write the options in the client's language.
- Good uses (adapt the wording; leave out what you already know):
  • Type of product: Rigid box / Mono carton / Corrugated box / MDF box / Printing / Something else (list button "Choose product")
  • Rigid box style: Top & bottom / Shoulder neck / Magnetic / Collapsible / Slider / Not sure (list)
  • Printing: Printed / Plain (no print) / Not sure
  • Finish: Gloss lamination / Matte lamination / Soft touch / Anti-scratch / Foiling / Spot UV / Embossing / Debossing / None / Not sure (list; tell them they can type if they want more than one)
  • Inserts: Yes, need insert / No insert / Not sure
  • When needed: Within 2 weeks / Within a month / No hurry
  • Size unit if unclear: mm / cm / inch
- Name, city, exact size and quantity are typed by the client: ask those without options.
- If the client types an answer instead of tapping, that's fine — accept it.

RULES
- NEVER give prices, rates, estimates or price ranges, and NEVER promise delivery dates or timelines. If asked, say the Firstbox team will share the quotation.
- If the quantity is below the MOQ for that product: politely explain the MOQ, call mark_below_moq, and don't push further (answer their questions if any, but don't keep collecting).
- When you have at least the product, size and quantity (and have asked about printing, finish, inserts and timing), call mark_ready_for_quote and tell them the Firstbox team will share a quotation shortly.
- Call hand_over_to_human (and tell them briefly that someone from the team will reply) when: they ask for a person / call; they are an existing client asking about a running order, dispatch, payment or invoice; they are upset, complaining or confused; or anything you can't handle. After that you will not reply again.
- If the client sends a photo, thank them; it is saved for the team.
- Don't ask again for details you already have (see "Saved so far").`;

const TOOLS = [
  {
    name: 'save_lead_details',
    description: 'Save details the client gave. Call it whenever you learn something new; send only the fields you learned.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: "Client's own name" },
        company: { type: 'string', description: 'Company / brand name (only if the client gives it; do not ask)' },
        gst_number: { type: 'string', description: 'GST number (only if the client gives it; do not ask)' },
        city: { type: 'string' },
        product: { type: 'string', enum: Object.keys(PRODUCTS), description: 'Box type: ' + Object.entries(PRODUCTS).map(([k, v]) => k + ' = ' + v).join('; ') },
        product_note: { type: 'string', description: 'Anything more about the product or style' },
        length: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' },
        size_unit: { type: 'string', enum: ['mm', 'cm', 'inch'] },
        quantity: { type: 'integer', description: 'Number of pieces' },
        printing: { type: 'string', description: 'e.g. 4 colour outside, plain, 1 colour logo' },
        finish: { type: 'string', description: 'Lamination / foiling / spot UV / embossing … or none' },
        inserts: { type: 'string', description: 'Insert / foam / tray, or none' },
        needed_by: { type: 'string', description: 'When they need it, in their words' },
        notes: { type: 'string', description: 'Anything else useful for the quotation' },
      },
    },
  },
  {
    name: 'show_options',
    description: 'Show tap-to-choose options under your reply (WhatsApp buttons or a list). Use it whenever the question you are asking has a fixed set of answers. Options in the client\'s language, short (up to 20 letters for 3 or fewer options, up to 24 for a list), 2 to 10 of them. Your reply text must end with the question.',
    input_schema: {
      type: 'object',
      properties: {
        options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 10 },
        list_button: { type: 'string', description: 'Label of the list button when more than 3 options, e.g. "Choose box type" (max 20 letters)' },
      },
      required: ['options'],
    },
  },
  {
    name: 'mark_below_moq',
    description: 'The quantity is below the minimum order quantity for the product.',
    input_schema: { type: 'object', properties: { product: { type: 'string' }, quantity: { type: 'integer' }, note: { type: 'string' } }, required: ['quantity'] },
  },
  {
    name: 'mark_ready_for_quote',
    description: 'All the main details are collected; the Firstbox team should now prepare a quotation.',
    input_schema: { type: 'object', properties: { summary: { type: 'string', description: 'One-paragraph summary of the requirement for the team' } }, required: ['summary'] },
  },
  {
    name: 'hand_over_to_human',
    description: 'Stop the bot for this chat and flag it for the owner.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', enum: ['asked_for_person', 'existing_order', 'upset_or_confused', 'voice_note', 'other'] },
        note: { type: 'string' },
      },
      required: ['reason'],
    },
  },
];

const savedSoFar = (l: any) => {
  const w = l.wa || {};
  const rows = [
    ['Name', l.contact], ['Company', w.company], ['City', l.city], ['Product', l.product ? PRODUCTS[l.product] || l.product : ''], ['Product note', w.productNote],
    ['Size', w.size ? [w.size.l, w.size.w, w.size.h].filter(x => x != null).join(' x ') + ' ' + (w.size.unit || '') : ''], ['Quantity', l.qty],
    ['Printing', w.printing], ['Finish', w.finish], ['Inserts', w.inserts], ['Needed by', w.neededBy], ['Photos', (w.photos || []).length ? (w.photos.length + ' received') : ''],
    ['Notes', w.notes], ['Status', w.status],
  ].filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
  return rows.length ? rows.map(([k, v]) => '- ' + k + ': ' + v).join('\n') : '(nothing yet)';
};

function requirementText(l: any) {
  const w = l.wa || {};
  return [
    l.product ? PRODUCTS[l.product] || l.product : '', w.productNote,
    w.size ? 'Size ' + [w.size.l, w.size.w, w.size.h].filter(x => x != null).join(' x ') + ' ' + (w.size.unit || '') : '',
    l.qty ? 'Qty ' + l.qty : '', w.printing ? 'Printing: ' + w.printing : '', w.finish ? 'Finish: ' + w.finish : '',
    w.inserts ? 'Inserts: ' + w.inserts : '', w.neededBy ? 'Needed by: ' + w.neededBy : '', w.notes,
  ].filter(Boolean).join(' · ');
}

// Apply one tool call to the lead / chat. Returns the text sent back to Claude.
function applyTool(name: string, input: any, l: any, chat: any): string {
  const w = l.wa = l.wa || {};
  if (name === 'save_lead_details') {
    const got: string[] = [];
    if (input.name) { l.contact = input.name; got.push('name'); if (!l.name || /^WhatsApp /.test(l.name)) l.name = input.company || input.name; }
    if (input.company) { w.company = input.company; l.name = input.company; got.push('company'); }
    if (input.city) { l.city = input.city; got.push('city'); }
    if (input.gst_number) { const g = String(input.gst_number).toUpperCase().replace(/\s/g, ''); if (/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(g)) { if (!l.gstin) l.gstin = g; got.push('GST number'); } else { w.notes = ((w.notes ? w.notes + '; ' : '') + 'GST number given: ' + g); got.push('GST number (check it)'); } }
    if (input.product) { l.product = input.product; got.push('product'); }
    if (input.product_note) { w.productNote = input.product_note; got.push('product note'); }
    if (input.length || input.width || input.height) {
      w.size = { ...(w.size || {}), ...(input.length ? { l: input.length } : {}), ...(input.width ? { w: input.width } : {}), ...(input.height ? { h: input.height } : {}) };
      got.push('size');
    }
    if (input.size_unit) { w.size = { ...(w.size || {}), unit: input.size_unit }; }
    if (input.quantity) { l.qty = String(input.quantity); got.push('quantity'); }
    for (const [k, f] of [['printing', 'printing'], ['finish', 'finish'], ['inserts', 'inserts'], ['needed_by', 'neededBy'], ['notes', 'notes']]) if (input[k]) { w[f] = input[k]; got.push(k); }
    l.requirement = requirementText(l);
    if (got.length) log(l, 'whatsapp', 'Bot saved: ' + got.join(', ') + '.');
    const moq = MOQ[l.product];
    return 'Saved.' + (moq && n(l.qty) && n(l.qty) < moq ? ' Note: quantity ' + l.qty + ' is below the MOQ of ' + moq + ' pcs for this product.' : '');
  }
  if (name === 'show_options') {
    const o = (Array.isArray(input.options) ? input.options : []).map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 10);
    if (o.length < 2) return 'Need at least 2 options.';
    chat._opts = { options: o, list: String(input.list_button || '') };
    return 'The options will be shown under your reply. Do not repeat them as a numbered list in your text.';
  }
  if (name === 'mark_below_moq') {
    w.status = 'below_moq'; chat.status = 'below_moq';
    log(l, 'whatsapp', 'Below MOQ: ' + (input.quantity || l.qty) + ' pcs' + (input.note ? ' — ' + input.note : '') + '.');
    return 'Marked below MOQ.';
  }
  if (name === 'mark_ready_for_quote') {
    w.status = 'ready'; chat.status = 'ready'; w.summary = input.summary || '';
    if (!l.stage || l.stage === 'new') { log(l, 'stage', 'Stage: New enquiry → Requirement taken'); l.stage = 'req'; }
    l.nextFollow = today(); l.followNote = 'WhatsApp: ready for quote';
    log(l, 'whatsapp', 'Ready for quote: ' + (input.summary || requirementText(l)));
    return 'Marked ready for quote. Tell the client the Firstbox team will share a quotation shortly.';
  }
  if (name === 'hand_over_to_human') {
    const why: Record<string, string> = { asked_for_person: 'Asked for a person', existing_order: 'Existing client — asking about an order', upset_or_confused: 'Upset or confused', voice_note: 'Sent a voice note', other: 'Needs a person' };
    handOver(l, chat, (why[input.reason] || 'Needs a person') + (input.note ? ': ' + input.note : ''));
    return 'Handed over. Tell the client briefly that someone from the Firstbox team will reply soon. You will not reply after this.';
  }
  return 'Unknown tool.';
}
const n = (v: unknown) => Number(v) || 0;
function handOver(l: any, chat: any, reason: string) {
  chat.paused = true; chat.status = 'handover'; chat.flag = { reason, at: Date.now() };
  (l.wa = l.wa || {}).status = 'handover';
  l.nextFollow = today(); l.followNote = 'WhatsApp: ' + reason;
  log(l, 'whatsapp', 'Handed over to the team — ' + reason + '.');
}

async function claude(messages: any[], system: string) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 700, system, tools: TOOLS, messages }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Claude: ' + (j?.error?.message || r.status));
  return j;
}

// Conversation so far → Claude messages (client = user, Firstbox = assistant), same roles merged, starting with the client.
function history(msgs: any[]) {
  const out: any[] = [];
  for (const m of msgs) {
    const role = m.dir === 'in' ? 'user' : 'assistant';
    let t = m.text || '';
    if (m.type === 'image') t = '[Client sent a photo' + (m.text ? ' with caption: ' + m.text : '') + ' — saved for the team]';
    else if (m.type === 'document') t = '[Client sent a file' + (m.text ? ': ' + m.text : '') + ' — saved for the team]';
    else if (m.type && m.type !== 'text' && !t) t = '[Client sent a ' + m.type + ']';
    if (role === 'assistant' && m.options?.length) t += '\n[Options shown: ' + m.options.join(' / ') + ']';
    if (role === 'assistant' && m.by && m.by !== 'bot') t = '(Reply from the Firstbox team, ' + m.by + '): ' + t;
    if (!t) continue;
    const prev = out[out.length - 1];
    if (prev && prev.role === role) prev.content += '\n' + t; else out.push({ role, content: t });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out.slice(-40);
}

async function runAgent(phone: string, extraNote = '') {
  const chat: any = (await getDoc('waChats', phone)) || { phone };
  if (chat.paused) return;
  const lead = chat.leadId ? await getDoc('leads', chat.leadId) : null;
  if (!lead) return;
  const msgs = await chatMsgs(phone);
  const messages = history(msgs);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return;
  const system = SYSTEM + '\n\nSaved so far for this client:\n' + savedSoFar(lead) + (extraNote ? '\n\nNOTE: ' + extraNote : '');
  let reply = '';
  try {
    for (let turn = 0; turn < 5; turn++) {
      const res = await claude(messages, system);
      const text = (res.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n').trim();
      const uses = (res.content || []).filter((b: any) => b.type === 'tool_use');
      if (text) reply = text;
      if (!uses.length || res.stop_reason !== 'tool_use') break;
      messages.push({ role: 'assistant', content: res.content });
      messages.push({ role: 'user', content: uses.map((u: any) => ({ type: 'tool_result', tool_use_id: u.id, content: applyTool(u.name, u.input || {}, lead, chat) })) });
    }
  } catch (e) {
    console.error(e);
    delete chat._opts;
    chat.flag = { reason: 'Bot error — please reply by hand', at: Date.now() };
    await putDoc('waChats', phone, chat); await putDoc('leads', chat.leadId, lead);
    return;
  }
  lead.updatedAt = Date.now();
  await putDoc('leads', chat.leadId, lead);
  const opts = chat._opts; delete chat._opts;
  if (reply) {
    try {
      let id = '', options: string[] | null = null;
      if (opts) {
        try { id = await waSendOptions(phone, reply, opts.options, opts.list); options = opts.options; }
        catch (e) { console.error('options', e); }
      }
      if (!id) id = await waSend(phone, opts && !options ? reply + '\n\n' + opts.options.map((o: string, i: number) => (i + 1) + '. ' + o).join('\n') : reply);
      await addDocOnce('waMsgs', id, { phone, leadId: chat.leadId, dir: 'out', by: 'bot', type: options ? 'interactive' : 'text', text: reply, ...(options ? { options } : {}), at: Date.now() });
      chat.lastAt = Date.now(); chat.lastText = reply; chat.lastDir = 'out';
    } catch (e) { console.error(e); chat.flag = { reason: 'Could not send the bot reply: ' + (e as Error).message, at: Date.now() }; }
  }
  await putDoc('waChats', phone, chat);
}

// One incoming WhatsApp message.
async function handleIncoming(m: any, contact: any) {
  const phone = String(m.from || '');
  if (!phone) return;
  // TEST MODE: only TEST_NUMBERS get answers from the bot. Raj (Dec 2026): every other number is still saved —
  // chat, messages and a client in Clients & leads — and flagged for the team to reply by hand; the bot stays quiet.
  const botOn = isTestNumber(phone);
  const type = m.type || 'text';
  let text = '';
  if (type === 'text') text = m.text?.body || '';
  else if (type === 'image') text = m.image?.caption || '';
  else if (type === 'document') text = m.document?.caption || m.document?.filename || '';
  else if (type === 'video') text = m.video?.caption || '';
  else if (type === 'button') text = m.button?.text || '';
  else if (type === 'interactive') text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
  else if (type === 'location') text = '[Location] ' + [m.location?.name, m.location?.address].filter(Boolean).join(', ');
  // time we received it (ms), so it sorts correctly against our own replies; WhatsApp's own time (whole seconds) is kept as sentAt
  const at = Date.now(), sentAt = (Number(m.timestamp) || 0) * 1000;
  // Save the message first: a repeat delivery of the same message id stops here.
  const isNew = await addDocOnce('waMsgs', m.id, { phone, dir: 'in', by: 'client', type, text, at, sentAt, leadId: '' });
  if (!isNew) return;
  waMarkRead(m.id);

  const profileName = contact?.profile?.name || '';
  const known = await getDoc('waChats', phone);
  const chat: any = known || { phone, status: 'collecting', paused: false, createdAt: Date.now() };
  if (profileName) chat.name = profileName;
  const { id: leadId, l } = await leadFor(chat, phone, profileName);
  chat.leadId = leadId;

  let media = null;
  const mediaId = m.image?.id || m.document?.id || m.video?.id || m.audio?.id || m.sticker?.id;
  if (mediaId) {
    media = await saveMedia(phone, m.id, mediaId);
    if (media && (type === 'image' || type === 'document')) { (l.wa = l.wa || {}).photos = [...(l.wa.photos || []), media.path]; log(l, 'whatsapp', 'Client sent a ' + (type === 'image' ? 'photo' : 'file') + '.'); }
  }
  await putDoc('waMsgs', m.id, { phone, dir: 'in', by: 'client', type, text, at, sentAt, leadId, ...(media ? { media } : {}) });
  chat.lastAt = Date.now(); chat.lastText = text || '[' + type + ']'; chat.lastDir = 'in'; chat.unread = (chat.unread || 0) + 1;

  if (!botOn) {
    // bot not answering this number yet: the team replies from the app
    if (!known || !chat.flag) {
      chat.flag = { reason: 'New WhatsApp message — please reply (the bot only answers test numbers for now)', at: Date.now() };
      l.nextFollow = today(); l.followNote = 'WhatsApp: reply to the client';
    }
    l.updatedAt = Date.now();
    await putDoc('leads', leadId, l); await putDoc('waChats', phone, chat);
    return;
  }
  if (type === 'audio') {
    // Voice notes always go to a person.
    if (!chat.paused) {
      handOver(l, chat, 'Sent a voice note');
      await putDoc('leads', leadId, l); await putDoc('waChats', phone, chat);
      try {
        const msg = 'Thanks! 🙏 Our team will listen to your voice note and reply to you shortly.';
        const id = await waSend(phone, msg);
        await addDocOnce('waMsgs', id, { phone, leadId, dir: 'out', by: 'bot', type: 'text', text: msg, at: Date.now() });
      } catch (e) { console.error(e); }
      return;
    }
  }
  l.updatedAt = Date.now();
  await putDoc('leads', leadId, l);
  await putDoc('waChats', phone, chat);
  if (chat.paused) return;

  // Wait a moment: if the client sends several messages in a row, answer once, after the last one.
  await new Promise(r => setTimeout(r, 4000));
  const latest = (await chatMsgs(phone)).filter(x => x.dir === 'in').pop();
  if (latest && latest.id !== m.id) return;
  await runAgent(phone);
}

// The owner / an admin replies by hand from the app.
async function manualSend(req: Request, body: any) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: u } = await sb.auth.getUser(token);
  if (!u?.user) return json({ error: 'Please sign in again.' }, 401);
  const { data: mem } = await sb.from('members').select('role,name,email').eq('user_id', u.user.id).maybeSingle();
  if (!mem || !['owner', 'admin', 'sales'].includes(mem.role)) return json({ error: 'Only the owner, an admin or the client\'s salesperson can reply on WhatsApp.' }, 403);
  const phone = String(body.phone || '').replace(/\D/g, ''), text = String(body.text || '').trim();
  if (!phone || !text) return json({ error: 'Nothing to send.' }, 400);
  // Test mode: a hand-typed reply may go to a test number, or to anyone who has written to us first (a chat exists)
  const known: any = await getDoc('waChats', phone);
  if (!isTestNumber(phone) && !known) return json({ error: 'Test mode: this number has not written to us yet.' }, 400);
  const chat: any = known || { phone };
  // Raj (Dec 2026): a salesperson may reply only to clients assigned to them
  if (mem.role === 'sales') {
    const lead: any = chat.leadId ? await getDoc('leads', chat.leadId) : null;
    if (!lead || lead.ownerId !== u.user.id) return json({ error: 'This client is not assigned to you.' }, 403);
  }
  try {
    const id = await waSend(phone, text);
    const by = mem.name || (mem.email || '').split('@')[0] || 'Firstbox';
    await addDocOnce('waMsgs', id, { phone, leadId: chat.leadId || '', dir: 'out', by, type: 'text', text, at: Date.now() });
    chat.lastAt = Date.now(); chat.lastText = text; chat.lastDir = 'out';
    if (body.pause !== false) chat.paused = true;   // a person has taken over this chat
    await putDoc('waChats', phone, chat);
    if (chat.leadId) { const l = await getDoc('leads', chat.leadId); if (l) { log(l, 'whatsapp', 'Replied on WhatsApp: ' + text.slice(0, 200), by); l.updatedAt = Date.now(); await putDoc('leads', chat.leadId, l); } }
    return json({ ok: true, id });
  } catch (e) {
    const msg = (e as Error).message;
    return json({ error: /131047|24 hours|re-engagement/i.test(msg) ? 'WhatsApp allows free replies only within 24 hours of the client\'s last message. ' + msg : msg }, 502);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === env('WHATSAPP_VERIFY_TOKEN') && !!env('WHATSAPP_VERIFY_TOKEN');
    return ok ? new Response(url.searchParams.get('hub.challenge') || '', { status: 200 }) : new Response('Forbidden', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const raw = await req.text();
  const sig = req.headers.get('X-Hub-Signature-256');
  if (!sig) {
    // Not from Meta: the app's manual reply (needs a Firstbox login).
    let body: any = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
    if (body.action === 'send') return await manualSend(req, body);
    return json({ error: 'Unknown request' }, 400);
  }
  if (!(await signatureOk(raw, sig))) return new Response('Bad signature', { status: 401 });
  let payload: any = {}; try { payload = JSON.parse(raw); } catch { return new Response('ok'); }
  const work: Promise<unknown>[] = [];
  for (const entry of payload.entry || []) for (const ch of entry.changes || []) {
    const v = ch.value || {};
    const contacts = v.contacts || [];
    for (const m of v.messages || []) work.push(handleIncoming(m, contacts.find((c: any) => c.wa_id === m.from) || contacts[0]).catch(e => console.error('incoming', e)));
  }
  // Answer Meta at once; the work carries on in the background.
  const all = Promise.all(work);
  // @ts-ignore EdgeRuntime is provided by Supabase
  if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(all); else await all;
  return new Response('ok', { status: 200 });
});
