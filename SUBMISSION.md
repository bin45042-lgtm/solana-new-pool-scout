# Superteam Earn submission: Solana New-Pool Scout

Track: **Long Tail: AI Agents with CoinGecko Data**. Submissions close 2026-12-15 23:59 UTC.

Text for each form field is below, ready to paste. Links are placeholders until the repo is pushed and Pages is enabled.

---

## Project name
Solana New-Pool Scout

## One-line pitch
An autonomous agent that screens brand-new Solana DEX pools against an editable rule file, rejects the obvious risks with a stated reason for every decision, and writes a daily brief in which every figure links to its CoinGecko or Solana source.

## Links
- Live app: https://bin45042-lgtm.github.io/solana-new-pool-scout/
- GitHub repo: https://github.com/bin45042-lgtm/solana-new-pool-scout
- Demo video (2:32): https://youtu.be/mmxTioeFzt4 (the file is `docs/demo.mp4` in the repo)

## Description
Hundreds of Solana pools open every hour, and most new ones are untradeable within minutes. The mint can still be inflated, holder accounts can be frozen, the pool holds a few dollars, one wallet does all the buying, or the "volume" is a bot churning the same few thousand dollars. Checking each pool by hand takes five browser tabs.

Solana New-Pool Scout does that screening on its own:

1. It pulls pools created 1–6 hours ago from the CoinGecko megafilter.
2. It reads every mint account from Solana mainnet in one batched RPC call.
3. It applies 11 rules from `rules.yaml`: mint and freeze authority revoked, no risky Token-2022 extensions, minimum liquidity and unique buyers, caps on price spikes, volume-to-liquidity churn, developer holding, top-10 holders, and single-wallet buying.
4. It spends extra CoinGecko calls (token info, trades) only on pools that are still alive.

Every pool gets a pass or reject. Each rule writes a log line with the observed value, the threshold, the API path, and the public page to verify it on. Missing data is never treated as safe: each rule declares reject, flag or skip. The next run re-checks the previous run's passes and reports which survived.

The decisions are deterministic and template-written, with no LLM, so every number in the brief is a stored, traceable value. The static dashboard shows:

- the funnel and the reject reasons
- each pass, with source-linked figures
- the re-check
- every decision with its full rule log
- a "Check a pool or token" box that runs the same engine in the browser, from stored evidence or live with the visitor's own CoinGecko key

The agent never trades, holds keys, or signs anything.

## Results from the shipped runs (real data, 4 Dec 2026)
- Run 1 (17:47 UTC): 74 new pools screened, 4 passed, 70 rejected. 33 CoinGecko calls, 1 Solana RPC call.
- Run 2 (18:17 UTC): 76 screened, 4 passed, 72 rejected. 27 CoinGecko calls, 2 RPC calls.
- Re-check: 30 minutes after passing, 3 of run 1's 4 passes still stood. One (Pean / SOL) collapsed: liquidity $29.9k → $1.4k, price −99.4%. It had passed with a visible flag because its holder distribution could not be verified.
- Main primary reasons for rejection in run 2: too few unique buyers (28), liquidity too thin (22), volume far above liquidity (7), top-10 holder concentration (4), one wallet dominating buys (4), freeze authority live (3).
- The on-chain checks caught a Raydium pool whose mint still had a live mint authority, a live freeze authority and a Token-2022 permanent delegate. They also caught three USDT pools with live freeze authorities.

## What role does the CoinGecko API play?
CoinGecko is the agent's eyes on the market. Every market figure the agent decides on comes from the CoinGecko onchain API (Analyst plan, `pro-api.coingecko.com/api/v3/onchain`, header `x-cg-pro-api-key`):

