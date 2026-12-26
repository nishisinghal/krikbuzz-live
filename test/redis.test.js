import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import WebSocket from 'ws';
import {createApp} from '../src/server.js';
const url=process.env.REDIS_TEST_URL;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,ms=1000){const start=performance.now();while(!fn()&&performance.now()-start<ms)await pause(5);assert.ok(fn(),'expected event not received');return performance.now()-start;}
test('two Redis hubs share auth, replay, prediction locking, chat and 50-client fanout',{skip:!url},async()=>{
 const dir=mkdtempSync(join(tmpdir(),'krikbuzz-redis-'));const path=join(dir,'shared.sqlite');
 const env={REDIS_URL:url,REDIS_CHANNEL:'krikbuzz:test:'+Date.now()};
 const clients=[];let a,b;
 async function setup(id){const app=await createApp({dbPath:path,auto:false,env:{...env,INSTANCE_ID:id}});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');return {...app,base:'http://127.0.0.1:'+app.server.address().port}}
 async function conn(app,since=0){const ws=new WebSocket(app.base.replace('http','ws')+'/ws?matchId=demo&since='+since);const events=[];ws.on('message',data=>events.push(JSON.parse(data)));clients.push(ws);await until(()=>events.some(e=>e.type==='ready'));return {ws,events}}
 async function req(app,path,body,token){const resp=await fetch(app.base+path,{method:body?'POST':'GET',headers:{'content-type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});return {status:resp.status,data:await resp.json()}}
 try{
  a=await setup('hub-1');b=await setup('hub-2');
  const fans=await Promise.all(Array.from({length:50},(_,i)=>conn(i%2?a:b)));
  assert.deepEqual(new Set(fans.map(f=>f.events.find(e=>e.type==='ready').instance)),new Set(['hub-1','hub-2']));
  const fan=await req(a,'/api/auth/signup',{email:'fan@example.test',password:'password123',name:'Fan'});const token=fan.data.token;
  const p='/api/matches/demo';
  assert.equal((await req(b,p+'/predictions',{innings:1,over:1,bucket:'0-5'},token)).status,201);
  assert.equal((await req(a,p+'/predictions',{innings:1,over:1,bucket:'0-5'},token)).status,409);
  const start=performance.now();a.tick({kind:'dot',runs:0});
  await until(()=>fans.every(f=>f.events.some(e=>e.type==='ball'&&e.seq===1)));
  console.log('Two Redis hubs, 50 clients:',(performance.now()-start).toFixed(1),'ms');
  assert.equal((await req(b,p+'/predictions',{innings:1,over:1,bucket:'0-5'},token)).status,409);
  fans[0].ws.terminate();a.tick({kind:'runs',runs:2});b.tick({kind:'wide',runs:1});
  const rejoined=await conn(b,1);assert.deepEqual(rejoined.events.filter(e=>e.type==='ball').map(e=>e.seq),[2,3]);
  a.tick({kind:'dot',runs:0});await until(()=>rejoined.events.some(e=>e.type==='ball'&&e.seq===4));
  assert.deepEqual(rejoined.events.filter(e=>e.type==='ball').map(e=>e.seq),[2,3,4]);
  for(let i=0;i<5;i++)assert.equal((await req(i%2?a:b,p+'/chat',{text:'Great cricket'},token)).status,201);
  assert.equal((await req(a,p+'/chat',{text:'Great cricket'},token)).status,429);
  await until(()=>fans.slice(1).every(f=>f.events.filter(e=>e.type==='chat').length===5));
 }finally{for(const ws of clients)ws.terminate();await Promise.allSettled([a?.close(),b?.close()]);rmSync(dir,{recursive:true,force:true})}
});
