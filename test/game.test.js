import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,applyDelivery,pointsFor,bucketFor,snapshot,MAX_OVERS} from '../src/game.js';
test('wide and no-ball add runs but no legal balls; lock over immediately',()=>{
 let s=fresh();for(const kind of ['wide','no-ball'])s=applyDelivery(s,{kind,runs:1}).state;
 assert.equal(s.runs,2);assert.equal(s.legalBalls,0);assert.equal(snapshot(s).overs,'0.0');assert.equal(snapshot(s).prediction.open,false);
 for(let i=0;i<6;i++)s=applyDelivery(s,{kind:'runs',runs:1}).state;
 assert.equal(s.runs,8);assert.equal(snapshot(s).overs,'1.0');assert.equal(snapshot(s).runRate,8);assert.equal(snapshot(s).prediction.over,2);assert.equal(snapshot(s).prediction.open,true);
});
test('bucket boundaries and points',()=>{assert.equal(bucketFor(5),'0-5');assert.equal(bucketFor(6),'6-10');assert.equal(bucketFor(10),'6-10');assert.equal(bucketFor(11),'11+');assert.equal(pointsFor('0-5',5),10);assert.equal(pointsFor('6-10',5),3);assert.equal(pointsFor('11+',5),0)});
test('innings and looping round remain distinct',()=>{let s=fresh();for(let i=0;i<MAX_OVERS*6;i++)s=applyDelivery(s,{kind:'dot',runs:0}).state;assert.equal(s.completed,true);assert.equal(snapshot(s).prediction.innings,2);s=applyDelivery(s,{kind:'runs',runs:1}).state;assert.equal(s.target,1);assert.equal(s.matchEnded,true);s=applyDelivery(s,{kind:'dot',runs:0}).state;assert.equal(s.round,2);assert.equal(s.innings,1)});
test('wickets, batting stats and correct run rate',()=>{let s=fresh();s=applyDelivery(s,{kind:'runs',runs:4}).state;s=applyDelivery(s,{kind:'wicket',runs:0}).state;assert.equal(s.batters[0].runs,4);assert.equal(s.batters[0].balls,2);assert.equal(s.batters[0].out,true);assert.equal(s.wickets,1);assert.equal(snapshot(s).runRate,12)});