- `GET /onchain/pools/megafilter?networks=solana&pool_created_hour_min=1&pool_created_hour_max=6&sort=h6_trending|reserve_in_usd_desc&include=base_token,quote_token,dex` is the intake. One call returns brand-new Solana pools with reserve, FDV, volume, price change, and buys/sells plus **unique buyers and sellers** per window. These feed the liquidity, buyer-count, spike and churn rules. The age filter and multiple sorts make this one endpoint a ready-made "new pool" feed.
- `GET /onchain/networks/solana/tokens/{address}/info` (survivors only) feeds the honeypot, developer-holding and top-10 holder rules.
- `GET /onchain/networks/solana/pools/{address}/trades` (survivors only) returns the last 300 trades with `tx_from_address`. The agent measures how much buy volume comes from the single largest wallet, which catches fake demand.
- `GET /onchain/networks/solana/pools/multi/{addresses}` re-checks earlier passes (liquidity kept, price change since pass, trades in the last hour).
- `GET /onchain/networks/solana/pools/{address}` and `/tokens/{address}/pools` power `scout check` and the dashboard's live check.

A full run uses about 25–45 calls, and every figure in the brief links to its GeckoTerminal page. The dashboard carries "Data provided by CoinGecko" attribution.

## How does your project use Solana?
Solana mainnet is the agent's source of truth for the hard red flags a price chart can't show:

- **One batched `getMultipleAccounts` call (jsonParsed) per run** reads every candidate mint. The agent parses the SPL Token / Token-2022 mint account: `mintAuthority`, `freezeAuthority`, supply, decimals, and the Token-2022 extension list. It rejects a live mint authority (supply can be inflated), a live freeze authority (holders can be frozen), and risky extensions: permanent delegate, transfer hook, non-zero transfer fee, default-frozen accounts, non-transferable, pausable.
- **Every on-chain verdict is pinned to the RPC context slot**, so anyone can check the decision against the chain state it was made on, with a Solana Explorer link per mint.
- **The watchlist re-check reads the mints again** to confirm no authority came back.
- The scope is Solana DEX pools only (PumpSwap, pump.fun, Raydium, Orca, Meteora, Fluxbeam and others, as returned by CoinGecko's Solana network data).

It is read-only by design: no wallet, no signing, no transactions.

## How to run
```bash
git clone https://github.com/bin45042-lgtm/solana-new-pool-scout && cd solana-new-pool-scout
npm ci
cp .env.example .env        # COINGECKO_API_KEY=..., COINGECKO_PLAN=pro (or demo)
node bin/scout.mjs run      # writes data/briefs/YYYY-MM-DD.{json,md}, data/runs/<run>.json, site/data/
npm run serve               # dashboard on http://localhost:8080
node bin/scout.mjs check <pool-address>   # one pool, every rule line with its source URL
```

## Feedback on the CoinGecko API
- **What worked well:** megafilter is the standout for agents. One call with `networks=solana`, `pool_created_hour_min/max` and a sort replaces polling `new_pools` and stitching pages. Having `buyers`/`sellers`/`unique_traders` per window in the pool record let us apply buyer-count rules with zero extra calls. `pools/multi` (30 per call) makes follow-up re-checks cheap. The `trades` endpoint's `tx_from_address` is exactly what a wallet-concentration check needs.
- **What could be better:**
  - For pools a few hours old, `tokens/{address}/info` often returns no holder distribution, or covers only a handful of holders while `count` is small. Mint and freeze authority also come back as "no"/"yes" strings rather than addresses. A documented "indexed at" timestamp and coverage for holder stats would make them usable for very new tokens.
  - `is_honeypot` was "unknown" for every new Solana token we saw.
  - Megafilter doesn't document its sort keys in one place (we confirmed `h6_trending`, `h24_volume_usd_desc`, `h24_tx_count_desc`, `reserve_in_usd_desc` by trying them).
  - Many PumpSwap pools in the trending sort had a $0.00 reserve with millions in reported volume. A filter or flag for zero-reserve pools would help.
  - A small one: the trades endpoint caps at 300 trades with no cursor, so wallet concentration describes only recent flow.

## Built
From 1 December 2026, for this listing. This is a separate project from our Analytics-track entry (Solana Launchpad Survival Tracker): different question, code and data flow. MIT licensed. Not financial advice.
