const GF3_INTEGRATED_BOOK_ = '1WvKxm91E98FoCpge1d_iwmb9RDRhATrSgxR2K7rjAn0';
const GF3_V20_SCRIPT_ = '1h5czlOaSO0WeERVDxiGajVipVL4PAVyWPdaIB0kGVZsR11GMU12JwEE-';
const GF3_INTEGRATED_TABS_ = ['車両台帳', '名変待ち管理', 'ドライバーマスター'];

function GF3_RequireIntegratedOwner_() {
  const props = PropertiesService.getScriptProperties();
  const owner = props.getProperty('GF3_DOCUMENT_UI_OWNER_EMAIL');
  const scriptId = ScriptApp.getScriptId();
  if (!owner || scriptId === GF3_V20_SCRIPT_ || props.getProperty('GF3_EXPECTED_SCRIPT_ID') !== scriptId ||
      props.getProperty('GF3_APPROVED_BOOK_ID') !== GF3_INTEGRATED_BOOK_ ||
      props.getProperty('GF3_DOCUMENT_TEST_ENABLED') === 'true' ||
      (Session.getActiveUser().getEmail() !== owner && !GF3_PagesVerifiedRequest_) || Session.getEffectiveUser().getEmail() !== owner) {
    throw Error('gf3_integrated_read_access_denied');
  }
}

function GF3_IntegratedReadBook_() {
  GF3_RequireIntegratedOwner_();
  return {getUrl:()=> 'https://docs.google.com/spreadsheets/d/'+GF3_INTEGRATED_BOOK_,getSheetByName(name) {
    if (!GF3_INTEGRATED_TABS_.includes(name)) throw Error('gf3_integrated_sheet_denied:'+name);
    const rows = Sheets.Spreadsheets.Values.get(GF3_INTEGRATED_BOOK_, "'"+name+"'", {valueRenderOption:'FORMATTED_VALUE'}).values || [];
    const width = rows.reduce((max,row)=>Math.max(max,row.length),0);
    const getRange = (row,col,height=1,length=1) => ({
      getDisplayValues: () => Array.from({length:height},(_,i)=>Array.from({length},(_,j)=>String(rows[row+i-1]?.[col+j-1]??''))),
      getDisplayValue() { return this.getDisplayValues()[0][0]; },
      getValues() { return this.getDisplayValues(); },
      getValue() { return this.getDisplayValue(); }
    });
    return {getName:()=>name,getSheetId:()=>{
      const result=Sheets.Spreadsheets.get(GF3_INTEGRATED_BOOK_,{ranges:["'"+name+"'"],fields:'sheets(properties(sheetId,title) )'.replace(/ /g,'')});
      const sheet=result.sheets?.find(item=>item.properties?.title===name);
      if(!Number.isInteger(sheet?.properties?.sheetId))throw Error('gf3_integrated_sheet_id');
      return sheet.properties.sheetId;
    },getLastRow:()=>rows.length,getLastColumn:()=>width,getRange,
      getDataRange:()=>getRange(1,1,rows.length,width)};
  }};
}

function GF3_IntegratedRows_(name, key, pattern, fields) {
  const [header=[],...rows] = GF3_IntegratedReadBook_().getSheetByName(name).getDataRange().getDisplayValues();
  const columns = Object.fromEntries(fields.map(field=>{
    const indices=header.flatMap((value,index)=>value.trim()===field?[index]:[]);
    if (indices.length>1 || (field===key && indices.length!==1)) throw Error('gf3_integrated_header:'+field);
    return [field,indices[0]];
  }));
  const seen=new Set();
  return rows.filter(row=>pattern.test(row[columns[key]])).map(row=>{
    const id=row[columns[key]];
    if(seen.has(id))throw Error('gf3_integrated_duplicate:'+key);
    seen.add(id);
    return Object.fromEntries(fields.map(field=>[field,row[columns[field]]||'']));
  });
}

