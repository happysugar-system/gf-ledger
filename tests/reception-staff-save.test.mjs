import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const src=readFileSync(new URL('../supabase/functions/gf-line-reception-admin/index.ts',import.meta.url),'utf8');
const block=src.slice(src.indexOf(' if(input.action==="save"){'),src.indexOf(' if(!Deno.env.get("GF_GOOGLE_SERVICE_ACCOUNT_JSON")||'));
const js=block.replace('(m:string)','(m)');
const marker='GF218_REQ:'+'a'.repeat(64);
async function run(record,{race=false,fail=false}={}){
 let current={status:'未対応',assignee:'',memo:marker,version:'v1',sheet_pending:false},writes=0;
 const db={from(){return {select(){return this},eq(){return this},maybeSingle(){return {data:current}},update(p){writes++;return {eq(){return this},select(){return this},maybeSingle(){if(fail)return {error:true};if(race)return {data:null};current={...current,...p};return {data:current}}}}}}};
 const ctx={input:{action:'save',record:{受付ID:'TEST',受付保存バージョン:'v1',ステータス:'対応中',担当者:'担当',対応メモ:marker,...record}},db,clean:v=>String(v??'').trim(),respond:(status,data)=>({status,data}),crypto:{randomUUID:()=> 'v2'}};
 const result=await vm.runInNewContext('(async()=>{'+js+'})()',ctx);
 return {result,writes,current};
}
test('staff save persists and queues projection',async()=>{const r=await run({});assert.equal(r.result.status,200);assert.equal(r.current.sheet_pending,true);assert.equal(r.current.version,'v2')});
test('stale version and concurrent update rejected',async()=>{assert.equal((await run({受付保存バージョン:'old'})).result.status,409);assert.equal((await run({}, {race:true})).result.status,409)});
test('duplicate identical save does not write',async()=>{const r=await run({ステータス:'未対応',担当者:''});assert.equal(r.writes,0);assert.equal(r.result.status,200)});
test('marker loss and invalid status rejected',async()=>{assert.equal((await run({対応メモ:'removed'})).result.status,409);assert.equal((await run({ステータス:'invalid'})).result.status,400)});
test('database failure never returns success',async()=>{assert.equal((await run({}, {fail:true})).result.status,503)});
test('staff save precedes Google token and keeps existing routes',()=>{assert.ok(src.indexOf(' if(input.action==="save"){')<src.indexOf(' if(!Deno.env.get("GF_GOOGLE_SERVICE_ACCOUNT_JSON")||'));for(const action of ['save_contract','save_checks','document_review_request','loan_options','detail'])assert.ok(src.includes(action));assert.ok(src.includes('if(!access?.enabled)'))});
