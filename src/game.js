// Pure cricket rules. Over and innings identifiers are one-based.
export const TEAMS = [
 {name:'Mumbai Mariners',short:'MUM',players:['Ayaan Rao','Dev Mehta','Kabir Shah','Arjun Nair','Rohan Das','Ishaan Roy','Vihaan Sen','Neil Patel','Dhruv Jain','Aditya Bose','Karan Gill']},
 {name:'Delhi Falcons',short:'DEL',players:['Ravi Sethi','Aman Verma','Yash Malhotra','Samir Khan','Vikram Joshi','Anil Gupta','Om Sinha','Jay Kapoor','Kunal Bhat','Ari Singh','Raj Kumar']}
];
export const MAX_OVERS=6;
export const BUCKETS=['0-5','6-10','11+'];
export const bucketFor=r=>r<=5?BUCKETS[0]:r<=10?BUCKETS[1]:BUCKETS[2];
export const pointsFor=(guess,r)=>{const distance=Math.abs(BUCKETS.indexOf(guess)-BUCKETS.indexOf(bucketFor(r)));return distance===0?10:distance===1?3:0};
export function fresh(round=1,innings=1,target=null,previous=null){
 const team=TEAMS[innings-1];
 return {round,innings,target,previous,runs:0,wickets:0,legalBalls:0,overRuns:0,overStarted:false,striker:0,nonStriker:1,nextBatter:2,batters:team.players.map(name=>({name,runs:0,balls:0,fours:0,sixes:0,out:false})),extras:0,completed:false,matchEnded:false};
}
export const overs=n=>Math.floor(n/6)+'.'+n%6;
export function snapshot(s){
 const team=TEAMS[s.innings-1],other=TEAMS[2-s.innings];
 return {round:s.round,innings:s.innings,battingTeam:team.short,bowlingTeam:other.short,runs:s.runs,wickets:s.wickets,legalBalls:s.legalBalls,overs:overs(s.legalBalls),runRate:s.legalBalls?Number((s.runs*6/s.legalBalls).toFixed(2)):0,overRuns:s.overRuns,overStarted:s.overStarted,completed:s.completed,matchEnded:s.matchEnded,target:s.target,previous:s.previous,batters:s.batters, extras:s.extras,striker:s.striker,nonStriker:s.nonStriker,maxOvers:MAX_OVERS,remainingBalls:Math.max(0,MAX_OVERS*6-s.legalBalls),prediction:s.completed?{round:s.matchEnded?s.round+1:s.round,innings:s.matchEnded?1:s.innings+1,over:1,open:true}:{round:s.round,innings:s.innings,over:Math.floor(s.legalBalls/6)+1,open:!s.overStarted}};
}
export function advance(s){
 if(!s.completed)return s;
 return s.matchEnded?fresh(s.round+1):fresh(s.round,2,s.runs+1,{team:TEAMS[0].short,runs:s.runs,wickets:s.wickets,overs:overs(s.legalBalls),batters:s.batters});
}
export function randomDelivery(r=Math.random()){
 if(r<.055)return {kind:'wide',runs:1};
 if(r<.08)return {kind:'no-ball',runs:1};
 if(r<.15)return {kind:'wicket',runs:0};
 if(r<.37)return {kind:'dot',runs:0};
 if(r<.64)return {kind:'runs',runs:1};
 if(r<.78)return {kind:'runs',runs:2};
 if(r<.81)return {kind:'runs',runs:3};
 if(r<.94)return {kind:'runs',runs:4};
 return {kind:'runs',runs:6};
}
export function applyDelivery(old,d){
 const s=structuredClone(advance(old));
 const over=Math.floor(s.legalBalls/6)+1,ballInOver=s.legalBalls%6+1;
 const legal=!['wide','no-ball'].includes(d.kind);
 const batter=s.batters[s.striker],batterName=batter.name,bowler=TEAMS[2-s.innings].players[6+(over-1)%5];
 s.overStarted=true;s.runs+=d.runs;s.overRuns+=d.runs;
 if(legal){s.legalBalls++;batter.balls++;if(d.kind==='wicket'){s.wickets++;batter.out=true;if(s.nextBatter<11)s.striker=s.nextBatter++;}else{batter.runs+=d.runs;if(d.runs===4)batter.fours++;if(d.runs===6)batter.sixes++;if(d.runs%2)[s.striker,s.nonStriker]=[s.nonStriker,s.striker];}}
 else s.extras+=d.runs;
 const overComplete=legal&&s.legalBalls%6===0;
 s.completed=s.wickets===10||s.legalBalls===MAX_OVERS*6||(s.target!==null&&s.runs>=s.target);
 s.matchEnded=s.completed&&s.innings===2;
 const settled=overComplete||s.completed;
 const totalOverRuns=s.overRuns;
 if(overComplete){s.overRuns=0;s.overStarted=false;[s.striker,s.nonStriker]=[s.nonStriker,s.striker];}
 const event={round:s.round,innings:s.innings,over,ball:ballInOver,legal,isLegal:legal,runs:d.runs,kind:d.kind,wicket:d.kind==='wicket',batter:batterName,bowler,battingTeam:TEAMS[s.innings-1].short,overs:overs(s.legalBalls),overComplete,inningsComplete:s.completed,matchComplete:s.matchEnded,totalOverRuns,score:snapshot(s)};
 return {state:s,event,settled};
}
export function commentaryOptions(b){
 const p=b.batter, bow=b.bowler;
 switch(b.kind){
 case 'wide':return ['Wide from '+bow+'; one extra added.','The umpire signals a wide. One extra run.'];
 case 'no-ball':return ['No-ball from '+bow+'; one extra added.','A no-ball adds one to the total.'];
 case 'wicket':return [p+' is out! A wicket for '+bow+'.','WICKET! '+bow+' removes '+p+'.'];
 case 'dot':return [bow+' keeps '+p+' scoreless.','Dot ball — no run for '+p+'.'];
 default:return b.runs===4?[p+' finds the boundary for FOUR!','FOUR! '+p+' adds four runs.']:b.runs===6?[p+' launches it for SIX!','SIX! '+p+' collects six runs.']:[p+' adds '+b.runs+(b.runs===1?' run.':' runs.'),b.runs+(b.runs===1?' run':' runs')+' to '+p+'.'];
 }
}
