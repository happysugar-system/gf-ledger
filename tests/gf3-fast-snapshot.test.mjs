import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('worker acknowledges one save with a new ledger snapshot',()=>{
  const script='1OmhFeAR4zOEi9kIwLOWdUE-LVcu427SaP-5iilecQbLIt0F8YfZQpyud';
  const props={GF3_DOCUMENT_UI_OWNER_EMAIL:'owner@example.test',GF3_EXPECTED_SCRIPT_ID:script,GF3_PAGES_QUEUE_ENABLED:'true',
    GF3_VALIDATION_ENABLED:'true',GF3_APPROVED_BOOK_ID:'1WvKxm91E98FoCpge1d_iwmb9RDRhATrSgxR2K7rjAn0'};
  const calls=[];
  const job={id:'fixture',operation:'GF3_SaveFixtureProgress',args:[]};
  const ctx=vm.createContext({console,GF3_PagesVerifiedRequest_:false,
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>props[key]})},ScriptApp:{getScriptId:()=>script},
    Session:{getEffectiveUser:()=>({getEmail:()=>props.GF3_DOCUMENT_UI_OWNER_EMAIL})},
    GF3_ReadMobileFixtureData:()=>{calls.push('read');return {environment:'gf3',vehicles:[{vehicle_id:'V900005',vehicle_data:{空欄:'',納車可能日:'2026-12-03'}}],waiting:[],drivers:[],links:[]};},
    GF3_ReadFixtureScreenLinks:()=>({vehicle:'fixture-link'}),
  });
  vm.runInContext(readFileSync(new URL('../integrations/gas/review/GF3_PagesOwnerQueue.gs',import.meta.url),'utf8'),ctx);
  ctx.GF3_PagesQueueHandler_=()=>{calls.push('save'); return {status:'saved'};};
  let claimed=false;
  ctx.GF3_PagesQueueRequest_=body=>{
    if(body.action==='claim'){if(claimed)return {};claimed=true;return {job};}
    calls.push('ack');
    assert.equal(body.state,'completed');
    assert.equal(body.result.reviewDashboard.vehicles[0].vehicle_data.納車可能日,'2026-12-03');
    assert.equal(body.result.reviewDashboard.vehicles[0].vehicle_data.空欄,undefined);
    assert.ok(Date.parse(body.result.reviewObservedAt));
    return {ok:true};
  };
  vm.runInContext('GF3_PagesQueueSync()',ctx);
  assert.deepEqual(calls,['save','read','ack']);
  assert.equal(ctx.GF3_PagesVerifiedRequest_,false);
});
