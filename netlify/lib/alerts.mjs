// Machine-down alerts: reads sales, applies the rules in watch.mjs, and emails the TEV inbox.
// Emails: one when all 4 machines go quiet, one when sales are back. Single machines are only flagged on the dashboard.
// Read-only toward haha. Saved in the dashboard store under "watch/...".
import { getToken, getAll, MACHINES } from "./haha.mjs";
import { storeFor, localDate, TZ } from "./refresh.mjs";
import { step, check, IDS, HOUR, LOOKBACK_DAYS } from "./watch.mjs";

const K = { settings: "watch/settings", state: "watch/state" };
const name = (id) => (MACHINES.find((m) => m.id === id) || {}).name || id;
const when = (t) => new Date(t).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
const hrs = (h) => (h >= 48 ? (h / 24).toFixed(1) + " days" : (Math.round(h * 10) / 10) + " hours");

// The late-December 2026 outage (doors would not open), so it never counts as a normal gap.
const FIRST = { open: {}, fails: 0, history: [{ id: "2026-12-24", key: "all", from: Date.parse("2026-12-24T14:01:00-06:00"), to: Date.parse("2026-12-27T12:24:00-06:00"), real: true }] };

export const getSettings = async (store) => (await store.get(K.settings, { type: "json" })) || { closures: [], marks: {} };
export const saveSettings = (store, s) => store.setJSON(K.settings, s);
export const getState = async (store) => (await store.get(K.state, { type: "json" })) || structuredClone(FIRST);

// Emails the TEV inbox by filling in the site's own "machine-alert" Netlify form (it is in admin/index.html).
// Netlify turns the submission into an email. Returns true when Netlify accepted it.
export async function email(subject, message) {
  try {
    const res = await fetch((process.env.URL || "https://texaseaglevending.com") + "/admin/", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ "form-name": "machine-alert", subject, message }).toString(),
    });
    if (!res.ok) console.log("alert email not accepted", res.status);
    return res.ok;
  } catch (e) { console.log("alert email failed", e.message); return false; }
}

// Paid-sale times per machine for the lookback window, from the saved days plus any fresh sales.
// The time used is when the order was made, so a card settled days later can't look like a new sale.
export async function loadTimes(store, now, fresh = []) {
  const days = [];
  for (let i = 0; i <= LOOKBACK_DAYS + 5; i++) days.push(localDate(new Date(now - i * 24 * HOUR)));
  const blobs = await Promise.all([...new Set(days)].map((d) => store.get("sales/" + d, { type: "json" })));
  const byId = {};
  for (const s of blobs.flatMap((b) => (b && b.sales) || [])) if (s.paid > 0) byId[s.id] = { m: s.m, t: Date.parse(s.made || s.at) };
  for (const s of fresh) if ((s.saleTenders || []).some((t) => Number(t.amount) > 0)) byId[s.saleId] = { m: s.marketId, t: Date.parse(s.createdDtm || s.saleDtm) };
  const out = Object.fromEntries(IDS.map((m) => [m, []]));
  for (const { m, t } of Object.values(byId)) if (out[m] && t <= now) out[m].push(t);
  for (const m of IDS) out[m].sort((a, b) => a - b);
  return out;
}

// Finished alerts that should not count as normal: all-machine outages unless marked slow, single machines only if marked real.
const isReal = (h, marks) => (marks || {})[h.id] ?? h.real;
export const ruleInputs = (settings, state) => ({ closures: settings.closures || [], outages: (state.history || []).filter((h) => isReal(h, settings.marks)) });

export async function overview(store, now = Date.now()) {
  const [settings, state, times] = await Promise.all([getSettings(store), getState(store), loadTimes(store, now)]);
  const inputs = ruleInputs(settings, state);
  const all = IDS.flatMap((m) => times[m]).sort((a, b) => a - b);
  return {
    checks: ["all", ...IDS].map((key) => check(key, key === "all" ? all : times[key], now, inputs)),
    closures: settings.closures || [], open: state.open || {}, lastOk: state.lastOk || null, fails: state.fails || 0,
    history: (state.history || []).slice(-10).reverse().map((h) => ({ ...h, real: isReal(h, settings.marks) })),
  };
}

export async function runCheck(context, now = Date.now()) {
  const store = storeFor(context);
  const [settings, state] = await Promise.all([getSettings(store), getState(store)]);
  let fresh;
  try { fresh = await getAll("/open/api/v1/sales", await getToken(), { start_time: localDate(new Date(now - 48 * HOUR)), end_time: localDate(new Date(now)) }, 10); }
  catch (e) {
    // Can't read haha: never guess that machines are down. The dashboard shows that the check isn't working.
    state.fails = (state.fails || 0) + 1;
    await store.setJSON(K.state, state);
    return { ok: false, error: String(e.message || e) };
  }
  state.fails = 0; state.lastOk = now;

  const r = step(await loadTimes(store, now, fresh), now, ruleInputs(settings, state), state.open || {});
  for (const x of r.resumed) {
    const was = state.open[x.key];
    state.history = [...(state.history || []), { id: x.key + "-" + x.since, key: x.key, from: x.since, to: x.until, real: x.key === "all" }].slice(-40);
    if (x.key === "all" && was.sent) await email("TEV | Sales are back", "First sale: " + when(x.until) + ", after " + hrs((x.until - x.since) / HOUR) + " with no sales." + (x.waiting.length ? "\n\nNo sale yet from: " + x.waiting.map(name).join(", ") + ". Worth checking if they stay quiet." : ""));
  }
  state.open = r.open;
  // If an email is not accepted, it is tried again on the next hourly run.
  const o = state.open.all;
  if (o && !o.sent) {
    const total = (now - o.since) / HOUR, q = r.checks.all.quiet ?? total;
    o.sent = await email("TEV | MACHINES MAY BE DOWN | No sales for " + hrs(q),
      "No paid sale on any of the 4 machines since " + when(o.since) + " (" + hrs(q) + (total - q > 0.1 ? ", not counting closed hours" : "") + ").\n\nLast sale by machine:\n"
      + IDS.map((m) => "- " + name(m) + ": " + (r.checks[m].last ? when(r.checks[m].last) : "none in 35 days")).join("\n")
      + "\n\nhaha can show machines online when they don't work, so ask the club to try the doors.");
  }
  await store.setJSON(K.state, state);
  return { ok: true, down: r.down.map((d) => d.key), resumed: r.resumed.map((d) => d.key), open: Object.keys(state.open) };
}
