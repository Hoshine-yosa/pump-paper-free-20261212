// Proven-Demand Paper Sprint — pumpfun-replay/v2 paper bot (no real funds).
//
// Idea: most new pump.fun coins die quietly; the ones worth a paper trade
// prove demand first. This bot only buys a young coin after a burst of
// broad, one-sided buying (at least ten distinct buyers in a minute, buy
// volume at least triple the sells, real SOL reserves already meaningful,
// price not yet run away), then manages the exit mechanically: take-profit,
// stop-loss, a trailing stop once well in profit, a time stop, and an
// exit if trading goes stale. A completed curve takes no more orders, so
// a holding there is left to the harness close instead of being re-sold
// (and rejected) every batch. Size is small and capped by the harness
// order cap (1% of real reserves): on the dev window, looser filters and
// bigger tickets mostly bought fees and price impact. A pace guard keeps
// the distinct-coin guardrail in reach: strict candidates always trade
// first at full size, and only when none qualify and breadth is behind
// pace does a second, much smaller tier accept quieter, never-traded
// coins — loosening further late in the window if breadth is still short.
//
// Protocol: NDJSON on stdin (hello, batch..., done); one reply per batch on
// stdout echoing its seq. Fully deterministic: candidates are ranked by a
// score with mint as tie-break, and no clock or randomness is consulted.
import { createInterface } from "node:readline";

const SOL = 1_000_000_000;
const P = {
  tp: 0.40, sl: 0.16, trailArm: 0.25, trail: 0.18,
  timeStop: 600, timePnl: 0.08, stale: 400, cooldown: 600,
  minAge: 30, maxAge: 600, minRs: 12, maxRs: 90,
  win: 60, minTrades: 8, minBuyVol: 5, minBuyers: 10,
  ratio: 3.0, minChg: 0.0, maxChg: 0.60, sizeSol: 0.15,
};

type Trade = { slot: number; sol: number; buy: boolean; user: string };
type Coin = {
  vs: number; vt: number; rs: number; born: number; last: number;
  creator: string; complete: boolean; trades: Trade[];
  hist: { slot: number; price: number }[];
};
type Pos = { tokens: bigint; cost: number; slot: number; entry: number; peak: number };

const coins = new Map<string, Coin>();
const held = new Map<string, Pos>();
const coolUntil = new Map<string, number>();
const pendingBuy = new Set<string>();
const pendingSell = new Set<string>();
const lastBuyTry = new Map<string, number>();  // mint -> slot of last buy order sent
const lastSellTry = new Map<string, number>(); // mint -> slot of last sell order sent
const roundTripped = new Set<string>();
let cash = 10 * SOL;
let maxOpen = 5, maxOrderBps = 100, maxOrders = 16;
let firstSlot = -1, orderSeq = 0, batchCount = 0;

const price = (c: Coin) => (c.vt > 0 ? c.vs / c.vt : 0);

function noteTrade(e: any, slot: number) {
  let c = coins.get(e.mint);
  if (!c) {
    c = { vs: 0, vt: 0, rs: 0, born: slot, last: slot, creator: e.creator ?? "",
          complete: false, trades: [], hist: [] };
    coins.set(e.mint, c);
  }
  c.vs = Number(e.virtual_sol_reserves ?? e.virtual_quote_reserves ?? c.vs);
  c.vt = Number(e.virtual_token_reserves ?? c.vt);
  c.rs = Number(e.real_sol_reserves ?? e.real_quote_reserves ?? c.rs);
  c.last = slot;
  c.trades.push({ slot, sol: Number(e.sol_amount ?? e.quote_amount ?? 0),
                  buy: !!e.is_buy, user: String(e.user ?? "") });
  if (c.trades.length > 400) c.trades.splice(0, c.trades.length - 300);
  const p = price(c);
  if (p > 0 && (c.hist.length === 0 || slot - c.hist[c.hist.length - 1].slot >= 10)) {
    c.hist.push({ slot, price: p });
    if (c.hist.length > 300) c.hist.splice(0, c.hist.length - 200);
  }
}

