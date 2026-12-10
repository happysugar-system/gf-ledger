const normalize=v=>String(v??'').normalize('NFKC').toUpperCase().replace(/[\s‐‑–—ー－-]/g,'');
export const OCR_FIELDS=['管轄','車番','車体番号','車検満了日','所有者','車種','所在地','稼働拠点','走行距離(km)'];
export function matchVehicle(cars,fields){
 const vin=normalize(fields['車体番号']);
 if(!vin)return {status:'unverified',matches:[]};
 const matches=cars.filter(c=>normalize(c['車体番号'])===vin);
 return {status:matches.length===1?'matched':matches.length>1?'ambiguous':'unmatched',matches};
}
export function compareFields(current,fields){
 return OCR_FIELDS.flatMap(key=>{
 const raw=fields[key];
 if(typeof raw!=='string'&&typeof raw!=='number')return [];
 const value=String(raw).trim();
 if(!value||/^(不明|未読取|読み取り不可|null|unknown)$/i.test(value))return [];
 const previous=String(current?.[key]??'');
 return [{key,previous,value,changed:previous!==value,selected:false}];
 });
}
export function selectedChanges(rows){
 return Object.fromEntries(rows.filter(r=>r.selected&&r.changed&&OCR_FIELDS.includes(r.key)&&String(r.value??'').trim()).map(r=>[r.key,String(r.value).trim()]));
}
