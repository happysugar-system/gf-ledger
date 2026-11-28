const GF3_INITIAL_DOCUMENT_FIELDS_=['📷車両状態フォルダ','📁 車両書類フォルダ','🔧整備書類フォルダ','📄 最新車両書類'];

function GF3_ReadInitialDocumentTarget_(book,vehicleId,driverId){
 if(!/^V\d{6}$/.test(vehicleId)||!/^D\d{6}$/.test(driverId))throw Error('gf3_initial_identity');
 const row=GF3_CanonicalRow_(book.getSheetByName('車両台帳'),'VehicleID',vehicleId,['DriverID',...GF3_INITIAL_DOCUMENT_FIELDS_]);
 if(row.data.DriverID!==driverId)throw Error('gf3_initial_driver_mismatch');
 const links=GF3_ReadCanonicalMedia_(row);
 const pdfField='📄 最新車両書類';
 const pdf=row.sheet.getRange(row.number,row.columns[pdfField]+1);
 if(links[pdfField]||pdf.getValue()!==''||pdf.getFormula()||pdf.getDataValidation())
  throw Error('gf3_initial_existing_pdf');
 return row;
}

function GF3_ApplyInitialDocumentLinks_(book,vehicleId,driverId,values){
 const row=GF3_ReadInitialDocumentTarget_(book,vehicleId,driverId);
 if(values.length!==GF3_INITIAL_DOCUMENT_FIELDS_.length)throw Error('gf3_initial_link_fields');
 const links=GF3_ReadCanonicalMedia_(row);
 const requests=GF3_INITIAL_DOCUMENT_FIELDS_.flatMap((field,i)=>{
  const url=GF3_CanonicalDriveUrl_(values[i]);
  const cell=row.sheet.getRange(row.number,row.columns[field]+1);
  if(!url)throw Error('gf3_initial_document_url');
  if(links[field]===url)return [];
  if(cell.getValue()!==''||cell.getFormula()||cell.getDataValidation())
   throw Error('gf3_initial_link_conflict:'+field);
  return [{updateCells:{
   start:{sheetId:row.sheet.getSheetId(),rowIndex:row.number-1,columnIndex:row.columns[field]},
   rows:[{values:[{userEnteredValue:{stringValue:url}}]}],fields:'userEnteredValue'
  }}];
 });
 if(requests.length)Sheets.Spreadsheets.batchUpdate({requests},book.getId());
 SpreadsheetApp.flush();
 const actual=GF3_ReadCanonicalMedia_(row);
 if(GF3_INITIAL_DOCUMENT_FIELDS_.some((field,i)=>actual[field]!==values[i]))
  throw Error('gf3_initial_readback_failed');
}
