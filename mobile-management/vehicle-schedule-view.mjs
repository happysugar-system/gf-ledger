// Read-only schedule presentation helpers for the staff mobile UI.
// This intentionally reads the current vehicle-ledger date projections only;
// schedule writes stay disabled until the authenticated Supabase API is ready.
export const VEHICLE_DATE_FIELDS = Object.freeze([
  ['納車','納車予定日'],['返却','返却予定日'],['代車','代車予定日'],
  ['代車返却','代車返却予定日'],['車検','車検予定日'],['車検満了','車検満了日'],['名変','名変予定日'],['名義変更済','名義変更日'],
  ['板金','板金予定日'],['整備','整備予定日'],['12点検','12点検予定日'],['返却実績','返却日']
]);
export function normalizeDate(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' || /^\d+(?:\.\d+)?$/.test(String(value))) {
    const d = new Date(Date.UTC(1899,11,30) + Math.round(Number(value)*86400000));
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0,10);
  }
  const s=String(value).trim();
  const m=s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if(!m)return null;
  const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));
  const iso=d.toISOString().slice(0,10);
  return iso===`${m[1]}-${String(+m[2]).padStart(2,'0')}-${String(+m[3]).padStart(2,'0')}`?iso:null;
}
export function buildVehicleScheduleItems(vehicles, onlyVehicleId=null) {
  const out=[];
  for(const vehicle of vehicles||[]) {
    if(onlyVehicleId && vehicle.VehicleID!==onlyVehicleId)continue;
    for(const [type,field] of VEHICLE_DATE_FIELDS) {
      const date=normalizeDate(vehicle[field]);
      if(date)out.push({date,type,vehicleId:vehicle.VehicleID,plate:String(vehicle['車番']||''),status:String(vehicle['区分/ステータス']||''),sourceField:field});
    }
  }
  return out.sort((a,b)=>a.date.localeCompare(b.date)||a.plate.localeCompare(b.plate,'ja')||a.type.localeCompare(b.type,'ja'));
}
export function groupScheduleItemsByMonth(items) {
  const groups=new Map();
  for(const item of items||[]) {
    const month=item.date.slice(0,7);
    if(!groups.has(month))groups.set(month,[]);
    groups.get(month).push(item);
  }
  return [...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([month,rows])=>({month,items:rows}));
}
export function filterScheduleItems(items,{month='',type='',query=''}={}) {
  const q=String(query||'').trim().toLocaleLowerCase('ja');
  return (items||[]).filter(x=>(!month||x.date.startsWith(month))&&(!type||x.type===type)&&(!q||[x.plate,x.vehicleId,x.type,x.status].some(v=>String(v||'').toLocaleLowerCase('ja').includes(q))));
}
