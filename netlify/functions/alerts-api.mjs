// Alerts page of the dashboard: machine status, closures and a test email. Signed-in admin only.
import { adminFrom, deny } from "../lib/session.mjs";
import { storeFor } from "../lib/refresh.mjs";
import { overview, getSettings, saveSettings, getState, email } from "../lib/alerts.mjs";

const json = (x) => Response.json({ ok: true, ...x }, { headers: { "Cache-Control": "no-store" } });

export default async (req, context) => {
  if (!adminFrom(req)) return deny(401, "sign in required");
  const store = storeFor(context);
  if (req.method === "GET") {
    return json({ data: await overview(store) });
  }
  if (req.method !== "POST") return deny(405, "GET or POST");
  if (req.headers.get("origin") !== new URL(req.url).origin) return deny(403, "wrong origin");
  let b; try { b = await req.json(); } catch { return deny(400, "bad request"); }

  if (b.action === "test") return json({ sent: await email("TEV | Test alert", "This is a test. Machine-down emails will arrive like this one.") });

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
