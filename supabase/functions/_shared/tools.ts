// The owner's assistant: what it can look up and prepare. Used by the chat in the app (assistant) and by Telegram (telegram, only ask_raj + draft_*).
const s = (description?: string) => description ? { type: 'string', description } : { type: 'string' }, n = (description?: string) => description ? { type: 'number', description } : { type: 'number' }, b = { type: 'boolean' };
const en = (e: string[], description?: string) => ({ type: 'string', enum: e, ...(description ? { description } : {}) }), arr = (items: any) => ({ type: 'array', items }), o = (properties: any, required: string[] = []) => ({ type: 'object', properties, required });
const T = (name: string, description: string, input_schema: any) => ({ name, description, input_schema });
const replaces = n('number of the open card this one replaces'), client = s('exact name from find_clients, or a new name as Raj gave it'), ref = s('ref from find_clients, when found');
const lines = arr(o({ name: s(), desc: s('details, one per line'), qty: n(), rate: n('₹ per piece'), inclusive: b, gst: { type: ['number', 'null'], description: 'only if he said it' } }, ['name', 'qty', 'rate']));
const extras = arr(o({ label: s(), sign: n('-1 discount, 1 charge'), mode: en(['amt', 'pct']), val: n() }, ['label', 'sign', 'mode', 'val']));
const cleared = { type: 'boolean', description: 'true only after Raj answered the doubts this tool returned' };
const later = { type: 'boolean', description: 'true only after Raj was asked for the open details and said he will fill them in the app' };
// Details the floor needs that he has not given yet (Raj, Dec 2026: the assistant must ask for them, not leave an empty sample or job card).
export function openDetails(name: string, i: any): string[] {
  const out: string[] = [], need = (ok: unknown, t: string) => { if (!ok) out.push(t); }, size = i.as_product_received || (i.length && i.width && i.height);
  if (name === 'draft_sample') {
    if (i.product === 'rigid') need(i.box_type, 'type of rigid box (top & bottom, magnetic, shoulder neck, collapsible, slider)');
    if (i.product !== 'corr') need(i.style, i.product === 'mono' ? 'laser cut or die cut proofing' : 'basic (no dies) or with insert and dies');
    need(i.paid, 'paid or free'); need(size, 'size (length × width × height) or as per product received');
    if (i.product === 'rigid') need(i.board_mm, 'board thickness'); if (i.product === 'mono') need(i.paper && i.gsm, 'paper and GSM'); if (i.product === 'corr') need(i.ply, 'ply (3, 5 or 7)');
    need(i.printed, 'printed or not'); need(i.lamination, 'lamination'); need(i.qty, 'number of samples');
  }
  if (name === 'draft_job_card') {
    const sh = (i.jobs || []).flatMap((j: any) => j.sheets || []), any = (k: string) => sh.length && sh.every((x: any) => x[k]);
    need(i.job_type, 'rigid box, carton or printing job'); need(any('length') && any('width'), 'sheet size'); need(any('paper') && any('gsm'), 'paper and GSM'); need(any('sheets'), 'number of sheets'); need(any('printing'), 'printing (colours)'); need(i.coating, 'lamination or other coating');
  }
  if (name === 'draft_proforma' || (name === 'draft_invoice' && !i.from_pi)) for (const x of i.items || []) need(x.gst === 0 || x.gst, 'GST rate for ' + (x.name || 'the item') + ' (5% or 18%)');
  return out;
}
export const TOOLS = [
  T('ask_raj', 'Ask Raj about a doubt and wait for his answer. Use alone or after lookups, never together with a draft_ tool.', o({ question: s('all doubts together, short'), options: arr(s('a short answer he can tap')) }, ['question'])),
  T('find_clients', 'Find clients by name, phone, city or GST number. Empty text lists every client name.', o({ text: s() }, ['text'])),
  T('client_overview', 'Everything about one client: contact, stage, salesperson, follow-up, sales by month, last bills, pending deliveries, samples, quotations, recent notes.', o({ client: s('exact name') }, ['client'])),
  T('search_records', 'Search one kind of record. Returns how many match, totals over ALL matches, optional groups, and the first rows (newest first).', o({
    type: en(['proforma', 'invoice', 'credit_note', 'debit_note', 'challan', 'po', 'temp_job_card', 'job_card', 'sample', 'quotation', 'costing', 'client', 'follow_up', 'todo', 'stock', 'purchase_bill', 'supplier_payment', 'expense', 'receipt', 'enquiry', 'price_history'], 'price_history = boxes made before with their selling prices'),
    client: s('client or supplier name'), text: s('words that must appear, e.g. a product or number'), from: s('date from'), to: s('date to'), status: s('words in the status, e.g. pending, asked, ready'),
    group_by: en(['month', 'client', 'product', 'status', 'person']), sort: en(['date', 'amount', 'qty']), limit: n('rows to return, default 15, most 60') }, ['type'])),
  T('get_record', 'One record in full, by its number (or id from search_records).', o({ type: s('same names as search_records'), no: s() }, ['type', 'no'])),
  T('profit_and_loss', 'Sales, purchases, expenses, gross and net profit for a period.', o({ from: s(), to: s() }, ['from', 'to'])),
  T('today', 'What needs Raj today: requests waiting for him, to-dos, late jobs in hand, follow-ups due.', o({})),
  T('show_button', 'Add a button under your answer that opens a record in the app. Use when he asks to see or open one.', o({ type: s(), no: s() }, ['type', 'no'])),
  T('draft_proforma', 'Card for a new proforma invoice (PI).', o({ client, client_ref: ref, gstin: s('only if he typed one'), date: s(), items: lines, extras, terms: s('payment or delivery terms to print'), replaces, doubts_cleared: cleared }, ['client', 'items'])),
  T('draft_invoice', 'Card for a tax invoice: either from_pi (the PI number, everything is copied from it) or client + items.', o({ from_pi: s(), client, client_ref: ref, gstin: s(), date: s(), items: lines, extras, replaces, doubts_cleared: cleared })),
  T('draft_po', 'Card for a client PO received. One part per different product; colours, sizes etc. are its variants (name "" when there is only one).', o({ client, po_no: s(), po_date: s(), due: s(), parts: arr(o({ name: s(), rate: { type: ['number', 'null'] }, variants: arr(o({ name: s(), qty: n() }, ['name', 'qty'])) }, ['name', 'variants'])), replaces, doubts_cleared: cleared }, ['client', 'parts'])),
  T('draft_job_card', 'Card for a temporary job card (VO- numbers) for the floor. Each job has one line per paper sheet.', o({ party: client, date: s(), job_type: en(['rigid', 'carton', 'print']),
    jobs: arr(o({ name: s(), sheets: arr(o({ name: s('what the sheet is, e.g. Lid'), length: n(), width: n(), paper: s(), gsm: n(), sheets: n('number of sheets'), printing: s('e.g. 4 colour'), new_or_repeat: en(['new', 'repeat']), qty: n(), rate: n() })) }, ['name', 'sheets'])),
    boards: arr(o({ thickness_mm: s(), colour: en(['gg', 'gw', 'gb'], 'grey/grey, grey/white, grey/black'), note: s() })), coating: en(['lam', 'hybrid', 'varnish', 'none']), lamination_type: en(['thermal', 'normal']),
    coating_name: s('thermal: Gloss, Matte, Velvet, Anti-scratch, Metallized; normal: Gloss, Matte; hybrid: Hybrid with spot UV, Gloss + matte hybrid; varnish: Gloss varnish, Matte varnish'), effects: arr(en(['foil', 'spotuv', 'emboss', 'deboss'])), effects_note: s(),
    insert: en(['foam', 'card', 'plastic', 'none']), insert_note: s(), die_cutting: en(['yes', 'no']), side_pasting: b, window_pasting: b, euro_slot: b, fabrication_note: s(), notes: s(), replaces, doubts_cleared: cleared, details_later: later }, ['party', 'jobs'])),
  T('draft_sample', 'Card for a sample to be made. Opens the sample form filled in, where he finishes and saves it.', o({ client, product: en(['mono', 'rigid', 'corr']), box_type: en(['rigid', 'shoulder', 'magnetic', 'collapsible', 'slider'], 'rigid boxes only; rigid = top & bottom'), style: en(['laser', 'proof', 'basic', 'die'], 'mono: laser cut or die cut proofing; rigid: basic (no dies) or die = with insert and dies'),
    paid: en(['paid', 'free']), length: n(), width: n(), height: n(), unit: en(['mm', 'in']), as_product_received: b, paper: en(['sbs', 'duplex', 'kraft', 'imported']), gsm: n(), board_mm: s(), ply: en(['3', '5', '7']), printed: en(['yes', 'no']), lamination: en(['gloss', 'matte', 'velvet', 'anti', 'metal', 'none']),
    effects: arr(en(['foil', 'spotuv', 'emboss', 'deboss'])), effects_note: s(), insert: s(), qty: n(), notes: s(), replaces, doubts_cleared: cleared, details_later: later }, ['client', 'product'])),
  T('draft_todo', 'Card for a to-do or note in his own notes. One call per to-do.', o({ kind: en(['todo', 'note']), text: s(), client: s(), due: s('to-dos only; leave out if he gave no day'), replaces, doubts_cleared: cleared }, ['kind', 'text'])),
  T('draft_client_update', 'Card to change a client in Sales & marketing: next follow-up date, a note, or giving the client to a salesperson.', o({ client: s('exact name'), client_ref: ref, follow_up: s(), follow_up_note: s(), note: s(), give_to: s('salesperson name'), replaces, doubts_cleared: cleared }, ['client'])),
];
