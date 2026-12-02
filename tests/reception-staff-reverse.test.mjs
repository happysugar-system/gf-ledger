import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const script = readFileSync(new URL('../integrations/gas/GF_ReceptionStaffReverse.gs', import.meta.url), 'utf8');
const marker = 'GF218_REQ:' + 'a'.repeat(64);

function fixture({secondVersion = 'v2', firstMemo = marker, pending = false} = {}) {
  const headers = ['受付ID','受付種別','ステータス','担当者','対応メモ','受付同期バージョン'];
  const rows = [
    headers, ['R1','車両依頼','完了','新担当',firstMemo,'v1'],
    ['R2','車両依頼','受付済','担当2','','v2']
  ];
  const states = new Map([
    ['R1',{status:'未対応',assignee:'',memo:marker,version:'v1',sheet_pending:pending}],
    ['R2',{status:'未対応',assignee:'',memo:'',version:secondVersion,sheet_pending:false}]
  ]);
  const sheet = {
    getParent: () => ({getId: () => 'review-book'}),
    getDataRange: () => ({getDisplayValues: () => rows})
  };
  const range = {getColumn: () => 3,getLastColumn: () => 5,getRow: () => 2,getLastRow: () => 3};
  const updates = [];
  const context = {
    sheet, range, props:{getProperty: () => null}, Utilities:{getUuid: () => 'new-version'},
    LockService:{getScriptLock: () => ({tryLock: () => true,releaseLock() {}})},
    GF_ReceptionRest_: () => (filter, patch) => {
      const id = filter.match(/line_receipt_id=eq\.([^&]+)/)[1];
      if (!patch) return [states.get(id)];
      const current = states.get(id);
      assert.ok(filter.includes('version=eq.' + current.version));
      assert.ok(filter.includes('sheet_pending=is.false'));
      states.set(id,{...current,...patch});
      updates.push([id,patch]);
    }
  };
  return {states,updates,run: () => vm.runInNewContext(script + '\nGF_ReceptionStaffReverseRange_(sheet, range, props)',context)};
}

test('隣接セルと複数行の貼り付けを行単位で保存する', () => {
  const {run,states,updates} = fixture();
  run();
  assert.equal(updates.length,2);
  assert.equal(states.get('R1').status,'完了');
  assert.equal(states.get('R1').assignee,'新担当');
  assert.equal(states.get('R2').assignee,'担当2');
});

test('古いスプシ行だけを拒否し、有効な行は保存する', () => {
  const {run,updates} = fixture({secondVersion:'newer'});
  assert.throws(run,/3行.*同期バージョン不一致/);
  assert.deepEqual(updates.map(([id]) => id),['R1']);
});

test('反映前のアプリ保存と管理識別子を保護する', () => {
  const pending = fixture({pending:true});
  assert.throws(pending.run,/2行.*同期バージョン不一致/);
  assert.equal(pending.states.get('R1').status,'未対応');
  const missingMarker = fixture({firstMemo:'変更'});
  assert.throws(missingMarker.run,/2行.*管理識別子変更/);
  assert.equal(missingMarker.states.get('R1').memo,marker);
});
