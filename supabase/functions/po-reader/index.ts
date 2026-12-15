// Firstbox: read a client's purchase order PDF (Raj, Dec 2026) — Supabase Edge Function "po-reader".
//
//   POST {pdf: <base64>, name: <file name>} with a Firstbox login (owner, admin or accounts team)
//   → {ok:true, po:{client, gstin, poNo, poDate, due, notes, parts:[{name, rate, variants:[{name, qty}]}]}}
//
// Nothing is saved here: the app opens "New PO" filled with these details and a person checks them before "Create PO".
// Secret: ANTHROPIC_API_KEY (the same one the WhatsApp bot uses). Optional: ANTHROPIC_PO_MODEL.

import { createClient } from 'jsr:@supabase/supabase-js@2';

const env = (k: string, d = '') => Deno.env.get(k) ?? d;
const MODEL = env('ANTHROPIC_PO_MODEL', 'claude-sonnet-5-5');
const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const SYSTEM = `You read purchase orders (POs) that clients send to FIRSTBOX (trade name of Vintage Offset, Delhi), a maker of custom rigid boxes, mono cartons, corrugated boxes, MDF boxes and printed items.
The PO is FROM the client (the buyer) TO Firstbox / Vintage Offset (the supplier / vendor). Never give Firstbox or Vintage Offset as the client.
Call record_po once with what the PO says. Rules:
- client: the buyer company's name as printed (bill-to / buyer / "from" company). gstin: the BUYER's GSTIN if printed (15 characters), else "".
- poNo: the PO / order number. poDate and due (delivery date) as YYYY-MM-DD; "" when not printed. Indian dates are day/month/year.
- parts: one part per different product ordered (e.g. "Rigid box", "Foam insert", "Sleeve", "Thank you card"). When the same product comes in several
  colours / fragrances / designs / sizes / languages, make ONE part with one variant per colour etc. A product with a single line = one part with one variant whose name is "".
  Keep the PO's own product and variant names, short (drop long specification text).
- qty: pieces ordered (a number). rate: price per piece BEFORE GST in rupees when printed, else null. If only a line amount is given, rate = amount ÷ qty.
- notes: always "" (Firstbox does not want notes from the PO).
Do not invent anything that is not on the PO.`;

const TOOL = {
  name: 'record_po',
  description: 'Record the details read from the purchase order.',
  input_schema: {
    type: 'object',
    properties: {
      client: { type: 'string' }, gstin: { type: 'string' }, poNo: { type: 'string' }, poDate: { type: 'string' }, due: { type: 'string' }, notes: { type: 'string' },
      parts: { type: 'array', items: { type: 'object', properties: {
        name: { type: 'string' }, rate: { type: ['number', 'null'] },
        variants: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'number' } }, required: ['name', 'qty'] } },
      }, required: ['name', 'variants'] } },
      readable: { type: 'boolean', description: 'false if this does not look like a purchase order or cannot be read' },
    },
    required: ['client', 'poNo', 'parts', 'readable'],
  },
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: u } = await sb.auth.getUser(token);
  if (!u?.user) return json({ error: 'Please sign in again.' }, 401);
  const { data: mem } = await sb.from('members').select('role').eq('user_id', u.user.id).maybeSingle();
  if (!mem || !['owner', 'admin', 'jobcards'].includes(mem.role)) return json({ error: 'Only the owner, an admin or the accounts team can add POs.' }, 403);
  let body: any = {}; try { body = await req.json(); } catch { return json({ error: 'Nothing was sent.' }, 400); }
  const pdf = String(body.pdf || '');
  if (!pdf) return json({ error: 'No PDF was sent.' }, 400);
  if (pdf.length > 14_000_000) return json({ error: 'This PDF is too big (over about 10 MB).' }, 400);
  if (!env('ANTHROPIC_API_KEY')) return json({ error: 'The reading service is not set up (ANTHROPIC_API_KEY).' }, 500);
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL, max_tokens: 4000, system: SYSTEM, tools: [TOOL],   // no forced tool_choice: some models refuse it (Dec 2026); the prompt asks for record_po
      messages: [{ role: 'user', content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf } },
        { type: 'text', text: 'Read this purchase order' + (body.name ? ' (file "' + String(body.name).slice(0, 120) + '")' : '') + ' and call record_po once with what it says. Do not write anything else.' },
      ] }],
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return json({ error: 'The reading service answered: ' + (j?.error?.message || r.status) }, 502);
  const use = (j.content || []).find((c: any) => c.type === 'tool_use' && c.name === 'record_po');
  let po: any = use ? use.input || {} : null;
  if (!po) {   // the model answered in text instead: take the JSON object out of it
    const txt = (j.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
    const m = txt.match(/\{[\s\S]*\}/);
    try { po = m ? JSON.parse(m[0]) : null; } catch { po = null; }
  }
  if (!po) return json({ error: 'The PO could not be read.' }, 502);
  if (po.readable === false) return json({ error: 'This does not look like a purchase order, or it could not be read. Add the PO by hand.' }, 422);
  return json({ ok: true, po });
});