function decide(slot: number): any[] {
  const orders: any[] = [];
  // ---- exits first: risk rules are not negotiable ----
  for (const [mint, pos] of held) {
    const c = coins.get(mint);
    // A completed curve rejects every order; leave that holding to the
    // harness close instead of re-selling it (rejected) every batch.
    if (!c || c.complete || pendingSell.has(mint)) continue;
    const p = price(c);
    if (p > pos.peak) pos.peak = p;
    const value = Number(pos.tokens) * p * 0.9875;
    const pnl = pos.cost > 0 ? value / pos.cost - 1 : 0;
    const age = slot - pos.slot;
    const exit =
      pnl >= P.tp || pnl <= -P.sl ||
      (pos.entry > 0 && pos.peak / pos.entry - 1 >= P.trailArm && p < pos.peak * (1 - P.trail)) ||
      (age > P.timeStop && pnl < P.timePnl) ||
      slot - c.last > P.stale;
    // A failed/rejected sell is retried after a short pause, not on the
    // very next batch: instant retries mostly pay another tx fee into
    // the same stale tape.
    if (exit && orders.length < maxOrders && slot - (lastSellTry.get(mint) ?? -99) >= 10) {
      orders.push({ side: "sell", client_id: `s${orderSeq++}`, mint,
                    token_amount: pos.tokens.toString(), max_slippage_bps: 1500 });
      pendingSell.add(mint);
      lastSellTry.set(mint, slot);
    }
  }
  // ---- entries ----
  // Holdings on completed curves no longer take a trading slot.
  let liveHeld = 0;
  for (const mint of held.keys()) if (!coins.get(mint)?.complete) liveHeld++;
  const room = maxOpen - liveHeld - pendingBuy.size;
  if (room <= 0 || orders.length >= maxOrders) return orders;
  // Pace guard: aim for roughly one distinct round trip per 1800 slots
  // (the guardrail wants 20 distinct coins; 24 leaves headroom). Strict
  // candidates always trade first at full size; the loose tier below is
  // only a breadth filler for when none qualify and pace is behind.
  const elapsed = firstSlot >= 0 ? slot - firstSlot : 0;
  const breadth = roundTripped.size + liveHeld;
  const behind = breadth < Math.min(24, elapsed / 1800);
  // Late and still short of the guardrail: loosen the filler further
  // rather than finish the window non-compliant.
  const urgent = elapsed > 36000 && breadth < 20;

  type Tier = { minBuyVol: number; minRs: number; maxAge: number; minBuyers: number;
                ratio: number; minTrades: number; sizeSol: number; freshOnly: boolean };
  const scan = (tier: Tier) => {
    const cands: { score: number; mint: string; c: Coin }[] = [];
    for (const [mint, c] of coins) {
      if (held.has(mint) || pendingBuy.has(mint) || c.complete) continue;
      if (tier.freshOnly && roundTripped.has(mint)) continue; // breadth means new coins
      if (slot < (coolUntil.get(mint) ?? 0)) continue;
      if (slot - (lastBuyTry.get(mint) ?? -999) < 40) continue; // no retry spam after a failed buy
      const age = slot - c.born;
      if (age < P.minAge || age > tier.maxAge) continue;
      const rs = c.rs / SOL;
      if (rs < tier.minRs || rs > P.maxRs) continue;
      if (slot - c.last > 60) continue;
      let bv = 0, sv = 0, n = 0, creatorDump = false;
      const buyers = new Set<string>();
      // Tape is chronological; walk it backwards and stop at the window edge.
      for (let i = c.trades.length - 1; i >= 0; i--) {
        const t = c.trades[i];
        if (slot - t.slot > P.win) break;
        n++;
        if (t.buy) { bv += t.sol; buyers.add(t.user); }
        else {
          sv += t.sol;
          if (t.user === c.creator && t.sol > 0.3 * SOL) creatorDump = true;
        }
      }
      if (n < tier.minTrades || creatorDump) continue;
      const bvSol = bv / SOL, svSol = sv / SOL;
      if (bvSol < tier.minBuyVol || buyers.size < tier.minBuyers) continue;
      if (bvSol < tier.ratio * Math.max(svSol, 0.01)) continue;
      let past = 0;
      for (const h of c.hist) if (slot - h.slot >= P.win * 0.7) past = h.price;
      if (!past) continue;
      const chg = price(c) / past - 1;
      if (chg < P.minChg || chg > P.maxChg) continue;
      const score = (bvSol * Math.log1p(buyers.size) * (1 + Math.min(chg, 1))) / (1 + svSol);
      cands.push({ score, mint, c });
    }
    cands.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
    return cands;
  };
  const buyFrom = (tier: Tier, maxNew: number) => {
    let bought = 0;
    // Walk the ranked list until the slots are filled: a top candidate
    // whose reserve cap makes the ticket too small must not waste a slot.
    for (const { mint, c } of scan(tier)) {
      if (bought >= maxNew || orders.length >= maxOrders) break;
      const capByReserve = c.rs * (maxOrderBps / 10000) * 0.9;
      const size = Math.floor(Math.min(tier.sizeSol * SOL, capByReserve, cash * 0.10));
      if (size < 15_000_000) continue;
      orders.push({ side: "buy", client_id: `b${orderSeq++}`, mint,
                    quote_lamports: String(size), max_slippage_bps: 1200 });
      pendingBuy.add(mint);
      lastBuyTry.set(mint, slot);
      bought++;
    }
    return bought;
  };
  const strict: Tier = { minBuyVol: P.minBuyVol, minRs: P.minRs, maxAge: P.maxAge,
    minBuyers: P.minBuyers, ratio: P.ratio, minTrades: P.minTrades,
    sizeSol: P.sizeSol, freshOnly: false };
  if (buyFrom(strict, Math.min(2, room)) === 0 && behind) {
    buyFrom(urgent
      ? { minBuyVol: 0.2, minRs: 0.8, maxAge: 3600, minBuyers: 2, ratio: 1.05,
          minTrades: 3, sizeSol: 0.05, freshOnly: true }
      : { minBuyVol: 0.35, minRs: 1.2, maxAge: 2400, minBuyers: 3, ratio: 1.15,
          minTrades: 4, sizeSol: 0.06, freshOnly: true },
      Math.min(2, room));
  }
  return orders;
}

