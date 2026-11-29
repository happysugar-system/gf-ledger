import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');

test('Pages operations use their existing owner-side save handlers',()=>{
  const ctx=vm.createContext({});
  const operations={GF3_SaveFixtureAssignment:[['2','V900005','assign'],['2','V900005','cancel']],
    GF3_SaveFixtureProgress:[['V900005',{管理区分:'車両準備中'},{管理区分:'車両手配済み'}]],
    GF3_SaveActualFixture:[['納車完了','2026-12-03','TEST-GF3-A'],['返却完了','2026-12-04','TEST-GF3-B'],['取消','','TEST-GF3-B']]};
  for(const name of ['GF3_ReadMobileFixtureData','GF3_ReadFixtureMedia','GF3_ReadFixtureScreenLinks','GF3_ReadFixtureSchedules',
    'GF3_ReadActualDeliveryMonths','GF3_SaveFixtureFolderNote','GF3_SaveFixtureModel',...Object.keys(operations)]){
    ctx[name]=(...args)=>({name,args});
  }
  vm.runInContext(read('integrations/gas/review/GF3_PagesOwnerQueue.gs'),ctx);
  const html=read('mobile-management/index.html');
  const edge=read('supabase/validation/gf3-staff-fast-review/index.ts');
  for(const [name,requests] of Object.entries(operations)){
    assert.ok(html.includes(`gasCall('${name}'`));
    assert.ok(edge.includes(`'${name}'`));
    for(const args of requests)assert.deepEqual(ctx.GF3_PagesQueueHandler_(name,args),{name,args});
  }
  assert.throws(()=>ctx.GF3_PagesQueueHandler_('constructor',[]),/operation_denied/);
});

test('ledger reconciliation retries a pending projection and skips an unchanged confirmed revision',()=>{
  const recorded=new Map();
  let status='pending', writes=0;
  const ctx=vm.createContext({GF3_PagesVerifiedRequest_:false,GF3_LEDGER_FIXTURE_FIELDS_:['納車予定日'],
    GF3_IntegratedFixtureWritesEnabled_:()=>true,
    Utilities:{DigestAlgorithm:{SHA_256:'sha256'},computeDigest:(_,value)=>value,base64EncodeWebSafe:value=>value},
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>recorded.get(key),setProperty:(key,value)=>recorded.set(key,value)})},
    GF3_OpenIntegratedFixtureBook_:()=>({}),GF3_RefreshFixtureProjections_:()=>{writes++;return {ledger:status,monthly:'updated'};}});
  vm.runInContext(read('integrations/gas/review/GF3_PagesOwnerQueue.gs'),ctx);
  const fixture={vehicles:[{vehicle_id:'V900005',vehicle_data:{納車予定日:'2026-12-03'}}]};
  ctx.GF3_PagesReconcileLedger_(fixture);
  assert.equal(recorded.size,0);
  status='updated';
  ctx.GF3_PagesReconcileLedger_(fixture);
  ctx.GF3_PagesReconcileLedger_(fixture);
  assert.equal(writes,2);
  assert.equal(ctx.GF3_PagesVerifiedRequest_,false);
});

test('Pages confirms assignment only when all three readbacks agree',()=>{
  const source=read('mobile-management/index.html').match(/^function assignmentReadbackMatches\([\s\S]*?^}/m)?.[0];
  assert.ok(source);
  const matches=vm.runInNewContext(`(${source})`);
  const assigned={割当VehicleID:'V900005'},empty={割当VehicleID:''};
  assert.equal(matches('assigned','assign',assigned,assigned,{DriverID:'D999902'}),true);
  assert.equal(matches('assigned','assign',assigned,empty,{DriverID:'D999902'}),false);
  assert.equal(matches('cancelled','cancel',empty,empty,{DriverID:'D999902'}),false);
  assert.equal(matches('cancelled','cancel',empty,empty,{DriverID:''}),true);
});
