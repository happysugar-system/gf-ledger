import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source=name=>readFileSync(new URL('../integrations/gas/review/'+name+'.gs',import.meta.url),'utf8');
test('initial import preserves existing links and publishes the saved PDF in an atomic ledger batch', () => {
  const values=['https://drive.google.com/drive/folders/photos','','',''];
  let formProtected=true;
  let batches=0;
  const fields=['📷車両状態フォルダ','📁 車両書類フォルダ','🔧整備書類フォルダ','📄 最新車両書類'];
  const row={number:2,data:{DriverID:'D000001'},columns:Object.fromEntries(fields.map((field,i)=>[field,i])),
    sheet:{getSheetId:()=>1,getRange(_r,c){return {getValue:()=>values[c-1],getRichTextValue:()=>null,
      getFormula:()=>'',getDataValidation:()=>c===2&&formProtected?{}:null};}}};
  const book={getId:()=>'fixture',getSheetByName(name){assert.equal(name,'車両台帳');return row.sheet;}};
  const c=vm.createContext({GF3_CanonicalRow_:()=>row,SpreadsheetApp:{flush(){}},Sheets:{Spreadsheets:{batchUpdate({requests}){
    batches++;
    for(const {updateCells:{start,rows}} of requests)values[start.columnIndex]=rows[0].values[0].userEnteredValue.stringValue;
  }}}});
  for(const name of ['GF3_CanonicalMedia','GF3_CanonicalInitialDocument'])vm.runInContext(source(name),c);
  const links=[values[0],'https://drive.google.com/drive/folders/docs','https://drive.google.com/drive/folders/service','https://drive.google.com/file/d/pdf/view'];
  const apply=driver=>c.GF3_ApplyInitialDocumentLinks_(book,'V000001',driver,links);
  assert.throws(()=>apply('D000002'),/driver_mismatch/);
  assert.throws(()=>apply('D000001'),/link_conflict/);
  assert.equal(batches,0);
  formProtected=false;
  apply('D000001');
  assert.equal(batches,1);
  assert.deepEqual(values,links);
  assert.throws(()=>apply('D000001'),/existing_pdf/);
});

test('existing validation PDF bridge invokes the initial import with the original receipt and image packet', () => {
  const images=['one','two','three'];
  const c=vm.createContext({});
  vm.runInContext(source('GF3_DocumentIsolatedUI'),c);
  c.GF3_DocumentUiSave_=(packet,id)=>{assert.equal(packet,images);assert.equal(id,'TEST-GF3-X');return {saved:true};};
  assert.equal(c.GF3_DocumentUiSave(images,'TEST-GF3-X').saved,true);
});
