import assert from 'node:assert/strict';
import {DEFAULT_MANAGEMENT_GROUP,managementGroup,displayManagementGroup,groupNames,matchesGroup,groupVehicles} from './vehicle-groups.mjs';
const rows=[
 {VehicleID:'V1','区分/ステータス':'貸出中','管理区分':'通常管理'},
 {VehicleID:'V2','区分/ステータス':'空車','管理区分':'余剰'},
 {VehicleID:'V3','区分/ステータス':'空車','管理区分':'代車'},
 {VehicleID:'V4','区分/ステータス':'貸出中','管理区分':''},
 {VehicleID:'V5','区分/ステータス':'貸出中','管理区分':'12点検'}
];
assert.equal(managementGroup(rows[3]),DEFAULT_MANAGEMENT_GROUP);
assert.equal(displayManagementGroup('余剰'),'代車余剰');
assert.deepEqual(groupNames(rows),['すべて','空車','代車余剰','代車','12点検']);
assert.equal(rows.filter(x=>matchesGroup(x,'空車')).length,2);
assert.deepEqual(rows.filter(x=>matchesGroup(x,'代車余剰')).map(x=>x.VehicleID),['V2']);
assert.equal(rows.filter(x=>matchesGroup(x,'通常管理')).length,2);
const grouped=groupVehicles(rows);
assert.deepEqual(grouped.map(x=>x.name),['通常管理','代車余剰','代車','12点検']);
assert.deepEqual(grouped.map(x=>x.items.length),[2,1,1,1]);
assert.equal(grouped.flatMap(x=>x.items).length,rows.length);
console.log('Vehicle grouping: 空車 status, 余剰 -> 代車余剰, 通常管理 fallback and all-row coverage OK');
