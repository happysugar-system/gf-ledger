import {makeCreateRequest,makeSaveRequest} from './write-contract.mjs';
const GF_GROUPS = ['通常管理','名変済み・納車待ち','板金','12点検','修理','他県NO','買取完済','余剰','新規車両','代車','軽冷蔵','トラック&1tバン','一時抹消・廃車'];
const GF_SECTIONS = [
 ['管理メモ',['管理区分備考']],
 ['基本情報',['VehicleID','区分/ステータス','管轄','車番','車体番号','車種','カラー','所在地','稼働拠点','駆動']],
 ['使用者・連絡先',['現在使用者','使用者備考','DriverID','前使用者','前々使用者','フリガナ','電話番号','紹介元','所属会社名','稼働エリア','契約者メールアドレス','緊急連絡先氏名','緊急連絡先メールアドレス','ドライバーステータス','ドライバー備考']],
 ['車両・備品・保険',['所有者','スペア','カギNo.','タイヤサイズ','走行距離(km)','仕入れ値','GPS番号','GPS有無','仕入れ日/会場','保険会社','免責']],
 ['予定・実績',['メモ','代車メモ','納車予定日','返却予定日','代車予定日','代車返却予定日','12点検予定日','車検予定日','名変予定日','引渡し','返却日','12点検終了日','鈑金実施日','代車開始日','代車貸出先','代車貸出エリア','代車貸出備考','代車返却日','板金予定日','整備予定日','返却/12点検_備考','予定反映状況','車検満了日','名義変更日','返却']],
 ['書類・備考',['備考','車両画像','車両フォルダ','フォルダ備考','更新日時','📄 最新車両書類','📁 車両書類フォルダ','ドライバ-氏名','車検証コピ-積む','車両書類確認状況']]
];
const GF_READONLY = new Set(['VehicleID','DriverID','更新日時','予定反映状況','車両画像','車両フォルダ','📄 最新車両書類','📁 車両書類フォルダ']);

