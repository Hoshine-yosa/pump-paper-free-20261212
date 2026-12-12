// Proven-Demand Paper Sprint — pumpfun-replay/v2 paper bot (no real funds).
//
// Idea: most new pump.fun coins die quietly; the ones worth a paper trade
// prove demand first. This bot only buys a young coin after a burst of
// broad, one-sided buying (many distinct buyers, buy volume dwarfing sells,
// real SOL reserves already meaningful), then manages the exit mechanically:
// take-profit, stop-loss, a trailing stop once well in profit, a time stop,
// and an immediate exit if the curve completes or trading goes stale.
// Position size is capped by the harness order cap (1% of real reserves)
// and by a fixed fraction of cash, so one bad coin cannot sink the book.
// A pace guard relaxes the entry filters (at much smaller size) if the
// count of distinct round-tripped coins falls behind the guardrail pace.
//
// Protocol: NDJSON on stdin (hello, batch..., done); one reply per batch on
// stdout echoing its seq. Fully deterministic: candidates are ranked by a
// score with mint as tie-break, and no clock or randomness is consulted.
import { createInterface } from "node:readline";

const SOL = 1_000_000_000;
const P = {
  tp: 0.40, sl: 0.16, trailArm: 0.25, trail: 0.18,
  timeStop: 600, timePnl: 0.08, stale: 400, cooldown: 600,
  minAge: 30, maxAge: 600, minRs: 8, maxRs: 90,
  win: 60, minTrades: 8, minBuyVol: 2.5, minBuyers: 6,
  ratio: 1.8, minChg: 0.0, maxChg: 0.90, sizeSol: 0.30,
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
    if (!c || pendingSell.has(mint)) continue;
    const p = price(c);
    if (p > pos.peak) pos.peak = p;
    const value = Number(pos.tokens) * p * 0.9875;
    const pnl = pos.cost > 0 ? value / pos.cost - 1 : 0;
    const age = slot - pos.slot;
    const exit =
      c.complete || pnl >= P.tp || pnl <= -P.sl ||
      (pos.entry > 0 && pos.peak / pos.entry - 1 >= P.trailArm && p < pos.peak * (1 - P.trail)) ||
      (age > P.timeStop && pnl < P.timePnl) ||
      slot - c.last > P.stale;
    if (exit && orders.length < maxOrders) {
      orders.push({ side: "sell", client_id: `s${orderSeq++}`, mint,
                    token_amount: pos.tokens.toString(), max_slippage_bps: 1500 });
      pendingSell.add(mint);
    }
  }
  // ---- entries ----
  const room = maxOpen - held.size - pendingBuy.size;
  if (room <= 0 || orders.length >= maxOrders) return orders;
  // Pace guard: aim for roughly one distinct round trip per 1800 slots;
  // if behind, loosen filters and trade small just to keep breadth.
  const elapsed = firstSlot >= 0 ? slot - firstSlot : 0;
  const behind = roundTripped.size + held.size < Math.min(24, elapsed / 1800);
  const minBuyVol = behind ? 0.35 : P.minBuyVol;
  const minRs = behind ? 1.2 : P.minRs;
  const maxAge = behind ? 2400 : P.maxAge;
  const minBuyers = behind ? 3 : P.minBuyers;
  const ratio = behind ? 1.15 : P.ratio;
  const minTrades = behind ? 4 : P.minTrades;
  const sizeCap = (behind ? 0.08 : P.sizeSol) * SOL;

  const cands: { score: number; mint: string; c: Coin }[] = [];
  for (const [mint, c] of coins) {
    if (held.has(mint) || pendingBuy.has(mint) || c.complete) continue;
    if (slot < (coolUntil.get(mint) ?? 0)) continue;
    const age = slot - c.born;
    if (age < P.minAge || age > maxAge) continue;
    const rs = c.rs / SOL;
    if (rs < minRs || rs > P.maxRs) continue;
    if (slot - c.last > 60) continue;
    let bv = 0, sv = 0, n = 0, creatorDump = false;
    const buyers = new Set<string>();
    for (const t of c.trades) {
      if (slot - t.slot > P.win) continue;
      n++;
      if (t.buy) { bv += t.sol; buyers.add(t.user); }
      else {
        sv += t.sol;
        if (t.user === c.creator && t.sol > 0.3 * SOL) creatorDump = true;
      }
    }
    if (n < minTrades || creatorDump) continue;
    const bvSol = bv / SOL, svSol = sv / SOL;
    if (bvSol < minBuyVol || buyers.size < minBuyers) continue;
    if (bvSol < ratio * Math.max(svSol, 0.01)) continue;
    let past = 0;
    for (const h of c.hist) if (slot - h.slot >= P.win * 0.7) past = h.price;
    if (!past) continue;
    const chg = price(c) / past - 1;
    if (chg < P.minChg || chg > P.maxChg) continue;
    const score = (bvSol * Math.log1p(buyers.size) * (1 + Math.min(chg, 1))) / (1 + svSol);
    cands.push({ score, mint, c });
  }
  cands.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
  for (const { mint, c } of cands.slice(0, Math.min(2, room))) {
    if (orders.length >= maxOrders) break;
    const capByReserve = c.rs * (maxOrderBps / 10000) * 0.9;
    const size = Math.floor(Math.min(sizeCap, capByReserve, cash * 0.10));
    if (size < 15_000_000) continue;
    orders.push({ side: "buy", client_id: `b${orderSeq++}`, mint,
                  quote_lamports: String(size), max_slippage_bps: 1200 });
    pendingBuy.add(mint);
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
        const entry = c ? price(c) : 0;
        held.set(p.mint, { tokens: BigInt(p.token_amount), cost: Number(p.cost_lamports),
                           slot, entry, peak: entry });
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
