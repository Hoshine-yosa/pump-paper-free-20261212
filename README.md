# Proven-Demand Paper Sprint

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Hoshine-yosa/pump-paper-free-20261212/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Hoshine-yosa/pump-paper-free-20261212/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A pumpfun-replay/v2 paper-trading bot (no real funds). It only buys young coins after broad, one-sided buying proves demand — many distinct buyers, buy volume dwarfing sells, meaningful real SOL reserves — then exits mechanically: +40% take-profit, -16% stop, trailing stop, time stop, stale-tape and curve-complete exits. Size is capped by the harness order cap and a fraction of cash; a pace guard loosens filters at small size to keep distinct round trips ahead of the guardrail. Deterministic NDJSON in/out.

## Run

Node 22, no dependencies: `node main.ts` (image/game entries write to `/output`, or `$MAKEFUN_OUTPUT_DIR` locally; trading bots speak the replay protocol on stdin/stdout).

## License

MIT — see LICENSE.
