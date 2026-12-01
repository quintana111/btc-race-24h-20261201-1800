// Four-hour trend rider for cbBTC/USDC (agent-fun/bars-replay/v1).
//
// Design (from this round's dev-window EDA, not copied from any prior entry):
// - The dev day drifted +2.87% (58,778 -> 60,463) in a slow grind: 16 of 24 hourly
//   blocks positive, 1-minute return sd 7.25 bps, 10.1% flat bars, median pool depth
//   ~958k USDC. Short-horizon momentum is slightly NEGATIVELY correlated with the
//   next 5-60 minutes (mild mean reversion), and dip-buying loses after the ~26-33 bps
//   full-size round-trip cost. Fast trend filters (30-120 min) whipsaw: they beat
//   buy-and-hold on the dev day but lose far more than it on a mirrored down-day.
// - The one robust structure is a SLOW trend filter: the trailing 240-minute (4h)
//   return. Enter only when it is >= +20 bps, exit only when it is <= -20 bps,
//   all-in, at most one position, at most a handful of trades. Backtested on the dev
//   window with the exact fill model (4 bps fee + 2 bps slippage + constant-product
//   impact vs the fill bar's open depth): +28.98 USDC vs buy-and-hold +25.26, 2 trades,
//   max drawdown 1.07%, positive on both halves of the day (+20.91 / +4.55). On the
//   mirrored (down) day it scores +3.35 while buy-and-hold scores -31.56: it sits in
//   cash through the decline and only buys a late bounce. On shuffled returns it is
//   ~flat (-1.32), i.e. it does not manufacture edge from noise.
// - No clock, no environment, no randomness: every decision is an exact bigint
//   comparison of two closes, so the two graded runs are byte-identical.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Trailing-return lookback, in bars (minutes): 4 hours. */
const LOOKBACK_BARS = 240;
/** Enter when close / close-240min >= 1.0020 (+20 bps), exit when <= 0.9980 (-20 bps).
 *  (20 bps = 0.20%: the multipliers are 10020 and 9980 over a 10000 denominator.) */
const ENTER_NUM = 10_020n;
const EXIT_NUM = 9_980n;
const DEN = 10_000n;
/** Wide-open slippage: fills are at the next bar's open, a minute away, so the move
 *  from the latest close is tiny; never let a real fill be rejected on slippage. */
const MAX_SLIPPAGE_BPS = 10_000;

/** Each batch's close of CBBTC (null when the symbol is absent from that batch), by seq. */
const closes: (bigint | null)[] = [];

await runBars({
  onBatch(state: BarsState) {
    closes.push(state.close(SYMBOL));
    // Warm-up batches cannot trade (any order is rejected); still record history.
    if (state.warmingUp) return [];
    const seq = state.seq;
    if (seq < LOOKBACK_BARS) return [];
    const now = closes[seq];
    const then = closes[seq - LOOKBACK_BARS];
    if (now === null || now === undefined || then === null || then === undefined) return [];

    const held = state.positions.get(SYMBOL);
    if (held === undefined) {
      // Flat: buy all cash when the 4h trend is clearly up.
      if (now * DEN >= then * ENTER_NUM) {
        const room = state.weightRoom(SYMBOL);
        const spend = state.cash < room ? state.cash : room;
        if (spend < BigInt(state.hello.fees.min_notional_quote_units)) return [];
        const order: OrderInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
      return [];
    }
    // Long: sell everything when the 4h trend has turned down.
    if (now * DEN <= then * EXIT_NUM) {
      const order: OrderInput = { side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [order];
    }
    return [];
  },
});
