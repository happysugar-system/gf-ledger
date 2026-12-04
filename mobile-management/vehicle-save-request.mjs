import {VEHICLE_HEADERS} from './vehicle-schema.mjs';
const protectedFields=new Set(['VehicleID','DriverID','現在使用者','前使用者','前々使用者','更新日時','車両フォルダ','車両画像','📄 最新車両書類','📁 車両書類フォルダ','引渡し','代車開始日','代車返却日','予定反映状況']);
export function buildVehicleSave(current,changes,{requestId,source='manual'}={}){
 if(!current||!/^V\d+$/.test(current.VehicleID||''))throw Error('車両IDが不正です');
 if(!requestId||typeof requestId!=='string')throw Error('受付識別子が必要です');
 if(!['manual','ocr'].includes(source))throw Error('保存元が不正です');
 const expected={},patch={};
 for(const [key,value] of Object.entries(changes||{})){
 if(!VEHICLE_HEADERS.includes(key)||protectedFields.has(key))throw Error('専用処理が必要な項目：'+key);
 if(typeof value!=='string'&&typeof value!=='number')throw Error('不正な入力：'+key);
 const next=String(value).trim(),old=String(current[key]??'');
 if(source==='ocr'&&!next)continue;
 if(next===old)continue;
 expected[key]=old;patch[key]=next;
 }
 if(!Object.keys(patch).length)throw Error('変更項目がありません');
 return {request_id:requestId,vehicle_id:current.VehicleID,source,expected,changes:patch};
}
