// Actual dollars refunded per order, read from haha's Order details.
// haha's API flags refunded items but does not say how much was given back, so confirmed amounts are kept here.
// After adding an order older than 35 days, bump AGG_VERSION in refresh.mjs so its day is reworked.
// A refunded order that is not listed is counted at the full price of its refunded items and marked "amount to confirm" on the dashboard.
export const REFUNDS = {
  "26121607195958032310": 2.0, // 12/16/2026 Neuro gum, part of $4.00
  "26082617541353975410": 0.5, // 8/26/2026 Genius Gourmet, part of $4.50
  "26072801240755535799": 3.0, // 7/27/2026 Cheers, part of $5.00
  "25093021560654100565": 2.0, // Sept 2025: five full refunds
  "25093021520755575398": 2.5,
  "25093021465410150985": 4.0,
  "25092717205555985751": 2.5,
  "25092616445998501025": 2.5,
};
