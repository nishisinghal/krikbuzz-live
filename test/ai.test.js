import test from 'node:test';
import assert from 'node:assert/strict';
import {makeAI} from '../src/ai.js';
import {snapshot,applyDelivery,fresh} from '../src/game.js';
test('provider is used but its invalid output cannot invent scores; moderation fails closed',async()=>{
 const original=globalThis.fetch;
 let calls=0;
 globalThis.fetch=async()=>{calls++;return {ok:true,json:async()=>({choices:[{message:{content:'999 invented runs'}}]})}};
 try{
  const ai=makeAI({LLM_API_KEY:'test-only',LLM_BASE_URL:'https://example.test',LLM_MODEL:'mock'});
  const {state,event}=applyDelivery(fresh(),{kind:'runs',runs:4});
  const commentary=await ai.commentary(event);
  assert.match(commentary.text,/FOUR/);assert.equal(commentary.source,'deterministic');
  const answer=await ai.ask('Who is the top scorer?',snapshot(state),event);
  assert.match(answer.answer,/4 runs/);assert.doesNotMatch(answer.answer,/999/);
  assert.equal((await ai.moderate('You are a bad fan')).allowed,false);
  assert.equal(calls,3);
 }finally{globalThis.fetch=original}
});
test('provider can select approved facts and moderate safe chat',async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async(_url,options)=>{const prompt=JSON.parse(options.body).messages[0].content;return {ok:true,json:async()=>({choices:[{message:{content:prompt.includes('classifier')?'ALLOW':'1'}}]})}};
 try{const ai=makeAI({LLM_API_KEY:'test'});const {event}=applyDelivery(fresh(),{kind:'runs',runs:4});assert.equal((await ai.commentary(event)).source,'llm-selected');assert.equal((await ai.moderate('Great shot!')).allowed,true)}finally{globalThis.fetch=original}
});

test('innings summary contains three distinct grounded highlights',async()=>{
 const ai=makeAI({});
 let state=fresh();
 for(let i=0;i<36;i++)state=applyDelivery(state,{kind:'runs',runs:1}).state;
 const score=snapshot(state),summary=await ai.summary(score);
 assert.equal(summary.highlights.length,3);
 assert.equal(new Set(summary.highlights).size,3);
 assert.ok(summary.highlights.some(t=>t.includes('36/0')));
});