function prune(slot: number) {
  for (const [mint, c] of coins) {
    if (!held.has(mint) && slot - c.last > 3000 && slot - c.born > 3000) coins.delete(mint);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg: any;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === "hello") {
    cash = Number(msg.capital?.lamports ?? cash);
    maxOpen = msg.caps?.max_open_positions ?? maxOpen;
    maxOrderBps = msg.caps?.max_order_bps_of_real_reserve ?? maxOrderBps;
    maxOrders = msg.caps?.max_orders_per_batch ?? maxOrders;
    return;
  }
  if (msg.type !== "batch") return;
  const slot = Number(msg.slot ?? 0);
  if (firstSlot < 0) firstSlot = slot;
  batchCount++;
  for (const e of msg.events ?? []) {
    if (e.event === "CreateEvent") {
      if (!coins.has(e.mint)) {
        coins.set(e.mint, {
          vs: Number(e.virtual_sol_reserves ?? e.virtual_quote_reserves ?? 0),
          vt: Number(e.virtual_token_reserves ?? 0), rs: 0,
          born: slot, last: slot, creator: e.creator ?? "",
          complete: false, trades: [], hist: [],
        });
      }
    } else if (e.event === "CompleteEvent") {
      const c = coins.get(e.mint);
      if (c) c.complete = true;
    } else if (e.event === "TradeEvent") {
      noteTrade(e, slot);
    }
  }
  for (const m of msg.marks ?? []) {
    const c = coins.get(m.mint);
    if (c) {
      c.vs = Number(m.virtual_quote_reserves ?? c.vs);
      c.vt = Number(m.virtual_token_reserves ?? c.vt);
      c.rs = Number(m.real_quote_reserves ?? c.rs);
    }
  }
  for (const f of msg.fills ?? []) {
    if (f.side === "buy") pendingBuy.delete(f.mint);
    if (f.side === "sell") pendingSell.delete(f.mint);
    if (f.status === "filled" && f.side === "sell") {
      held.delete(f.mint);
      roundTripped.add(f.mint);
      coolUntil.set(f.mint, slot + P.cooldown);
    }
  }
  if (msg.account) {
    cash = Number(msg.account.cash_lamports ?? cash);
    const seen = new Set<string>();
    for (const p of msg.account.positions ?? []) {
      seen.add(p.mint);
      const prev = held.get(p.mint);
      const c = coins.get(p.mint);
      if (!prev) {
        // True entry price from what was paid, not the (already moved)
        // mark on the batch the position first shows up in the account.
        const tokens = BigInt(p.token_amount);
        const entry = tokens > 0n ? Number(p.cost_lamports) / Number(tokens)
                                   : (c ? price(c) : 0);
        held.set(p.mint, { tokens, cost: Number(p.cost_lamports),
                           slot, entry, peak: Math.max(entry, c ? price(c) : 0) });
      } else {
        prev.tokens = BigInt(p.token_amount);
        prev.cost = Number(p.cost_lamports);
      }
    }
    for (const mint of [...held.keys()]) if (!seen.has(mint)) held.delete(mint);
  }
  if (batchCount % 500 === 0) prune(slot);
  const orders = decide(slot);
  process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
});
