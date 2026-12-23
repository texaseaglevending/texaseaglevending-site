// Saves a status label on a website message (dashboard Messages tab). Signed-in admin only.
// It changes only the dashboard's own label: no email is sent, and Gmail and haha are not touched.
import { adminFrom, deny } from "../lib/session.mjs";
import { formsStore, STATUSES } from "../lib/forms.mjs";

export default async (req, context) => {
  if (req.method !== "POST") return deny(405, "POST only");
  if (!adminFrom(req)) return deny(401, "sign in required");
  // Only accept clicks made on this site itself.
  if (req.headers.get("origin") !== new URL(req.url).origin) return deny(403, "wrong origin");
  let b; try { b = await req.json(); } catch { return deny(400, "bad request"); }
  const id = String((b && b.id) || ""), status = String((b && b.status) || "");
  if (!/^[0-9A-Za-z-]{10,60}$/.test(id) || !STATUSES.includes(status)) return deny(400, "bad request");
  const store = formsStore(context);
  if (!(await store.get("sub/" + id, { type: "json" }))) return deny(404, "message not found");
  const at = new Date().toISOString();
  await store.setJSON("status/" + id, { status, at });
  return Response.json({ ok: true, id, status, at }, { headers: { "Cache-Control": "no-store" } });
};

export const config = { path: "/api/message-status" };
