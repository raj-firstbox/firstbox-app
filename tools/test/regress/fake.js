// Test double for supabase-js v2 (only what firstbox-cloud.js uses). Data lives in localStorage
// (shared by pages in one browser context); changes are broadcast to other pages like Realtime.
(function(){
  const LS = 'fake-sb-db', AU = 'fake-sb-auth';
  const MEM = (() => { const x = new XMLHttpRequest(); x.open('GET', '/seed.json', false); x.send(); return JSON.parse(x.responseText); })(); window.__db = MEM; window.__net = {n:0, bytes:0, log:[]}; const load = () => MEM;
  const save = d => {};
  const bc = new BroadcastChannel('fake-sb');
  const handlers = [];
  const visible = (table, p) => table !== 'docs' || !p || !p.new || !p.new.col || canRead(p.new);   // realtime respects row-level security
  bc.onmessage = e => { if (!visible(e.data.table, e.data.payload)) return; for (const h of handlers) if (h.table === e.data.table) h.fn(e.data.payload); };
  const notify = (table, payload) => { bc.postMessage({table, payload}); for (const h of handlers) if (h.table === table) setTimeout(() => h.fn(payload), 0); };
  let session = JSON.parse(sessionStorage.getItem(AU) || 'null');
  const authCbs = [];
  const role = () => { const d = load(); const m = session && d.members.find(x => x.user_id === session.user.id); return m ? m.role : ''; };
  const isAdm = () => ['owner','admin'].includes(role());
  const READ = {jobcards:['jobcards','stock','stockLog','shared','orders','poRates','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b','tmpCards'], sales:['leads','samples','samplePics','orders','jobcards','pastwork','priceBook','shared','leadIndex'],
    manager:['jobcards','stock','stockLog','shared','orders','samples','samplePics','leads','pastwork','priceBook'], inventory:['jobcards','stock','stockLog','shared','orders','samples','samplePics']};
  const WRITE = {jobcards:['jobcards','stock','stockLog','orders','invoices','clients','billItems','payments','podPics','suppliers','purchases','supPayments','gst2b','tmpCards'], sales:['leads','samples','samplePics','leadIndex','waChats'], inventory:['stock','stockLog','samples','samplePics']};
  // Raj, Dec 2026 (= setup.sql): a salesperson reads / writes / deletes only their own leads (data.ownerId = their login); leadIndex: reads all, writes own.
  const uidNow = () => session ? session.user.id : '';
  const ownedCol = c => role() === 'sales' && (c === 'leads' || c === 'leadIndex');
  const mine = r => !r || !r.data || r.data.ownerId === uidNow();
  // Raj, Dec 2026 (= supabase/whatsapp-sales.sql): a salesperson reads the WhatsApp chat / messages of clients assigned to them.
  const waMine = r => { const id = r && r.data && r.data.leadId; if (!id) return false; const l = load().docs.find(x => x.col === 'leads' && x.id === id); return !!(l && l.data && l.data.ownerId === uidNow()); };
  // Raj, Jan 2027 (= supabase/design-team.sql): designs
  const dsOk = (r, look) => r.col === 'designs' && (role() === 'design' || (look && role() === 'jobcards') || (role() === 'sales' && !!r.data && r.data.salesId === uidNow()));
  const canRead = (r) => isAdm() || dsOk(r, true) || (role() === 'design' && r.col === 'samplePics') || (role() === 'sales' && r.col === 'inbox' && !!r.data && r.data.to === uidNow()) || (role() === 'sales' && (r.col === 'waChats' || r.col === 'waMsgs') && waMine(r)) || ((READ[role()] || []).includes(r.col) && !(role() === 'sales' && r.col === 'leads' && !mine(r)));
  const canWrite = (col, id) => isAdm() || (col === 'designs' && ['design','sales'].includes(role())) || (WRITE[role()] || []).includes(col) || (role() === 'jobcards' && col === 'shared' && id === 'billing');   // = supabase/accounts-billing.sql
  // Delete rules (= docs_delete in setup.sql): a refused delete removes nothing and gives no error, like Postgres row-level security.
  const DEL = {jobcards:['podPics','invoices','purchases'], sales:['samplePics','leads','leadIndex'], inventory:['stock','samplePics']};
  const canDel = (col) => isAdm() || (col === 'designs' && role() === 'sales') || (DEL[role()] || []).includes(col);
  function q(table){
    const st = {table, filters:[], op:'select', range:null, single:false};
    const api = {
      select(c){ st.cols = c; return api; }, order(){ return api; },
      eq(k, v){ st.filters.push([k, v]); return api; },
      range(a, b){ st.range = [a, b]; return api; },
      maybeSingle(){ st.single = true; return api; },
      upsert(row){ st.op = 'upsert'; st.row = row; return api; },
      update(row){ st.op = 'update'; st.row = row; return api; },
      delete(){ st.op = 'delete'; return api; },
      in(k, v){ st.filters.push([k, {in:v}]); return api; },
      then(res, rej){ const out = run(), t = JSON.stringify(out.data || null), N = window.__net; N.n++; N.bytes += t.length; N.log.push([st.op, (st.filters.find(f => f[0] === 'col') || [])[1] || st.table, t.length, st.cols]);
        return new Promise(r => setTimeout(r, (window.__lat ?? 0) + t.length / 1500)).then(() => ({...out, data: JSON.parse(t)})).then(res, rej); }
    };
    function run(){
      const d = load(); if (table === 'docs_history'){ d.docs_history = d.docs_history || []; } const rows = d[table] || [];
      const match = r => st.filters.every(([k, v]) => v && v.in ? v.in.includes(r[k]) : r[k] === v);
      if (st.op === 'select'){
        let out = rows.filter(match);
        if (table === 'docs') out = out.filter(canRead);
        if (table === 'members') out = out.filter(r => isAdm() || (session && r.user_id === session.user.id));
        if (table === 'docs_history'){ if (role() !== 'owner') out = []; out = out.slice().sort((a, b) => b.hid - a.hid); }
        if (st.range) out = out.slice(st.range[0], st.range[1] + 1);
        if (st.cols && st.cols !== '*' && !/[(>]/.test(st.cols)){ const ks = st.cols.split(','); out = out.map(r => Object.fromEntries(ks.map(k => [k, r[k]]))); }
        return {data: st.single ? (out[0] || null) : out, error: null};
      }
      if (table === 'docs' && st.op === 'delete' && !canDel((st.filters.find(f => f[0] === 'col') || [])[1])) return {data:[], error:null};
      if (table === 'docs' && !canWrite(st.op === 'upsert' ? st.row.col : (st.filters.find(f => f[0] === 'col') || [])[1], st.op === 'upsert' ? st.row.id : (st.filters.find(f => f[0] === 'id') || [])[1])) return {data:null, error:{message:'new row violates row-level security policy'}};
      if (table === 'docs' && st.op === 'upsert' && st.row.col === 'designs' && !isAdm()){ const old = rows.find(r => r.col === 'designs' && r.id === st.row.id); if (!dsOk(st.row) || (old && !dsOk(old))) return {data:null, error:{message:'new row violates row-level security policy'}}; }
      if (table === 'docs' && st.op === 'upsert' && ownedCol(st.row.col)){ const old = rows.find(r => r.col === st.row.col && r.id === st.row.id);
        if (!mine(st.row) || (old && !mine(old))) return {data:null, error:{message:'new row violates row-level security policy'}}; }
      if (table === 'docs' && st.op === 'delete' && ownedCol((st.filters.find(f => f[0] === 'col') || [])[1])){ const gone = rows.filter(match); if (gone.some(r => !mine(r))) return {data:[], error:null}; }
      const keep = (r, op) => { if (table !== 'docs' || ['samplePics','podPics'].includes(r.col)) return; d.docs_history = d.docs_history || []; const m = d.members.find(x => session && x.user_id === session.user.id); d.docs_history.push({hid: d.docs_history.length + 1, col: r.col, id: r.id, data: JSON.parse(JSON.stringify(r.data)), op, changed_at: new Date().toISOString(), by_name: m ? (m.name || m.email) : ''}); };
      if (st.op === 'upsert'){ { const old = rows.find(r => r.col === st.row.col && r.id === st.row.id); if (old && JSON.stringify(old.data) !== JSON.stringify(st.row.data)) keep(old, 'update'); }
        const i = rows.findIndex(r => r.col === st.row.col && r.id === st.row.id); const ev = i < 0 ? 'INSERT' : 'UPDATE'; if (i < 0) rows.push(st.row); else rows[i] = st.row; save(d); notify(table, {eventType: ev, new: st.row, old: {}}); return {data:null, error:null}; }
      if (st.op === 'update'){ if (table === 'members' && !isAdm()) return {data:null, error:null}; rows.filter(match).forEach(r => { Object.assign(r, st.row); notify(table, {eventType:'UPDATE', new:r, old:{}}); }); save(d); return {data:null, error:null}; }
      if (st.op === 'delete'){ const gone = rows.filter(match); gone.forEach(r => keep(r, 'delete')); d[table] = rows.filter(r => !match(r)); save(d); gone.forEach(r => notify(table, {eventType:'DELETE', new:{}, old:{col:r.col, id:r.id}})); return {data: gone.map(r => ({id: r.id})), error:null}; }
    }
    return api;
  }
  function setSession(s, ev){ session = s; sessionStorage.setItem(AU, JSON.stringify(s)); for (const cb of authCbs) cb(ev, s); }
  window.__push = (c, i) => { const r = MEM.docs.find(x => x.col === c && x.id === i); r.data = {...r.data, zz: (r.data.zz || 0) + 1}; notify('docs', {eventType:'UPDATE', new: JSON.parse(JSON.stringify(r)), old:{}}); };
  window.supabase = { createClient(url, key){
    return {
      auth: {
        async getSession(){ return {data:{session}}; },
        onAuthStateChange(cb){ authCbs.push(cb); return {data:{subscription:{unsubscribe(){}}}}; },
        async signUp({email, password, options}){
          const d = load(); if (d.users.find(u => u.email === email)) return {data:{}, error:{message:'User already registered'}};
          const id = 'u-' + Math.random().toString(36).slice(2, 10);
          d.users.push({id, email, password});
          d.members.push({user_id:id, email, name:(options && options.data && options.data.name) || '', role: d.members.some(m => m.role === 'owner') ? 'pending' : 'owner', created_at:new Date().toISOString()});
          save(d); notify('members', {eventType:'INSERT', new:{}, old:{}});
          const s = {user:{id, email}}; setSession(s, 'SIGNED_IN'); return {data:{session:s}, error:null};
        },
        async signInWithPassword({email, password}){
          const u = load().users.find(x => x.email === email && x.password === password);
          if (!u) return {data:{}, error:{message:'Invalid login credentials'}};
          const s = {user:{id:u.id, email}}; setSession(s, 'SIGNED_IN'); return {data:{session:s}, error:null};
        },
        async signOut(){ setSession(null, 'SIGNED_OUT'); return {error:null}; }
      },
      from: q,
      async rpc(name, args){ const d = load();
        if (name === 'create_member'){ if (!isAdm()) return {error:{message:'Only the owner can add team members'}};
          const u = String(args.p_username).toLowerCase(); if (d.members.some(m => m.username === u)) return {error:{message:'P0001: The username "' + u + '" is already taken'}};
          const id = 'u-' + Math.random().toString(36).slice(2, 10); d.users.push({id, email: u + '@firstbox.local', password: args.p_password});
          d.members.push({user_id:id, email:u + '@firstbox.local', name:args.p_name, username:u, role:args.p_role, created_at:new Date().toISOString()}); save(d); notify('members', {eventType:'INSERT', new:{}, old:{}}); return {data:id, error:null}; }
        if (name === 'set_gst_api_key'){ if (!isAdm()) return {error:{message:'Only the owner can set the GST lookup key'}}; d.gstKey = args.p_key || null; save(d); return {data:null, error:null}; }
        if (name === 'gst_key_source'){ return {data: !['owner','admin','jobcards'].includes(role()) || !d.gstKey ? null : /^gak_/i.test(d.gstKey) ? 'gstinapi' : 'appyflow', error:null}; }
        if (name === 'gst_key_set'){ return {data: !!d.gstKey && ['owner','admin','jobcards','sales'].includes(role()), error:null}; }
        if (name === 'gst_lookup'){ if (!['owner','admin','jobcards','sales'].includes(role())) return {error:{message:'Not allowed'}}; if (!d.gstKey) return {error:{message:'P0001: GST lookup is not set up yet'}};
          return {data:{gstin:args.p_gstin, lgnm:'SAMPLE TRADERS PRIVATE LIMITED', tradeNam:'SAMPLE TRADERS', sts:'Active', pradr:{addr:{bno:'12', bnm:'Test Building', st:'Main Road', loc:'Gurugram', dst:'Gurugram', stcd:'Haryana', pncd:'122001'}}}, error:null}; }
        if (name === 'set_ewb_api'){ if (!isAdm()) return {error:{message:'Only the owner or an admin can set up the e-way bill connection'}}; const e = d.ewb || {};
          for (const [k, v] of [['key', args.p_key], ['user', args.p_user], ['pass', args.p_pass]]) if (v != null) e[k] = v || null;
          if (args.p_test != null) e.test = !!args.p_test; d.ewb = e; save(d); return {data:null, error:null}; }
        if (name === 'ewb_api_status'){ const e = d.ewb || {}; if (!['owner','admin','jobcards'].includes(role())) return {data:{ready:false}, error:null};
          return {data:{ready: !!(e.key && e.user && e.pass), key: !!e.key, user: e.user || null, pass: !!e.pass, test: e.test !== false}, error:null}; }
        if (name === 'ewb_generate' || name === 'ewb_cancel' || name === 'ewb_pdf'){ if (!['owner','admin','jobcards'].includes(role())) return {error:{message:'Not allowed'}}; const e = d.ewb || {};
          if (!(e.key && e.user && e.pass)) return {error:{message:'P0001: The e-way bill connection is not set up yet (⚙ Billing details)'}};
          d.ewbCalls = (d.ewbCalls || []).concat([{name, args}]); save(d); const test = e.test !== false;
          if (e.pass === 'tr222' && name === 'ewb_generate') return {data:{success:false, error:'222: Invalid Transporter Id', error_code:'222,', http_status:400, test_mode:test}, error:null};
          if (e.pass === 'wrong') return {data:{success:false, error:'Invalid login credentials', error_code:'108', http_status:400, test_mode:test}, error:null};
          if (name === 'ewb_pdf') return {data:{success:true, ewaybill_no:args.p_no, content_type:'application/pdf', pdf_base64: btoa('%PDF-1.4\n% fake e-way bill ' + args.p_no + '\n%%EOF'), test_mode:test, http_status:200}, error:null};
          if (name === 'ewb_cancel') return {data:{success:true, ewaybill_no:args.p_no, cancel_date:'25/11/2026', test_mode:test, http_status:200}, error:null};
          return {data:{success:true, ewaybill_no: test ? 'TEST-351000000123' : '351000000123', ewaybill_date:'25/11/2026 03:10:00 PM', valid_upto:'02/12/2026 11:59:00 PM', doc_no:args.p_payload.docNo, already_existed:false, test_mode:test, http_status:200}, error:null}; }
        if (name === 'set_einv_api'){ if (!isAdm()) return {error:{message:'Only the owner or an admin can set up the e-invoice connection'}}; const e = d.einv || {};
          for (const [k, v] of [['user', args.p_user], ['pass', args.p_pass]]) if (v != null) e[k] = v || null; d.einv = e; save(d); return {data:null, error:null}; }
        if (name === 'einv_api_status'){ const e = d.einv || {}, w = d.ewb || {}; if (!['owner','admin','jobcards'].includes(role())) return {data:{ready:false}, error:null};
          return {data:{ready: !!(w.key && e.user && e.pass), key: !!w.key, user: e.user || null, pass: !!e.pass, test: w.test !== false}, error:null}; }
        if (['einv_generate','einv_cancel','einv_details','einv_test'].includes(name)){ if (!['owner','admin','jobcards'].includes(role())) return {error:{message:'Not allowed'}}; const e = d.einv || {}, w = d.ewb || {};
          if (!(w.key && e.user && e.pass)) return {error:{message:'P0001: The e-invoice connection is not set up yet (⚙ Billing details)'}};
          d.einvCalls = (d.einvCalls || []).concat([{name, args}]); save(d); const test = w.test !== false;
          if (e.pass === 'wrong') return {data:{success:false, error:'Invalid login credentials', error_code:'1005', http_status:400, test_mode:test}, error:null};
          if (name === 'einv_test') return {data:{success:true, test_mode:test, http_status:200}, error:null};
          if (name === 'einv_cancel') return {data:{success:true, irn:args.p_irn, cancel_date:'2026-12-11 15:10:00', test_mode:test, http_status:200}, error:null};
          const irn = (test ? 'TEST' : '') + 'a5c12dca80e743321740b001fd70953e8738d109865d28ba4013750f2046f2'.slice(0, test ? 60 : 64);
          return {data:{success:true, irn, ack_no: test ? 'TEST112610000123' : '112610000123', ack_date:'2026-12-11 15:05:00', doc_no: args.p_payload.DocDtls.No,
            qr_code_image: 'eyJhbGciOiJSUzI1NiJ9.' + btoa(JSON.stringify({data:{SellerGstin:args.p_gstin, DocNo:args.p_payload.DocDtls.No, Irn:irn}})) + '.sig', already_existed:false, test_mode:test, http_status:200}, error:null}; }
        if (name === 'restore_doc'){ if (role() !== 'owner') return {error:{message:'Only the owner can restore'}}; const h = (d.docs_history || []).find(x => x.hid === args.p_hid); if (!h) return {error:{message:'That version no longer exists'}};
          const i = d.docs.findIndex(r => r.col === h.col && r.id === h.id); const row = {col: h.col, id: h.id, data: h.data}; if (i < 0) d.docs.push(row); else d.docs[i] = row; save(d); notify('docs', {eventType: i < 0 ? 'INSERT' : 'UPDATE', new: row, old: {}}); return {data:null, error:null}; }
        if (name === 'set_member_password'){ if (!isAdm()) return {error:{message:'no'}}; const us = d.users.find(x => x.id === args.p_user); us.password = args.p_password; save(d); return {data:null, error:null}; }
        if (name === 'delete_member'){ if (!isAdm()) return {error:{message:'no'}}; d.users = d.users.filter(x => x.id !== args.p_user); d.members = d.members.filter(x => x.user_id !== args.p_user); save(d); notify('members', {eventType:'DELETE', new:{}, old:{}}); return {data:null, error:null}; } const m = d.members.find(x => session && x.user_id === session.user.id); if (m && ['removed','pending'].includes(m.role)){ m.role = 'pending'; if (args.p_name) m.name = args.p_name; save(d); notify('members', {eventType:'UPDATE', new:m, old:{}}); } return {data:null, error:null}; },
      // WhatsApp bot (Dec 2026): manual reply goes through the Edge Function; photos come from Storage.
      functions: { async invoke(name, opt){ const b = (opt && opt.body) || {}; window.__waSent = (window.__waSent || []).concat([b]);
        if (name === 'design-drive'){ const D = window.__drive || {ready:true, connected:true}, bad = m => ({data:null, error:{message:'409', context:{json: async () => ({error:m})}}});
          if (b.action === 'status') return {data:{...D, ...(isAdm() && D.connected ? {email:'firstboxdesigns@gmail.com', used: D.used || 1.3e9, limit: D.limit || 15 * 1024 ** 3} : {})}, error:null};
          if (b.action === 'start'){ if (window.__driveFail) return bad(window.__driveFail); window.__drvN = (window.__drvN || 0) + 1; window.__drvLast = b; return {data:{url:'https://upload.test/' + window.__drvN, file:'F' + Date.now() + window.__drvN}, error:null}; }
          if (b.action === 'finish') return window.__driveLost ? bad('The file did not arrive completely. Please try again.') : {data:{file:{id:b.file, name:(window.__drvLast || {}).name, size:b.size, url:'https://drive.google.com/file/d/' + b.file + '/view'}}, error:null};
          if (b.action === 'clean'){ const d = load(), x = d.docs.find(r => r.col === 'designs' && r.id === b.design), keep = new Set((x.data.final || []).map(f => f.id)); window.__cleaned = (window.__cleaned || []).concat([b.design]); let n = 0; if (!(x.data.final || []).some(f => f.t === 'drive') && x.data.kind !== 'kld') return bad('The final file is only a link, so the older files were kept.');
            const go = y => { const m = l => (l || []).map(f => f.t === 'drive' && !keep.has(f.id) ? (n++, {...f, url:'', gone:true}) : f); y.data = {...y.data, files:m(y.data.files), final:m(y.data.final), versions:(y.data.versions || []).map(v => ({...v, files:m(v.files)})), cleanedAt:Date.now()}; if (y.data.kind === 'kld') y.data.picIds = []; };
            const k = x.data.kldId && d.docs.find(r => r.col === 'designs' && r.id === x.data.kldId); go(x); if (k) go(k); save(d); for (const y of [x, k]) if (y) notify('docs', {eventType:'UPDATE', new:{col:'designs', id:y.id, data:y.data}, old:{}}); return {data:{ok:true, n, kld:!!k}, error:null}; }
          return {data:{ok:true, url:'https://accounts.google.com/x'}, error:null}; }
        if (name === 'po-reader'){ if (!['owner','admin','jobcards'].includes(role())) return {data:null, error:{message:'403', context:{json: async () => ({error:'Only the owner, an admin or the accounts team can add POs.'})}}};
          return {data:{ok:true, po: window.__poReply || {client:'Perfume House Pvt Ltd', gstin:'27AAPFU0939F1ZV', poNo:'PH/PO/2291', poDate:'2026-12-12', due:'2027-01-10', notes:'Deliver to Andheri warehouse', readable:true,
            parts:[{name:'Bombay Musk Box', rate:22.5, variants:[{name:'Oud', qty:5000},{name:'Rose', qty:3000}]},{name:'Thank you card', rate:2, variants:[{name:'', qty:8000}]}]}}, error:null}; }
        if (name === 'reply-writer'){ window.__aiAsked = b; await new Promise(r => setTimeout(r, 300)); if (window.__aiFail) return {data:null, error:{message:'x', context:{json: async () => ({error:window.__aiFail})}}}; return {data: window.__aiReply || {ok:true, text:'Hello,\n\n' + (b.how === 'hindi' ? 'नमस्ते' : 'AI ' + b.how), check:[]}, error:null}; }
        if (name === 'lead-intake' && b.action !== 'mail'){ const d = load(), x = d.docs.find(r => r.col === 'inbox' && r.id === b.id), bad = m => ({data:null, error:{message:'422', context:{json: async () => ({error:m})}}});
          if (window.__inqFail) return bad(window.__inqFail); if (!x || !(isAdm() || x.data.to === uidNow())) return bad('This enquiry is with someone else.');
          if (b.action === 'reply'){ if (!(x.data.msgs || []).some(m => m.id === b.rid)) x.data.msgs = (x.data.msgs || []).concat([{id:b.rid, dir:'out', at:Date.now(), by:'Test', text:b.text, state:'sent'}]); }
          else { for (const k of ['status','leadId','to']) if (b[k] != null) x.data[k] = b[k]; if (b.handled) x.data.handledAt = Date.now(); }
          save(d); notify('docs', {eventType:'UPDATE', new:{col:'inbox', id:x.id, data:x.data}, old:{}}); return {data:{ok:true}, error:null}; }
        if (name === 'lead-intake') return {data: window.__mailReply || {ok:true, notSet:true}, error:null};
        if (name !== 'whatsapp-webhook') return {data:null, error:{message:'Function not found', context:{json: async () => ({})}}};
        return {data:{ok:true, id:'wamid.test' + Date.now()}, error:null}; } },
      storage: { from(){ return { async createSignedUrl(path){ return {data:{signedUrl:'data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22120%22 height=%2280%22><rect width=%22120%22 height=%2280%22 fill=%22%23f0a%22/></svg>'}, error:null}; } }; } },
      channel(){ const ch = { on(kind, opt, fn){ handlers.push({table: opt.table, fn}); return ch; }, subscribe(cb){ setTimeout(() => { window.__live = 1; cb('SUBSCRIBED'); }, window.__sub ?? 5); return ch; } }; return ch; }
    };
  } };
})();
