// Machine-down alerts: reads sales, applies the rules in watch.mjs, and sends notifications to Brad's signed-up phones.
// Read-only toward haha. Saved in the dashboard store under "watch/...".
import webpush from "web-push";
import { getToken, getAll, MACHINES } from "./haha.mjs";
import { storeFor, localDate, TZ } from "./refresh.mjs";
import { step, check, IDS, HOUR, LOOKBACK_DAYS } from "./watch.mjs";

const K = { settings: "watch/settings", state: "watch/state", keys: "watch/keys", device: "watch/device/" };
const FAILS_BEFORE_ALERT = 3;
const name = (id) => (MACHINES.find((m) => m.id === id) || {}).name || id;
const when = (t) => new Date(t).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
const hrs = (h) => (h >= 48 ? (h / 24).toFixed(1) + " days" : (Math.round(h * 10) / 10) + " hours");

// The late-December 2026 outage (doors would not open), so it never counts as a normal gap.
const FIRST = { open: {}, fails: 0, history: [{ id: "2026-12-24", key: "all", from: Date.parse("2026-12-24T14:01:00-06:00"), to: Date.parse("2026-12-27T12:24:00-06:00"), real: true }] };

export const getSettings = async (store) => (await store.get(K.settings, { type: "json" })) || { closures: [], marks: {} };
export const saveSettings = (store, s) => store.setJSON(K.settings, s);
export const getState = async (store) => (await store.get(K.state, { type: "json" })) || structuredClone(FIRST);

export async function getKeys(store) {
  let k = await store.get(K.keys, { type: "json" });
  if (!k) { k = webpush.generateVAPIDKeys(); await store.setJSON(K.keys, k); }
  return k;
}
export async function devices(store) {
  const keys = (await store.list({ prefix: K.device })).blobs.map((b) => b.key);
  return (await Promise.all(keys.map(async (key) => ({ key, ...(await store.get(key, { type: "json" })) })))).filter((d) => d.sub);
}
export const saveDevice = (store, id, d) => store.setJSON(K.device + id, d);
export const removeDevice = (store, id) => store.delete(K.device + id);

// Sends to every signed-up phone. Returns how many accepted it. Phones that signed off are dropped.
export async function notify(store, title, body, only) {
  const [k, list] = await Promise.all([getKeys(store), devices(store)]);
  const opts = { TTL: 24 * 3600, urgency: "high", vapidDetails: { subject: "mailto:texaseaglevending@gmail.com", publicKey: k.publicKey, privateKey: k.privateKey } };
  const sent = await Promise.all(list.filter((d) => !only || d.key === K.device + only).map(async (d) => {
    try { await webpush.sendNotification(d.sub, JSON.stringify({ title, body }), opts); return 1; }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await store.delete(d.key); else console.log("push failed", e.statusCode || e.message); return 0; }
  }));
  return sent.reduce((a, b) => a + b, 0);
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
    // Can't read haha: never guess that machines are down, but say so if it lasts.
    state.fails = (state.fails || 0) + 1;
    if (state.fails >= FAILS_BEFORE_ALERT && !state.failSent) state.failSent = (await notify(store, "Machine check can't reach haha", "The last " + state.fails + " hourly checks failed, so a machine could be down without an alert. Look at sales in the haha app.")) > 0;
    await store.setJSON(K.state, state);
    return { ok: false, error: String(e.message || e) };
  }
  if (state.failSent) await notify(store, "Machine check is working again", "Hourly checks are reading haha sales again.");
  state.fails = 0; state.failSent = false; state.lastOk = now;

  const r = step(await loadTimes(store, now, fresh), now, ruleInputs(settings, state), state.open || {});
  for (const x of r.resumed) {
    const was = state.open[x.key];
    state.history = [...(state.history || []), { id: x.key + "-" + x.since, key: x.key, from: x.since, to: x.until, real: x.key === "all" }].slice(-40);
    if (!was.sent) continue;
    const gap = hrs((x.until - x.since) / HOUR);
    if (x.key === "all") await notify(store, "Sales are back", "First sale " + when(x.until) + ", after " + gap + "." + (x.waiting.length ? " No sale yet from: " + x.waiting.map(name).join(", ") + "." : ""));
    else await notify(store, name(x.key) + " is selling again", "First sale " + when(x.until) + ", after " + gap + ". If it was really down, mark it on the dashboard's Alerts page.");
  }
  state.open = r.open;
  // Anything not yet delivered (just started, or a send that failed earlier) is tried on every run until a phone takes it.
  for (const [key, o] of Object.entries(state.open)) {
    if (o.sent) continue;
    const total = (now - o.since) / HOUR, q = r.checks[key].quiet ?? total;
    const since = "No paid sale since " + when(o.since) + " (" + hrs(q) + (total - q > 0.1 ? ", not counting closed hours or an earlier outage" : "") + ").";
    o.sent = (key === "all"
      ? await notify(store, "All 4 machines may be down", since + " Call the club to check the doors open. haha can show machines online when they don't work.")
      : await notify(store, name(key) + " may be down", since + " Its longest normal gap is " + hrs(o.limit) + ".")) > 0;
  }
  await store.setJSON(K.state, state);
  return { ok: true, down: r.down.map((d) => d.key), resumed: r.resumed.map((d) => d.key), open: Object.keys(state.open) };
}
