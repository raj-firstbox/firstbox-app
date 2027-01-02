const fs=require('fs'),acorn=require('acorn'),walk=require('acorn-walk');
const F=process.argv[2]||'/home/claude/firstbox-app/web/firstbox.html';const s=fs.readFileSync(F,'utf8');
const sc=[...s.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);const js=sc.sort((a,b)=>b.length-a.length)[0];
const ast=acorn.parse(js,{ecmaVersion:'latest',sourceType:'script',locations:true,ranges:true});
// find IIFE body
let body=ast.body;const big=ast.body.map(n=>n.expression?.callee?.body?.body||n.expression?.argument?.callee?.body?.body).find(x=>x&&x.length>100);if(big)body=big;
const scope=require('eslint-scope').analyze(ast,{ecmaVersion:2022});
const fnScope=scope.scopes.find(x=>x.block.body?.body===body||x.block.body===body)||scope.globalScope;
// top-level decl -> node range
const decls=new Map();for(const st of body){const add=(n,node)=>decls.set(n,{start:st.start,end:st.end,ns:node.start,ne:node.end,line:node.loc.start.line,st});
 if(st.type==='FunctionDeclaration')add(st.id.name,st);else if(st.type==='VariableDeclaration')for(const d of st.declarations){if(d.id.type==='Identifier')add(d.id.name,d);else walk.simple(d.id,{Identifier(i){add(i.name,d)}})}}
const uses=new Map();const roots=new Set();const owner=pos=>{for(const[n,d]of decls)if(pos>=d.ns&&pos<d.ne)return n;return null};
const arr=[...decls].map(([n,d])=>[d.ns,d.ne,n]).sort((a,b)=>a[0]-b[0]);const own=pos=>{let lo=0,hi=arr.length-1,r=null;while(lo<=hi){const m=lo+hi>>1;if(arr[m][0]<=pos){r=m;lo=m+1}else hi=m-1}for(let i=r;i!=null&&i>=0&&i>r-20;i--)if(pos<arr[i][1])return arr[i][2];return null};
for(const v of fnScope.variables){if(!decls.has(v.name))continue;for(const r of v.references){if(r.init)continue;const o=own(r.identifier.range?r.identifier.range[0]:r.identifier.start);if(o===v.name)continue;if(o===null)roots.add(v.name);else{if(!uses.has(o))uses.set(o,new Set());uses.get(o).add(v.name)}}}
// non-pure initialisers of consts are roots
for(const[n,d]of decls){if(d.st.type==='VariableDeclaration'){const init=d.st.declarations.find(x=>x.start===d.ns)?.init;if(init&&!/Function|Literal|TemplateLiteral|ObjectExpression|ArrayExpression/.test(init.type)){let call=false;walk.simple(init,{CallExpression(){call=true},AssignmentExpression(){call=true},NewExpression(){call=true}});if(call)decls.get(n).impure=true}}}
const live=new Set(),q=[...roots];for(const[n,d]of decls)if(d.impure)q.push(...(uses.get(n)||[]));while(q.length){const n=q.pop();if(live.has(n))continue;live.add(n);for(const u of uses.get(n)||[])q.push(u)}
const dead=[...decls].filter(([n])=>!live.has(n));
module.exports={js,ast,body,decls,live,dead,uses,roots};
if(require.main===module){console.log('top-level',decls.size,'dead',dead.length,'bytes',dead.reduce((a,[n,d])=>a+d.ne-d.ns,0));console.log(dead.map(([n,d])=>n+':'+(d.ne-d.ns)+(d.impure?'!':'')).join(' '));
 // duplicates: same normalised body
 const norm=(n)=>js.slice(n.start,n.end).replace(/\s+/g,' ');const m=new Map();walk.full(ast,n=>{if(/Function/.test(n.type)){const b=norm(n.body)+'|'+n.params.map(norm).join(',');if(b.length>110){if(!m.has(b))m.set(b,[]);m.get(b).push(n)}}});
 console.log('\nDUP functions');for(const[b,l]of m)if(l.length>1)console.log(l.length+'x',b.length,l.map(n=>n.loc.start.line).join(','),b.slice(0,130))}
