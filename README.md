# Solana New-Pool Scout

**An autonomous agent that screens brand-new Solana DEX pools against a rule file you can edit, drops the obvious risks with a stated reason for every decision, and writes a short daily brief in which every figure links to its source.**

Live dashboard: https://bin45042-lgtm.github.io/solana-new-pool-scout/ · Demo video: https://youtu.be/mmxTioeFzt4

Hundreds of Solana pools open every hour. Most new ones are untradeable within minutes: the mint can still be inflated, holder accounts can be frozen, liquidity is a few dollars, one wallet is doing all the buying, or "volume" is a bot churning the same few thousand dollars. Checking each by hand means five browser tabs per pool. The scout does that screening on its own, the same way every time, and shows its work.

![Dashboard: headline, funnel and reject reasons](docs/screenshots/1-brief-funnel.png)

## What it does

```
scout run
  1. intake     CoinGecko /onchain/pools/megafilter: Solana pools created 1-6 h ago,
                two lenses (h6_trending + reserve_in_usd_desc), de-duplicated
  2. solana     ONE batched Solana RPC getMultipleAccounts(jsonParsed) for every mint:
                mint authority, freeze authority, Token-2022 extensions, at a recorded slot
  3. market     liquidity, unique buyers, price spike, volume / liquidity (from the pool record)
  4. token      CoinGecko token info for survivors: honeypot flag, developer holding, top-10 holders
  5. flow       CoinGecko pool trades for survivors: share of buy volume from the single largest wallet
  6. decide     pass / reject per pool, with one log line per rule (value, threshold, source)
  7. re-check   revisit the previous run's passes: liquidity kept? price held? authorities still null?
  8. write      data/runs/<run>.json (full decision log), data/briefs/YYYY-MM-DD.{json,md}, site/data/
```

The agent never trades, never holds keys, never signs or sends a transaction. It reads public data and decides.

## Quick start

Requires Node 20+.

```bash
git clone https://github.com/bin45042-lgtm/solana-new-pool-scout
cd solana-new-pool-scout
npm ci
cp .env.example .env          # put your CoinGecko API key in COINGECKO_API_KEY
node bin/scout.mjs run        # screen, re-check, write the brief (~30 CoinGecko calls)
npm run serve                 # dashboard on http://localhost:8080
```

Other commands:

| Command | What it does |
|---|---|
| `node bin/scout.mjs run [--no-recheck]` | Full agent run. Writes `data/briefs/YYYY-MM-DD.json` + `.md`, `data/runs/<run>.json`, and the dashboard data in `site/data/`. |
| `node bin/scout.mjs check <pool-address>` | Apply the rules to one pool right now and print every rule line with its source URL. |
| `node bin/scout.mjs recheck` | Re-check the latest run's passes without screening new pools. |
| `node bin/scout.mjs replay [run-id]` | Re-apply the current `rules.yaml` to the facts stored in a run log (zero API calls), to see what a threshold change would have done. |
| `node bin/scout.mjs build-site` | Copy the rule engine and rules into `site/` (done automatically by `run`). |

`.env` keys (see `.env.example`): `COINGECKO_API_KEY`, `COINGECKO_PLAN` (`pro` for Analyst/Lite/Pro keys, `demo` for Demo keys), `SOLANA_RPC_URL` (the free public endpoint is enough). `.env` is git-ignored; no key is ever written to the repo, the run logs or the site.

## How the agent decides

All thresholds live in [`rules.yaml`](rules.yaml). Edit a number and re-run; the brief and the dashboard follow. The engine ([`src/engine.mjs`](src/engine.mjs)) is pure and deterministic: no LLM, no randomness, so the same facts always give the same verdict, and every sentence in the brief is generated from a stored value.

| Stage | Rule (`id`) | Default | Data | If data is missing |
|---|---|---|---|---|
| solana | Mint authority must be revoked (`mint_authority_revoked`) | null on-chain | Solana RPC | reject |
| solana | Freeze authority must be revoked (`freeze_authority_revoked`) | null on-chain | Solana RPC | reject |
| solana | No risky Token-2022 extension (`no_risky_token2022_extensions`) | permanentDelegate, transferHook, transfer fee > 0, default-frozen, non-transferable, pausable | Solana RPC | reject |
| market | Minimum liquidity (`min_liquidity`) | \$20,000 reserve | CoinGecko pool | reject |
| market | Minimum unique buyers (`min_unique_buyers`) | 100 buyers in 24 h | CoinGecko pool | reject |
| market | No extreme early spike (`max_price_spike`) | ≤ +1,000 % (max of h1/h6/h24) | CoinGecko pool | flag |
| market | Volume vs liquidity (`max_volume_to_liquidity`) | ≤ 50× (churn / wash pattern) | CoinGecko pool | flag |
| token | Not a honeypot (`not_honeypot`) | `is_honeypot` ≠ yes | CoinGecko token info | skip |
| token | Developer holding (`max_dev_holding`) | ≤ 20 % | CoinGecko token info | flag |
| token | Top-10 holder concentration (`max_top10_holders`) | ≤ 50 %, only when ≥ 50 holders are indexed | CoinGecko token info | flag |
| flow | Single-wallet buying (`max_single_wallet_buys`) | largest buyer ≤ 20 % of buy volume (≥ 30 trades) | CoinGecko trades | flag |

