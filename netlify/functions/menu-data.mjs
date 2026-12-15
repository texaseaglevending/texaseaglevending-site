// Public, read-only menu feed for /menu.html. Reads the nightly product snapshot (no haha call, no keys).
// Returns only display names and categories of products carried at each location: no stock counts, costs or prices.
import { storeFor } from "../lib/refresh.mjs";
import { MENU_MAP, CATEGORIES, LOCATIONS, NEW_DAYS, cleanName } from "../lib/menu-map.mjs";

export default async (req, context) => {
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  try {
    const snap = await storeFor(context).get("snapshot", { type: "json" });
    if (!snap || !snap.products) return Response.json({ ok: false, error: "menu not ready" }, { status: 503 });
    const stock = snap.stock || {}, cap = snap.capacity || {};
    const out = {};
    const now = Date.now();
    const isNew = (d) => !!d && now - Date.parse(d + "T00:00:00Z") < NEW_DAYS * 86400000;
    for (const [key, loc] of Object.entries(LOCATIONS)) {
      const groups = {}, fresh = {};
      for (const [id, p] of Object.entries(snap.products)) {
        const carried = loc.machines.some((m) => ((stock[m] || {})[id] || 0) > 0 || ((cap[m] || {})[id] || 0) > 0);
        if (!carried) continue;
        const mapped = MENU_MAP[id];
        const [name, cat, added] = mapped || [cleanName(p.name), "more"];
        if (!name) continue;
        (groups[cat] ||= new Set()).add(name);
        if (!mapped || isNew(added)) (fresh[cat] ||= new Set()).add(name);
      }
      out[key] = {
        name: loc.name,
        categories: CATEGORIES.filter(([id]) => groups[id] && groups[id].size)
          .map(([id, title]) => {
            const isFresh = (n) => (fresh[id] || new Set()).has(n);
            const items = [...groups[id]].sort((a, b) => (isFresh(b) - isFresh(a)) || a.localeCompare(b));
            return { id, title, items, newItems: items.filter(isFresh) };
          }),
      };
    }
    return Response.json(
      { ok: true, updated: snap.pulledAt || null, locations: out },
      { headers: { "Cache-Control": "public, max-age=900" } }
    );
  } catch (e) {
    return Response.json({ ok: false, error: "menu unavailable" }, { status: 500 });
  }
};

export const config = { path: "/api/menu" };
