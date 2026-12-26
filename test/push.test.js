import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {generateRequestDetails} from 'web-push';
import {createApp} from '../src/server.js';
const wait=async predicate=>{for(let i=0;i<100&&!predicate();i++)await new Promise(r=>setTimeout(r,10));assert.ok(predicate())};
function subscription(id){
 const key=createECDH('prime256v1');key.generateKeys();
 return {endpoint:'https://fcm.googleapis.com/fcm/send/'+id,keys:{p256dh:key.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
}
test('VAPID endpoint, persistent push subscriptions, encrypted wicket payload and expired cleanup',async()=>{
 const sent=[];
 const app=await createApp({dbPath:':memory:',env:{},auto:false,pushSend:async(sub,payload,options)=>{
  const details=generateRequestDetails(sub,payload,options);
  assert.ok(details.headers.Authorization);assert.ok(Buffer.isBuffer(details.body));assert.ok(!details.body.toString().includes('WICKET'));
  sent.push({sub,payload:JSON.parse(payload)});
  if(sub.endpoint.endsWith('/dead'))throw Object.assign(new Error('expired'),{statusCode:410});
 }});
 app.server.listen(0,'127.0.0.1');await once(app.server,'listening');const base='http://127.0.0.1:'+app.server.address().port;
 const req=async(path,body)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()}};
 try{
  const good=subscription('good'),dead=subscription('dead');
  const key=(await req('/api/push/public-key')).data.publicKey;assert.equal(Buffer.from(key,'base64url').length,65);
  assert.equal((await req('/api/push/subscribe',{...good,endpoint:'https://127.0.0.1/private'})).status,400);
  assert.equal((await req('/api/push/subscribe',good)).status,201);
  assert.equal((await req('/api/push/subscribe',dead)).status,201);
  assert.equal((await req('/api/push/subscribe',good)).status,201); // idempotent
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get().n,2);
  app.tick({kind:'dot',runs:0});await new Promise(r=>setTimeout(r,15));assert.equal(sent.length,0);
  const wicket=app.tick({kind:'wicket',runs:0});await wait(()=>sent.length===2);
  assert.ok(sent.every(s=>s.payload.seq===wicket.seq&&s.payload.title.startsWith('WICKET')));
  await wait(()=>app.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get().n===1);
  assert.equal((await req('/api/push/unsubscribe',{endpoint:good.endpoint})).status,200);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get().n,0);
 }finally{await app.close()}
});