How a verdict is formed:

- Rules run in file order. A pool is **rejected** if any evaluated rule fails; the **first** failing rule is the primary reason, the others are listed too.
- Missing data is never silently treated as safe. Each rule declares `on_missing`: `reject` (can't verify, so don't pass), `flag` (pass, but show a visible warning) or `skip`.
- Cost control is part of the decision: the solana and market stages run on every candidate (one batched RPC read + data that came with intake). The paid per-pool calls (token info, trades) run only for pools still alive, and rules that were not reached are logged as `not_run` instead of being guessed.
- Every rule line stores the observed value, the threshold, the API path that produced it, the public page to verify it on (GeckoTerminal pool/token page, Solana Explorer or Solscan) and the time or slot it was read at.

The watchlist re-check (`rules.yaml → recheck`) revisits the previous run's passes with `/onchain/networks/solana/pools/multi/{addresses}` and a fresh mint read, and marks each `survived` or `faded` (liquidity below 50 % of pass time, price down more than 70 %, an authority live again, or no trade in the last hour).

![Every decision with its reasons, expanded decision log with sources](docs/screenshots/2-decisions.png)

## How the CoinGecko API is used

All market data comes from the CoinGecko onchain (GeckoTerminal) endpoints, called from [`src/clients.mjs`](src/clients.mjs) with the `x-cg-pro-api-key` header (or `x-cg-demo-api-key` for Demo keys):

| Endpoint | Used for | Calls per run |
|---|---|---|
| `GET /onchain/pools/megafilter?networks=solana&pool_created_hour_min=1&pool_created_hour_max=6&sort=…&include=base_token,quote_token,dex` | Intake: brand-new Solana pools with reserve, FDV, volume, price change, buys/sells and **unique buyers/sellers** per window | 4 (2 sorts × 2 pages) |
| `GET /onchain/networks/solana/tokens/{address}/info` | Honeypot flag, developer holding %, holder count and top-10 distribution | 1 per surviving token |
| `GET /onchain/networks/solana/pools/{address}/trades` | Last 300 trades with `tx_from_address`: who is actually doing the buying | 1 per surviving pool |
| `GET /onchain/networks/solana/pools/multi/{addresses}` | Watchlist re-check of earlier passes | 1 per 30 passes |
| `GET /onchain/networks/solana/pools/{address}` and `/tokens/{address}/pools` | `scout check` and the dashboard's live "Check a pool" box | 1–4 per check |

A full run uses about 25–45 CoinGecko calls (the two shipped runs used 33 and 27, including the re-check). The dashboard's "Check a pool or token" box runs the same engine in the browser: addresses from the latest run are answered from stored evidence; any other address is fetched live from the keyless GeckoTerminal public API, or from the CoinGecko API with the visitor's own Demo or Pro key (kept in the browser tab only).

## How Solana is used

- **Mint account truth, straight from mainnet.** One `getMultipleAccounts` call with `jsonParsed` encoding reads every candidate mint in a batch (up to 100 per request). The agent parses the SPL Token / Token-2022 mint: `mintAuthority`, `freezeAuthority`, `supply`, `decimals`, and the Token-2022 extension list (permanent delegate, transfer hook, transfer fee config, default account state, non-transferable, pausable). These are the hard, on-chain red flags that a price chart can't show.
- **Pinned to a slot.** Each read records the RPC context slot, so a verdict can be checked against the chain state it was made on.
- **Re-verified later.** The re-check reads the mints again to confirm no authority came back.
- **Explorer links for every on-chain figure** (Solana Explorer for mints, Solscan for wallets and holders).

Nothing is signed or sent; the agent is read-only.

## The daily brief

`data/briefs/YYYY-MM-DD.md` is template-generated from the run log: headline, funnel, reject reasons, each passed pool with every number as a link (liquidity, volume, buyers, price change → GeckoTerminal pool page; authorities → Solana Explorer; largest buyer → Solscan wallet), the re-check, and a table of every rejected pool with its primary reason. `data/briefs/YYYY-MM-DD.json` is the machine-readable version; the full evidence is in `data/runs/<run-id>.json`.

![Passed pools, watchlist re-check](docs/screenshots/3-passed-recheck.png)

## Results shipped in this repo

These are real runs made on 4 December 2026 with the default rules (see `data/runs/` and `data/briefs/2026-12-04.md`):

