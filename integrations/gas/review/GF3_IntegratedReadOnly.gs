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
      Session.getActiveUser().getEmail() !== owner || Session.getEffectiveUser().getEmail() !== owner) {
    throw Error('gf3_integrated_read_access_denied');
  }
}

function GF3_IntegratedReadBook_() {
  GF3_RequireIntegratedOwner_();
  return {getSheetByName(name) {
    if (!GF3_INTEGRATED_TABS_.includes(name)) throw Error('gf3_integrated_sheet_denied:'+name);
    const rows = Sheets.Spreadsheets.Values.get(GF3_INTEGRATED_BOOK_, "'"+name+"'", {valueRenderOption:'FORMATTED_VALUE'}).values || [];
    const width = Math.max(0,...rows.map(row=>row.length));
    const getRange = (row,col,height=1,length=1) => ({
      getDisplayValues: () => Array.from({length:height},(_,i)=>Array.from({length},(_,j)=>String(rows[row+i-1]?.[col+j-1]??''))),
      getDisplayValue() { return this.getDisplayValues()[0][0]; },
      getValues() { return this.getDisplayValues(); },
      getValue() { return this.getDisplayValue(); }
    });
    return {getLastRow:()=>rows.length,getLastColumn:()=>width,getRange,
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
  if (!route || route==='mobile') return GF3_LegacyStaffPage_();
  let result;
  switch(route) {
    case 'gf3-mobile-vehicles-read': {
      const rows=GF3_IntegratedRows_('車両台帳','VehicleID',/^V9\d{5}$/,
        ['VehicleID','車番','車種','管理区分','区分/ステータス','更新日時']);
      result=GF3_MobileVehiclePage_(GF3_MobileVehicleRows_(rows),e.parameter);
      break;
    }
    case 'gf3-mobile-namechange-read':
      result={items:GF3_IntegratedRows_('名変待ち管理','受付ID',/^[1-9]\d{0,3}$/,
        ['受付ID','ステータス','DriverID','割当VehicleID','割当車番']),syncedAt:new Date().toISOString()};
      break;
    case 'gf3-mobile-vehicle-links-read':
      result=GF3_IntegratedVehicleLinks_();
      break;
    default: throw Error('gf3_integrated_unknown_route');
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function GF3_IntegratedVehicleLinks_() {
  const response=Sheets.Spreadsheets.get(GF3_INTEGRATED_BOOK_,{ranges:["'車両台帳'"],
    fields:'sheets(data(rowData(values(formattedValue,hyperlink))) )'});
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