const PROJECT='https://tgxrnrqxafytyqfwwsag.supabase.co';
const KEY='sb_publishable_Xu-kPNJqnHFGoGb9rI5SVg_h1B2f-dW';
const str=v=>v==null?'':typeof v==='object'?JSON.stringify(v):String(v);
const own=(o,k)=>Object.hasOwn(o,k);
const failWrite=()=>{throw Error('検証版のため保存していません。正式版までお待ちください。')};
const safeUrl=value=>{
 const s=str(value).trim();if(/^[\w-]{25,}$/.test(s))return 'https://drive.google.com/drive/folders/'+s;
 try{const u=new URL(s);return u.protocol==='https:'&&['drive.google.com','docs.google.com'].includes(u.hostname)&&!u.username&&!u.password?u.href:'';}catch{return '';}
};
export function normalizeRow(row){
 if(!row||!/^V\d+$/.test(str(row.vehicle_id))||!row.vehicle_data||typeof row.vehicle_data!=='object'||Array.isArray(row.vehicle_data))throw Error('車両データが不正です');
 const fields={};
 for(const [key,value] of Object.entries(row.vehicle_data)){
  const k=key.trim();if(!k)continue;
  if(own(fields,k))throw Error('車両データの列が重複しています：'+k);
  Object.defineProperty(fields,k,{value:str(value),enumerable:true,writable:true,configurable:true});
 }
 fields.VehicleID=str(row.vehicle_id);fields['車番']=str(row.vehicle_number??fields['車番']);
 fields['更新日時']=str(row.updated_at??fields['更新日時']);return fields;
}
export function listVehicle(v){
 return {id:v.VehicleID,plate:str(v['車番']),vin:str(v['車体番号']),region:str(v['管轄']),driver:str(v['現在使用者']),mileage:str(v['走行距離(km)']),status:str(v['区分/ステータス']),priority:str(v['代車優先順位']),group:str(v['管理区分'])||'通常管理',subgroup:str(v['代車内区分'])||(str(v['管理区分'])==='代車'?'未確認':'')};
}
export function detailVehicle(v,headers){
 const fields=[];const used=new Set();
 const push=(section,key)=>{
  if(!headers.includes(key)||used.has(key))return;used.add(key);
  fields.push({key,name:key,rawName:key,section,value:str(v[key]),readonly:GF_READONLY.has(key)||section==='その他',url:/フォルダ|書類|車両画像/.test(key)?safeUrl(v[key]):'',col:headers.indexOf(key)+1});
 };
 push('管理','管理区分');for(const [section,names] of GF_SECTIONS)for(const key of names)push(section,key);
 for(const key of headers)push('その他',key);
 return {...listVehicle(v),fields};
}
export function waitingView(payload,vehicles){
 if(!Array.isArray(payload?.items)||payload.mobileRequestsUnavailable)throw Error('名変待ち一覧を取得できません');
 const ids=new Set();
 const all=payload.items.map(v=>{
  const id=str(v['受付ID']);if(!id||ids.has(id))throw Error('名変待ちの受付IDが不明または重複しています');ids.add(id);
  return {sourceRow:id,name:str(v['氏名']),company:str(v['所属会社名']),base:str(v['稼働エリア']),memo:str(v['備考']),progress:str(v['進捗']),status:str(v['ステータス']).trim(),vehicleId:str(v['割当VehicleID'])};
 }).filter(v=>v.name.trim());
 const waiting=all.filter(v=>!['割当済み','取消','完了'].includes(v.status));
 const history=(Array.isArray(payload.history)?payload.history:[]).map(h=>({sourceRow:str(h.request_id),name:str(h.name),time:str(h.created_at),action:({assign:'割当',undo:'取消',cancel:'依頼取消',revive:'依頼復活',assign_vehicle:'割当',undo_assignment:'取消',cancel_request:'依頼取消',revive_request:'依頼復活'})[h.action]||str(h.action),plate:str(h.plate)})).filter(h=>['割当','取消','依頼取消','依頼復活'].includes(h.action)).slice(0,200);
 const restorable=all.filter(v=>v.status==='取消'&&!v.vehicleId&&history.find(h=>h.sourceRow===v.sourceRow)?.action==='依頼取消'&&history.find(h=>h.sourceRow===v.sourceRow)?.name===v.name);
 return {waiting,history,restorable,cars:vehicles.map(listVehicle).filter(v=>v.status.trim()==='空車'),historyIncomplete:true,loaded:true};
}
export function createBridge({client=globalThis.supabase?.createClient(PROJECT,KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}}),fetchImpl=globalThis.fetch}={}){
 let vehicles=[],headers=[],refreshing=null;
 async function authorize(){
  if(!client)throw Error('認証機能を読み込めません');
  const {data,error}=await client.auth.getUser();if(error||!data?.user)throw Error('スタッフログインが必要です');
  const access=await client.rpc('gf_staff_access_self');
  if(access.error||(Array.isArray(access.data)?access.data[0]:access.data)?.access_granted!==true)throw Error('スタッフ権限がありません');
 }
 async function get(path,params={}){
  const {data}=await client.auth.getSession();if(!data?.session?.access_token)throw Error('再ログインしてください');
  const url=new URL(PROJECT+'/functions/v1/'+path);for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
  const response=await fetchImpl(url.toString(),{headers:{Authorization:'Bearer '+data.session.access_token,apikey:KEY,Accept:'application/json'},cache:'no-store'});
  if(!response.ok)throw Error('台帳の取得に失敗しました（'+response.status+'）');return response.json();
 }
 async function doRefresh(){
  await authorize();let cursor='',all=[],ids=new Set(),cursors=new Set();
  for(let i=0;i<100;i++){
   const response=await get('gf-mobile-vehicles-read',{limit:'100',...(cursor?{cursor}:{})});
   if(!Array.isArray(response.vehicles))throw Error('車両一覧の形式が不正です');
   for(const item of response.vehicles){const v=normalizeRow(item);if(ids.has(v.VehicleID))throw Error('車両IDが重複しています');ids.add(v.VehicleID);all.push(v);}
   if(!response.nextCursor){
    let links=[];try{const r=await get('gf-mobile-vehicle-links-read');if(Array.isArray(r.items))links=r.items;}catch{/* inline links still validated */}
    const byId=new Map(links.map(x=>[x.vehicle_id,x.links]));
    all=all.map(v=>{const l=byId.get(v.VehicleID)||{};for(const k of ['車両フォルダ','📁 車両書類フォルダ','📄 最新車両書類'])if(safeUrl(l[k]))v[k]=safeUrl(l[k]);return v;});
    vehicles=all;headers=[...new Set(vehicles.flatMap(v=>Object.keys(v)))];return all;
   }
   cursor=response.nextCursor;if(cursors.has(cursor)||!/^V\d+$/.test(cursor))throw Error('車両一覧のページ取得が不正です');cursors.add(cursor);
  }
  throw Error('取得上限を超えました');
 }
 function refresh(){if(!refreshing)refreshing=doRefresh().finally(()=>{refreshing=null;});return refreshing;}
 const methods={
  async GF_一覧取得(){await refresh();return {cars:vehicles.map(listVehicle),groups:GF_GROUPS,hasGroup:headers.includes('管理区分')};},
  async GF_詳細取得(id){await authorize();const matches=vehicles.filter(v=>v.VehicleID===id);if(matches.length!==1)throw Error('車両IDが不明です');return detailVehicle(matches[0],headers);},
  async GF_名変待ち一覧取得(){await refresh();return waitingView(await get('gf-mobile-namechange-read-preview'),vehicles);},
  GF_保存(p){const match=vehicles.find(v=>v.VehicleID===p?.id);makeSaveRequest(p,match?detailVehicle(match,headers):null,crypto.randomUUID());return failWrite();},
  GF_車両新規追加(p){makeCreateRequest(p,vehicles,crypto.randomUUID());return failWrite();},GF_代車優先順位保存:failWrite,GF_名変待ち車両割当:failWrite,GF_名変待ち割当取消:failWrite,GF_名変待ち依頼取消:failWrite,GF_名変待ち依頼復活:failWrite
 };
 function chain(ok=()=>{},error=()=>{}){
  return new Proxy({}, {get(_,name){
   if(name==='withSuccessHandler')return fn=>chain(fn,error);
   if(name==='withFailureHandler')return fn=>chain(ok,fn);
   return (...args)=>Promise.resolve().then(()=>{if(!own(methods,name))throw Error('未対応の操作です');return methods[name](...args)}).then(ok,error);
  }});
 }
 return {authorize,run:chain(),methods,async ocr(images){await authorize();const {data,error}=await client.functions.invoke('gf-vehicle-document-ocr',{body:{images}});if(error||data?.ok!==true||!data.result||typeof data.result!=='object'||Array.isArray(data.result))throw Error('写真読み取りに失敗しました');return data.result;}};
}
const OCR_KEYS=['管轄','車番','車体番号','車検満了日','所有者','車種','所在地','稼働拠点','走行距離(km)'];
const CREATE_MAP={'管轄':'addRegion','車番':'addPlate','車体番号':'addVin','車種':'addModel'};
const norm=v=>str(v).normalize('NFKC').toUpperCase().replace(/[\s‐‑–—ー－-]/g,'');
export function applyPhotoDraft(mode,fields,target){
 if(mode==='detail'){
  if(!target||!norm(fields['車体番号'])||norm(target.vin)!==norm(fields['車体番号']))throw Error('写真の車体番号が対象車両に一致しません。反映できません');
 }
 return OCR_KEYS.flatMap(key=>{
  const raw=fields[key];if(typeof raw!=='string'&&typeof raw!=='number')return [];
  const value=str(raw).trim();if(!value||/^(不明|未読取|読み取り不可|null|unknown)$/i.test(value))return [];
  const field=mode==='detail'?target.fields.find(f=>f.rawName===key&&!f.readonly):null;
  const input=mode==='create'?CREATE_MAP[key]:null;
  if(!field&&!input)return [];
  const previous=str(field?.edit??field?.value??'');return previous===value?[]:[{key,value,previous,field,input}];
 });
}
export async function readPhoto(bridge,files){
 if(!files.length||files.length>10||files.reduce((sum,f)=>sum+f.size,0)>10000000||files.some(f=>!['image/jpeg','image/png','image/webp'].includes(f.type)))throw Error('JPEG・PNG・WebP、10枚・合計10MB以内で選択してください');
 const images=await Promise.all(files.map(f=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(Error('写真を読み込めません'));reader.onload=()=>resolve({'MIMEタイプ':f.type,Base64:str(reader.result).split(',')[1]});reader.readAsDataURL(f);})));
 return bridge.ocr(images);
}