| | Run `2026-12-04T1747Z` (17:47 UTC) | Run `2026-12-04T1817Z` (18:17 UTC) |
|---|---:|---:|
| New pools screened | 74 | 76 |
| Passed every rule | 4 (1 with a flag) | 4 (2 with flags) |
| Rejected | 70 | 72 |
| Pass on-chain mint checks | 70 | 72 |
| Pass market checks | 19 | 14 |
| Pass token checks | 10 | 8 |
| CoinGecko API calls | 33 | 27 |
| Solana RPC calls | 1 (slot 477463058) | 2 (slot 477471568) |

Rejections by primary reason, run 1: too few unique buyers 24; liquidity too thin 20; volume far exceeds liquidity (churn / wash pattern) 6; one wallet dominates buying 6; top-10 holders concentration 5; developer wallet holds too much 4; freeze authority live 3; extreme early price spike 1; mint authority still live 1.
Rejections by primary reason, run 2: too few unique buyers 28; liquidity too thin 22; volume far exceeds liquidity (churn / wash pattern) 7; top-10 holders concentration 4; one wallet dominates buying 4; freeze authority live 3; developer wallet holds too much 2; extreme early price spike 1; mint authority still live 1.

What the runs found:

- **The watchlist re-check caught a collapse.** Run 2 revisited run 1's 4 passes 30 minutes later: 3 survived; **Pean / SOL** faded, liquidity \$29.9k → \$1.4k and price −99.4%. It had passed with a visible flag: its holder distribution could not be verified.
- **On-chain checks catch what charts don't.** RBLX / Huss (Raydium) still had a live mint authority, a live freeze authority, and a Token-2022 permanent delegate plus pausable config. AEKY / USDT and two USRD / USDT pools had live freeze authorities.
- **Suspicious depth.** A cluster of 15 Fluxbeam pools each showed \$792k–\$798k of "liquidity" with only 20–22 unique buyers. They were rejected on buyer count.
- **Churn-like volume.** Several "trending" PumpSwap pools traded 50–127× their liquidity in a few hours (for example ACR / SOL: \$18.7M 24h volume on a \$147k reserve, 127×). Many copycat pools of the same tickers had \$0.00 reserve.
- **One wallet buying.** In two Raydium CLMM pools the same wallet accounted for ~100% of recent buy volume (for example \$1.78M of \$1.78M across 135 trades).


## Dashboard

`site/` is a static site (no build step) deployed by [`.github/workflows/pages.yml`](.github/workflows/pages.yml). It shows the latest brief, a run selector, the pass/reject funnel, reject reasons (primary vs. any), the passed pools with source-linked figures and decision logs, the watchlist re-check, every decision with an expandable rule log, the active rules, and the "Check a pool or token" box.

![Rules and the live Check a pool box](docs/screenshots/4-rules-check.png)

## Running it on a schedule

[`.github/workflows/scout.yml`](.github/workflows/scout.yml) runs `scout run` daily, commits the new brief and data, and redeploys Pages. It is guarded and off by default:

1. Add the repository secret `COINGECKO_API_KEY` (and optionally `SOLANA_RPC_URL`).
2. Set the repository variable `SCOUT_SCHEDULE_ENABLED=true` to turn on the daily cron. Without it only manual "Run workflow" runs happen, and without the secret the job exits without calling anything.

## Repository layout

```
bin/scout.mjs          CLI: run, check, recheck, replay, build-site
src/agent.mjs          intake -> stages -> decisions -> re-check
src/engine.mjs         pure rule engine + normalisers (also served to the browser)
src/clients.mjs        CoinGecko + Solana RPC clients, .env loader
src/brief.mjs          brief (JSON + Markdown) and dashboard data writer
rules.yaml             editable thresholds
data/runs/             full decision logs (facts + every rule line + sources)
data/briefs/           daily briefs
site/                  static dashboard (GitHub Pages)
tools/                 screenshot / demo video tooling (Playwright + ffmpeg)
```

## Limitations

- CoinGecko's holder statistics for tokens a few hours old are often incomplete, so the top-10 rule only applies when at least 50 holders are indexed; otherwise it shows a flag rather than a verdict.
- The trades endpoint returns the most recent 300 trades, so the single-wallet rule describes recent buying, not the whole life of the pool.
- Intake is the top of two megafilter sorts, not every new pool on Solana; the window, sorts and page count are in `rules.yaml`.
- The scout flags risk; a pass is not a recommendation to buy.

## Built from 1 December 2026

This project was written from scratch for the Superteam Earn "Long Tail: AI Agents with CoinGecko Data" listing, starting 1 December 2026. It is a separate project from the same author's Analytics-track entry (Solana Launchpad Survival Tracker): different question, different code, different data flow.

## Attribution

Data provided by [CoinGecko](https://www.coingecko.com/en/api) — onchain DEX data via the CoinGecko API and [GeckoTerminal](https://www.geckoterminal.com). On-chain account data from Solana mainnet RPC. Explorer links go to [Solana Explorer](https://explorer.solana.com) and [Solscan](https://solscan.io).

## License

MIT, see [LICENSE](LICENSE).
