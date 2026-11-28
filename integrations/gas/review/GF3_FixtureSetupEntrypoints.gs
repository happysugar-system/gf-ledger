/** Existing admin entrypoints for the dedicated validation project. */
function GOLD_FIRST初期セットアップ(mode){
 const book=GF3_DocumentUiOwner_();
 const schema=GF3_ReadCanonicalSchemaAudit_(book);
 if(mode==='inspect'){
  const report=book.getSheetByName('月別納車管理');
  return {schema,monthlyInstalled:!!report?.getDeveloperMetadata().some(item=>item.getKey()==='GF3_MONTHLY_PROJECTION')};
 }
 if(!schema.ready)throw Error('gf3_setup_schema_invalid');
 const monthly=GF3_InstallMonthlyDelivery();
 const sync=車両台帳連携トリガーを設定する();
 return {environment:'gf3',schemaReady:true,monthly,sync};
}

function GOLD_FIRST全シートの表示を整える(mode){
 return 車両台帳の表示を整える(mode);
}

function 車両台帳の表示を整える(mode){
 const book=GF3_DocumentUiOwner_();
 if(mode==='inspect'){
  const links=車両台帳リンクを更新する_(book,'V900005','inspect');
  return {vehicleLink:!!links.vehicle,driverLink:!!links.driver};
 }
 if(!GF3_ReadCanonicalSchemaAudit_(book).ready)throw Error('gf3_setup_schema_invalid');
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(5000))throw Error('gf3_screen_links_busy');
 try{return {links:車両台帳リンクを更新する_(book,'V900005','apply')};}
 finally{lock.releaseLock();}
}

/** Existing 35-series entrypoint; the staff display uses only inspection mode. */
function 車両台帳リンクを更新する_(book,id,mode){
 GF3_AssertBook_(book);
 if(!/^V9\d{5}$/.test(id))throw Error('gf3_screen_vehicle_denied');
 if(mode==='inspect')return GF3_CanonicalVehicleScreenLinks_(book,id,GF3_AssignmentFixtureRow_).links;
 if(mode!=='apply'||id!=='V900005')throw Error('gf3_screen_write_denied');
 return GF3_UpdateCanonicalVehicleScreenLinks_(book,id);
}

function 車両台帳連携トリガーを設定する(mode){
 const book=GF3_DocumentUiOwner_();
 if(mode==='inspect'){
  const triggers=ScriptApp.getProjectTriggers();
  return {
   ledgerEdit:triggers.filter(t=>t.getHandlerFunction()==='GF3_OnLedgerFixtureEdit'&&
     t.getEventType()===ScriptApp.EventType.ON_EDIT&&t.getTriggerSourceId()===book.getId()).length,
   periodicRefresh:triggers.filter(t=>t.getHandlerFunction()==='GF3_RefreshLedgerFixtureSync'&&
     t.getEventType()===ScriptApp.EventType.CLOCK).length
  };
 }
 if(!GF3_ReadCanonicalSchemaAudit_(book).ready)throw Error('gf3_setup_schema_invalid');
 return GF3_InstallLedgerFixtureSync();
}

function GF3_OperationalCheck_(){
 const book=GF3_DocumentUiOwner_();
 const [vehicle,waiting,driver]=GF3_ActualRows_(book).map(row=>row.data);
 const id='V900005';
 const assigned=vehicle.DriverID===driver.DriverID&&waiting.DriverID===driver.DriverID&&
   waiting['ステータス']==='割当済'&&vehicle['現在使用者']===driver['氏名']&&
   waiting['割当VehicleID']===id&&driver['割当VehicleID']===id;
 const available=vehicle['区分/ステータス']==='空車'&&!vehicle.DriverID&&!vehicle['現在使用者']&&
  waiting.DriverID===driver.DriverID&&waiting['ステータス']==='名変待ち'&&
  !waiting['割当VehicleID']&&!driver['割当VehicleID'];
 const props=PropertiesService.getScriptProperties();
 const schedules=GF3_ReadFixtureSchedules();
 return {
  environment:'gf3',setup:GOLD_FIRST初期セットアップ('inspect'),
  display:GOLD_FIRST全シートの表示を整える('inspect'),
  triggers:車両台帳連携トリガーを設定する('inspect'),
  fixture:{assignment:assigned?'consistent_assigned':available?'consistent_available':'needs_review',
   vehicleStatus:vehicle['区分/ステータス']},
  writeSettings:{ledger:props.getProperty('GF3_LEDGER_SYNC_TEST_ENABLED')==='true',
   actual:props.getProperty('GF3_ACTUAL_TEST_ENABLED')==='true',
   photos:props.getProperty('GF3_PHOTO_TEST_ENABLED')==='true',documents:GF3_DocumentWriteEnabled_(book)},
  schedules:{records:schedules.length,existingEvents:schedules.filter(row=>row.calendar_event_id).length}
 };
}
