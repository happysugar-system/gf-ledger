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
  return GF3_AssertBook_(SpreadsheetApp.openById(GF3_INTEGRATED_BOOK_));
}

function GF3_IntegratedRefreshAfterVehicleEdit_(result){
  return {...result,projections:GF3_RefreshFixtureProjections_(GF3_DocumentUiOwner_())};
}
