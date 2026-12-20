import assert from 'node:assert/strict';
import { VEHICLE_HEADERS } from './vehicle-schema.mjs';
import { groups, section, validateVehicleUiMap } from './vehicle-ui-map.mjs';

const result = validateVehicleUiMap();
assert.equal(result.ok, true);
assert.equal(result.mappedCount, VEHICLE_HEADERS.length);
assert.deepEqual(result.duplicates, []);
assert.deepEqual(result.missing, []);
assert.deepEqual(result.extra, []);
assert.ok(groups.length >= 2);
assert.ok(section.action.includes(VEHICLE_HEADERS.indexOf('返却日')));
assert.ok(section.schedule.includes(VEHICLE_HEADERS.indexOf('12点検予定日')));
assert.ok(section.schedule.includes(VEHICLE_HEADERS.indexOf('板金予定日')));
assert.ok(section.schedule.includes(VEHICLE_HEADERS.indexOf('整備予定日')));
console.log('Vehicle UI map: all 66 fields mapped once; return/inspection/repair fields included');
