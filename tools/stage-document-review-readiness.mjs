// Staged patch only: export the current gf-line-reception-admin index.ts first.
// Usage: node stage-document-review-readiness.mjs input.ts output.ts
// Does not deploy, modify environment variables, or change Drive permissions.
// Refuses to overwrite input or apply on a mismatched source.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const [input, output] = process.argv.slice(2);
if (!input || !output || resolve(input)===resolve(output)) throw new Error("Provide distinct input and output files");
let source=readFileSync(input,"utf8");
const replacements=[
  [
    " // Staged API: do not permit a resubmission until the direct approval path is ready.",
    " function documentBridgeReady(kind:\"approval\"|\"resubmission\"){\n  const prefix=kind===\"approval\"?\"GF_DOCUMENT_APPROVAL_BRIDGE\":\"GF_DOCUMENT_RESUBMISSION_BRIDGE\";\n  return Deno.env.get(\"GF_DOCUMENT_REVIEW_WRITE_ENABLED\")===\"YES\"&&Deno.env.get(prefix+\"_ENABLED\")===\"YES\"&&/^https:\\/\\/script\\.google\\.com\\/macros\\/s\\/[A-Za-z0-9_-]+\\/exec$/.test(Deno.env.get(prefix+\"_URL\")||\"\")&&(Deno.env.get(\"GF_DOCUMENT_BRIDGE_SECRET\")||\"\").length>=32;\n }\n function documentRequestReady(){return documentBridgeReady(\"approval\")&&documentBridgeReady(\"resubmission\");}\n // Staged API: do not permit a resubmission until the direct approval path is ready."
  ],
  [
    "if(!RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED||!directReviewEnabled(id))return respond(409,{error:\"direct_document_request_not_enabled\"});",
    "if(!RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED||!RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED||!directReviewEnabled(id))return respond(409,{error:\"direct_document_request_not_enabled\"});\n  if(!documentRequestReady())return respond(503,{error:\"document_review_write_disabled\"});"
  ],
  [
    "request_enabled:ready&&RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED&&RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED,",
    "request_enabled:ready&&documentRequestReady()&&RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED&&RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED,"
  ],
  [
    "if(!RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED||!RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED||!directReviewEnabled(id))return respond(409,{error:\"direct_document_request_not_enabled\"});\n  if(Deno.env.get",
    "if(!RECEPTION_DIRECT_DOCUMENT_REQUEST_ENABLED||!RECEPTION_DIRECT_DOCUMENT_APPROVAL_ENABLED||!directReviewEnabled(id))return respond(409,{error:\"direct_document_request_not_enabled\"});\n  if(!documentRequestReady())return respond(503,{error:\"document_review_write_disabled\"});\n  if(Deno.env.get"
  ],
  [
    "return respond(200,{approval_enabled:Deno.env.get(\"GF_DOCUMENT_REVIEW_WRITE_ENABLED\")===\"YES\"&&Deno.env.get(\"GF_DOCUMENT_APPROVAL_BRIDGE_ENABLED\")===\"YES\",requests:",
    "return respond(200,{request_enabled:documentRequestReady(),approval_enabled:documentBridgeReady(\"approval\"),requests:"
  ],
  [
    "if(Deno.env.get(\"GF_DOCUMENT_REVIEW_WRITE_ENABLED\")!==\"YES\")return respond(503,{error:\"document_review_write_disabled\"});\n   if([\"document_review_approve\",\"document_review_again\"].includes(input.action)){",
    "if(Deno.env.get(\"GF_DOCUMENT_REVIEW_WRITE_ENABLED\")!==\"YES\")return respond(503,{error:\"document_review_write_disabled\"});\n   if(input.action!==\"document_review_approve\"&&!documentRequestReady())return respond(503,{error:\"document_review_write_disabled\"});\n   if(clean(found[0].value[\"契約状況\"])===\"契約完了\")return respond(409,{error:\"completed_contract_locked\"});\n   if([\"document_review_approve\",\"document_review_again\"].includes(input.action)){"
  ]
];
for (const [before,after] of replacements) {
  if(source.split(before).length!==2) throw new Error("Source version mismatch; no output written");
  source=source.replace(before,after);
}
writeFileSync(output,source,{flag:"wx"});
