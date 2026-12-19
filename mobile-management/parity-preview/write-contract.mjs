// GAS-compatible payload validation. This module builds writes; it does not send
// requests. The live preview deliberately does not invoke any mutation endpoint.
const s=v=>String(v??'').trim();
const norm=v=>s(v).normalize('NFKC').replace(/[\s　]/g,'').toUpperCase();
const requestId=id=>{if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(id))throw Error('受付識別子が不正です');return id;};
const GROUPS=['通常管理','名変済み・納車待ち','板金','12点検','修理','他県NO','買取完済','余剰','新規車両','代車','軽冷蔵','トラック&1tバン','一時抹消・廃車'];
const STATUS=['空車','納車','貸出中','返却','12点検','整備','板金','車検','代車','代車余剰','代車返却','名変','終了'];
const READONLY=new Set(['VehicleID','DriverID','更新日時','予定反映状況','車両画像','車両フォルダ','📄 最新車両書類','📁 車両書類フォルダ']);
const DATE=/(?:予定日|満了日|変更日|開始日|返却日|実施日|終了日)$|^引渡し$/;
function textValue(value,max=4000){if(typeof value!=='string'||value.length>max)throw Error('入力値が不正です');return value;}
function validateDate(k,v){if(DATE.test(k)&&v.trim()){const m=v.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})$/);if(!m)throw Error(k+'の日付が不正です');const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));if(d.getUTCFullYear()!==+m[1]||d.getUTCMonth()!==+m[2]-1||d.getUTCDate()!==+m[3])throw Error(k+'の日付が不正です');}}
export function makeCreateRequest(p,cars,id){
 if(!p||typeof p!=='object')throw Error('入力内容がありません');
 const fields={'管理区分':s(p.group)||'通常管理','区分/ステータス':s(p.status)||'空車','管轄':s(p.region),'車番':s(p.plate),'車体番号':s(p.vin),'車種':s(p.model),'カラー':s(p.color),'現在使用者':s(p.driver),'備考':s(p.notes)};
 if(!GROUPS.includes(fields['管理区分']))throw Error('管理区分が不正です');
 if(fields['管理区分']==='一時抹消・廃車')fields['区分/ステータス']='終了';
 if(!STATUS.includes(fields['区分/ステータス']))throw Error('ステータスが不正です');
 if(!fields['車番']&&!fields['車体番号'])throw Error('車番または車体番号が必要です');
 for(const v of Object.values(fields))textValue(v,2000);
 rejectDuplicates(fields,cars);
 return {request_id:requestId(id),fields};
}
export function rejectDuplicates(fields,cars,excludeId=''){
 const vin=norm(fields['車体番号']),plate=norm(fields['車番']),region=norm(fields['管轄']);
 const matches=cars.filter(c=>c.VehicleID!==excludeId&&((vin&&norm(c['車体番号'])===vin)||(plate&&norm(c['車番'])===plate&&(!region||!norm(c['管轄'])||norm(c['管轄'])===region))));
 if(matches.length)throw Error('同じ車番または車体番号が登録済みの可能性があります');
}
export function makeSaveRequest(p,detail,id){
 if(!detail||p.id!==detail.id||!/^V\d+$/.test(p.id)||!Array.isArray(p.changes)||!p.changes.length||p.changes.length>75)throw Error('保存データが不正です');
 const expected={},changes={},seen=new Set();
 for(const change of p.changes){
  if(!Number.isInteger(change.col)||seen.has(change.col))throw Error('列指定が不正です');seen.add(change.col);
  const field=detail.fields.find(x=>x.col===change.col),k=field?.rawName;
  if(!field||field.readonly||READONLY.has(k)||field.section==='その他'||Object.hasOwn(changes,k))throw Error('編集できない項目です');
  const original=textValue(change.original),value=textValue(change.value);
  if(original!==field.value)throw Error('元の値が変更されています');
  if(k==='管理区分'&&value&&!GROUPS.includes(value))throw Error('管理区分が不正です');
  if(k==='区分/ステータス'&&value&&!STATUS.includes(value))throw Error('ステータスが不正です');
  validateDate(k,value);
  if(value!==original){expected[k]=original;changes[k]=value;}
 }
 if(!Object.keys(changes).length)throw Error('変更はありません');
 return {request_id:requestId(id),vehicle_id:p.id,source:'manual',expected,changes};
}
