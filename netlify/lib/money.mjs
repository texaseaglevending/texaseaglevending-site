// How one saved haha sale turns into money. Used for the daily totals and for the transaction lists, so they always agree.
//   charged  = haha's Grand total (what the customer owed, tax included)
//   short    = charged but never collected (partially paid orders)
//   refunded = given back after the sale
//   kept     = charged - short - refunded  (the dashboard's Sales number)
import { REFUNDS } from "./refunds.mjs";

const r2 = (n) => Math.round(n * 100) / 100;

export function saleMoney(s, refunds = REFUNDS) {
  const charged = r2(Number(s.paid || 0)); // payment tender amount: haha sends the full order total here, even when only part was collected
  // Only partially paid orders use haha's collected amount, so a change to haha's "net" field can't lower normal sales.
  const collected = s.status === "PARTIALLY_PAID" && s.net != null ? r2(Math.min(charged, Math.max(0, Number(s.net)))) : charged;
  const items = s.items || [];
  const flagged = items.filter((i) => i.refund);
  const isRefund = !!s.refund || flagged.length > 0;
  const back = flagged.length ? flagged : isRefund ? items : [];
  const listed = items.reduce((a, i) => a + Number(i.paid || 0), 0);
  const backListed = back.reduce((a, i) => a + Number(i.paid || 0), 0);
  const known = refunds[s.id];
  const guess = s.refund || !listed ? collected : (collected * backListed) / listed;
  const refunded = isRefund ? r2(Math.min(collected, known ?? guess)) : 0;
  // Money kept per item. A refund comes off the refunded items; an item refunded in full no longer counts as sold.
  const lines = items.map((it) => {
    const share = listed ? Number(it.paid || 0) / listed : 1 / (items.length || 1);
    const got = collected * share;
    const off = back.includes(it) ? (backListed ? (refunded * Number(it.paid || 0)) / backListed : refunded / back.length) : 0;
    const kept = Math.max(0, got - off);
    return { it, share, kept, sold: !(off > 0 && kept < 0.005) };
  });
  return { charged, collected, short: r2(charged - collected), refunded, kept: r2(collected - refunded), isRefund, refundSure: !isRefund || known != null, lines };
}

// The same sale with its money worked out, for the dashboard lists.
export const withMoney = (s) => { const { lines, ...m } = saleMoney(s); return { ...s, money: m }; };
