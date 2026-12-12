# Proven-Demand Paper Sprint

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Hoshine-yosa/pump-paper-free-20261212/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Hoshine-yosa/pump-paper-free-20261212/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A pumpfun-replay/v2 paper-trading bot (no real funds). It only buys young coins after broad, one-sided buying proves demand — ten-plus distinct buyers in a minute, buy volume at least triple the sells, meaningful real SOL reserves, price not yet run away — then exits mechanically: +40% take-profit, -16% stop, trailing stop, time stop and stale-tape exits (a completed curve takes no orders, so that holding is left to the harness close). Tickets are small and capped by the harness order cap; strict candidates always trade first, and a pace guard adds a smaller, looser tier buying never-traded coins only when breadth falls behind the distinct-coin guardrail. Deterministic NDJSON in/out.

## Run

Node 22, no dependencies: `node main.ts` (image/game entries write to `/output`, or `$MAKEFUN_OUTPUT_DIR` locally; trading bots speak the replay protocol on stdin/stdout).

## License

MIT — see LICENSE.
