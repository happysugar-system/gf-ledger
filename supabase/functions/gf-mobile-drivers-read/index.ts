import { createClient } from "npm:@supabase/supabase-js@2.57.0";
const allowedOrigin=(req:Request)=>{const o=req.headers.get("origin")||"";return o==="https://happysugar-system.github.io"||o==="https://goldfirst.pages.dev"||/^https:\/\/[a-z0-9-]+\.goldfirst\.pages\.dev$/.test(o)?o:"https://happysugar-system.github.io";};
const cors=(req:Request)=>({"Access-Control-Allow-Origin":allowedOrigin(req),"Access-Control-Allow-Methods":"GET, OPTIONS","Access-Control-Allow-Headers":"authorization, apikey, content-type","Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"});
Deno.serve(async(req:Request)=>{
 const headers=cors(req),reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="GET")return reply(405,{error:"method_not_allowed"});
 const bearer=req.headers.get("authorization")||"";
 if(!/^Bearer\s+\S+$/i.test(bearer))return reply(401,{error:"login_required"});
 const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!anon||!service)return reply(503,{error:"service_unavailable"});
 const token=bearer.replace(/^Bearer\s+/i,"");
 const userClient=createClient(url,anon,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:identity,error:identityError}=await userClient.auth.getUser(token);
 if(identityError||!identity.user?.email_confirmed_at)return reply(401,{error:"invalid_session"});
 const {data:access,error:accessError}=await userClient.rpc("gf_staff_access_self");
 if(accessError)return reply(503,{error:"authorization_unavailable"});
 if((Array.isArray(access)?access[0]:access)?.access_granted!==true)return reply(403,{error:"staff_access_denied"});
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const [master,log]=await Promise.all([
  admin.from("gf_sheet_source_rows_current").select("source_row,record").eq("sheet_name","ドライバーマスター").order("source_row",{ascending:true}).limit(500),
  admin.from("gf_sheet_source_rows_current").select("source_row,record").eq("sheet_name","GF_LINEドライバー同期履歴").order("source_row",{ascending:false}).limit(500)
 ]);
 if(master.error||log.error)return reply(503,{error:"driver_source_read_failed"});
 const pick=(r:Record<string,unknown>,keys:string[])=>Object.fromEntries(keys.map(k=>[k,r[k]??""]));
 const driverFields=["DriverID","氏名","フリガナ","電話番号","契約者メールアドレス","所属会社名","稼働エリア","紹介元","緊急連絡先氏名","緊急連絡先電話番号","緊急連絡先メールアドレス","登録日","ステータス","割当車番"];
 const drivers=(master.data||[]).map(x=>pick((x.record||{}) as Record<string,unknown>,driverFields)).filter(x=>/^D[0-9]{6}$/.test(String(x.DriverID||"")));
 const historyFields=["DriverID","受付番号","LINE受付ID","処理状態","処理日時","備考"];
 const history=(log.data||[]).map(x=>pick((x.record||{}) as Record<string,unknown>,historyFields)).filter(x=>/^D[0-9]{6}$/.test(String(x.DriverID||"")));
 return reply(200,{drivers,history,source:"gf_sheet_source_rows_current",readOnly:true});
});