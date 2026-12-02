import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import {stripTypeScriptTypes} from 'node:module';
const read=n=>readFileSync(new URL(n,import.meta.url),'utf8');
const line='U'+'a'.repeat(32),id='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
function api({links=[{subject_id:'D999981'}],rpc={status:'saved'},lineOK=true}={}){
 let handler,calls=[];
 const master={driver_id:'D999981',full_name:'TEST',phone_number:'09000000001',email:'before@example.invalid'};
 const db={from(table){const chain={};for(const op of ['select','eq','limit','in','is','order','update','upsert'])chain[op]=(...args)=>{calls.push([table,op,args]);return chain;};chain.maybeSingle=async()=>({data:table==='gf_driver_match_master_prod'?master:null,error:null});chain.then=resolve=>resolve({data:table==='gf_line_auth_role_links'?links:null,error:null});return chain;},rpc:async(name,args)=>{calls.push(['rpc',name,args]);return {data:rpc,error:null};}};
 const context={Response,URLSearchParams,AbortSignal,TextEncoder,Date,createClient:()=>db,Deno:{serve:f=>handler=f,env:{get:()=>''}},fetch:async()=>({ok:lineOK,json:async()=>({iss:'https://access.line.me',aud:'2012058414',sub:line,exp:Date.now()/1000+100})})};
 let s=read('gf-line-driver-profile-stage.ts').replace(/^import.*\n/,'').replaceAll("Deno.env.get('SUPABASE_URL')!","Deno.env.get('SUPABASE_URL')").replaceAll("Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!","Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')");vm.runInNewContext(s,context);
 return {calls,run:async body=>{const res=await handler(new Request('https://example.invalid',{method:'POST',headers:{origin:'https://happysugar-system.github.io','content-type':'application/json'},body:JSON.stringify({line_id_token:'x'.repeat(100),...body})}));return {status:res.status,body:await res.json()};}};
}
test('LINE authentication is required',async()=>{const a=api({lineOK:false});assert.equal((await a.run({action:'contact_save'})).status,401);assert.equal(a.calls.length,0);});
test('ambiguous driver links rejected',async()=>{assert.equal((await api({links:[{subject_id:'D1'},{subject_id:'D2'}]}).run({action:'contact_read'})).status,403);});
test('initial setup still rejects replacing registered contact',async()=>{const a=api();assert.equal((await a.run({action:'save',phone_number:'09000000002',email:'after@example.invalid'})).status,409);assert.ok(!a.calls.some(c=>c[1]==='update'));});
test('dedicated save uses verified identity, ignores client DriverID',async()=>{const a=api();const r=await a.run({action:'contact_save',request_id:id,driver_id:'D000001',phone_number:'09000000002',email:'after@example.invalid',expected_phone:'09000000001',expected_email:'before@example.invalid'});assert.equal(r.status,200);const c=a.calls.find(c=>c[0]==='rpc');assert.equal(c[2].p_driver,'D999981');assert.equal(c[2].p_line,line);});
test('missing CAS baseline rejected',async()=>assert.equal((await api().run({action:'contact_save',request_id:id,phone_number:'09000000002',email:'a@example.invalid'})).status,400));
test('pending/conflict exposed as 409 without overwriting',async()=>{assert.equal((await api({rpc:{error:'pending',message:'wait'}}).run({action:'contact_save',request_id:id,phone_number:'09000000002',email:'a@example.invalid',expected_phone:'',expected_email:''})).status,409);});
for(const filename of ['driver-mypage-nov25-review.html','demo-line-identity-preview.html'])test(filename+' script syntax and dedicated form',()=>{const html=read(filename);for(const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new vm.Script(script[1]);assert.ok(html.includes("profileCall('contact_save'"));assert.ok(html.includes("profileCall('save'"));assert.equal((html.match(/id="lineContactForm"/g)||[]).length,1);});

function gasFixture(){
 const props={},acks=[];let ackFails=false;
 const make=(name,rows)=>({name,rows,getDataRange(){return {getDisplayValues:()=>[['DriverID','電話番号','契約者メールアドレス'],...this.rows.map(r=>[r.id,r.phone,r.email])]};},getRange(row,col){const self=this;return {getDisplayValue:()=>self.rows[row-2][['id','phone','email'][col-1]],setNumberFormat(){return this;},setValue(v){self.rows[row-2][['id','phone','email'][col-1]]=v;return this;}};}});
 const master=make('ドライバーマスター',[{id:'D999981',phone:'09000000001',email:'before@example.invalid'}]);const ledger=make('車両台帳',[{id:'D999981',phone:'09000000001',email:'before@example.invalid'},{id:'D000002',phone:'09000000099',email:'other@example.invalid'}]);
 const ss={getSheetByName:n=>n===master.name?master:ledger};
 const ctx={console,Set,PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k]||null,getProperties:()=>({...props}),setProperty:(k,v)=>props[k]=v,setProperties:o=>Object.assign(props,o),deleteProperty:k=>delete props[k]})},SpreadsheetApp:{flush(){}},Utilities:{getUuid:()=>id},GF156_API_:(name,m,p)=>{acks.push(p);if(ackFails)throw Error('temporary unavailable');return {status:p.action?'saved':'recorded'};}};
 vm.createContext(ctx);vm.runInContext(read('GF156-worker.js'),ctx);ctx.GF156_seed_(ctx.GF156_tables_(ss));
 const req={id,driver_id:'D999981',requested_phone:'09000000002',requested_email:'after@example.invalid',previous_phone:'09000000001',previous_email:'before@example.invalid',contact_source:'line'};
 return {ctx,ss,master,ledger,req,props,acks,fail:v=>ackFails=v,apply:()=>ctx.GF156_apply_(ss,ctx.GF156_tables_(ss),req,true)};
}
test('GAS applies both master and assigned ledger only, then acknowledges',()=>{const f=gasFixture();f.apply();assert.equal(f.master.rows[0].phone,'09000000002');assert.equal(f.ledger.rows[0].email,'after@example.invalid');assert.equal(f.ledger.rows[1].email,'other@example.invalid');assert.equal(f.acks.length,1);});
test('GAS failed ack is retryable without duplicate changes',()=>{const f=gasFixture();f.fail(true);assert.throws(f.apply);f.fail(false);f.apply();assert.equal(f.master.rows[0].phone,'09000000002');assert.equal(f.acks.length,2);});
test('GAS detects concurrent sheet modification before writes',()=>{const f=gasFixture();f.master.rows[0].phone='09000000007';assert.throws(f.apply,/同時更新/);assert.equal(f.ledger.rows[0].phone,'09000000001');assert.equal(f.acks.length,0);});
test('sheet edits produce durable idempotent reverse request',()=>{const f=gasFixture();f.ledger.rows[0].email='sheet@example.invalid';f.fail(true);f.ctx.GF156_reverse_(f.ctx.GF156_tables_(f.ss),new Set());const p=JSON.parse(f.props.GF156_RETRY_D999981);assert.equal(p.email,'sheet@example.invalid');f.fail(false);f.ctx.GF156_reverse_(f.ctx.GF156_tables_(f.ss),new Set());assert.equal(f.acks[0].id,f.acks[1].id);});
test('conflicting edits in master and ledger are preserved',()=>{const f=gasFixture();f.master.rows[0].email='one@example.invalid';f.ledger.rows[0].email='two@example.invalid';const r=f.ctx.GF156_reverse_(f.ctx.GF156_tables_(f.ss),new Set());assert.equal(r.conflicts,1);assert.equal(f.acks.length,0);});
test('email clearing propagates to sheets',()=>{const f=gasFixture();f.req.requested_email=null;f.req.clear_email=true;f.apply();assert.equal(f.master.rows[0].email,'');assert.equal(f.ledger.rows[0].email,'');});