function GF3_IntegratedGet_(e) {
  GF3_RequireIntegratedOwner_();
  const route=e?.parameter?.view;
  if (!route || route==='mobile') return HtmlService.createHtmlOutputFromFile('GF3_MobileManagement');
  let result;
  switch(route) {
    case 'gf3-mobile-vehicles-read': {
      result=GF3_MobileVehiclePage_(GF3_IntegratedVehicles_(),e.parameter);
      break;
    }
    case 'gf3-mobile-namechange-read':
      result={items:GF3_IntegratedWaiting_(),syncedAt:new Date().toISOString()};
      break;
    case 'gf3-mobile-vehicle-links-read':
      result=GF3_IntegratedVehicleLinks_();
      break;
    default: throw Error('gf3_integrated_unknown_route');
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function GF3_IntegratedVehicles_() {
  const rows=GF3_IntegratedRows_('車両台帳','VehicleID',/^V9\d{5}$/,
    [...new Set([...GF3_INTEGRATED_VEHICLE_HEADERS_.map(field=>field.trim()),'納車可能日','納車確定日'])]);
  return GF3_MobileVehicleRows_(rows);
}

function GF3_IntegratedWaiting_(){
  return GF3_IntegratedRows_('名変待ち管理','受付ID',/^[1-9]\d{0,3}$/,
    ['受付ID','氏名','ステータス','DriverID','割当VehicleID','割当車番','所属会社名','稼働エリア','希望日','進捗','備考']);
}

function GF3_ReadMobileFixtureData(){
  GF3_RequireIntegratedOwner_();
  const props=PropertiesService.getScriptProperties();
  const writes=GF3_IntegratedFixtureWritesEnabled_();
  const report=writes ? GF3_DocumentUiOwner_().getSheetByName('月別納車管理') : null;
  const monthlyReportUrl=report?.getDeveloperMetadata().some(item=>item.getKey()==='GF3_MONTHLY_PROJECTION')
    ?'https://docs.google.com/spreadsheets/d/'+GF3_INTEGRATED_BOOK_+'#gid='+report.getSheetId():'';
  return {environment:'gf3',actualWriteEnabled:writes&&props.getProperty('GF3_ACTUAL_TEST_ENABLED')==='true',monthlyReportUrl,
    vehicles:GF3_IntegratedVehicles_(),waiting:GF3_IntegratedWaiting_(),
    drivers:GF3_IntegratedRows_('ドライバーマスター','DriverID',/^D9\d{5}$/,
      ['DriverID','氏名','ステータス','割当VehicleID','割当車番']),links:GF3_IntegratedVehicleLinks_().items};
}

function GF3_ReadFixtureMedia(id){
  GF3_RequireIntegratedOwner_();
  if(!/^V9\d{5}$/.test(id))throw Error('gf3_integrated_vehicle_denied');
  const item=GF3_IntegratedVehicleLinks_().items.find(row=>row.vehicle_id===id);
  if(!item)throw Error('gf3_integrated_vehicle_missing');
  return {links:item.links,recent:[],photoWriteEnabled:false};
}

function GF3_ReadFixtureScreenLinks(id){
  if(!/^V9\d{5}$/.test(id))throw Error('gf3_integrated_vehicle_denied');
  return GF3_CanonicalVehicleScreenLinks_(GF3_IntegratedReadBook_(),id).links;
}

function GF3_IntegratedVehicleLinks_() {
  const response=Sheets.Spreadsheets.get(GF3_INTEGRATED_BOOK_,{ranges:["'車両台帳'"],
    fields:'sheets(data(rowData(values(formattedValue,hyperlink))) )'.replace(/ /g,'')});
  const [heading,...rows]=response.sheets?.[0]?.data?.[0]?.rowData||[];
  const header=(heading?.values||[]).map(cell=>cell.formattedValue?.trim());
  if(header.filter(name=>name==='VehicleID').length!==1)throw Error('gf3_integrated_header:VehicleID');
  const key=header.indexOf('VehicleID');
  const seen=new Set();
  const items=[];
  for(const row of rows){
    const cells=row.values||[];
    const vehicleId=cells[key]?.formattedValue;
    if(!/^V9\d{5}$/.test(vehicleId))continue;
    if(seen.has(vehicleId))throw Error('gf3_integrated_duplicate:VehicleID');
    seen.add(vehicleId);
    const links={};
    for(const field of GF3_MEDIA_FIELDS_){
      const index=header.indexOf(field);
      if(index!==header.lastIndexOf(field))throw Error('gf3_integrated_header:'+field);
      const cell=cells[index];
      const url=GF3_CanonicalDriveUrl_(cell?.hyperlink||cell?.formattedValue);
      if(url)links[field]=url;
    }
    items.push({vehicle_id:vehicleId,links});
  }
  return {items};
}

function GF3_IntegratedUnavailable_(entry, category) {
  throw Error((category==='B'?'gf3_integration_validation_target_missing:':'gf3_integration_read_only:')+entry);
}
