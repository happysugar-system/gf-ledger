import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeRow,listVehicle,detailVehicle,waitingView,createBridge,applyPhotoDraft} from './bridge.mjs';
const car=(id='V000001',data={})=>({vehicle_id:id,vehicle_number:'87-84',vehicle_data:{'管轄':'大宮481り','車体番号':'TEST-123','管理区分':'代車','区分/ステータス':'空車','現在使用者':'前使用者',' 12点検予定日':'2026/12/19','返却日':'2026/12/20','12点検終了日':'','鈑金実施日':'','車両フォルダ':'https://evil.example/a',...data}});
test('GAS用の全項目を保持・空車は前使用者がいても候補',()=>{
 const v=normalizeRow(car());assert.equal(v['12点検予定日'],'2026/12/19');assert.equal(listVehicle(v).subgroup,'未確認');
 const d=detailVehicle(v,Object.keys(v));assert.equal(d.fields.find(f=>f.rawName==='返却日').section,'予定・実績');
 assert.equal(d.fields.find(f=>f.rawName==='車両フォルダ').url,'');assert.equal(d.fields.find(f=>f.rawName==='VehicleID').readonly,true);
 const w=waitingView({items:[{'受付ID':'1','氏名':'テスト','ステータス':'名変待ち'},{'受付ID':'2','氏名':'テスト2','ステータス':'割当済み'}],history:[]},[v]);
 assert.equal(w.waiting.length,1);assert.equal(w.cars.length,1);assert.equal(w.historyIncomplete,true);
});
test('同じ列名、同じ受付ID、欠落した取得結果は拒否',()=>{
 assert.throws(()=>normalizeRow(car('V000001',{'12点検予定日':'x'})),/重複/);
 assert.throws(()=>waitingView({items:[{'受付ID':'1'},{'受付ID':'1'}]},[]),/重複/);
 assert.throws(()=>waitingView({items:[],mobileRequestsUnavailable:true},[]),/取得/);
});
test('写真は車体番号一致かつ有効な項目だけ候補・自動反映なし',()=>{
 const v=normalizeRow(car());const d=detailVehicle(v,Object.keys(v));
 assert.throws(()=>applyPhotoDraft('detail',{'車体番号':'WRONG'},d),/一致/);
 const rows=applyPhotoDraft('detail',{'車体番号':'TEST-123','車番':'01-23','管轄':'不明'},d);
 assert.deepEqual(rows.map(x=>x.key),['車番']);assert.equal(rows[0].field.value,'87-84');assert.equal(rows[0].field.edit,undefined);
});
function fakeClient(granted=true){return {auth:{getUser:async()=>({data:{user:{id:'test'}}}),getSession:async()=>({data:{session:{access_token:'test'}}})},rpc:async()=>({data:[{access_granted:granted}]})};}
test('スタッフ権限なしで取得を拒否しAPIを呼ばない',async()=>{
 let calls=0;const b=createBridge({client:fakeClient(false),fetchImpl:async()=>{calls++;}});
 await assert.rejects(b.methods.GF_一覧取得(),/スタッフ権限/);assert.equal(calls,0);
});
test('2ページを取得し、七つの書込操作は検証版ではすべて停止',async()=>{
 let calls=0;const b=createBridge({client:fakeClient(),fetchImpl:async url=>{calls++;const u=new URL(url);const body=u.pathname.endsWith('links-read')?{items:[]}:u.searchParams.has('cursor')?{vehicles:[car('V000002')]}:{vehicles:[car()],nextCursor:'V000001'};return {ok:true,json:async()=>body};}});
 const r=await b.methods.GF_一覧取得();assert.equal(r.cars.length,2);
 for(const [name,fn] of Object.entries(b.methods).filter(([name])=>!['GF_一覧取得','GF_詳細取得','GF_名変待ち一覧取得'].includes(name)))assert.throws(()=>fn({}),/保存していません|保存データが不正|必要です/,name);
 assert.equal(calls,3);
});
test('重複車両IDがページをまたいでも停止',async()=>{
 const b=createBridge({client:fakeClient(),fetchImpl:async()=>({ok:true,json:async()=>({vehicles:[car()],nextCursor:'V000001'})})});
 await assert.rejects(b.methods.GF_一覧取得(),/車両IDが重複/);
});
