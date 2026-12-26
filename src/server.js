import express from 'express';
import {createServer} from 'node:http';
import {WebSocketServer,WebSocket} from 'ws';
import jwt from 'jsonwebtoken';
import {randomUUID,randomBytes,scrypt as scryptCallback,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {openDb,tx,readTx} from './db.js';
import {TEAMS,BUCKETS,fresh,snapshot,randomDelivery,applyDelivery,pointsFor,commentaryOptions} from './game.js';
import {makeAI} from './ai.js';
import {createBus} from './realtime.js';
import {createPush,validateSubscription} from './push.js';
const scrypt=promisify(scryptCallback), publicDir=fileURLToPath(new URL('../public/',import.meta.url));
const hash=async(password)=>{const salt=randomBytes(16).toString('hex');return salt+':'+(await scrypt(password,salt,64)).toString('hex')};
const verify=async(password,stored)=>{const [salt,digest]=stored.split(':');return timingSafeEqual(Buffer.from(digest,'hex'),await scrypt(password,salt,64))};
const userView=({id,email,name,role})=>({id,email,name,role});
const err=(status,message)=>Object.assign(new Error(message),{status});
const normBucket=v=>typeof v==='string'?v.replace(/[–—]/g,'-').trim():v;
export async function createApp({env=process.env,dbPath=env.DB_PATH||'data/krikbuzz.sqlite',interval=Number(env.BALL_INTERVAL_MS)||2500,auto=true,ai=makeAI(env),pushSend}={}){
 const db=openDb(dbPath),app=express(),server=createServer(app);
 let secret=env.JWT_SECRET;
 const push=createPush(db,env,pushSend?{send:pushSend}:undefined);
 if(!secret){db.prepare("INSERT OR IGNORE INTO state VALUES('jwt-secret',?)").run(randomBytes(48).toString('hex'));secret=db.prepare("SELECT data FROM state WHERE id='jwt-secret'").get().data;}
 if(env.ADMIN_EMAIL&&env.ADMIN_PASSWORD){
  if(env.ADMIN_PASSWORD.length<8)throw Error('ADMIN_PASSWORD must have at least 8 characters');
  const email=env.ADMIN_EMAIL.trim().toLowerCase(),existing=db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if(!existing)db.prepare('INSERT OR IGNORE INTO users VALUES(?,?,?,?,?)').run(randomUUID(),email,'Match Admin',await hash(env.ADMIN_PASSWORD),'admin');
  else if(existing.role!=='admin')throw Error('Configured admin email already belongs to a fan');
 }
 const stateGet=db.prepare("SELECT data FROM state WHERE id='demo'");
 db.prepare("INSERT OR IGNORE INTO state VALUES('demo',?)").run(JSON.stringify(fresh()));
 const getState=()=>JSON.parse(stateGet.get().data);
 const getSeq=()=>Number(db.prepare("SELECT COALESCE(MAX(seq),0) AS seq FROM balls WHERE match_id='demo'").get().seq);
 const ballFrom=row=>({...JSON.parse(row.data),seq:Number(row.seq),matchId:'demo',type:'ball'});
 const readBalls=since=>db.prepare("SELECT seq,data FROM balls WHERE match_id='demo' AND seq>? ORDER BY seq").all(since).map(ballFrom);
 const recent=limit=>db.prepare("SELECT seq,data FROM balls WHERE match_id='demo' ORDER BY seq DESC LIMIT ?").all(limit).reverse().map(ballFrom);
 const latest=()=>recent(1)[0]||null;
 const makeMatch=()=>{const score=snapshot(getState());return {id:'demo',name:'Mumbai Mariners vs Delhi Falcons',status:'live',format:'Demo · 6 overs per innings',teams:TEAMS.map(({name,short})=>({name,short})),...score,score,lastSeq:getSeq()}};
 const match=(req,res,next)=>req.params.id==='demo'?next():res.status(404).json({error:'Match not found'});
 const parseSince=s=>{const v=Number(s??0);if(!Number.isSafeInteger(v)||v<0)throw err(400,'since must be a non-negative integer');return v};
 const leaderboard=()=>db.prepare(`SELECT u.id AS userId,u.name,COALESCE(SUM(p.points),0) AS points,COUNT(p.points) AS scored,COUNT(p.id) AS predictions FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id='demo' GROUP BY u.id ORDER BY points DESC,scored DESC,u.name ASC`).all().map((v,i)=>({...v,rank:i+1}));
 const chats=()=>db.prepare("SELECT c.id,c.text,c.created_at AS createdAt,u.id AS userId,u.name FROM chat c JOIN users u ON u.id=c.user_id WHERE match_id='demo' ORDER BY c.id DESC LIMIT 80").all().reverse();
 const wss=new WebSocketServer({noServer:true,maxPayload:2048,perMessageDeflate:false});
 const peers=new Set();
 function send(ws,json){if(ws.readyState!==WebSocket.OPEN)return;if(ws.bufferedAmount>2*1024*1024){ws.close(1013,'Reconnect to catch up');return}ws.send(json);}
 function catchup(){
  const live=[...peers].filter(ws=>ws.readyState===WebSocket.OPEN);
  if(!live.length)return;
  const min=Math.min(...live.map(ws=>ws.lastSeq));
  for(const b of readBalls(min)){
   const data=JSON.stringify(b);
   for(const ws of live)if(ws.lastSeq<b.seq&&ws.readyState===WebSocket.OPEN){send(ws,data);ws.lastSeq=b.seq;}
  }
 }
 function deliver(event){
  if(event.type==='ball'){catchup();return}
  if(event.type==='commentary')catchup();
  const data=JSON.stringify(event);for(const ws of peers)send(ws,data);
 }
 const bus=await createBus(env.REDIS_URL,env.REDIS_CHANNEL||'krikbuzz:demo:v1',deliver);
 function broadcast(event){deliver(event);bus.publish(event);}
 // A dropped pub/sub message is recovered even without a new delivery.
 const recovery=bus.enabled?setInterval(catchup,500):null;
 
 server.on('upgrade',(req,socket,head)=>{
  try{const url=new URL(req.url,'http://localhost');if(url.pathname!=='/ws'||url.searchParams.get('matchId')!=='demo')throw Error();const since=parseSince(url.searchParams.get('since'));
   wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,since));
  }catch{socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');}
 });
 wss.on('connection',(ws,since)=>{
  ws.isAlive=true;ws.on('pong',()=>ws.isAlive=true);ws.on('error',()=>peers.delete(ws));ws.on('close',()=>peers.delete(ws));
  // Replay through the exact last delivered sequence, not a fresh MAX(seq).
  // Other processes may commit concurrently; Pub/Sub + periodic catchup fill the tail.
  ws.lastSeq=since;
  for(const b of readBalls(since)){if(ws.readyState!==WebSocket.OPEN)break;send(ws,JSON.stringify(b));ws.lastSeq=b.seq;}
  peers.add(ws);send(ws,JSON.stringify({type:'ready',lastSeq:ws.lastSeq,instance:env.INSTANCE_ID||'single'}));
 });
 const heartbeat=setInterval(()=>{for(const ws of peers){if(!ws.isAlive){ws.terminate();continue;}ws.isAlive=false;ws.ping();}},30000);heartbeat.unref();
 let closed=false;
 async function enrich(event){
  try{
   const result=await ai.commentary(event);if(closed)return;
   const enriched={...event,commentary:result.text,commentarySource:result.source};
   db.prepare('UPDATE balls SET data=? WHERE seq=?').run(JSON.stringify(enriched),event.seq);
   broadcast({type:'commentary',seq:event.seq,commentary:result.text,source:result.source});
   if(event.inningsComplete){const summary=await ai.summary(event.score);if(closed)return;db.prepare("INSERT OR REPLACE INTO summaries VALUES('demo',?,?,?)").run(event.round,event.innings,JSON.stringify(summary));broadcast({type:'summary',round:event.round,innings:event.innings,...summary});}
  }catch(e){console.error('AI enrichment failed:',e.message)}
 }
 function tick(delivery=randomDelivery()){
  const {event,settled}=tx(db,()=>{
   const result=applyDelivery(getState(),delivery);
   const b={...result.event,matchId:'demo',type:'ball',timestamp:Date.now(),commentary:commentaryOptions(result.event)[0],commentarySource:'pending'};
   const inserted=db.prepare("INSERT INTO balls(match_id,data) VALUES('demo',?)").run(JSON.stringify(b));
   b.seq=Number(inserted.lastInsertRowid);
   db.prepare("UPDATE state SET data=? WHERE id='demo'").run(JSON.stringify(result.state));
   if(result.settled){const rows=db.prepare("SELECT id,bucket FROM predictions WHERE match_id='demo' AND round=? AND innings=? AND over=? AND points IS NULL").all(b.round,b.innings,b.over);for(const p of rows)db.prepare('UPDATE predictions SET points=?,actual_runs=? WHERE id=?').run(pointsFor(p.bucket,b.totalOverRuns),b.totalOverRuns,p.id);}
   return {event:b,settled:result.settled};
  });
  broadcast(event);if(settled)broadcast({type:'leaderboard',leaderboard:leaderboard()});
  void enrich(event);if(event.wicket)void push.notifyWicket(event).catch(e=>console.warn('Wicket push:',e.message));return event;
 }
 // Reprocess unfinished enrichment after a process restart, bounded to recent history.
 if(auto)for(const b of recent(30).filter(b=>b.commentarySource==='pending'))void enrich(b);
 const timer=auto?setInterval(()=>{try{tick()}catch(e){console.error('Simulator:',e.message)}},Math.min(3000,Math.max(250,interval))):null;
 app.disable('x-powered-by');
 if(env.TRUST_PROXY==='1')app.set('trust proxy',1);
 app.use(express.json({limit:'16kb'}));
 app.use((req,res,next)=>{res.set('X-Content-Type-Options','nosniff');res.set('Referrer-Policy','same-origin');res.set('X-Frame-Options','DENY');if(req.path.startsWith('/api/'))res.set('Cache-Control','no-store');next()});
 const sign=u=>({token:jwt.sign({sub:u.id},secret,{expiresIn:'7d',algorithm:'HS256'}),user:userView(u)});
 function auth(req,res,next){try{const token=req.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];if(!token)throw Error();const payload=jwt.verify(token,secret,{algorithms:['HS256']});req.user=db.prepare('SELECT * FROM users WHERE id=?').get(payload.sub);if(!req.user)throw Error();next()}catch{res.status(401).json({error:'Authentication required'})}}
 function admin(req,res,next){if(req.user.role!=='admin')return res.status(403).json({error:'Admin access required'});next()}
 // Shared transactional limiter: switching hub instances cannot reset a fan's quota.
 function limit(key,max,span){const now=Date.now();tx(db,()=>{
  db.prepare('DELETE FROM rate_hits WHERE key=? AND created_at<=?').run(key,now-span);
  if(db.prepare('SELECT COUNT(*) AS count FROM rate_hits WHERE key=?').get(key).count>=max)throw err(429,'Too many requests. Try again shortly.');
  db.prepare('INSERT INTO rate_hits VALUES(?,?)').run(key,now);
 });}
 const cleanup=setInterval(()=>db.prepare('DELETE FROM rate_hits WHERE created_at<?').run(Date.now()-600000),60000);cleanup.unref();
 app.get('/api/health',(req,res)=>res.json({status:'ok'}));
 app.post('/api/auth/signup',async(req,res)=>{
  limit('auth:'+req.ip,120,60000);
  const {email,password,name}=req.body||{},address=typeof email==='string'?email.trim().toLowerCase():'';
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)||address.length>254||typeof password!=='string'||password.length<6||password.length>128||typeof name!=='string'||!name.trim()||name.trim().length>60)throw err(400,'Enter valid email, name (1–60 chars) and password (6–128 chars)');
  if(db.prepare('SELECT id FROM users WHERE email=?').get(address))throw err(409,'Email already registered');
  const u={id:randomUUID(),email:address,name:name.trim(),role:'fan'};
  const digest=await hash(password);
  try{db.prepare('INSERT INTO users VALUES(?,?,?,?,?)').run(u.id,u.email,u.name,digest,'fan')}catch(e){if(e.message.includes('UNIQUE'))throw err(409,'Email already registered');throw e}
  res.status(201).json(sign(u));
 });
 app.post('/api/auth/login',async(req,res)=>{
  limit('auth:'+req.ip,120,60000);
  const {email,password}=req.body||{};if(typeof email!=='string'||typeof password!=='string'||password.length>128)throw err(400,'Email and password required');
  const u=db.prepare('SELECT * FROM users WHERE email=?').get(email.trim().toLowerCase());
  if(!u||!await verify(password,u.password))throw err(401,'Invalid email or password');
  res.json(sign(u));
 });
 app.get('/api/matches',(req,res)=>res.json(readTx(db,()=>({matches:[makeMatch()]}))));
 app.get('/api/matches/:id',match,(req,res)=>res.json(readTx(db,()=>({match:makeMatch()}))));
 app.get('/api/matches/:id/balls',match,(req,res)=>res.json({balls:readBalls(parseSince(req.query.since))}));
 app.get('/api/matches/:id/snapshot',match,(req,res)=>res.json(readTx(db,()=>({match:makeMatch(),balls:recent(36),leaderboard:leaderboard(),chat:chats(),summaries:db.prepare("SELECT round,innings,data FROM summaries WHERE match_id='demo' ORDER BY round DESC,innings DESC LIMIT 4").all().map(r=>({round:r.round,innings:r.innings,...JSON.parse(r.data)})),ai:ai.metrics(),realtime:{redis:bus.enabled,instance:env.INSTANCE_ID||'single'}}))));
 app.get('/api/matches/:id/leaderboard',match,(req,res)=>res.json({leaderboard:leaderboard()}));
 app.get('/api/matches/:id/predictions',match,auth,(req,res)=>res.json({predictions:db.prepare("SELECT round,innings,over,bucket,points,actual_runs AS actualRuns FROM predictions WHERE match_id='demo' AND user_id=? ORDER BY id DESC LIMIT 30").all(req.user.id)}));
 app.post('/api/matches/:id/predictions',match,auth,(req,res)=>{
  const {innings,over,round}=req.body||{},bucket=normBucket(req.body?.bucket);
  if(!Number.isInteger(innings)||!Number.isInteger(over)||!BUCKETS.includes(bucket))throw err(400,'Provide integer innings, over and bucket 0-5, 6-10 or 11+');
  const p=tx(db,()=>{const target=snapshot(getState()).prediction;
   if(!target.open||innings!==target.innings||over!==target.over||(round!==undefined&&round!==target.round))throw err(409,'Prediction is locked or not for the next over');
   try{const row=db.prepare("INSERT INTO predictions(match_id,round,innings,over,user_id,bucket,created_at) VALUES('demo',?,?,?,?,?,?)").run(target.round,innings,over,req.user.id,bucket,Date.now());return {id:Number(row.lastInsertRowid),round:target.round,innings,over,bucket,points:null};}
   catch(e){if(e.message.includes('UNIQUE'))throw err(409,'You already predicted this over');throw e}
  });
  res.status(201).json({prediction:p});
 });
 app.get('/api/matches/:id/chat',match,(req,res)=>res.json({messages:chats()}));
 app.post('/api/matches/:id/chat',match,auth,async(req,res)=>{
  const text=typeof req.body?.text==='string'?req.body.text.trim():'';
  if(!text||text.length>280)throw err(400,'Message must contain 1–280 characters');
  limit('chat:'+req.user.id,5,10000);
  const moderation=await ai.moderate(text);
  if(!moderation.allowed)throw err(moderation.source==='provider-unavailable'?503:422,moderation.source==='provider-unavailable'?'Moderation temporarily unavailable. Try again.':'Message blocked by moderation');
  const createdAt=Date.now(),id=Number(db.prepare("INSERT INTO chat(match_id,user_id,text,created_at) VALUES('demo',?,?,?)").run(req.user.id,text,createdAt).lastInsertRowid);
  const message={id,userId:req.user.id,name:req.user.name,text,createdAt};broadcast({type:'chat',message});res.status(201).json({message});
 });
 app.post('/api/matches/:id/ask',match,async(req,res)=>{
  const question=typeof req.body?.question==='string'?req.body.question.trim():'';
  if(!question||question.length>400)throw err(400,'Question must contain 1–400 characters');
  limit('ask:'+req.ip,20,60000);const facts=readTx(db,()=>({score:snapshot(getState()),last:latest()}));res.json(await ai.ask(question,facts.score,facts.last));
 });
 app.get('/api/push/public-key',(req,res)=>res.json({publicKey:push.publicKey}));
 app.post('/api/push/subscribe',(req,res)=>{
  limit('push:'+req.ip,30,60000);const sub=validateSubscription(req.body);
  if(!sub)throw err(400,'Invalid browser push subscription');
  push.upsert(sub);res.status(201).json({subscribed:true});
 });
 app.post('/api/push/unsubscribe',(req,res)=>{
  limit('push:'+req.ip,30,60000);
  if(typeof req.body?.endpoint!=='string'||req.body.endpoint.length>2048)throw err(400,'Invalid push endpoint');
  push.remove(req.body.endpoint);res.json({subscribed:false});
 });
 app.post('/api/matches/:id/simulate',match,auth,admin,(req,res)=>res.json({ball:tick()}));
 app.use('/api',(req,res)=>res.status(404).json({error:'API endpoint not found'}));
 app.use(express.static(publicDir,{extensions:['html']}));
 app.use((req,res)=>res.status(404).send('Not found'));
 app.use((e,req,res,next)=>{if(e.status&&e.status<500)return res.status(e.status).json({error:e.message});if(e.status===503)return res.status(503).json({error:e.message});console.error(e);res.status(500).json({error:'Internal server error'})});
 return {app,server,db,tick,async close(){closed=true;push.close();if(recovery)clearInterval(recovery);if(timer)clearInterval(timer);await bus.close();clearInterval(heartbeat);clearInterval(cleanup);for(const ws of peers)ws.terminate();await new Promise(r=>wss.close(r));await new Promise(r=>server.close(r));db.close()}};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 const instance=await createApp({auto:process.env.SIMULATOR_ENABLED!=='0'});const port=Number(process.env.PORT)||3000;
 instance.server.listen(port,'0.0.0.0',()=>console.log('Krikbuzz Live listening on '+port));
 for(const sig of ['SIGINT','SIGTERM'])process.on(sig,async()=>{await instance.close();process.exit(0)});
}