function staffFixture(enabled=true,confirmed='D999981'){
 let handler;const master={driver_id:'D999981',phone_number:'09000000002',email:'new@example.invalid'};
 const db={auth:{getUser:async()=>({data:{user:{email:'staff@example.invalid'}},error:null})},from(table){const c={};for(const op of ['select','eq','in','order','limit'])c[op]=()=>c;
 c.maybeSingle=async()=>({data:table==='gf_reception_access'?{enabled,role:'staff'}:master,error:null});c.then=resolve=>resolve({data:table==='gf_driver_match_master_prod'?[master]:[{line_receipt_id:'R1',status:'対応中',version:1}],error:null});return c;}};
 const ctx={console,Response,TextEncoder,URLSearchParams,createClient:()=>db,Deno:{serve:f=>handler=f,env:{get:()=> 'configured'}},fixtureSheets:async(_,range)=>range.includes('LINE受付管理')?{values:[['受付ID','受付種別','DriverID'],['R1','車両依頼','D999981']]}:{values:[['LINE受付ID','確認DriverID','電話番号','契約者メールアドレス'],['R1',confirmed,'09000000001','old@example.invalid']]}};
 const source=stripTypeScriptTypes(read('gf-line-reception-admin.ts'),{mode:'transform'}).replace(/^import.*$/mg,'');vm.runInNewContext(source+'\ngoogleToken=async()=>"token";sheetRequest=fixtureSheets;',ctx);
 return async action=>{const r=await handler(new Request('https://example.invalid',{method:'POST',headers:{origin:'https://happysugar-system.github.io',authorization:'Bearer staff-token'},body:JSON.stringify({action,receipt_id:'R1'})}));return {status:r.status,body:await r.json()};};
}
test('staff details show latest contact from driver master',async()=>{const r=await staffFixture()('detail');assert.equal(r.status,200);assert.equal(r.body.詳細.電話番号,'09000000002');assert.equal(r.body.詳細.契約者メールアドレス,'new@example.invalid');});
test('staff list shows latest contact without changing workflow state',async()=>{const r=await staffFixture()('list');assert.equal(r.status,200);assert.equal(r.body.一覧[0].契約者メールアドレス,'new@example.invalid');assert.equal(r.body.一覧[0].ステータス,'対応中');});
test('staff permission remains required',async()=>assert.equal((await staffFixture(false)('detail')).status,403));
test('conflicting receipt DriverIDs never overlay another driver contact',async()=>{const r=await staffFixture(true,'D000002')('detail');assert.equal(r.body.詳細.電話番号,'09000000001');});
