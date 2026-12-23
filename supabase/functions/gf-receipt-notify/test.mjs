import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('./index.js',import.meta.url),'utf8');
const requests=[];
let status=200;
const mockFetch=async (url,options)=>{
  requests.push({url,options,body:JSON.parse(options.body)});
  return new Response('{"id":"test"}',{status,headers:{"x-line-accepted-request-id":"test"}});
};
const send=Function('Deno','fetch',src+'\nreturn deliver')({serve(){},env:{get:()=> 'test'}},mockFetch);
const j={event_type:'vehicle.accepted',id:'00000000-0000-4000-8000-000000000001',receipt:'GF-20000101000000-ABCD12345678',payload:{name:'検証',jst:'2000年01月01日 09:00:00'}};
for(const channel of ['line','email']){
 const line=channel==='line';
 const job={...j,channel,destination:line?'U'+'0'.repeat(32):'test@example.invalid'};
 status=503;
 assert.equal((await send(job,'verified')).ok,false);
 status=200;
 assert.equal((await send(job,'verified')).ok,true);
 const req=requests.at(-1);
 assert.deepEqual(req.body,requests.at(-2).body);
 assert.equal(req.options.headers[line?'X-Line-Retry-Key':'Idempotency-Key'],j.id);
 assert.equal(req.options.headers[line?'X-Line-Retry-Key':'Idempotency-Key'],requests.at(-2).options.headers[line?'X-Line-Retry-Key':'Idempotency-Key']);
 for(const s of ['検証様',j.receipt,j.payload.jst,'受付状況：受付完了','https://liff.line.me/2012019621-YegcyAcd'])assert.ok(JSON.stringify(req.body).includes(s));
 if(line){
   status=409;
   assert.equal((await send(job,'verified')).ok,true);
   assert.equal((await send(job,'mismatch')).ok,false);
 }
}
console.log('PASS: mock LINE + email, payload, retry key, 409, account guard');
const replacement={...j,event_type:'replacement.submitted',channel:'line',destination:'U'+'0'.repeat(32),payload:{test:true}};
status=200;
assert.equal((await send(replacement,'verified')).ok,true);
const newReq=requests.at(-1);
for(const s of ['代車手配のお申し込みを受け付けました','予約は確定していません','動作確認テスト',replacement.receipt,'マイページを開く'])assert.ok(JSON.stringify(newReq.body).includes(s));
assert.equal(newReq.options.headers['X-Line-Retry-Key'],replacement.id);
status=409;
assert.equal((await send(replacement,'verified')).ok,true);
assert.equal((await send(replacement,'mismatch')).ok,false);
console.log('PASS: replacement request notification, booking disclaimer and retry key');

for(const [event,expected] of [['replacement.confirmed','代車のご予約が確定しました'],['replacement.returned','代車のご返却が完了しました']]){
 status=200;
 const job={...replacement,event_type:event};
 assert.equal((await send(job,'verified')).ok,true);
 const payload=JSON.stringify(requests.at(-1).body);
 assert.ok(payload.includes(expected));
 assert.ok(payload.includes('動作確認テスト'));
 assert.ok(payload.includes(job.receipt));
 assert.equal(requests.at(-1).options.headers['X-Line-Retry-Key'],job.id);
 status=409; assert.equal((await send(job,'verified')).ok,true);
 assert.equal((await send(job,'mismatch')).ok,false);
}
console.log('PASS: confirmation and return notifications');
