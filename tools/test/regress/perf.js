const{chromium}=require('playwright'),L=require('./lib');const app=process.argv[2];(async()=>{const b=await chromium.launch();
 const{ctx,p}=await L.open(b,app,'owner',{realClock:true,lat:120});await p.waitForTimeout(9000);
 console.log('first login net',await p.evaluate(()=>{const N=__net,m={};for(const[o,c,l]of N.log){m[c]=m[c]||[0,0];m[c][0]++;m[c][1]+=l}return[N.n,(N.bytes/1e6).toFixed(2)+'MB',JSON.stringify(Object.entries(m).filter(x=>x[1][0]>1).slice(0,40).map(x=>x[0]+'x'+x[1][0]).join(' '))]}),p.errs);
 // reload signed in with CPU slowed 4x = an average office laptop
 const c=await ctx.newCDPSession(p);await c.send('Emulation.setCPUThrottlingRate',{rate:4});await c.send('Performance.enable');
 const M=async()=>Object.fromEntries((await c.send('Performance.getMetrics')).metrics.map(x=>[x.name,x.value]));
 const t0=Date.now();await p.reload({waitUntil:'commit'});await p.waitForFunction(()=>{const v=document.querySelector('#view-home');return v&&!v.hidden&&/Sales/.test(v.innerText)},null,{timeout:60000});const t1=Date.now();await p.waitForTimeout(12000);const m=await M();
 console.log('open: home visible',t1-t0,'ms; work after open script',(m.ScriptDuration).toFixed(2),'layout',m.LayoutDuration.toFixed(2),'style',m.RecalcStyleDuration.toFixed(2),'total',m.TaskDuration.toFixed(2),'nodes',m.Nodes);
 for(const v of['bills','billhub','ledger','purch','pos','cards','card-CO-150','samples','crm','jobs','job-j5','bill-ti300','past','clients','stock','designs','diary','home']){const a=await M(),t=Date.now();await p.evaluate(h=>{location.hash='#'+h},v);await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const d=Date.now()-t;await p.waitForTimeout(900);const z=await M();console.log(v.padEnd(12),String(d).padStart(5),'ms shown | work',((z.TaskDuration-a.TaskDuration)*1000|0),'script',((z.ScriptDuration-a.ScriptDuration)*1000|0),'nodes',await p.evaluate(()=>document.querySelectorAll('*').length))}
 // somebody else saves a lead, an invoice
 for(const[col,id]of[['leads','l5'],['invoices','ti5'],['diary','dy1']]){const a=await M();await p.evaluate(([c,i])=>__push&&__push(c,i),[col,id]).catch(()=>{});await p.waitForTimeout(1500);const z=await M();console.log('change by another person in',col,'work',((z.TaskDuration-a.TaskDuration)*1000|0))}
 console.log(p.errs);await b.close()})()
