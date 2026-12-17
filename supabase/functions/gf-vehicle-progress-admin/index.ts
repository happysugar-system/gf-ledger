import { createClient } from "npm:@supabase/supabase-js@2.95.0";
const origin="https://happysugar-system.github.io";
const headers={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization,apikey,content-type","Access-Control-Allow-Methods":"POST,OPTIONS","Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"};
const send=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers});
const clean=(v:unknown)=>String(v??"").trim();
const STAGES=["車両準備中","車両手配済み","名義変更前","名義変更中","名義変更済み"];
const validDate=(v:unknown)=>v===null || v==="" || (typeof v==="string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v+"T00:00:00Z")) && new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v);
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return send(405,{error:"method_not_allowed"});
 if(req.headers.get("origin")!==origin)return send(403,{error:"origin_not_allowed"});
 const bearer=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
 if(!bearer)return send(401,{error:"authentication_required"});
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return send(503,{error:"server_not_configured"});
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:{user},error:userError}=await db.auth.getUser(bearer);
 if(userError||!user?.email)return send(401,{error:"invalid_session"});
 const {data:staff,error:staffError}=await db.from("gf_reception_access").select("role,enabled").eq("email",user.email.toLowerCase()).maybeSingle();
 if(staffError)return send(503,{error:"staff_lookup_failed"});
 if(!staff?.enabled)return send(403,{error:"not_authorized"});
 let body:any;try{body=await req.json()}catch{return send(400,{error:"invalid_json"})}
 if(!["list","read","save"].includes(body?.action))return send(400,{error:"invalid_action"});
 if(body.action==="list"){
   const {data:vehicles,error:ve}=await db.from("gf_vehicles").select("vehicle_id,vehicle_number,vehicle_data").order("vehicle_number").limit(500);
   const {data:progress,error:pe}=await db.from("gf_driver_vehicle_progress").select("*").limit(500);
   if(ve||pe)return send(503,{error:"progress_list_failed"});
   return send(200,{vehicles:(vehicles||[]).map(v=>({vehicle_id:v.vehicle_id,vehicle_number:v.vehicle_number,driver_id:clean(v.vehicle_data?.DriverID),driver_name:clean(v.vehicle_data?.['現在使用者']),vehicle_model:clean(v.vehicle_data?.['車種']),company_name:clean(v.vehicle_data?.['所属会社名']),plate_number:clean(v.vehicle_data?.['車番'])})).filter(v=>/^D\d{6,7}$/.test(v.driver_id)),progress:progress||[]});
 }
 const driverId=clean(body.driver_id), requestedVehicle=clean(body.vehicle_id);
 const receiptId=clean(body.receipt_id), stage=clean(body.stage);
 if(!/^D\d{6,7}$/.test(driverId)||receiptId.length>150||requestedVehicle.length>100||
   (!receiptId&&!requestedVehicle))return send(400,{error:"invalid_progress"});
 if(body.action==="save"&&(!STAGES.includes(stage)||!validDate(body.delivery_available_date)||
    !validDate(body.delivery_confirmed_date)))return send(400,{error:"invalid_progress"});

 const applications=db.from("gf_mypage_applications_prod").select("receipt_id,contract_status")
   .eq("driver_id",driverId);
 const [{data:apps,error:ae},{data:assignments,error:assignError},{data:current,error:ce}]=await Promise.all([
   (receiptId?applications.eq("receipt_id",receiptId):applications).limit(2),
   db.from("gf_vehicles").select("vehicle_id").eq("vehicle_data->>DriverID",driverId).limit(2),
   db.from("gf_driver_vehicle_progress").select("*").eq("driver_id",driverId).maybeSingle()
 ]);
 if(ae||assignError||ce)return send(503,{error:"progress_validation_unavailable"});
 const legacy=!receiptId&&!!requestedVehicle&&apps?.length===0;
 if(!legacy&&apps?.length!==1)return send(409,{error:"receipt_driver_link_mismatch"});
 if(legacy){
   const {data:master,error:me}=await db.from("gf_driver_match_master_prod").select("driver_id").eq("driver_id",driverId).maybeSingle();
   if(me)return send(503,{error:"progress_validation_unavailable"});
   if(!master)return send(409,{error:"receipt_driver_link_mismatch"});
 }
 const verifiedReceipt=legacy?null:apps![0].receipt_id;
 if(!legacy&&!["契約完了","契約締結済","契約締結済み"].includes(clean(apps![0].contract_status)))
   return send(409,{error:"contract_not_completed"});
 if(!assignments||assignments.length>1)return send(409,{error:"multiple_vehicles_need_review"});
 const vehicleId=requestedVehicle||null;
 if(vehicleId!==(assignments[0]?.vehicle_id??null))return send(409,{error:"vehicle_driver_link_mismatch"});
 if(current?.receipt_id&&current.receipt_id!==verifiedReceipt)
   return send(409,{error:"progress_belongs_to_another_receipt"});
 if(current?.vehicle_id&&current.vehicle_id!==vehicleId)
   return send(409,{error:"vehicle_reassignment_needs_review"});
 if(current&&!current.receipt_id&&!legacy){
   const {count,error}=await db.from("gf_mypage_applications_prod").select("receipt_id",{count:"exact",head:true})
     .eq("driver_id",driverId);
   if(error)return send(503,{error:"progress_validation_unavailable"});
   if(count!==1)return send(409,{error:"legacy_progress_needs_review"});
 }
 if(body.action==="read")return send(200,{progress:current});
 const available=body.delivery_available_date||null,confirmed=body.delivery_confirmed_date||null;
 if(available&&confirmed&&confirmed<available)return send(400,{error:"confirmed_before_available"});
 // Prevent two staff sessions from silently overwriting each other.
 const expected=clean(body.expected_updated_at);
 if((current?.updated_at||"")!==expected)return send(409,{error:"progress_changed_reload"});
 const dates={...(current?.stage_dates||{})};
 if(!current||current.stage!==stage){
   const stageIndex=STAGES.indexOf(stage);
   // A rollback cancels timestamps for stages no longer reached.
   for(const k of Object.keys(dates))if(STAGES.indexOf(k)>stageIndex)delete dates[k];
   dates[stage]=new Date().toISOString();
 }
 const update={receipt_id:verifiedReceipt,vehicle_id:vehicleId,ledger_pending:vehicleId!==null,reception_sheet_pending:!legacy,stage,stage_dates:dates,delivery_available_date:available,delivery_confirmed_date:confirmed,updated_at:new Date().toISOString()};
 let saved:any=null,saveError:any=null;
 if(current){
   const result=await db.from("gf_driver_vehicle_progress").update(update)
     .eq("driver_id",driverId).eq("updated_at",expected).select("*").maybeSingle();
   saved=result.data;saveError=result.error;
 }else{
   const result=await db.from("gf_driver_vehicle_progress").insert({driver_id:driverId,...update}).select("*").maybeSingle();
   saved=result.data;saveError=result.error;
 }
 if(saveError?.code==="23505"||!saveError&&!saved)return send(409,{error:"progress_changed_reload"});
 if(saveError)return send(503,{error:"progress_save_failed"});
 return send(200,{success:true,progress:saved});
});