// Field contract migrated from GAS 80_スマホ画面_HTML_免許証追加版.
// Keep labels and keys identical to the existing ドライバーマスター.
export const DRIVER_FIELDS = Object.freeze([
  { key: '氏名', label: '氏名', type: 'text', required: true, maxLength: 100 },
  { key: 'フリガナ', label: 'フリガナ', type: 'text', required: false, maxLength: 100 },
  { key: '電話番号', label: '電話番号', type: 'tel', required: false, maxLength: 20 },
  { key: '紹介元', label: '紹介元', type: 'text', required: false, maxLength: 100 },
  { key: '所属会社名', label: '所属会社名', type: 'text', required: false, maxLength: 150 },
  { key: '稼働エリア', label: '稼働エリア', type: 'text', required: false, maxLength: 100 },
  { key: '契約者メールアドレス', label: '契約者メールアドレス', type: 'email', required: false, maxLength: 254 },
  { key: '緊急連絡先氏名', label: '緊急連絡先氏名', type: 'text', required: false, maxLength: 100 },
  { key: '緊急連絡先電話番号', label: '緊急連絡先電話番号', type: 'tel', required: false, maxLength: 20 },
  { key: '緊急連絡先メールアドレス', label: '緊急連絡先メールアドレス', type: 'email', required: false, maxLength: 254 },
  { key: '備考', label: '備考', type: 'textarea', required: false, maxLength: 2000 }
]);

export const DRIVER_OPTIONAL_VEHICLE_LINK = 'VehicleID';
export const DRIVER_LICENSE_IMAGE_COUNT = 2;

export function normalizeDriverRecord(input = {}) {
  const record = {};
  for (const field of DRIVER_FIELDS) {
    const raw = input[field.key];
    record[field.key] = raw == null ? '' : String(raw).trim();
  }
  record.VehicleID = String(input.VehicleID ?? '').trim();
  return record;
}

export function validateDriverRecord(input = {}) {
  const record = normalizeDriverRecord(input);
  const errors = [];
  for (const field of DRIVER_FIELDS) {
    const value = record[field.key];
    if (field.required && !value) errors.push({ field: field.key, code: 'required' });
    if (value.length > field.maxLength) errors.push({ field: field.key, code: 'too_long', maxLength: field.maxLength });
  }
  for (const key of ['契約者メールアドレス', '緊急連絡先メールアドレス']) {
    const value = record[key];
    if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      errors.push({ field: key, code: 'invalid_email' });
    }
  }
  return { valid: errors.length === 0, errors, value: record };
}
