// Pulls haha data and saves dashboard snapshots in Netlify Blobs. Read-only toward haha.
import { getStore } from "@netlify/blobs";
import { getToken, getAll, getOne, MACHINES } from "./haha.mjs";
import { taxType, needsCheck } from "./tax.mjs";
import { saleMoney } from "./money.mjs";

// Bump when the way daily totals are worked out changes; the next refresh then rebuilds every day from the saved sales.
const AGG_VERSION = 2;
const NIGHTLY_DAYS = 35; // the nightly run re-reads this many days to catch refunds and late payments

export const TZ = "America/Chicago";
export const storeFor = (context) => getStore({ name: "dashboard-" + ((context && context.deploy && context.deploy.context) || "dev"), consistency: "strong" });

export const localDate = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const addDays = (ymd, n) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const slimSale = (s) => ({
  id: s.saleId, m: s.marketId, at: s.saleDtm || s.createdDtm, made: s.createdDtm || null, status: s.status, refund: !!s.isRefund,
  gross: s.grossTotal ?? s.saleGrossTotal ?? null, net: s.total ?? s.saleTotal ?? null,
  paid: (s.saleTenders || []).reduce((a, t) => a + Number(t.amount || 0), 0),
  items: (s.saleItems || []).map((it) => ({ p: it.productId, n: it.productName, q: it.quantity, price: it.price, paid: it.itemFinalPrice, refund: !!it.isRefund })),
});

// Sales for each local date in [start, end], saved one blob per day: sales/YYYY-MM-DD
export async function pullSales(store, token, start, end) {
  const list = await getAll("/open/api/v1/sales", token, { start_time: start, end_time: end, sort: "pay_time_asc" }, 200);
  // A long span with no sales at all means haha had a problem; never overwrite saved days with that.
  if (!list.length && addDays(start, 7) <= end) throw new Error("haha returned no sales for " + start + " to " + end);
  const byDay = {};
  for (let d = start; d <= end; d = addDays(d, 1)) byDay[d] = [];
  for (const s of list) {
    const t = s.saleDtm || s.createdDtm;
    const day = t ? localDate(new Date(t)) : null;
    if (day && byDay[day]) byDay[day].push(slimSale(s));
  }
  const slim = {};
  for (const [day, sales] of Object.entries(byDay)) {
    slim[day] = sales;
  }
  const pulledAt = new Date().toISOString();
  await Promise.all(Object.entries(slim).map(([day, sales]) => store.setJSON("sales/" + day, { day, pulledAt, sales })));
  await updateAgg(store, slim);
  return { days: Object.keys(byDay).length, sales: list.length };
}

// Per-day totals by machine and by product, kept in one blob ("agg") so the dashboard loads fast.
// Each refresh or backfill rewrites only the days it pulled.
//   m[machine]: o orders, r sales kept, u items, g charged (haha Grand total), np not collected, rf refunded
//   p[product][machine]: u items, r sales kept, f share of haha's $0.05 per-order fee
export function dayTotals(sales, lastPrice = {}) {
  const d = { m: {}, p: {} };
  for (const s of sales) {
    const x = saleMoney(s);
    if (!(x.charged > 0)) continue;
    const m = (d.m[s.m] ||= { o: 0, r: 0, u: 0, g: 0, np: 0, rf: 0 });
    m.g += x.charged; m.np += x.short; m.rf += x.refunded;
    if (!(x.kept > 0)) continue;
    m.o += 1; m.r += x.kept;
    for (const { it, share, kept, sold } of x.lines) {
      if (!sold) continue;
      const q = Number(it.q || 0);
      const lp = (lastPrice[it.p] ||= {});
      if (!lp[s.m] || lp[s.m].at < s.at) lp[s.m] = { price: Number(it.price), at: s.at };
      m.u += q;
      const p = ((d.p[it.p] ||= {})[s.m] ||= { u: 0, r: 0, f: 0 });
      p.u += q;
      p.r += kept;
      p.f += 0.05 * share; // this item's part of haha's $0.05 per-order fee
    }
  }
  const c = (n) => Math.round(n * 100) / 100;
  for (const m of Object.values(d.m)) for (const k of ["r", "g", "np", "rf"]) m[k] = c(m[k]);
  for (const byM of Object.values(d.p)) for (const v of Object.values(byM)) { v.r = c(v.r); v.f = Math.round(v.f * 1000) / 1000; }
  return d;
}

