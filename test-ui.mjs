// Optional UI smoke and accessibility checks: npx playwright-core install chromium
// Or set CHROME_PATH to a locally installed Chromium executable.
import {chromium} from 'playwright-core';
import {createApp} from './src/server.js';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const app=await createApp({dbPath:':memory:',auto:false,env:{}});
app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
const url='http://127.0.0.1:'+app.server.address().port;
let b;
try{
 b=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
 const ctx=await b.newContext({viewport:{width:1440,height:1000}});
 const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(url);
 await page.waitForFunction(()=>document.querySelector('#connection').classList.contains('connected'));
 async function audit(p){
  await p.addScriptTag({path:require.resolve('axe-core/axe.min.js')});
  const violations=await p.evaluate(async()=> (await axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)})));
  assert.deepEqual(violations,[]);
 }
 await audit(page);
 await page.locator('#auth-open').click();await page.locator('#auth-toggle').click();await page.locator('#name').fill('UI Test');await page.locator('#email').fill('ui@example.test');await page.locator('#password').fill('test-password');
 await page.locator('#auth-form button[type=submit]').click();await page.locator('#logout').waitFor();
 await page.locator('[data-bucket="0-5"]').click();await page.getByText('Prediction saved!').waitFor();
 app.tick({kind:'runs',runs:4});await page.waitForFunction(()=>document.querySelector('#last-seq').textContent==='#1');
 await page.locator('#chat-text').fill('Great shot!');await page.locator('#chat-form button[type=submit]').click();await page.locator('#chat').getByText('Great shot!').waitFor();
 await page.getByRole('button',{name:'Who is the top scorer?'}).click();await page.waitForFunction(()=>document.querySelector('#answer').textContent.includes('4 runs'));
 const mobile=await b.newContext({viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:1});
 const mp=await mobile.newPage();await mp.goto(url);await mp.locator('#score').getByText('Mumbai Mariners').waitFor();
 assert.equal(await mp.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await audit(mp);
 await page.evaluate(()=>navigator.serviceWorker.ready);await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
 await ctx.setOffline(true);await page.reload({waitUntil:'domcontentloaded'});await page.locator('#score').getByText('Mumbai Mariners').waitFor();await page.locator('#offline').waitFor();
 assert.equal(errors.length,0,errors.join(';'));
 console.log('UI PASS: signup, prediction, live score, chat, Q&A, mobile width, offline reload; zero page errors; zero axe WCAG A/AA findings in checked views');
}finally{await b?.close();await app.close()}
