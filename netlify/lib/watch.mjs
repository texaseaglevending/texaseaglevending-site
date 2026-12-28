// "Machine may be down" rules. Pure math on sale times: no haha calls and no storage here, so it can be tested on past sales.
// haha's online status is deliberately not used: machines showed online while their doors would not open.
export const HOUR = 36e5;
export const ALL_HOURS = 17;   // all 4 machines together with no paid sale
export const LOOKBACK_DAYS = 30;
export const LOC = { B101219: "RR", B111755: "RR", B101231: "SA", B111750: "SA" };
export const IDS = Object.keys(LOC);

// Closures that stop the clock for a machine. The all-machines clock stops while either club is closed.
const closuresFor = (key, closures) => closures.filter((c) => key === "all" || c.loc === "all" || c.loc === LOC[key]);

// Hours between two times, leaving out closed hours (overlapping closures are only counted once).
export function openHours(from, to, spans) {
  let ms = Math.max(0, to - from), cursor = from;
  for (const [a, b] of spans.map((c) => [Math.max(from, c.from), Math.min(to, c.to)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const s = Math.max(a, cursor);
    if (b > s) { ms -= b - s; cursor = b; }
  }
  return ms / HOUR;
}

// times: sorted sale times for one machine (or all of them). outages: past gaps that were not normal.
export function check(key, times, now, { closures = [], outages = [] } = {}) {
  // An all-machines outage already had its own alert, so a single machine's clock starts over when sales came back.
  const cl = [...closuresFor(key, closures), ...(key === "all" ? [] : outages.filter((o) => o.key === "all"))];
  const bad = outages.filter((o) => key === "all" || o.key === "all" || o.key === key);
  const past = times.filter((t) => t <= now), last = past.length ? past[past.length - 1] : null;
  const start = now - LOOKBACK_DAYS * 24 * HOUR;
  let longest = 0;
  for (let i = 1; i < past.length; i++) {
    const a = past[i - 1], b = past[i];
    if (b < start || bad.some((o) => a < o.to && b > o.from)) continue;
    longest = Math.max(longest, openHours(a, b, cl));
  }
  const limit = key === "all" ? ALL_HOURS : longest;
  const quiet = last == null ? null : openHours(last, now, cl);
  const closedNow = closuresFor(key, closures).some((c) => c.from <= now && c.to > now);
  return { key, last, quiet, limit, longest, closedNow, down: !closedNow && quiet != null && limit > 0 && (key === "all" ? quiet >= limit : quiet > limit) };
}

// One pass. open = outages already alerted, by key. Returns what to send and the new open list.
//  - one alert when an outage starts, one when sales resume
//  - an all-machines alert takes over from any single-machine alerts; until it ends, single machines stay quiet
export function step(timesByMachine, now, settings, open = {}) {
  const all = IDS.flatMap((m) => timesByMachine[m] || []).sort((a, b) => a - b);
  const next = { ...open }, down = [], resumed = [];
  for (const key of Object.keys(open)) {
    const times = key === "all" ? all : timesByMachine[key] || [];
    const back = times.find((t) => t > open[key].since && t <= now);
    if (back) { resumed.push({ key, since: open[key].since, until: back, limit: open[key].limit }); delete next[key]; }
  }
  const ended = resumed.filter((r) => r.key === "all").map((r) => ({ key: "all", from: r.since, to: r.until }));
  const set = { ...settings, outages: [...(settings.outages || []), ...ended] };
  const checks = { all: check("all", all, now, set) };
  for (const m of IDS) checks[m] = check(m, timesByMachine[m] || [], now, set);
  for (const r of resumed) if (r.key === "all") r.waiting = IDS.filter((m) => !(timesByMachine[m] || []).some((t) => t > r.since && t <= now));
  if (checks.all.down && !next.all) { down.push(checks.all); for (const m of IDS) delete next[m]; } // one outage, one alert
  if (!checks.all.down && !next.all) for (const m of IDS) if (checks[m].down && !next[m]) down.push(checks[m]);
  for (const d of down) next[d.key] = { since: d.last, limit: d.limit, alertedAt: now };
  return { checks, down, resumed, open: next };
}
