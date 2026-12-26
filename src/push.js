import * as webpush from 'web-push';
import {tx} from './db.js';
const allowedHosts=['fcm.googleapis.com','updates.push.services.mozilla.com','push.services.mozilla.com','web.push.apple.com','notify.windows.com','push.microsoft.com','wns.windows.com'];
function validEndpoint(raw){
 if(typeof raw!=='string'||raw.length>2048)return false;
 try{const u=new URL(raw);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&allowedHosts.some(h=>u.hostname===h||u.hostname.endsWith('.'+h));}catch{return false;}
}
export function validateSubscription(input){
 if(!input||!validEndpoint(input.endpoint)||typeof input.keys?.p256dh!=='string'||typeof input.keys?.auth!=='string')return null;
 const {p256dh,auth}=input.keys;
 if(!/^[A-Za-z0-9_-]+$/.test(p256dh)||!(/^[A-Za-z0-9_-]+$/.test(auth)))return null;
 const key=Buffer.from(p256dh,'base64url'),secret=Buffer.from(auth,'base64url');
 if(key.length!==65||key[0]!==4||secret.length!==16)return null;
 return {endpoint:input.endpoint,expirationTime:null,keys:{p256dh,auth}};
}
export function createPush(db,env=process.env,{send=webpush.sendNotification.bind(webpush)}={}){
 const pair=tx(db,()=>{
  const row=db.prepare("SELECT data FROM state WHERE id='vapid'").get();if(row)return JSON.parse(row.data);
  const generated=webpush.generateVAPIDKeys();db.prepare("INSERT INTO state VALUES('vapid',?)").run(JSON.stringify(generated));return generated;
 });
 const subject=env.VAPID_SUBJECT||'mailto:admin@example.com';
 const upsert=sub=>db.prepare('INSERT INTO subscriptions(endpoint,data,created_at) VALUES(?,?,?) ON CONFLICT(endpoint) DO UPDATE SET data=excluded.data,created_at=excluded.created_at').run(sub.endpoint,JSON.stringify(sub),Date.now());
 const remove=endpoint=>db.prepare('DELETE FROM subscriptions WHERE endpoint=?').run(endpoint);
 let pending=0,closed=false;
 async function notifyWicket(ball){
  if(closed||!ball.wicket||pending>=3)return;
  pending++;
  try{
   const subs=db.prepare('SELECT endpoint,data FROM subscriptions').all(),payload=JSON.stringify({title:'WICKET! '+ball.batter,body:ball.commentary,tag:'wicket-'+ball.seq,url:'/',seq:ball.seq});
   let index=0;
   await Promise.all(Array.from({length:Math.min(8,subs.length)},async()=>{
    while(!closed&&index<subs.length){
     const row=subs[index++];
     try{await send(JSON.parse(row.data),payload,{TTL:120,urgency:'high',timeout:5000,vapidDetails:{subject,publicKey:pair.publicKey,privateKey:pair.privateKey}});}
     catch(e){if(!closed&&(e.statusCode===404||e.statusCode===410))remove(row.endpoint);else console.warn('Push delivery failed:',e.statusCode||e.code||'network');}
    }
   }));
  }finally{pending--;}
 }
 return {publicKey:pair.publicKey,upsert,remove,notifyWicket,close(){closed=true}};
}
