import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {createHandler} from '../supabase/functions/sgr-gmail-reminders/handler.js';

const id = '11111111-1111-4111-8111-111111111111';
const lease = '22222222-2222-4222-8222-222222222222';
const identity = {email:'sender@example.invalid', email_verified:true, sub:'google-subject', aud:'client-id'};
const request = body => new Request('https://example.invalid', {method:'POST', headers:{Authorization:'Bearer test-token'}, body:JSON.stringify(body)});

test('unverified identity cannot reach the database', async () => {
  let calls = 0;
  const handler = createHandler({verifyGoogle:async()=>({...identity,email_verified:false}),callWorker:async()=>{calls++;}});
  assert.equal((await handler(request({action:'pull',quota:1}))).status,401);
  assert.equal(calls,0);
});
test('request fields cannot impersonate another sender or choose recipients', async () => {
  let sent;
  const handler = createHandler({verifyGoogle:async()=>identity,callWorker:async args=>{sent=args;return {messages:[]};}});
  assert.equal((await handler(request({action:'pull',quota:1,p_email:'other@example.invalid',to:'intruder@example.invalid'}))).status,200);
  assert.equal(sent.p_email,identity.email);
  assert.deepEqual(sent.p_payload,{quota:1});
});
test('invalid quota and acknowledgment are rejected', async () => {
  const handler = createHandler({verifyGoogle:async()=>identity,callWorker:async()=>{throw Error('should not call');}});
  for (const quota of [-1,101,1.5,'20']) assert.equal((await handler(request({action:'pull',quota}))).status,400);
  assert.equal((await handler(request({action:'ack',id,lease:'bad',outcome:'accepted'}))).status,400);
});
test('sender mismatch is a denial, never a successful empty batch', async () => {
  const handler = createHandler({verifyGoogle:async()=>identity,callWorker:async()=>{throw {code:'42501'};}});
  assert.equal((await handler(request({action:'ping'}))).status,403);
});

function app({quota=100,sendThrows=false,ackFails=0,lockAvailable=true,to='recipient@example.invalid'}={}) {
  const props = new Map(); const sends=[]; const calls=[]; let pulls=0; let releases=0;
  const properties={getProperties:()=>Object.fromEntries(props),getProperty:k=>props.get(k),setProperty:(k,v)=>props.set(k,v),deleteProperty:k=>props.delete(k)};
  const context=vm.createContext({console,
    ScriptApp:{getIdentityToken:()=> 'signed-test-token'},
    LockService:{getScriptLock:()=>({tryLock:()=>lockAvailable,releaseLock:()=>{releases++;}})},
    PropertiesService:{getScriptProperties:()=>properties},
    MailApp:{getRemainingDailyQuota:()=>quota,sendEmail:msg=>{sends.push(msg);if(sendThrows)throw Error('ambiguous timeout');}},
    UrlFetchApp:{fetch:(_url,options)=>{
      const payload=JSON.parse(options.payload);calls.push(payload);
      if(payload.action==='ack' && ackFails-->0)throw Error('network after send');
      const body=payload.action==='pull'?{active:true,messages:pulls++===0&&quota>0?[{id,lease,to,subject:'Reminder',body:'Task'}]:[]}:{ok:true};
      return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(body)};
    }}
  });
  vm.runInContext(fs.readFileSync(new URL('../google-apps-script/Code.gs',import.meta.url),'utf8'),context);
  return {run:()=>context.processarLembretesSGR(),sends,calls,props,releases:()=>releases};
}
test('a failed acknowledgment is retried without sending email twice',()=>{
  const a=app({ackFails:1});a.run();assert.equal(a.sends.length,1);assert.equal(a.props.size,1);
  a.run();assert.equal(a.sends.length,1);assert.equal(a.props.size,0);
  assert.deepEqual(a.calls.filter(x=>x.action==='ack').map(x=>x.outcome),['accepted','accepted']);
});
test('an ambiguous mail failure is recorded and is never sent again',()=>{
  const a=app({sendThrows:true,ackFails:1});a.run();a.run();assert.equal(a.sends.length,1);
  assert.deepEqual(a.calls.filter(x=>x.action==='ack').map(x=>x.outcome),['uncertain','uncertain']);
});
test('exhausted quota updates the worker without sending mail',()=>{
  const a=app({quota:0});a.run();assert.equal(a.sends.length,0);assert.equal(a.calls[0].quota,0);
});
test('only one recipient can be used per claimed reminder',()=>{
  const a=app({to:'one@example.invalid,two@example.invalid'});a.run();assert.equal(a.sends.length,0);
  assert.equal(a.calls.find(x=>x.action==='ack').outcome,'invalid');
});
test('concurrent trigger stops before touching mail or network',()=>{
  const a=app({lockAvailable:false});a.run();assert.equal(a.calls.length,0);assert.equal(a.sends.length,0);
});