export async function updateAgg(store, salesByDay) {
  const agg = (await store.get("agg", { type: "json" })) || { days: {}, v: AGG_VERSION };
  agg.lastPrice ||= {};
  if (agg.v !== AGG_VERSION) { await rebuildDays(store, agg, salesByDay); agg.v = AGG_VERSION; }
  for (const [day, sales] of Object.entries(salesByDay)) agg.days[day] = dayTotals(sales, agg.lastPrice);
  agg.updatedAt = new Date().toISOString();
  await store.setJSON("agg", agg);
}

// Rework every saved day from the stored sales (no haha calls). An order saved on two days, because it was
// part paid first and settled later, is kept only on its latest day.
export async function rebuildDays(store, agg, fresh = {}) {
  const keys = (await store.list({ prefix: "sales/" })).blobs.map((b) => b.key).sort();
  const days = {};
  for (let i = 0; i < keys.length; i += 60)
    await Promise.all(keys.slice(i, i + 60).map(async (k) => { const b = await store.get(k, { type: "json" }); days[k.slice(6)] = b || { sales: [] }; }));
  for (const [day, sales] of Object.entries(fresh)) days[day] = { ...(days[day] || { day }), sales };
  const lastDay = {};
  for (const day of Object.keys(days).sort()) for (const s of days[day].sales || []) lastDay[s.id] = day;
  for (const day of Object.keys(days).sort()) {
    const all = days[day].sales || [], keep = all.filter((s) => lastDay[s.id] === day);
    if (keep.length !== all.length) await store.setJSON("sales/" + day, { ...days[day], sales: keep });
    agg.days[day] = dayTotals(keep, agg.lastPrice);
  }
}

export async function refresh(context, { salesDays = 2, catchUp = true, nightly = false } = {}) {
  const store = storeFor(context);
  const started = new Date().toISOString();
  if (catchUp) {
    // Re-pull every day since the last good refresh (plus one overlap day), up to 62 days, so history never has gaps.
    const last = await store.get("status", { type: "json" }).catch(() => null);
    const lastDay = last && last.ok && last.lastSalesDay;
    if (lastDay) {
      const gap = Math.round((Date.parse(localDate() + "T12:00:00Z") - Date.parse(lastDay + "T12:00:00Z")) / 864e5) + 1;
      salesDays = Math.min(62, Math.max(salesDays, gap));
    } else salesDays = Math.max(salesDays, 7);
  }
  if (nightly) salesDays = Math.max(salesDays, NIGHTLY_DAYS);
  try {
    const token = await getToken();
    const [catalog, inventory] = await Promise.all([getAll("/open/api/v1/products", token), getAll("/open/api/v1/inventory/products", token)]);
    const products = {};
    for (const p of catalog) products[p.productId] = { name: p.productName, alias: p.alias || null, barcode: p.productCode || null, cost: p.cost ?? null, price: p.price ?? null };
    const stock = {};
    for (const p of inventory) {
      if (!products[p.productId]) products[p.productId] = { name: p.productName, alias: p.alias || null, barcode: p.productCode || null, cost: null, price: null };
      for (const m of p.markets || []) (stock[m.marketId] ||= {})[p.productId] = m.stock;
    }
    const capacity = {}, order = {};
    for (const m of MACHINES) {
      const pg = await getOne("/open/api/v1/markets/" + m.id + "/planograms", token).catch(() => null);
      capacity[m.id] = {}; order[m.id] = [];
      for (const r of (pg && pg.racks) || []) for (const c of r.cells || []) if (c.productId) {
        capacity[m.id][c.productId] = (capacity[m.id][c.productId] || 0) + (c.productsCapacity || 0);
        if (!order[m.id].includes(c.productId)) order[m.id].push(c.productId); // shelf order, top to bottom as haha lists it
      }
    }
    const today = localDate();
    const sales = await pullSales(store, token, addDays(today, 1 - salesDays), today);
    for (const [id, p] of Object.entries(products)) { p.tax = taxType(p.name); if (needsCheck(p.name)) p.taxCheck = true; }
    const snapshot = { pulledAt: new Date().toISOString(), machines: MACHINES, products, stock, capacity, order };
    await store.setJSON("snapshot", snapshot);
    const status = { ok: true, startedAt: started, finishedAt: new Date().toISOString(), productCount: Object.keys(products).length, salesPulled: sales, lastSalesDay: today };
    await store.setJSON("status", status);
    return status;
  } catch (e) {
    const status = { ok: false, startedAt: started, finishedAt: new Date().toISOString(), error: String(e.message || e) };
    await store.setJSON("status", status).catch(() => {});
    return status;
  }
}
