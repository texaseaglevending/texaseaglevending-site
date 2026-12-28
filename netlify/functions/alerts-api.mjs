// Alerts page of the dashboard: machine status, closures and phones. Signed-in admin only.
import { createHash } from "node:crypto";
import { adminFrom, deny } from "../lib/session.mjs";
import { storeFor } from "../lib/refresh.mjs";
import { overview, getSettings, saveSettings, getState, getKeys, devices, saveDevice, removeDevice, notify } from "../lib/alerts.mjs";

// Only the real browser push services, so this can't be pointed at anything else.
const PUSH_HOST = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
const idOf = (endpoint) => createHash("sha256").update(endpoint).digest("hex").slice(0, 20);
const json = (x) => Response.json({ ok: true, ...x }, { headers: { "Cache-Control": "no-store" } });

export default async (req, context) => {
  if (!adminFrom(req)) return deny(401, "sign in required");
  const store = storeFor(context);
  if (req.method === "GET") {
    const [o, k, d] = await Promise.all([overview(store), getKeys(store), devices(store)]);
    return json({ data: { ...o, publicKey: k.publicKey, devices: d.map((x) => ({ id: x.key.split("/").pop(), label: x.label, at: x.at })) } });
  }
  if (req.method !== "POST") return deny(405, "GET or POST");
  if (req.headers.get("origin") !== new URL(req.url).origin) return deny(403, "wrong origin");
  let b; try { b = await req.json(); } catch { return deny(400, "bad request"); }

  if (b.action === "subscribe") {
    let host = ""; try { const u = new URL(b.sub.endpoint); if (u.protocol === "https:") host = u.hostname; } catch {}
    const k = (b.sub && b.sub.keys) || {};
    if (!PUSH_HOST.test(host) || typeof k.p256dh !== "string" || typeof k.auth !== "string") return deny(400, "this browser can't be signed up");
    if ((await devices(store)).length >= 10) return deny(400, "10 devices at most");
    const id = idOf(b.sub.endpoint);
    await saveDevice(store, id, { sub: { endpoint: b.sub.endpoint, keys: { p256dh: k.p256dh, auth: k.auth } }, label: String(b.label || "Device").slice(0, 40), at: Date.now() });
    return json({ id, sent: await notify(store, "Alerts are on", "This device will get machine-down alerts from Texas Eagle Vending.", id) });
  }
  if (b.action === "test") return json({ sent: await notify(store, "Test alert", "Machine-down alerts are reaching this device.") });
  if (b.action === "removeDevice" && /^[0-9a-f]{20}$/.test(b.id || "")) { await removeDevice(store, b.id); return json({}); }

  const s = await getSettings(store);
  if (b.action === "addClosure") {
    const from = Number(b.from), to = Number(b.to), loc = String(b.loc || "");
    if (!(to > from) || !Number.isFinite(from) || !Number.isFinite(to) || !["all", "RR", "SA"].includes(loc)) return deny(400, "the closure must end after it starts");
    if (to - from > 120 * 864e5) return deny(400, "120 days at most");
    s.closures = [...(s.closures || []).filter((c) => c.to > Date.now() - 60 * 864e5), { id: String(Date.now()), from, to, loc, note: String(b.note || "").slice(0, 60) }].sort((x, y) => x.from - y.from);
  } else if (b.action === "removeClosure") s.closures = (s.closures || []).filter((c) => c.id !== String(b.id));
  else if (b.action === "mark") {
    const h = (await getState(store)).history.find((x) => x.id === b.id);
    if (!h) return deny(404, "not found");
    s.marks = { ...(s.marks || {}), [h.id]: !!b.real };
  } else return deny(400, "bad request");
  await saveSettings(store, s);
  return json({});
};
export const config = { path: "/api/alerts" };
