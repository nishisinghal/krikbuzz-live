const $=id=>document.getElementById(id), endpoint='/api/matches/demo';
let session=null, match=null, balls=[], board=[], messages=[], summaries=[], myPreds=[], lastSeq=0, socket, retry, backoff=500, online=false, signup=false,  busyPredict=false, aiConfigured=false;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const read=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback}catch{return fallback}};
const save=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value))}catch{}};
session=read('kb-session',null);
async function api(url,{method='GET',body,auth=false}={}){
 const headers={};if(body!==undefined)headers['Content-Type']='application/json';if(session?.token)headers.Authorization='Bearer '+session.token;
 if(auth&&!session)throw Error('Sign in first.');
 const response=await fetch(url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json().catch(()=>({error:'Unexpected response'}));
 if(!response.ok){if(response.status===401&&session&&auth){session=null;save('kb-session',null);renderAuth()}throw Error(data.error||'Request failed')}
 return data;
}
const code=b=>b.wicket?'W':b.kind==='wide'?'Wd':b.kind==='no-ball'?'Nb':b.runs===0?'•':b.runs;
const chipClass=b=>b.wicket?'wicket':!b.legal?'extra':b.runs>=4?'boundary':'';
const teamName=t=>t==='MUM'?'Mumbai Mariners':'Delhi Falcons';
const chip=b=>'<span class="ball-chip '+chipClass(b)+'" aria-label="'+esc(b.kind)+' '+b.runs+' runs">'+code(b)+'</span>';
function setConnection(ok){online=ok;$('connection').classList.toggle('connected',ok);$('connection').innerHTML='<i></i> '+(ok?'Live':'Reconnecting');$('offline').hidden=ok||!match;renderPrediction()}
function cache(){if(match)save('kb-score',{match,balls:balls.slice(-36),summaries,lastSeq})}
function renderScore(){
 if(!match)return;const s=match.score||match;
 $('round-label').textContent='Round '+s.round+' · Innings '+s.innings+' · '+s.maxOvers+' overs';
 $('score').innerHTML='<div class="team"><div class="team-mark '+(s.battingTeam==='DEL'?'del':'')+'">'+esc(s.battingTeam)+'</div><div><p class="team-name">'+teamName(s.battingTeam)+'</p><p class="score-number">'+s.runs+'/'+s.wickets+' <small>('+esc(s.overs)+')</small></p><p class="muted">'+(s.completed?'Innings complete':'Batting')+'</p></div></div><div class="opposition"><p class="team-name">'+teamName(s.bowlingTeam)+'</p><p class="muted">'+(s.previous?esc(s.previous.runs+'/'+s.previous.wickets+' ('+s.previous.overs+')'):'Yet to bat')+'</p></div>';
 $('run-rate').textContent=Number(s.runRate).toFixed(2);$('extras').textContent=s.extras;$('last-seq').textContent=lastSeq?'#'+lastSeq:'—';$('target').textContent=s.target===null?'—':s.runs>=s.target?'Won':s.completed?(s.runs===s.target-1?'Tied':'Lost'):Math.max(0,s.target-s.runs)+' / '+s.remainingBalls+'b';
 $('batting-label').textContent=teamName(s.battingTeam)+' · innings '+s.innings;
 const rows=s.batters.map((b,i)=>({...b,i})).filter(b=>b.balls||b.runs||b.out||b.i===s.striker||b.i===s.nonStriker);
 $('batters').innerHTML=rows.map(b=>'<tr><td>'+esc(b.name)+(b.out?' <small class="muted">out</small>':b.i===s.striker&&!s.completed?' *':'')+'</td><td>'+b.runs+'</td><td>'+b.balls+'</td><td>'+b.fours+'</td><td>'+b.sixes+'</td><td>'+(b.balls?(b.runs*100/b.balls).toFixed(1):'—')+'</td></tr>').join('');
 renderPrediction();
}
function renderFeed(){
 const recent=balls.slice(-10);$('over-strip').innerHTML=recent.length?recent.map(chip).join(''):'<span class="muted">Waiting for deliveries</span>';
 $('feed').innerHTML=balls.length?balls.slice(-30).reverse().map(b=>'<article class="delivery"><span class="delivery-time">'+(b.over-1)+'.'+b.ball+'</span>'+chip(b)+'<div><p>'+esc(b.commentary)+'</p><small>Round '+b.round+' · Innings '+b.innings+' · #'+b.seq+' · '+esc(b.battingTeam)+' '+b.score.runs+'/'+b.score.wickets+'</small></div></article>').join(''):'<p class="empty">Waiting for the first delivery…</p>';
}
function renderPrediction(){
 const p=(match?.score||match)?.prediction, existing=p&&myPreds.find(x=>x.round===p.round&&x.innings===p.innings&&x.over===p.over);
 $('pred-target').textContent=p?'Round '+p.round+' · Innings '+p.innings+' · Over '+p.over:'Loading prediction window…';
 $('pred-status').textContent=!p?'Waiting':existing?'Submitted':p.open?'Open':'Locked';
 for(const button of $('buckets').querySelectorAll('button'))button.disabled=!p?.open||!online||!!existing||busyPredict;
 $('my-preds').innerHTML=!session?'Sign in to see your predictions.':myPreds.length?myPreds.slice(0,8).map(p=>'<div class="rank-row"><span>'+p.over+'</span><span>R'+p.round+' I'+p.innings+' · '+esc(p.bucket)+'</span><strong>'+ (p.points===null?'Pending':p.points+' pts')+'</strong></div>').join(''):'No predictions yet.';
}
function renderBoard(){$('leaderboard').className=board.length?'':'empty';$('leaderboard').innerHTML=board.length?board.slice(0,15).map(r=>'<div class="rank-row"><span class="rank">#'+r.rank+'</span><strong>'+esc(r.name)+'</strong><span>'+r.points+' pts</span></div>').join(''):'No predictions yet.'}
function renderChat(){const log=$('chat'),bottom=log.scrollHeight-log.scrollTop-log.clientHeight<45;log.innerHTML=messages.length?messages.slice(-80).map(m=>'<div class="chat-message"><strong>'+esc(m.name)+'</strong><time>'+new Date(m.createdAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})+'</time><p>'+esc(m.text)+'</p></div>').join(''):'<p class="empty">No messages yet. Start the conversation.</p>';if(bottom)log.scrollTop=log.scrollHeight}
function renderSummaries(){$('summaries').className=summaries.length?'':'empty';$('summaries').innerHTML=summaries.length?summaries.slice(0,3).map(s=>'<div class="summary-block"><strong>Round '+s.round+' · Innings '+s.innings+'</strong><ul>'+s.highlights.map(h=>'<li>'+esc(h)+'</li>').join('')+'</ul></div>').join(''):'Highlights appear when an innings finishes.'}
function renderAuth(){$('auth-open').hidden=!!session;$('logout').hidden=!session;$('logout').textContent=session?'Sign out · '+session.user.name:'Sign out';renderPrediction()}
async function refreshPreds(){if(!session){myPreds=[];renderPrediction();return}try{myPreds=(await api(endpoint+'/predictions',{auth:true})).predictions;renderPrediction()}catch{}}
function attachBall(b){
 if(b.seq<=lastSeq)return;
 if(b.seq!==lastSeq+1&&lastSeq>0){socket?.close();return}
 lastSeq=b.seq;balls.push(b);balls=balls.slice(-60);match={...match,score:b.score,lastSeq:b.seq};renderScore();renderFeed();cache();
 if(b.overComplete||b.inningsComplete)void refreshPreds();
}
function handle(event){switch(event.type){
 case 'ball':attachBall(event);break;
 case 'ready':if(event.lastSeq>lastSeq){socket.close();return}backoff=500;setConnection(true);void refreshExtras();break;
 case 'commentary':{const b=balls.find(b=>b.seq===event.seq);if(b){b.commentary=event.commentary;b.commentarySource=event.source;renderFeed();cache()}break}
 case 'leaderboard':board=event.leaderboard;renderBoard();void refreshPreds();break;
 case 'chat':if(!messages.some(m=>m.id===event.message.id)){messages.push(event.message);messages=messages.slice(-80);renderChat()}break;
 case 'summary':summaries=[event,...summaries.filter(s=>s.round!==event.round||s.innings!==event.innings)];renderSummaries();cache();break;
 }}
