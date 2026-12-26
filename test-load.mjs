// Usage: npm run load -- https://your-service.onrender.com 50 --require-two
import WebSocket from 'ws';
import {performance} from 'node:perf_hooks';
const url=process.argv[2]||'http://localhost:3000',count=Number(process.argv[3]||50),requireTwo=process.argv.includes('--require-two');
if(!Number.isInteger(count)||count<1||count>1000)throw Error('client count must be 1–1000');
const snap=await (await fetch(url.replace(/\/$/,'')+'/api/matches/demo/snapshot')).json();
const since=snap.match.lastSeq,wsURL=url.replace(/^http/,'ws').replace(/\/$/,'')+'/ws?matchId=demo&since='+since;
const clients=[],received=new Map(),ready=new Map();let timedOut;
const complete=new Promise((resolve,reject)=>{
 timedOut=setTimeout(()=>reject(Error('Timed out waiting for every client to be ready and receive a shared live delivery')),20000);
 function check(){
  if(ready.size!==count)return;
  for(const [seq,times] of received){
   if(times.size!==count)continue;
   const t=[...times.values()],hubs={};
   for(const hub of ready.values())hubs[hub]=(hubs[hub]||0)+1;
   resolve({seq,clients:count,hubs,arrivalSpreadMs:Math.max(...t.map(x=>x.at))-Math.min(...t.map(x=>x.at)),worstWallClockDelayMs:Math.max(...t.map(x=>x.delay))});return;
  }
 }
 for(let i=0;i<count;i++){
  const ws=new WebSocket(wsURL);clients.push(ws);
  ws.on('error',reject);ws.on('message',data=>{
   const b=JSON.parse(data);
   if(b.type==='ready'){ready.set(i,b.instance||'unknown');check();return}
   if(b.type!=='ball'||b.seq<=since)return;
   const times=received.get(b.seq)||new Map();times.set(i,{at:performance.now(),delay:Date.now()-b.timestamp});received.set(b.seq,times);check();
  });
 }
});
try{const metrics=await complete;console.log(JSON.stringify(metrics,null,2));if(metrics.arrivalSpreadMs>1000||metrics.worstWallClockDelayMs>1000||(requireTwo&&Object.keys(metrics.hubs).length<2))process.exitCode=1;}finally{clearTimeout(timedOut);clients.forEach(ws=>ws.terminate())}
