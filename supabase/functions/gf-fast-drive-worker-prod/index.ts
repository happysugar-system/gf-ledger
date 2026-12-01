import { createClient } from "npm:@supabase/supabase-js@2.57.0";
async function requestKeyHash(requestId: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/i.test(requestId)) throw new Error("invalid_request_id");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(requestId.toLowerCase()));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
const bucket = "gf-vehicle-intake-prod";
const encoder = new TextEncoder();
const json = (status: number, body: object) => Response.json(body, {
  status, headers: { "cache-control": "no-store" },
});

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method" });
  const secret = Deno.env.get("GF_FAST_PROD_INTAKE_SECRET") ?? "";
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key || secret.length < 48) return json(503, { error: "configuration" });
  const auth = req.headers.get("authorization") ?? "";
  if (auth.length > 512) return json(401, { error: "authorization" });
  const hmac = await crypto.subtle.importKey("raw", encoder.encode(secret), {
    name: "HMAC", hash: "SHA-256",
  }, false, ["sign", "verify"]);
  const expected = await crypto.subtle.sign("HMAC", hmac, encoder.encode("Bearer " + secret));
  if (!await crypto.subtle.verify("HMAC", hmac, expected, encoder.encode(auth))) {
    return json(401, { error: "authorization" });
  }

  // Only the private GAS bridge uses this endpoint. It never accepts a storage path.
  const body = await req.text();
  if (body.length > 512) return json(413, { error: "size" });
  let params;
  try { params = JSON.parse(body); } catch { return json(400, { error: "json" }); }
  const { requestId, receipt, action, kind = "", sheetStatus = "", errorCode = "", driveFolderUrl = "" } = params ?? {};
  if (![requestId, receipt, action, kind, sheetStatus, errorCode, driveFolderUrl].every((v) => typeof v === "string")) {
    return json(400, { error: "parameters" });
  }
  if (!/^[a-f0-9]{64}$/i.test(requestId) || !/^GF-[0-9]{14}-[A-F0-9]{12}$/i.test(receipt) ||
      !["read", "cleanup", "status", "payload", "sheet_ack"].includes(action)) return json(400, { error: "parameters" });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { data: session, error } = await db.from("gf_fast_upload_sessions_prod")
    .select("id,resident_method,line_user_id").eq("request_key_hash", await requestKeyHash(requestId))
    .eq("gas_receipt", receipt).maybeSingle();
  if (error) return json(503, { error: "session" });
  if (!session) return json(404, { error: "session" });
  if (action === "payload") {
    const { data: intake, error: intakeError } = await db.from("gf_vehicle_fast_intake_jobs")
      .select("receipt_id,intake_payload,registration_supplement,line_user_id,sheet_status,driver_id")
      .eq("request_key_hash", await requestKeyHash(requestId)).maybeSingle();
    if (intakeError) return json(503, { error: "intake_payload_lookup" });
    if (!intake || intake.receipt_id !== receipt || !intake.intake_payload || !intake.driver_id ||
        intake.line_user_id !== session.line_user_id) return json(404, { error: "intake_payload_missing" });
    return json(200, { ok: true, payload: {...intake.intake_payload,...intake.registration_supplement}, lineUserId: intake.line_user_id,
      sheetStatus: intake.sheet_status, driverId: intake.driver_id });
  }
  if (action === "sheet_ack") {
    if (!["synced", "failed"].includes(sheetStatus) || errorCode.length > 100)
      return json(400, { error: "sheet_status" });
    const { error: ackError } = await db.from("gf_vehicle_fast_intake_jobs").update({
      sheet_status: sheetStatus,
      sheet_last_error: sheetStatus === "failed" ? (errorCode || "sheet_sync_failed") : null,
      updated_at: new Date().toISOString()
    }).eq("request_key_hash", await requestKeyHash(requestId)).eq("receipt_id", receipt);
    if (ackError) return json(503, { error: "sheet_ack_failed" });
    return json(200, { ok: true, sheetStatus });
  }
  const { data: docs, error: lookupError } = await db.from("gf_fast_upload_documents_prod")
    .select("document_type,object_path,sha256,bytes").eq("session_id", session.id);
  if (lookupError) return json(503, { error: "documents" });
  const required = ["license_front", "license_back"];
  if (session.resident_method === "upload") required.push("resident_pdf");
  const files = required.map((type) => docs.find((doc) =>
    doc.document_type === type && doc.object_path === "fast-prod/" + session.id + "/" + type));
  if (files.some((file) => !file)) return json(409, { error: "incomplete" });
  if (action === "status") return json(200, {ok: true, residentMethod: session.resident_method});
  const storage = db.storage.from(bucket);
  if (action === "cleanup") {
    if (!/^https:\/\/drive\.google\.com\/drive\/folders\/[\w-]+$/.test(driveFolderUrl))
      return json(400, { error: "drive_folder_url" });
    const { data: job, error: jobError } = await db.from("gf_vehicle_fast_intake_jobs")
      .select("id,sheet_status,drive_status,drive_folder_url")
      .eq("request_key_hash", await requestKeyHash(requestId)).eq("receipt_id", receipt).maybeSingle();
    if (jobError) return json(503, { error: "cleanup_job_lookup" });
    if (!job || job.sheet_status !== "synced") return json(409, { error: "sheet_not_synced" });
    if (job.drive_status === "completed")
      return job.drive_folder_url === driveFolderUrl ? json(200, { ok: true }) : json(409, { error: "folder_conflict" });
    const { error: removeError } = await storage.remove(files.map((file) => file!.object_path));
    if (removeError) return json(503, { error: "cleanup" });
    const now = new Date().toISOString();
    const { error: finishError } = await db.from("gf_vehicle_fast_intake_jobs").update({
      drive_status: "completed", drive_folder_url: driveFolderUrl, transferred_at: now, updated_at: now,
    }).eq("id", job.id);
    return finishError ? json(503, { error: "cleanup_ack" }) : json(200, { ok: true });
  }
  const file = files.find((entry) => entry?.document_type === kind);
  if (!file) return json(400, { error: "document_type" });
  const { data: blob, error: downloadError } = await storage.download(file.object_path);
  if (downloadError || !blob) return json(503, { error: "download" });
  const bytes = await blob.arrayBuffer();
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (bytes.byteLength !== file.bytes || digest !== file.sha256) return json(409, { error: "checksum" });
  return new Response(bytes, { headers: { "content-type": blob.type, "cache-control": "no-store" } });
});
