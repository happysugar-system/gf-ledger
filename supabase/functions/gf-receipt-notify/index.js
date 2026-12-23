// @ts-check
const env = (name) => Deno.env.get(name)?.trim() || "";
const subject = "【GOLDFIRST】車両依頼受付完了のお知らせ";
const mypage = "https://liff.line.me/2012019621-YegcyAcd?register=driver";
const lineToken = env("GF_LINE_CHANNEL_ACCESS_TOKEN");
const mailKey = env("RESEND_API_KEY");
const from = env("GF_NOTIFICATION_FROM");
const api = (url, init) => fetch(url, {...init,redirect:"error",signal:AbortSignal.timeout(10000)});
async function official(){
  if(!lineToken) return "missing";
  try {
    const r=await api("https://api.line.me/v2/bot/info",{headers:{Authorization:"Bearer "+lineToken}});
    if(!r.ok) return "HTTP_"+r.status;
    return (await r.json()).basicId==="@845afabb" ? "verified" : "mismatch";
  } catch {return "unavailable"}
}
function message(j){
  if(j.channel==="line"){
    const event=String(j.event_type).split(":")[0];
    if(event==="replacement.submitted"){
      const prefix=j.payload?.test===true?"【動作確認テスト】\n":"";
      return prefix+"代車手配のお申し込みを受け付けました。\n担当者が内容を確認し、順次ご案内いたします。\nこの時点では代車の予約は確定していません。\n\n受付番号："+j.receipt+"\n\nお申し込み履歴はマイページからご確認いただけます。";
    }
    if(event==="replacement.contract_sent"){
      const prefix=j.payload?.test===true?"【動作確認テスト】\n":"";
      return prefix+"代車の契約書を送信しました。メールをご確認ください。\n\nマイページからもご利用日程をご確認いただけます。";
    }
    if(event==="replacement.confirmed"||event==="replacement.returned"){
      const prefix=j.payload?.test===true?"【動作確認テスト】\n":"";
      const message=event==="replacement.confirmed"?"代車のご予約が確定しました。\n詳しいご利用内容は担当者からのご案内をご確認ください。":"代車のご返却が完了しました。\nご利用いただきありがとうございました。";
      return prefix+message+"\n\n受付番号："+j.receipt+"\n\nマイページからもご確認いただけます。";
    }
    const notices={
      "vehicle.progress":"車両の進捗状況が更新されました。",
      "vehicle.status":"受付状況が更新されました。",
      "contract.sent":"契約書の送付状況が「送信済み」に更新されました。契約書をご確認ください。",
      "contract.completed":"契約状況が「契約完了」に更新されました。"
    };
    if(Object.prototype.hasOwnProperty.call(notices,event)){
      return notices[event]+"\n\n受付番号："+j.receipt+"\n\n詳細はマイページよりご確認ください。";
    }
  }
  if(j.event_type!=="vehicle.accepted") throw Error("UNSUPPORTED");
  return j.payload.name+"様\n\n車両依頼を受け付けました。\nお申し込みいただきありがとうございます。\n\n受付番号："+j.receipt+
    "\n受付日時："+j.payload.jst+"（日本時間）\n受付状況：受付完了\n\n担当者が内容を確認し、順次ご案内いたします。\n\n今後の進捗状況はマイページよりご確認いただけます。";
}
function buildPayload(j){
  const line=j.channel==='line';

  const body=message(j);
  const heading=j.event_type==="vehicle.accepted"?subject:j.event_type==="replacement.submitted"?"【GOLDFIRST】代車依頼のお申し込み受付":j.event_type==="replacement.confirmed"?"【GOLDFIRST】代車予約確定":j.event_type==="replacement.returned"?"【GOLDFIRST】代車返却完了":j.event_type==="replacement.contract_sent"?"【GOLDFIRST】代車契約書送信のお知らせ":"【GOLDFIRST】状況更新のお知らせ";
  return line ? {to:j.destination,messages:[{type:"flex",altText:heading,contents:{
    type:"bubble",body:{type:"box",layout:"vertical",spacing:"md",contents:[
      {type:"text",text:heading,wrap:true,weight:"bold"},
      {type:"text",text:body,wrap:true,size:"sm"},
      {type:"button",style:"primary",action:{type:"uri",uri:mypage,label:"マイページを開く"}}
    ]}}}]} : {from,to:[j.destination],subject,text:body+"\n\nマイページ\n"+mypage};
}
async function deliver(j,account){
  const line=j.channel==="line";
  if(line && account!=="verified") return {ok:false,error:"LINE_"+account};
  if(!line && (!mailKey||!from)) return {ok:false,error:"MAIL_CONFIG"};
  if(!(line ? /^U[0-9a-f]{32}$/i : /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/).test(j.destination))
    return {ok:false,permanent:true,error:"INVALID_RECIPIENT"};
  const payload=buildPayload(j);
  const r=await api(line?"https://api.line.me/v2/bot/message/push":"https://api.resend.com/emails",{
    method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+(line?lineToken:mailKey),
    [line?"X-Line-Retry-Key":"Idempotency-Key"]:j.id},body:JSON.stringify(payload)});
  const previous=line && r.status===409 && r.headers.get("x-line-accepted-request-id");
  if(r.ok||previous) return {ok:true,provider:previous||(line?r.headers.get("x-line-request-id"):(await r.json()).id)};
  return {ok:false,error:"HTTP_"+r.status,permanent:[400,422].includes(r.status)};
}
Deno.serve(async req=>{
  const key=req.headers.get("x-gf-worker");
  if(req.method!=="POST"||!key||!/^[0-9a-f-]{36}$/.test(key))return new Response(null,{status:403});
  async function rpc(action,data={}){
    const secret=env("SUPABASE_SERVICE_ROLE_KEY");
    const res=await api(env("SUPABASE_URL")+"/rest/v1/rpc/gf_notify_worker",{
      method:"POST",headers:{apikey:secret,Authorization:"Bearer "+secret,"Content-Type":"application/json"},
      body:JSON.stringify({p_key:key,p_action:action,p_data:data})});
    if(!res.ok) throw Error("RPC_"+res.status);
    return res.json();
  }
  try {
    await rpc("probe");
    const {mode}=await req.json();
    if(mode==="health"){
      const account=await official();
      let validation=0;
      if(account==="verified"){
        const {messages}=buildPayload({channel:"line",event_type:"vehicle.accepted",receipt:"GF-20000101000000-ABCD12345678",payload:{name:"検証",jst:"2000年01月01日 09:00:00"}});
        const test=await api("https://api.line.me/v2/bot/message/validate/push",{
          method:"POST",headers:{Authorization:"Bearer "+lineToken,"Content-Type":"application/json"},
          body:JSON.stringify({messages})});
        validation=test.status;
      }
      await rpc("health",{official:account,validation,mailKey:!!mailKey,from:!!from,
        mailSettings:Object.keys(Deno.env.toObject()).filter(k=>/SMTP|RESEND|SENDGRID|MAILGUN|POSTMARK|GMAIL|BREVO|SES_|NOTIFY_TEST/.test(k))});
    }else if(mode==="work"){
      const jobs=await rpc("claim");
      const account=jobs.some(j=>j.channel==="line")?await official():"unused";
      await Promise.all(jobs.map(async j=>{
        let result;
        try{result=await deliver(j,account)}catch{result={ok:false,error:"TRANSPORT_ERROR"}}
        await rpc("finish",{id:j.id,lease:j.lease,...result});
      }));
    }
    return new Response(null,{status:204});
  }catch{return new Response(null,{status:403})}
});
