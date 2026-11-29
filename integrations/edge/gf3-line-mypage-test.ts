import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const validationUrl = "https://tgxrnrqxafytyqfwwsag.supabase.co";
const headers = {
  "access-control-allow-origin": "https://happysugar-system.github.io",
  "access-control-allow-headers": "authorization,apikey,content-type",
  "access-control-allow-methods": "OPTIONS,POST",
  "cache-control": "no-store",
};
const reply = (status: number, body: unknown) => Response.json(body, { status, headers });

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, { error: "method" });
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const clientId = Deno.env.get("GF3_MYPAGE_LINE_CHANNEL_ID");
  if (Deno.env.get("SUPABASE_URL") !== validationUrl || !serviceKey || !clientId) {
    return reply(503, { error: "validation_unconfigured" });
  }
  try {
    const { line_id_token } = await request.json();
    if (typeof line_id_token !== "string" || line_id_token.length > 5000) {
      return reply(400, { error: "token" });
    }
    const verification = await fetch("https://api.line.me/oauth2/v2.1/verify", {
      method: "POST",
      body: new URLSearchParams({ id_token: line_id_token, client_id: clientId }),
      signal: AbortSignal.timeout(10000),
    });
    if (!verification.ok) return reply(401, { error: "identity" });
    const { sub } = await verification.json();
    if (typeof sub !== "string" || !sub) return reply(401, { error: "identity" });
    const db = createClient(validationUrl, serviceKey, { auth: { persistSession: false } });
    const links = await db.from("gf_line_auth_role_links").select("subject_id")
      .eq("line_user_id", sub).eq("role_type", "driver").eq("status", "active").limit(2);
    if (links.error) return reply(503, { error: "driver_lookup" });
    if (links.data.length !== 1 || links.data[0].subject_id !== "D999902") {
      return reply(403, { error: "validation_driver_required" });
    }
    const driverId = links.data[0].subject_id;
    const [vehicle, delivered, projection] = await Promise.all([
      db.from("gf_vehicles_test").select("vehicle_id,vehicle_number,vehicle_data")
        .eq("vehicle_id", "V900005").eq("vehicle_data->>DriverID", driverId).maybeSingle(),
      db.from("gf3_actual_receipts_test").select("actual_date")
        .eq("application_id", "2").eq("vehicle_id", "V900005").eq("driver_id", driverId)
        .eq("kind", "納車完了").eq("state", "完了")
        .order("created_at", { ascending: false }).limit(1).maybeSingle(),
      db.from("gf3_pages_snapshot_review").select("observed_at,payload").eq("id", true).maybeSingle(),
    ]);
    if (vehicle.error || delivered.error || projection.error) return reply(503, { error: "validation_read" });
    if (!vehicle.data) return reply(200, { vehicles: [], vehicle_progress: null });
    const fields = vehicle.data.vehicle_data;
    const snapshot = projection.data?.payload;
    const age = Date.now() - Date.parse(projection.data?.observed_at ?? "");
    if (!Number.isFinite(age) || age > 150000 || snapshot?.environment !== "gf3" ||
        ![snapshot.vehicles, snapshot.waiting, snapshot.drivers].every(Array.isArray)) {
      return reply(503, { error: "validation_projection_unavailable" });
    }
    const assignedVehicle = snapshot.vehicles.filter((row: { vehicle_id: string }) => row.vehicle_id === "V900005");
    const assignedReceipt = snapshot.waiting.filter((row: Record<string, string>) => row["受付ID"] === "2");
    const assignedDriver = snapshot.drivers.filter((row: { DriverID: string }) => row.DriverID === driverId);
    if (assignedVehicle.length !== 1 || assignedVehicle[0].vehicle_data?.DriverID !== driverId ||
        assignedReceipt.length !== 1 || assignedReceipt[0].DriverID !== driverId ||
        assignedReceipt[0]["ステータス"] !== "割当済" || assignedReceipt[0]["割当VehicleID"] !== "V900005" ||
        assignedDriver.length !== 1 || assignedDriver[0]["ステータス"] !== "有効" ||
        assignedDriver[0]["割当VehicleID"] !== "V900005") {
      return reply(200, { vehicles: [], vehicle_progress: null });
    }
    // Read progress from the same ledger snapshot used for the assignment decision.
    const ledger = assignedVehicle[0].vehicle_data;
    const day = (value: string) => /^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(value || "")
      ? value.split(/[/-]/).map((part, index) => index ? part.padStart(2, "0") : part).join("-") : null;
    if (day(ledger["引渡し"]) !== day(fields["引渡し"]) || ledger["区分/ステータス"] !== fields["区分/ステータス"]) {
      return reply(503, { error: "validation_projection_pending" });
    }
    return reply(200, {
      vehicles: [{ vehicle_id: vehicle.data.vehicle_id, vehicle_number: vehicle.data.vehicle_number }],
      vehicle_progress: {
        stage: ledger["管理区分"] || null,
        delivery_available_date: day(ledger["納車可能日"]),
        delivery_confirmed_date: day(ledger["納車確定日"]),
        delivery_planned_date: day(ledger["納車予定日"]),
        delivered_date: delivered.data&&ledger["区分/ステータス"]==="貸出中"&&day(ledger["引渡し"])===delivered.data.actual_date
          ? delivered.data.actual_date : null,
      },
    });
  } catch {
    return reply(503, { error: "validation_read" });
  }
});