async function refreshExtras(){try{const data=await api(endpoint+'/snapshot');if(data.match.lastSeq>=lastSeq){
  // Refresh commentary missed while disconnected without replacing newer events.
  for(const b of data.balls){const local=balls.find(x=>x.seq===b.seq);if(local)Object.assign(local,b)}
  renderFeed();cache();
 }board=data.leaderboard;messages=[...new Map([...data.chat,...messages.filter(m=>m.id>(data.chat.at(-1)?.id||0))].map(m=>[m.id,m])).values()].sort((a,b)=>a.id-b.id);summaries=[...new Map([...summaries,...data.summaries].map(s=>[s.round+':'+s.innings,s])).values()].sort((a,b)=>b.round-a.round||b.innings-a.innings);aiConfigured=data.ai.configured;$('ai-status').textContent=aiConfigured?'LLM configured':'Local facts';renderBoard();renderChat();renderSummaries();void refreshPreds()}catch{}}
function connect(){clearTimeout(retry);if(socket&&(socket.readyState===0||socket.readyState===1))return;const scheme=location.protocol==='https:'?'wss:':'ws:';socket=new WebSocket(scheme+'//'+location.host+'/ws?matchId=demo&since='+lastSeq);socket.onmessage=e=>{try{handle(JSON.parse(e.data))}catch{}};socket.onclose=()=>{setConnection(false);retry=setTimeout(connect,backoff);backoff=Math.min(8000,backoff*2)};socket.onerror=()=>socket.close()}
async function boot(){
 const cached=read('kb-score',null);if(cached){match=cached.match;balls=cached.balls;summaries=cached.summaries||[];lastSeq=cached.lastSeq;renderScore();renderFeed();renderSummaries();setConnection(false)}
 try{const data=await api(endpoint+'/snapshot');match=data.match;balls=data.balls;lastSeq=match.lastSeq;board=data.leaderboard;messages=data.chat;summaries=data.summaries;aiConfigured=data.ai.configured;renderScore();renderFeed();renderBoard();renderChat();renderSummaries();$('ai-status').textContent=aiConfigured?'LLM configured':'Local facts';cache()}catch{if(!match)$('score').textContent='Waiting for a connection. Retrying automatically.'}
 renderAuth();connect();void refreshPreds();
}
function openAuth(){signup=false;syncAuth();$('auth-dialog').showModal()}
function syncAuth(){$('auth-title').textContent=signup?'Create account':'Sign in';$('name-label').hidden=!signup;$('name').required=signup;$('password').autocomplete=signup?'new-password':'current-password';$('auth-toggle').textContent=signup?'Already registered? Sign in':'New here? Create an account';$('auth-error').textContent=''}
$('auth-open').onclick=openAuth;$('auth-close').onclick=()=>$('auth-dialog').close();$('auth-toggle').onclick=()=>{signup=!signup;syncAuth()};
$('logout').onclick=()=>{session=null;myPreds=[];save('kb-session',null);renderAuth()};
$('auth-form').onsubmit=async e=>{e.preventDefault();const btn=e.submitter;btn.disabled=true;$('auth-error').textContent='Signing in…';try{session=await api('/api/auth/'+(signup?'signup':'login'),{method:'POST',body:{email:$('email').value,password:$('password').value,...(signup?{name:$('name').value}:{})}});save('kb-session',session);$('auth-dialog').close();$('password').value='';renderAuth();await refreshPreds()}catch(e){$('auth-error').textContent=e.message}finally{btn.disabled=false}};
$('buckets').onclick=async e=>{const button=e.target.closest('button[data-bucket]');if(!button)return;if(!session){openAuth();return}const p=(match?.score||match)?.prediction;if(!p?.open)return;busyPredict=true;renderPrediction();$('pred-msg').textContent='Submitting…';try{const data=await api(endpoint+'/predictions',{method:'POST',auth:true,body:{round:p.round,innings:p.innings,over:p.over,bucket:button.dataset.bucket}});myPreds.unshift(data.prediction);$('pred-msg').textContent='Prediction saved!';await refreshPreds()}catch(e){$('pred-msg').textContent=e.message}finally{busyPredict=false;renderPrediction()}};
$('chat-form').onsubmit=async e=>{e.preventDefault();if(!session){openAuth();return}const b=e.submitter;b.disabled=true;$('chat-msg').textContent='Checking message…';try{const {message}=await api(endpoint+'/chat',{method:'POST',auth:true,body:{text:$('chat-text').value}});if(!messages.some(m=>m.id===message.id)){messages.push(message);renderChat()}$('chat-text').value='';$('chat-msg').textContent=''}catch(e){$('chat-msg').textContent=e.message}finally{b.disabled=false}};
$('ask-form').onsubmit=async e=>{e.preventDefault();const b=$('ask-form').querySelector('[type=submit]');b.disabled=true;$('answer').textContent='Checking the match data…';try{const data=await api(endpoint+'/ask',{method:'POST',body:{question:$('question').value}});$('answer').textContent=data.answer}catch(e){$('answer').textContent=e.message}finally{b.disabled=false}};
document.querySelectorAll('.suggestions button').forEach(b=>b.onclick=()=>{$('question').value=b.textContent;$('ask-form').requestSubmit()});
$('voice').onclick=()=>{const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;if(!Recognition){$('answer').textContent='Voice input is not supported in this browser.';return}const r=new Recognition();r.lang='en-IN';r.onresult=e=>{$('question').value=e.results[0][0].transcript;$('ask-form').requestSubmit()};r.onerror=()=>{$('answer').textContent='Voice input failed. Try typing your question.'};try{r.start();$('answer').textContent='Listening…'}catch{$('answer').textContent='Could not start voice input.'}};
const pushSupported='Notification'in window&&'serviceWorker'in navigator&&'PushManager'in window;
const pushButton=$('notify');
async function updatePushButton(){
 if(!pushSupported){pushButton.disabled=true;pushButton.textContent='Alerts unsupported';return;}
 try{const reg=await navigator.serviceWorker.ready;const sub=await reg.pushManager.getSubscription();pushButton.textContent=sub?'Wicket alerts on · Turn off':'Enable wicket alerts';pushButton.setAttribute('aria-pressed',String(!!sub));
 if(sub&&navigator.onLine)await api('/api/push/subscribe',{method:'POST',body:sub.toJSON()});
 }catch{}
}
function decodeKey(key){return Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-key.length%4)%4)),c=>c.charCodeAt(0))}
pushButton.onclick=async()=>{
 if(!pushSupported)return;
 pushButton.disabled=true;
 try{
  // Ask permission directly in the gesture before awaiting any network call.
  const permission=Notification.permission==='default'?await Notification.requestPermission():Notification.permission;
  if(permission!=='granted'){pushButton.textContent='Alerts denied';return}
  const reg=await navigator.serviceWorker.ready;
  let sub=await reg.pushManager.getSubscription();
  if(sub){await api('/api/push/unsubscribe',{method:'POST',body:{endpoint:sub.endpoint}});await sub.unsubscribe();pushButton.textContent='Enable wicket alerts';pushButton.setAttribute('aria-pressed','false');return}
  const {publicKey}=await api('/api/push/public-key');
  sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decodeKey(publicKey)});
  try{await api('/api/push/subscribe',{method:'POST',body:sub.toJSON()})}catch(e){await sub.unsubscribe();throw e}
  pushButton.textContent='Wicket alerts on · Turn off';pushButton.setAttribute('aria-pressed','true');
 }catch(e){pushButton.textContent='Retry wicket alerts';$('alert-msg').textContent=e.message;}finally{pushButton.disabled=false}
};
window.addEventListener('online',connect);window.addEventListener('offline',()=>{setConnection(false);socket?.close()});
if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js').then(updatePushButton).catch(()=>{});else void updatePushButton();
// Move the short-window prediction control near the score on narrow screens,
 // preserving keyboard focus order and restoring its desktop sidebar position.
const smallScreen=matchMedia('(max-width: 760px)');
const placePrediction=()=>{const panel=document.querySelector('.prediction'),column=document.querySelector(smallScreen.matches?'.main-column':'.side-column');if(panel.parentElement!==column)column.prepend(panel)};
smallScreen.addEventListener('change',placePrediction);placePrediction();
void boot();
