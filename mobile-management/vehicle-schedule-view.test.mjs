import assert from 'node:assert/strict';
import {normalizeDate,buildVehicleScheduleItems,groupScheduleItemsByMonth,filterScheduleItems} from './vehicle-schedule-view.mjs';
assert.equal(normalizeDate('2026/12/20'),'2026-12-20');
assert.equal(normalizeDate(46376),'2026-12-20');
assert.equal(normalizeDate('2026-02-30'),null);
const rows=buildVehicleScheduleItems([
 {VehicleID:'V1','車番':'習志野100あ1234','車検予定日':'2026-12-20','納車予定日':46376,'区分/ステータス':'整備'},
 {VehicleID:'V2','車番':'習志野200い5678','12点検予定日':'2027/01/05','車検満了日':'2027-03-31','返却日':'2026-12-21','区分/ステータス':'空車'}
]);
assert.equal(rows.length,5);\nassert.equal(rows.filter(x=>x.type==='車検満了').length,1);\nassert.equal(rows.filter(x=>x.type==='返却実績').length,1);
assert.deepEqual(groupScheduleItemsByMonth(rows).map(x=>x.month),['2026-12','2027-01','2027-03']);
assert.equal(filterScheduleItems(rows,{month:'2026-12'}).length,3);
assert.equal(filterScheduleItems(rows,{query:'V2'}).length,3);
assert.equal(buildVehicleScheduleItems([{VehicleID:'V1','車検予定日':'2026-12-20'}],'V2').length,0);
console.log('Monthly vehicle schedule view: date normalization, grouping, filtering and vehicle scoping OK');
