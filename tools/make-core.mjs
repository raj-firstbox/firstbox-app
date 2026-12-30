// Takes the assistant's logic, the bill rules and the PDF drawing out of web/firstbox.html for the server, so Telegram and the app always follow the
// same rules. It keeps only what askTool / askSend / the cards / the PDFs really use (found by following every name) and drops the screens.
// Output: supabase/functions/_shared/core.js (not in git: made by the deploy workflow and before tests).   Run: node tools/make-core.mjs  (needs acorn)
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const acorn = createRequire(process.env.ACORN_FROM || import.meta.url)('acorn');
const html = readFileSync(new URL('../web/firstbox.html', import.meta.url), 'utf8');
const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).sort((a, b) => b.length - a.length)[0];
const logo = (html.match(/<img[^>]*id="logo"[^>]*>/) || [''])[0].match(/src="([^"]+)"/)?.[1] || '';
const body = acorn.parse(src, { ecmaVersion: 'latest' }).body.find(n => n.type === 'ExpressionStatement' && n.expression.type === 'CallExpression').expression.callee.body.body;

const ROOTS = ['S', 'askState', 'askSend', 'askTool', 'ASK_CARDS', 'askOpenBtn', 'tgSettle', 'buildBillPdf', 'billFileName', 'buildTmpPdf', 'buildSamplePdf', 'pdfName', 'waHidden', 'STAGE_MAP', 'NEWDOC', 'removeDoc', 'fmtDate', 'salesPeople'];
// Screens and browser things: replaced by the ones the server gives (core(env)).
const GIVEN = ['h', '$', 'go', 'flush', 'scheduleSave', 'pageSave', 'removeDoc', 'today', 'LOGO', 'loadPdfLib', 'lastBackup', 'dyTime', 'dyAddDays'];
const NOOP = ['homeSoon', 'notifySoon', 'ledSoon', 'acctSoon', 'sdToast', 'setSave', 'askToggle', 'askBtnLook', 'askLeave', 'saveBlocked', 'updateSaveUi', 'msg', 'syncAllCards', 'diaryRedraw', 'tgPull', 'saveAll', 'docMissing', 'downloadBill', 'downloadTmpPdf', 'shareBill', 'drawBells', 'inqGo', 'openQuote', 'askLeaving', 'askAside'];
const isScreen = n => /^render[A-Z]/.test(n);

const decl = new Map();
const names = p => p.type === 'Identifier' ? [p.name] : p.type === 'ObjectPattern' ? p.properties.flatMap(q => names(q.value || q.argument)) : p.type === 'ArrayPattern' ? p.elements.filter(Boolean).flatMap(names) : p.type === 'AssignmentPattern' ? names(p.left) : p.type === 'RestElement' ? names(p.argument) : [];
body.forEach((n, i) => {
  if (n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') decl.set(n.id.name, { i, s: n.start, e: n.end, n });
  if (n.type === 'VariableDeclaration') for (const d of n.declarations) for (const x of names(d.id)) decl.set(x, { i: i + d.start / 1e9, s: d.start, e: d.end, n: d, kind: n.kind });
});
const used = node => { const out = new Set(); (function walk(x, key, parent) {
  if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(y => walk(y, key, parent));
  if (x.type === 'Identifier') { if (!(parent && ((parent.type === 'MemberExpression' && key === 'property' && !parent.computed) || (parent.type === 'Property' && key === 'key' && !parent.computed && !parent.shorthand)))) out.add(x.name); return; }
  for (const k of Object.keys(x)) if (k !== 'type' && k !== 'start' && k !== 'end') walk(x[k], k, x); })(node); return out; };
const keep = new Map(), given = new Set([...GIVEN, ...NOOP]), noop = new Set(NOOP), todo = [...ROOTS.filter(r => !given.has(r))];
for (const r of ROOTS) if (!decl.has(r)) throw new Error('make-core: ' + r + ' is no longer in the page');
while (todo.length) { const x = todo.pop(); if (keep.has(x) || given.has(x) || !decl.has(x)) continue; if (isScreen(x)) { noop.add(x); continue; } keep.set(x, decl.get(x)); for (const y of used(decl.get(x).n)) todo.push(y); }
const seen = new Set(), parts = [...keep.values()].sort((a, b) => a.i - b.i).filter(d => !seen.has(d.s) && seen.add(d.s)).map(d => d.kind ? d.kind + ' ' + src.slice(d.s, d.e) + ';' : src.slice(d.s, d.e));
const out = `// Made by tools/make-core.mjs from web/firstbox.html. Do not edit.
export const LOGO_SRC = ${JSON.stringify(logo)};
export function core(env) {
'use strict';
const { ${GIVEN.join(', ')}, setTimeout, clearTimeout, window, document, localStorage } = env;
const ${[...noop].map(n => n + ' = () => {}').join(', ')};
${parts.join('\n')}
return { ${ROOTS.filter(r => !given.has(r)).join(', ')} };
}
`;
writeFileSync(new URL('../supabase/functions/_shared/core.js', import.meta.url), out);
console.log('core.js', out.length, 'letters,', keep.size, 'names, screens left out:', [...noop].filter(isScreen).length);
if (process.argv.includes('-v')) console.log([...keep].sort((a, b) => (b[1].e - b[1].s) - (a[1].e - a[1].s)).slice(0, 40).map(([n, d]) => n + ' ' + (d.e - d.s)).join('\n'));
