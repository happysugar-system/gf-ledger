import test from 'node:test';
import assert from 'node:assert/strict';
import {buildVehicleCreate,duplicateCandidates} from './vehicle-create-request.mjs';
const id='registration-test-0001';
test('vehicle without plate can be submitted',()=>assert.deepEqual(buildVehicleCreate({'車体番号':'DA17V-123456'},[],id),{request_id:id,fields:{'車体番号':'DA17V-123456'}}));
test('normalized VIN duplicate is blocked',()=>assert.throws(()=>buildVehicleCreate({'車体番号':'ＤＡ１７Ｖ－123456'},[{'車体番号':'DA17V-123456'}],id)));
test('plate requires jurisdiction',()=>assert.throws(()=>buildVehicleCreate({'車体番号':'X123','車番':'12-34'},[],id)));
test('same plate in different jurisdiction is not a client duplicate',()=>assert.equal(duplicateCandidates([{'管轄':'大宮','車番':'12-34'}],{'管轄':'千葉','車番':'12-34'}).length,0));
test('protected IDs are not accepted from form',()=>assert.equal(buildVehicleCreate({'車体番号':'X123',VehicleID:'V000001'},[],id).fields.VehicleID,undefined));
