import { createClient } from "npm:@supabase/supabase-js@2.57.0";
/**
 * GF fast-intake server-auth primitives — NOT DEPLOYED.
 * Shared by the future server-to-server Edge Function. Never expose the secret
 * to GitHub Pages or any browser. Authentication alone is NOT a complete intake API.
 */
type GasEnvelope = {
  timestamp: number;
  nonce: string;
  requestId: string;
  receipt: string;
  lineUserId: string;
  residentMethod: 'upload' | 'mail';
  signature: string;
};
const encoder = new TextEncoder();
const isValidEnvelope = (v: unknown): v is GasEnvelope => {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  return Number.isSafeInteger(p.timestamp) &&
    typeof p.nonce === "string" && /^[0-9a-f-]{36}$/i.test(p.nonce) &&
    typeof p.requestId === "string" && /^[0-9a-f]{64}$/i.test(p.requestId) &&
    typeof p.receipt === "string" && /^[A-Za-z0-9-]{4,100}$/.test(p.receipt) &&
    typeof p.lineUserId === "string" && /^U[0-9a-f]{32}$/i.test(p.lineUserId) &&
    (p.residentMethod === 'upload' || p.residentMethod === 'mail') &&
    typeof p.signature === "string" && /^[0-9a-f]{64}$/i.test(p.signature);
};
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const decodeHex = (s: string) => Uint8Array.from(s.match(/.{2}/g)!, b => parseInt(b, 16));
async function verifyGasEnvelope(
  raw: unknown, secret: string, nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!isValidEnvelope(raw) || secret.length < 48) return false;
  if (Math.abs(nowSeconds - raw.timestamp) > 120) return false;
  const msg = [String(raw.timestamp), raw.nonce, raw.requestId, raw.receipt, raw.lineUserId, raw.residentMethod].join("\n");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, decodeHex(raw.signature), encoder.encode(msg));
}
/** Derive a non-reversible request key; NEVER persist raw LINE IDs in logs. */
async function requestKeyHash(requestId: string): Promise<string> {
  if (!/^[a-f0-9]{64}$/i.test(requestId)) throw new Error("invalid_request_id");
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(requestId.toLowerCase()))));
}
/**
 * REQUIRED BEFORE PUBLIC USE:
 * - Persist and atomically consume nonce (prevent replay within 120 s).
 * - Bind verified LINE identity + requestId to an immutable server-issued receipt.
 * - Issue short-lived upload capability bound to receipt and allowed document types.
 * - Validate file bytes, sizes, hashes; verify private storage durability.
 * - Keep GF115 and Drive worker idempotent; fail closed.
 */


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
  const { requestId, receipt, action, kind } = params ?? {};
  if (![requestId, receipt, action, kind].every((v) => typeof v === "string")) {
    return json(400, { error: "parameters" });
  }
  if (!/^[a-f0-9]{64}$/i.test(requestId) || !/^GF-[0-9]{14}-[A-F0-9]{12}$/i.test(receipt) ||
      !["read", "cleanup"].includes(action)) return json(400, { error: "parameters" });
  const db = createClient(url, key, { auth: { persistSession: false } });
  const { data: session, error } = await db.from("gf_fast_upload_sessions_prod")
    .select("id,resident_method").eq("request_key_hash", await requestKeyHash(requestId))
    .eq("gas_receipt", receipt).maybeSingle();
  if (error) return json(503, { error: "session" });
  if (!session) return json(404, { error: "session" });
  const { data: docs, error: lookupError } = await db.from("gf_fast_upload_documents_prod")
    .select("document_type,object_path,sha256,bytes").eq("session_id", session.id);
  if (lookupError) return json(503, { error: "documents" });
  const required = ["license_front", "license_back"];
  if (session.resident_method === "upload") required.push("resident_pdf");
  const files = required.map((type) => docs.find((doc) =>
    doc.document_type === type && doc.object_path === "fast-prod/" + session.id + "/" + type));
  if (files.some((file) => !file)) return json(409, { error: "incomplete" });
  const storage = db.storage.from(bucket);
  if (action === "cleanup") {
    const { error: removeError } = await storage.remove(files.map((file) => file!.object_path));
    return removeError ? json(503, { error: "cleanup" }) : json(200, { ok: true });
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
