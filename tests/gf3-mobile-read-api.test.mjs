import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { normalizeFixtureDashboard } from '../mobile-management/vehicle-reader.mjs';

test('three isolated read routes and the staff dashboard agree on canonical data', () => {
  const book={};
  const source={
    '車両台帳':[{VehicleID:'V900005',車番:'TEST-5',納車可能日:'2026-12-03'}, {VehicleID:'V900004',車番:'TEST-4'}],
    '名変待ち管理':[{受付ID:'2',割当VehicleID:'V900005',LINE受付ID:'internal',受付識別子:'internal'}],
    'ドライバーマスター':[{DriverID:'D999902',割当VehicleID:'V900005'}]
  };
  let authorized=true;
  const context=vm.createContext({
    GF3_DocumentUiOwner_(){if(!authorized)throw Error('owner denied');return book;},
    GF3_ReadFixtureSnapshot_(target){assert.equal(target,book);return {environment:'gf3',sheets:source};},
    GF3_MEDIA_FIELDS_:['車両フォルダ'],
    GF3_AssignmentFixtureRow_(target,sheet,key,id){assert.equal(target,book);assert.equal(sheet,'車両台帳');assert.equal(key,'VehicleID');return {id};},
    GF3_ReadCanonicalMedia_:row=>({'車両フォルダ':'https://drive.google.com/drive/folders/'+row.id})
  });
  vm.runInContext(readFileSync(new URL('../integrations/gas/review/GF3_MobileReadApi.gs',import.meta.url),'utf8'),context);
  const read=(route,args)=>context.GF3_MobileReadApi_('gf3-mobile-'+route+'-read',args);
  const first=read('vehicles',{limit:'1'});
  assert.equal(first.vehicles[0].vehicle_id,'V900004');
  assert.equal(first.nextCursor,'V900004');
  assert.equal(read('vehicles',{cursor:first.nextCursor}).vehicles[0].vehicle_id,'V900005');
  assert.throws(()=>read('vehicles',{cursor:'V000001'}),/bad_cursor/);
  const dashboard=normalizeFixtureDashboard(context.GF3_ReadMobileFixtureData());
  assert.equal(dashboard.cars[1]['納車可能日'],'2026-12-03');
  assert.equal(dashboard.cars[1]['車両フォルダ'],read('vehicle-links').items[0].links['車両フォルダ']);
  assert.equal(dashboard.waiting[0].割当VehicleID,read('namechange').items[0].割当VehicleID);
  assert.equal(read('namechange').items[0].受付識別子,undefined);
  assert.equal(dashboard.drivers[0].DriverID,'D999902');
  authorized=false;
  for(const route of ['vehicles','vehicle-links','namechange'])assert.throws(()=>read(route),/owner denied/);
  assert.throws(()=>context.GF3_ReadMobileFixtureData(),/owner denied/);
});
