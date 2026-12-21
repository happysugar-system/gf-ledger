import assert from 'node:assert/strict';
import { DRIVER_FIELDS, DRIVER_LICENSE_IMAGE_COUNT, normalizeDriverRecord, validateDriverRecord } from './driver-form-schema.mjs';

assert.deepEqual(DRIVER_FIELDS.map(x => x.key), [
  '氏名','フリガナ','電話番号','紹介元','所属会社名','稼働エリア',
  '契約者メールアドレス','緊急連絡先氏名','緊急連絡先電話番号','緊急連絡先メールアドレス','備考'
]);
assert.equal(DRIVER_FIELDS.filter(x => x.required).map(x => x.key).join(','), '氏名');
assert.equal(DRIVER_LICENSE_IMAGE_COUNT, 2);
const normalized = normalizeDriverRecord({氏名:' 佐藤 花子 ',電話番号:123,VehicleID:' V-001 '});
assert.equal(normalized.氏名, '佐藤 花子');
assert.equal(normalized.電話番号, '123');
assert.equal(normalized.VehicleID, 'V-001');
assert.equal(normalized.所属会社名, '');
assert.equal(validateDriverRecord({氏名:'山田'}).valid, true);
assert.equal(validateDriverRecord({氏名:'',契約者メールアドレス:'bad'}).valid, false);
assert.deepEqual(validateDriverRecord({氏名:'',契約者メールアドレス:'bad'}).errors.map(x=>x.code), ['required','invalid_email']);
assert.equal(validateDriverRecord({氏名:'x'.repeat(101)}).valid, false);
console.log('GAS driver form parity schema: fields, required rules, normalization, email and length validation OK');

assert.equal(normalizeDriverRecord({'緊急連絡先電話番号':'09000000000'})['緊急連絡先電話番号'],'09000000000');
