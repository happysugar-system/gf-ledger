import assert from 'node:assert/strict';
import { VEHICLE_HEADERS, FIELD_GROUPS, validateVehicleHeaders } from './vehicle-schema.mjs';

assert.equal(VEHICLE_HEADERS.length, 64, 'Expected 64 current production vehicle fields');
assert.equal(new Set(VEHICLE_HEADERS).size, 64, 'Duplicate field names');
assert.ok(VEHICLE_HEADERS.includes('返却日'), 'Separate return date field must be present');
assert.ok(VEHICLE_HEADERS.includes('12点検予定日'), '12-point inspection date must use the production key');
assert.ok(!VEHICLE_HEADERS.some(x => /^\\s/.test(x)), 'Field names must not have accidental leading spaces');
const mapping = Object.values(FIELD_GROUPS).flat();
assert.equal(mapping.length, 64, 'Every field must be mapped exactly once');
assert.equal(new Set(mapping).size, 64, 'Duplicate field assignment');
assert.deepEqual(validateVehicleHeaders(VEHICLE_HEADERS), {
  ok: true, missing: [], extra: [], duplicates: [], duplicateAssignments: [], unassigned: []
});
const changed = [...VEHICLE_HEADERS]; changed[4] = '車番（変更）';
assert.equal(validateVehicleHeaders(changed).ok, false, 'Header drift must fail validation');
console.log('Vehicle schema: 64/64 fields mapped; return-date separation and drift detection OK');
