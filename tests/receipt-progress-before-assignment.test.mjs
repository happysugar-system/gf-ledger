import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext, Script} from 'node:vm';
const names=['gf-vehicle-progress-admin','gf-monthly-delivery-review','gf-line-driver-vehicles-detail-review','gf-line-driver-vehicles-stage'];
for(const name of names){
  const code=readFileSync('supabase/functions/'+name+'/index.ts','utf8');
  new Script(stripTypeScriptTypes(code.replace(/^import .*;$/gm,'')));
}
const driver_id='D800000',receipt_id='R1',vehicle_id='V000001';
const rows={gf_reception_access:[{email:'staff@example.com',enabled:true}],gf_mypage_applications_prod:[{driver_id,receipt_id,contract_status:'契約完了'}],gf_vehicles:[],gf_driver_vehicle_progress:[]};
const db={auth:{getUser:async token=>({data:{user:token==='staff'?{email:'staff@example.com'}:null}})},from(table){
  let data=rows[table], filters=[], op, payload;
  const result=()=>{let matches=data.filter(row=>filters.every(([k,v])=>row[k]===v));
    if(op==='insert'){if(data.some(row=>row.driver_id===payload.driver_id))return {error:{code:'23505'}};data.push(payload);matches=[payload];}
    if(op==='update')matches.forEach(row=>Object.assign(row,payload));
    return {data:matches,count:matches.length};};
  return {select(){return this},eq(k,v){filters.push([k,v]);return this},insert(p){op='insert';payload=p;return this},update(p){op='update';payload=p;return this},limit(n){return Promise.resolve({data:result().data.slice(0,n)})},maybeSingle(){const r=result();return Promise.resolve(r.error?r:{data:r.data[0]||null})},then(resolve){resolve(result())}};
}};
let serve;
runInNewContext(stripTypeScriptTypes(readFileSync('supabase/functions/gf-vehicle-progress-admin/index.ts','utf8').replace(/^import .*;$/gm,'')),{createClient:()=>db,Response,Deno:{env:{get:()=>'-'},serve:f=>serve=f}});
async function call(params,token='staff'){
  const response=await serve(new Request('https://example.com',{method:'POST',headers:{origin:'https://happysugar-system.github.io',authorization:'Bearer '+token},body:JSON.stringify({action:'save',driver_id,receipt_id,vehicle_id:null,stage:'車両準備中',delivery_available_date:'2026-12-10',delivery_confirmed_date:'2026-12-11',expected_updated_at:'',...params})}));
  return [response.status,await response.json()];
}
assert.equal((await call({},'denied'))[0],401);
assert.equal((await call({receipt_id:'bad'}))[0],409);
rows.gf_mypage_applications_prod[0].contract_status='送信済み';
assert.equal((await call({}))[0],409);
assert.equal((await call({action:'read'}))[0],409);
rows.gf_mypage_applications_prod[0].contract_status='契約完了';
assert.equal((await call({delivery_confirmed_date:'2026-12-09'}))[0],400);
let [status,saved]=await call({});
assert.equal(status,200);
assert.equal(saved.progress.vehicle_id,null);
assert.equal(saved.progress.ledger_pending,false);
assert.equal(saved.progress.reception_sheet_pending,true);
assert.equal((await call({}))[0],409);
assert.equal((await call({action:'read'}))[1].progress.delivery_confirmed_date,'2026-12-11');
rows.gf_mypage_applications_prod.push({driver_id,receipt_id:'R2'});
assert.equal((await call({action:'read',receipt_id:'R2'}))[0],409);
rows.gf_vehicles.push({'vehicle_data->>DriverID':driver_id,vehicle_id});
assert.equal((await call({action:'read'}))[0],409);
[status,saved]=await call({vehicle_id,expected_updated_at:saved.progress.updated_at});
assert.equal(status,200);
assert.equal(saved.progress.vehicle_id,vehicle_id);
assert.equal(saved.progress.ledger_pending,true);
assert.equal(saved.progress.delivery_available_date,'2026-12-10');
console.log('4 function syntax checks and 10 API scenarios passed');
