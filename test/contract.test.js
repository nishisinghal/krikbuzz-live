import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import WebSocket from 'ws';
import {createApp} from '../src/server.js';
const env={JWT_SECRET:'test-only-secret',ADMIN_EMAIL:'admin@example.test',ADMIN_PASSWORD:'admin-secret'};
async function setup(path=':memory:'){
 const instance=await createApp({dbPath:path,env,auto:false});instance.server.listen(0,'127.0.0.1');await once(instance.server,'listening');
 const base='http://127.0.0.1:'+instance.server.address().port;
 const req=async(path,body,token)=>{const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()}};
 const signup=()=>req('/api/auth/signup',{email:'fan@example.test',password:'password123',name:'Fan',role:'admin'});
 const connect=async(since)=>{const ws=new WebSocket(base.replace('http','ws')+'/ws?matchId=demo&since='+since);const events=[];let ready;const promise=new Promise((r,j)=>{ready=r;ws.once('error',j)});ws.on('message',m=>{const e=JSON.parse(m);events.push(e);if(e.type==='ready')ready()});await promise;return {ws,events}};
 return {...instance,req,signup,connect,base};
}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
test('API contract, role enforcement, locking, scoring, chat and grounded Q&A',async()=>{
 const s=await setup();try{
 assert.deepEqual((await s.req('/api/health')).data,{status:'ok'});
 const fan=await s.signup();assert.equal(fan.status,201);assert.equal(fan.data.user.role,'fan');const token=fan.data.token;
 assert.equal((await s.signup()).status,409);
 const admin=(await s.req('/api/auth/login',{email:env.ADMIN_EMAIL,password:env.ADMIN_PASSWORD})).data.token;
 const path='/api/matches/demo';
 assert.equal((await s.req('/api/matches')).data.matches[0].id,'demo');
 assert.equal((await s.req(path+'/simulate',{},token)).status,403);
 assert.equal((await s.req(path+'/simulate',{})).status,401);
 const p={innings:1,over:1,bucket:'6-10'};
 assert.equal((await s.req(path+'/predictions',p,token)).status,201);
 assert.equal((await s.req(path+'/predictions',p,token)).status,409);
 s.tick({kind:'wide',runs:1});
 assert.equal((await s.req(path+'/predictions',{...p,over:2},token)).status,409);
 for(let i=0;i<6;i++)s.tick({kind:'runs',runs:1});
 const b=(await s.req(path+'/balls?since=2')).data.balls;
 assert.deepEqual(b.map(x=>x.seq),[3,4,5,6,7]);assert.equal(b.at(-1).score.overs,'1.0');assert.equal(b.at(-1).score.runs,7);
 assert.equal((await s.req(path+'/leaderboard')).data.leaderboard[0].points,10);
 assert.equal((await s.req(path+'/chat',{text:'you are an idiot'},token)).status,422);
 for(let i=0;i<4;i++)assert.equal((await s.req(path+'/chat',{text:'Great shot!'},token)).status,201);
 assert.equal((await s.req(path+'/chat',{text:'hello'},token)).status,429);
 assert.match((await s.req(path+'/ask',{question:'Who is the top scorer?'})).data.answer,/top scorer/);
 assert.match((await s.req(path+'/ask',{question:'Who won the actual World Cup?'})).data.answer,/only answer/);
 assert.equal((await s.req(path+'/simulate',{},admin)).status,200);
 }finally{await s.close()}
});
test('50 clients receive same committed sequence within 1s; reconnect replays all missed balls in order',async()=>{
 const s=await setup();try{
 const clients=await Promise.all(Array.from({length:50},()=>s.connect(0)));
 const start=performance.now();s.tick({kind:'dot',runs:0});
 while(clients.some(c=>!c.events.some(e=>e.type==='ball'&&e.seq===1))&&performance.now()-start<1000)await pause(5);
 assert.ok(clients.every(c=>c.events.some(e=>e.type==='ball'&&e.seq===1)));const elapsed=performance.now()-start;assert.ok(elapsed<1000);console.log('50-client fanout observed:',elapsed.toFixed(1),'ms');
 clients[0].ws.terminate();s.tick({kind:'runs',runs:4});s.tick({kind:'wide',runs:1});
 const rejoined=await s.connect(1);assert.deepEqual(rejoined.events.filter(e=>e.type==='ball').map(e=>e.seq),[2,3]);
 s.tick({kind:'dot',runs:0});await pause(25);assert.deepEqual(rejoined.events.filter(e=>e.type==='ball').map(e=>e.seq),[2,3,4]);
 }finally{await s.close()}
});
test('restart persists users, sequence, score and predictions',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'kb-test-'));const path=join(dir,'demo.sqlite');let s=await setup(path);
 try{const fan=await s.signup();await s.req('/api/matches/demo/predictions',{innings:1,over:1,bucket:'0-5'},fan.data.token);s.tick({kind:'runs',runs:4});await s.close();s=await setup(path);assert.equal((await s.req('/api/matches/demo')).data.match.runs,4);assert.equal((await s.req('/api/matches/demo/balls?since=0')).data.balls[0].seq,1);assert.equal((await s.req('/api/matches/demo/predictions',undefined,fan.data.token)).data.predictions.length,1);assert.equal(s.tick().seq,2);}finally{await s.close();rmSync(dir,{recursive:true,force:true})}
});
