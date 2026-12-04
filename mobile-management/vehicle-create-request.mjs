const norm=v=>String(v??'').normalize('NFKC').toUpperCase().replace(/[\s‐‑–—ー－-]/g,'');
export const CREATE_FIELDS=['管轄','車番','車体番号','車種','所有者','車検満了日','カラー','駆動','所在地','稼働拠点','走行距離(km)','メモ','備考'];
export function duplicateCandidates(cars,fields){
 const vin=norm(fields['車体番号']),plate=norm(fields['車番']),area=norm(fields['管轄']);
 return cars.filter(c=>(vin&&norm(c['車体番号'])===vin)||(plate&&area&&norm(c['車番'])===plate&&norm(c['管轄'])===area));
}
export function buildVehicleCreate(fields,cars,requestId){
 if(typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(requestId))throw Error('受付識別子が不正です');
 const data={};
 for(const k of CREATE_FIELDS){const v=fields[k];if(v==null)continue;if(typeof v!=='string'&&typeof v!=='number')throw Error('入力形式が不正です：'+k);const s=String(v).trim();if(s.length>4000)throw Error('入力が長すぎます：'+k);if(s)data[k]=s;}
 if(!norm(data['車体番号']))throw Error('車体番号を入力してください');
 if(data['車番']&&!data['管轄'])throw Error('管轄を入力してください');
 if(duplicateCandidates(cars,data).length)throw Error('既存車両の候補があります。台帳を確認してください');
 return {request_id:requestId,fields:data};
}
