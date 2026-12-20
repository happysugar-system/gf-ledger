import assert from 'node:assert/strict';
import { searchDrivers, listDriverRequests, createVehicleRequest, assignDriverVehicle, saveDriver, listDriverContactHistory } from './driver-admin-client.mjs';

const base = {
  apiBase: 'https://example.supabase.co/functions/v1/gf-mobile-driver-admin-preview',
  accessToken: 'jwt',
  publishableKey: 'public-key',
  query: '佐藤'
};
const calls = [];
const rows = await searchDrivers({
  ...base,
  fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        drivers: [
          { driver_id: 'D1', full_name: '佐藤花子', phone_number: '090-0000-0000', email: null, driver_status: '有効', synced_at: '2026-12-20T00:00:00Z' },
          { driver_id: '', full_name: '不正行' }
        ]
      })
    };
  }
});
assert.equal(rows.length, 1);
assert.equal(rows[0].driver_id, 'D1');
assert.equal(rows[0].email, '');
assert.equal(calls[0].options.method, 'POST');
assert.equal(calls[0].options.headers.Authorization, 'Bearer jwt');
assert.deepEqual(JSON.parse(calls[0].options.body), { action: 'search', query: '佐藤' });
await assert.rejects(() => searchDrivers({ ...base, query: ' ' }), /入力してください/);
await assert.rejects(() => searchDrivers({ ...base, query: 'x'.repeat(101) }), /100文字以内/);
await assert.rejects(() => searchDrivers({
  ...base,
  fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: 'staff_required' }) })
}), /スタッフ権限/);
await assert.rejects(() => searchDrivers({
  ...base,
  fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) })
}), /応答形式/);
console.log('Driver search client: auth, payload, validation, normalization and error handling OK');

const requestOptions = {
  apiBase: base.apiBase,
  accessToken: base.accessToken,
  publishableKey: base.publishableKey
};
const actionCalls = [];
const actionFetch = async (url, options) => {
  actionCalls.push(JSON.parse(options.body));
  const body = JSON.parse(options.body);
  if (body.action === 'list_requests') return { ok: true, status: 200, json: async () => ({ requests: [{ request_id: 'r1' }] }) };
  if (body.action === 'request_vehicle') return { ok: true, status: 200, json: async () => ({ request_id: 'r2' }) };
  return { ok: true, status: 200, json: async () => ({ status: 'reserved', ledger_sync: 'pending' }) };
};
assert.equal((await listDriverRequests({ ...requestOptions, fetchImpl: actionFetch })).length, 1);
assert.equal(await createVehicleRequest({ ...requestOptions, fetchImpl: actionFetch }, 'D100'), 'r2');
const assigned = await assignDriverVehicle({ ...requestOptions, fetchImpl: actionFetch }, 'r1', 'V-1');
assert.equal(assigned.ledger_sync, 'pending');
assert.deepEqual(actionCalls, [
  { action: 'list_requests' },
  { action: 'request_vehicle', driver_id: 'D100' },
  { action: 'assign_vehicle', request_id: 'M-r1', vehicle_id: 'V-1' }
]);
await assert.rejects(() => assignDriverVehicle({ ...requestOptions, fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ error: 'assignment_not_enabled' }) }) }, 'r1', 'V-1'), /安全設定/);
console.log('Driver request and vehicle assignment actions: payload, response and disabled-feature handling OK');

const saved = await saveDriver({ ...requestOptions, fetchImpl: async (url, options) => {
  const body = JSON.parse(options.body);
  assert.equal(body.action, 'save');
  assert.equal(body.driver_id, '');
  return { ok: true, status: 200, json: async () => ({ driver_id: 'D000321', master_saved: true, sheet_sync_status: 'pending' }) };
}}, { full_name: 'テスト花子', phone_number: '09012345678', email: '' });
assert.equal(saved.driver_id, 'D000321');
assert.equal(saved.sheet_sync_status, 'pending');
await assert.rejects(() => saveDriver({ ...requestOptions, fetchImpl: async () => ({ ok: false, status: 409, json: async () => ({ error: 'duplicate_candidate' }) }) }, { full_name: '重複', phone_number: '09012345678' }), /重複/);
console.log('Driver master save: create payload, queued sheet sync and duplicate rejection OK');

const historyCalls=[];
const contactHistory=await listDriverContactHistory({
  ...requestOptions,
  fetchImpl:async(url,options)=>{
    historyCalls.push(JSON.parse(options.body));
    return {ok:true,status:200,json:async()=>({history:[{
      id:'h1',driver_id:'D800027',changed_at:'2026-12-20T00:00:00Z',
      old_phone_number:'07000000000',new_phone_number:'07000000001',
      old_email:'old@example.com',new_email:'new@example.com',
      sheet_synced_at:null,sheet_sync_error:''
    }]})};
  }
},'D800027');
assert.equal(contactHistory.length,1);
assert.equal(contactHistory[0].driver_id,'D800027');
assert.equal(contactHistory[0].new_phone_number,'07000000001');
assert.deepEqual(historyCalls,[{action:'history',driver_id:'D800027'}]);
await assert.rejects(()=>listDriverContactHistory(requestOptions,'bad-id'),/DriverID/);
console.log('Driver contact history: authenticated request, normalization and DriverID validation OK');

import { getDriverDetails } from './driver-admin-client.mjs';
const detailCalls=[];
const details=await getDriverDetails({
  ...requestOptions,
  fetchImpl:async(url,options)=>{
    detailCalls.push(JSON.parse(options.body));
    return {ok:true,status:200,json:async()=>({driver:{
      DriverID:'D800027',氏名:'佐藤花子',電話番号:'09000000000',
      契約者メールアドレス:'s@example.com',所属会社名:'GOLD FIRST'
    }})};
  }
},'D800027');
assert.equal(details.氏名,'佐藤花子');
assert.equal(details.所属会社名,'GOLD FIRST');
assert.deepEqual(detailCalls,[{action:'detail',driver_id:'D800027'}]);
await assert.rejects(()=>getDriverDetails(requestOptions,'bad'),/DriverID/);
console.log('Driver detail: authenticated request, field mapping and ID validation OK');
