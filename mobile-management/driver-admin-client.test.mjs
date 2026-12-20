import assert from 'node:assert/strict';
import { searchDrivers } from './driver-admin-client.mjs';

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
