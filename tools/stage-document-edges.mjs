// Staged patch: export current Edge Function source first; no deployment here.
// node stage-document-edges.mjs notify input.js output.js
// node stage-document-edges.mjs mypage input.ts output.ts
import {readFileSync,writeFileSync} from "node:fs";
import {resolve} from "node:path";
const [kind,input,output]=process.argv.slice(2);
const patches={
  "notify": [
    [
      "    if(event===\"replacement.submitted\"){",
      "    if(event===\"document.requested\"){\n      return \"書類の再提出をお願いいたします。\\nマイページを開き、再提出のご案内をご確認ください。\";\n    }\n    if(event===\"replacement.submitted\"){"
    ],
    [
      "  const heading=j.event_type===\"vehicle.accepted\"?subject:",
      "  const heading=String(j.event_type).startsWith(\"document.requested:\")?\"【GOLDFIRST】書類再提出のお願い\":j.event_type===\"vehicle.accepted\"?subject:"
    ],
    [
      "async function deliver(j,account){",
      "async function documentRecipientStillValid(j){\n  const p=j.payload||{},secret=env(\"SUPABASE_SERVICE_ROLE_KEY\");\n  if(j.channel!==\"line\"||!p.request_id||!p.request_version||!p.driver_id||!secret)return false;\n  async function rows(table,params){\n    const q=new URLSearchParams(params);\n    const r=await api(env(\"SUPABASE_URL\")+\"/rest/v1/\"+table+\"?\"+q,{\n      headers:{apikey:secret,Authorization:\"Bearer \"+secret}\n    });\n    if(!r.ok)throw Error(\"DOCUMENT_RECHECK_\"+r.status);\n    return r.json();\n  }\n  const review=await rows(\"gf_driver_document_review_requests\",{\n    select:\"id\",id:\"eq.\"+p.request_id,receipt_id:\"eq.\"+j.receipt,driver_id:\"eq.\"+p.driver_id,status:\"eq.requested\",updated_at:\"eq.\"+p.request_version,limit:\"2\"\n  });\n  if(review.length!==1)return false;\n  const [byDriver,byLine]=await Promise.all([\n    rows(\"gf_line_auth_role_links\",{select:\"line_user_id\",role_type:\"eq.driver\",subject_id:\"eq.\"+p.driver_id,status:\"eq.active\",limit:\"2\"}),\n    rows(\"gf_line_auth_role_links\",{select:\"subject_id\",role_type:\"eq.driver\",line_user_id:\"eq.\"+j.destination,status:\"eq.active\",limit:\"2\"})\n  ]);\n  return byDriver.length===1&&byLine.length===1&&byDriver[0].line_user_id===j.destination&&byLine[0].subject_id===p.driver_id;\n}\nasync function deliver(j,account){"
    ],
    [
      "  const payload=buildPayload(j);",
      "  if(String(j.event_type).startsWith(\"document.requested:\")&&!(await documentRecipientStillValid(j)))return {ok:false,permanent:true,error:\"DOCUMENT_REQUEST_NO_LONGER_ACTIVE\"};\n  const payload=buildPayload(j);"
    ]
  ],
  "mypage": [
    [
      "async function sendResubmission(",
      "function documentUploadReady(){\n const secret=Deno.env.get(\"GF_DOCUMENT_BRIDGE_SECRET\")||\"\";\n const valid=(name:string)=>/^https:\\/\\/script\\.google\\.com\\/macros\\/s\\/[A-Za-z0-9_-]+\\/exec$/.test(Deno.env.get(name)||\"\");\n return secret.length>=32&&Deno.env.get(\"GF_DOCUMENT_REVIEW_WRITE_ENABLED\")===\"YES\"&&Deno.env.get(\"GF_DOCUMENT_RESUBMISSION_BRIDGE_ENABLED\")===\"YES\"&&Deno.env.get(\"GF_DOCUMENT_APPROVAL_BRIDGE_ENABLED\")===\"YES\"&&valid(\"GF_DOCUMENT_RESUBMISSION_BRIDGE_URL\")&&valid(\"GF_DOCUMENT_APPROVAL_BRIDGE_URL\");\n}\nasync function sendResubmission("
    ],
    [
      "if(Deno.env.get(\"GF_DOCUMENT_RESUBMISSION_BRIDGE_ENABLED\")!==\"YES\")throw new Error(\"bridge_disabled\");",
      "if(!documentUploadReady())throw new Error(\"bridge_disabled\");"
    ],
    [
      "document_upload_enabled:Deno.env.get('GF_DOCUMENT_RESUBMISSION_BRIDGE_ENABLED')==='YES'",
      "document_upload_enabled:documentUploadReady()"
    ],
    [
      "if(Deno.env.get('GF_DOCUMENT_RESUBMISSION_BRIDGE_ENABLED')!=='YES')return reply({error:'再提出は準備中です'},503);",
      "if(!documentUploadReady())return reply({error:'再提出は準備中です'},503);"
    ]
  ]
};
// Validation-only mode uses the existing authenticated dispatcher; no push message.
patches.notify.push(["    }else if(mode===\"work\"){","    }else if(mode===\"document_health\"){\n      const account=await official();\n      let validation=0;\n      if(account===\"verified\"){\n        const {messages}=buildPayload({channel:\"line\",event_type:\"document.requested:validation\",payload:{}});\n        const test=await api(\"https://api.line.me/v2/bot/message/validate/push\",{\n          method:\"POST\",headers:{Authorization:\"Bearer \"+lineToken,\"Content-Type\":\"application/json\"},\n          body:JSON.stringify({messages})});\n        validation=test.status;\n      }\n      await rpc(\"health\",{kind:\"document_health\",official:account,validation});\n    }else if(mode===\"work\"){"]);
if(!Object.hasOwn(patches,kind)||!input||!output||resolve(input)===resolve(output))throw Error("Provide a supported kind and distinct input/output files");
let s=readFileSync(input,"utf8");
for(const [a,b] of patches[kind]){
 if(s.split(a).length!==2)throw Error("Source version mismatch; no output written");
 s=s.replace(a,()=>b);
}
writeFileSync(output,s,{flag:"wx"});
