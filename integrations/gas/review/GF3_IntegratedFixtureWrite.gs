const GF3_INTEGRATED_SCRIPT_ = '1OmhFeAR4zOEi9kIwLOWdUE-LVcu427SaP-5iilecQbLIt0F8YfZQpyud';

function GF3_IntegratedFixtureWritesEnabled_(){
  const p=PropertiesService.getScriptProperties();
  return ScriptApp.getScriptId()===GF3_INTEGRATED_SCRIPT_ &&
    p.getProperty('GF3_VALIDATION_ENABLED')==='true' &&
    p.getProperty('GF3_INTEGRATED_FIXTURE_WRITE_ENABLED')==='true' &&
    p.getProperty('GF3_LEDGER_SYNC_TEST_ENABLED')==='true' &&
    (p.getProperty('GF3_SYNC_TEST_TOKEN')||'').length>=32 &&
    p.getProperty('GF3_DOCUMENT_TEST_ENABLED')==='false' &&
    p.getProperty('GF3_PHOTO_TEST_ENABLED')!=='true';
}

function GF3_AssertBook_(book){
  GF3_RequireIntegratedOwner_();
  if(ScriptApp.getScriptId()!==GF3_INTEGRATED_SCRIPT_ || !book || book.getId()!==GF3_INTEGRATED_BOOK_)
    throw Error('gf3_integrated_book_denied');
  return book;
}

function GF3_AssertSheet_(sheet){
  if(!sheet||!GF3_INTEGRATED_TABS_.includes(sheet.getName()))throw Error('gf3_integrated_sheet_denied');
  GF3_AssertBook_(sheet.getParent());
  return sheet;
}

function GF3_DocumentUiOwner_(){
  GF3_RequireIntegratedOwner_();
  if(!GF3_IntegratedFixtureWritesEnabled_())throw Error('gf3_integrated_fixture_write_disabled');
  return GF3_OpenIntegratedFixtureBook_();
}

function GF3_OpenIntegratedFixtureBook_(){
  GF3_RequireIntegratedOwner_();
  return GF3_AssertBook_(SpreadsheetApp.openById(GF3_INTEGRATED_BOOK_));
}

function GF3_IntegratedSettingsCheck(){
  const book=GF3_OpenIntegratedFixtureBook_();
  const p=PropertiesService.getScriptProperties();
  const tokenConfigured=(p.getProperty('GF3_SYNC_TEST_TOKEN')||'').length>=32;
  const validationEnabled=p.getProperty('GF3_VALIDATION_ENABLED')==='true';
  const projection=book.getSheetByName('月別納車管理');
  return {validationEnabled,tokenConfigured,writesEnabled:GF3_IntegratedFixtureWritesEnabled_(),
    actualEnabled:p.getProperty('GF3_ACTUAL_TEST_ENABLED')==='true',ledgerSyncEnabled:p.getProperty('GF3_LEDGER_SYNC_TEST_ENABLED')==='true',
    assignmentHandoffPresent:!!p.getProperty('GF3_ASSIGNMENT_FIXTURE_2_V900005'),
    monthlyProjectionPresent:!!projection?.getDeveloperMetadata().some(item=>item.getKey()==='GF3_MONTHLY_PROJECTION'),
    supabaseConnected:tokenConfigured&&validationEnabled ? (GF3_ActualStorage_(book,'health'),true) : false};
}

function GF3_ValidateAssignmentHandoff_(saved, assigned, current){
  const equal=(a,b)=>Array.isArray(a)&&a.length===b.length&&b.every((row,i)=>{
    const input=a[i];
    return input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length===Object.keys(row).length&&
      Object.entries(row).every(([key,value])=>Object.hasOwn(input,key)&&input[key]===value);
  });
  if(!saved||!equal(saved.assigned,assigned))throw Error('gf3_handoff_identity');
  const management=saved.before?.[0]?.['管理区分'];
  if(!['','通常管理','車両準備中'].includes(management))throw Error('gf3_handoff_before_management');
  const before=[{'管理区分':management,DriverID:'','現在使用者':''},
    {'ステータス':'名変待ち','割当VehicleID':'','割当車番':''},{'割当VehicleID':'','割当車番':''}];
  if(!equal(saved.before,before)||(!equal(current,assigned)&&!equal(current,before)))throw Error('gf3_handoff_state');
  return {before,assigned};
}

/** Run from the new project editor with every mutation switch disabled. */
function GF3_ImportAssignmentHandoff_(){
  const book=GF3_OpenIntegratedFixtureBook_();
  const props=PropertiesService.getScriptProperties();
  for(const flag of ['GF3_INTEGRATED_FIXTURE_WRITE_ENABLED','GF3_ACTUAL_TEST_ENABLED','GF3_LEDGER_SYNC_TEST_ENABLED',
    'GF3_DOCUMENT_TEST_ENABLED','GF3_PHOTO_TEST_ENABLED']){
    if(props.getProperty(flag)==='true')throw Error('gf3_handoff_requires_disabled_flags');
  }
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(5000))throw Error('gf3_handoff_busy');
  try{
    const pending='GF3_ASSIGNMENT_HANDOFF_PENDING',target='GF3_ASSIGNMENT_FIXTURE_2_V900005';
    const input=props.getProperty(pending);
    if(!input||input.length>3000)throw Error('gf3_handoff_missing');
    let saved;
    try{saved=JSON.parse(input);}catch(_){throw Error('gf3_handoff_invalid_json');}
    const vehicle=GF3_AssignmentFixtureRow_(book,'車両台帳','VehicleID','V900005',
      ['車番','区分/ステータス','管理区分','DriverID','現在使用者','納車可能日','納車確定日']);
    const waiting=GF3_AssignmentFixtureRow_(book,'名変待ち管理','受付ID','2',['DriverID','ステータス','割当VehicleID','割当車番']);
    const driver=GF3_AssignmentFixtureRow_(book,'ドライバーマスター','DriverID','D999902',['氏名','ステータス','割当VehicleID','割当車番']);
    if(vehicle.data['区分/ステータス']!=='空車'||vehicle.data['納車可能日']||vehicle.data['納車確定日']||
       !vehicle.data['車番']||waiting.data.DriverID!=='D999902'||driver.data['ステータス']!=='有効'||!driver.data['氏名'])
      throw Error('gf3_handoff_live_identity');
    const assigned=[{'管理区分':'車両準備中',DriverID:'D999902','現在使用者':driver.data['氏名']},
      {'ステータス':'割当済','割当VehicleID':'V900005','割当車番':vehicle.data['車番']},
      {'割当VehicleID':'V900005','割当車番':vehicle.data['車番']}];
    const current=[vehicle,waiting,driver].map((row,i)=>Object.fromEntries(Object.keys(assigned[i]).map(key=>[key,row.data[key]])));
    const canonical=JSON.stringify(GF3_ValidateAssignmentHandoff_(saved,assigned,current));
    const previous=props.getProperty(target);
    if(previous&&previous!==canonical)throw Error('gf3_handoff_existing_conflict');
    if(!previous)props.setProperty(target,canonical);
    if(props.getProperty(target)!==canonical)throw Error('gf3_handoff_readback');
    props.deleteProperty(pending);
    return {imported:true};
  }finally{lock.releaseLock();}
}

function GF3_IntegratedRefreshAfterVehicleEdit_(result){
  return {...result,projections:GF3_RefreshFixtureProjections_(GF3_DocumentUiOwner_())};
}
