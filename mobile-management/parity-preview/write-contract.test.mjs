import test from 'node:test';
import assert from 'node:assert/strict';
import {makeCreateRequest,makeSaveRequest} from './write-contract.mjs';
const id='test-request-000000001';
test('原本どおり車番のみ・車体番号のみどちらでも登録可能',()=>{
 assert.equal(makeCreateRequest({plate:'87-84',group:'通常管理'},[],id).fields['車番'],'87-84');
 assert.equal(makeCreateRequest({vin:'TEST-123',group:'一時抹消・廃車',status:'空車'},[],id).fields['区分/ステータス'],'終了');
 assert.throws(()=>makeCreateRequest({},[],id),/必要/);
});
test('管轄が未設定なら重複候補を拒否、別管轄は許可、VINは管轄に依存しない',()=>{
 const cars=[{VehicleID:'V000001','車番':'８７-８４','管轄':'大宮','車体番号':'TEST-123'}];
 assert.throws(()=>makeCreateRequest({plate:'87-84'},cars,id),/登録済み/);
 assert.equal(makeCreateRequest({plate:'87-84',region:'品川'},cars,id).fields['管轄'],'品川');
 assert.throws(()=>makeCreateRequest({vin:'ｔｅｓｔ-123'},cars,id),/登録済み/);
});
const detail={id:'V000001',fields:[{col:1,rawName:'VehicleID',value:'V000001',readonly:true},{col:2,rawName:'返却日',value:'',section:'予定・実績'},{col:3,rawName:'備考',value:'元',section:'書類・備考'}]};
test('変更値と元の値を送信、変更なし・同じ列二回・読み取り専用は拒否',()=>{
 const p={id:'V000001',changes:[{col:2,original:'',value:'2026-12-19'},{col:3,original:'元',value:'更新'}]};
 const r=makeSaveRequest(p,detail,id);assert.deepEqual(r.expected,{'返却日':'','備考':'元'});assert.deepEqual(r.changes,{'返却日':'2026-12-19','備考':'更新'});
 assert.throws(()=>makeSaveRequest({...p,changes:[{col:1,original:'V000001',value:'V000002'}]},detail,id),/編集できない/);
 assert.throws(()=>makeSaveRequest({...p,changes:[{col:2,original:'古い値',value:'2026-12-19'}]},detail,id),/元の値/);
 assert.throws(()=>makeSaveRequest({...p,changes:[{col:2,original:'',value:'2026-02-30'}]},detail,id),/日付/);
 assert.throws(()=>makeSaveRequest({...p,changes:[p.changes[0],p.changes[0]]},detail,id),/列指定/);
});
