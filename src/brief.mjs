// Writes the run log, the daily brief (JSON + Markdown) and the dashboard data.
// The Markdown brief is template-driven: every figure is a link to the page
// that shows it (GeckoTerminal by Coingecko for market data, Solana Explorer /
// Solscan for on-chain data).
import fs from 'node:fs';
import path from 'node:path';
import { links, fmt } from './engine.mjs';

const ATTR = 'Data provided by [CoinGecko](https://www.coingecko.com/en/api) (onchain DEX data via the CoinGecko API / GeckoTerminal) and Solana mainnet RPC.';

const md = {
  usd: (v, url) => (v == null ? 'n/a' : `[${fmt.usd(v)}](${url})`),
  pct: (v, url) => (v == null ? 'n/a' : `[${v >= 0 ? '+' : ''}${fmt.pct(v)}](${url})`),
  n: (v, url) => (v == null ? 'n/a' : `[${Number(v).toLocaleString('en-US')}](${url})`),
};

export function writeOutputs(root, run) {
  const day = run.started_at.slice(0, 10);
  const dirs = ['data/runs', 'data/briefs', 'site/data/runs'].map((d) => path.join(root, d));
  dirs.forEach((d) => fs.mkdirSync(d, { recursive: true }));
  const runJson = JSON.stringify(run, null, 1);
  fs.writeFileSync(path.join(root, 'data/runs', `${run.run_id}.json`), runJson);
  fs.writeFileSync(path.join(root, 'site/data/runs', `${run.run_id}.json`), JSON.stringify(run));

  const brief = {
    date: day,
    run_id: run.run_id,
    generated_at: run.finished_at,
    headline: headline(run),
    summary: run.summary,
    funnel: run.funnel,
    reject_reasons: run.reject_reasons,
    passed: run.decisions.filter((d) => d.decision.verdict === 'pass').map((d) => ({
      pool: d.pool.address, name: d.pool.name, dex: d.pool.dex, token: d.token.address, symbol: d.token.symbol,
      age_h: d.pool.age_h, reserve_usd: d.pool.reserve_usd, volume_h24_usd: d.pool.volume_h24_usd, buyers_h24: d.pool.buyers_h24,
      price_change_h24: d.pool.price_change_h24, top_buyer_share_pct: d.flow?.top_buyer_share_pct ?? null,
      mint_authority: d.mint?.mint_authority ?? null, freeze_authority: d.mint?.freeze_authority ?? null, slot: d.mint?.slot ?? null,
      flags: d.decision.flags, links: { pool: links.pool(d.pool.address), mint: links.mint(d.token.address), holders: links.holders(d.token.address) },
    })),
    rejected: run.decisions.filter((d) => d.decision.verdict === 'reject').map((d) => ({
      pool: d.pool.address, name: d.pool.name, token: d.token.address, primary_reason: d.decision.primary_reason, all_reasons: d.decision.reasons,
    })),
    recheck: run.recheck,
    sources: run.sources,
    rules_hash: run.rules_hash,
    run_log: `data/runs/${run.run_id}.json`,
    attribution: 'Data provided by CoinGecko (https://www.coingecko.com/en/api)',
  };
  fs.writeFileSync(path.join(root, 'data/briefs', `${day}.json`), JSON.stringify(brief, null, 1));
  fs.writeFileSync(path.join(root, 'data/briefs', `${day}.md`), renderMarkdown(run));

  // dashboard data
  const idx = fs.readdirSync(path.join(root, 'data/runs')).filter((f) => f.endsWith('.json')).sort().reverse().map((f) => {
    const r = JSON.parse(fs.readFileSync(path.join(root, 'data/runs', f), 'utf8'));
    return { run_id: r.run_id, started_at: r.started_at, summary: r.summary, recheck: r.recheck ? { of_run: r.recheck.of_run, survived: r.recheck.survived, of: r.recheck.items.length } : null };
  });
  fs.writeFileSync(path.join(root, 'site/data/runs.json'), JSON.stringify(idx, null, 1));
  return { brief: `data/briefs/${day}.md`, json: `data/briefs/${day}.json`, run: `data/runs/${run.run_id}.json` };
}

function headline(run) {
  const s = run.summary;
  const top = run.reject_reasons[0];
  return `Screened ${s.screened} new Solana pools; ${s.passed} passed, ${s.rejected} rejected` + (top ? ` (most common reason: ${top.label.toLowerCase()}, ${top.primary})` : '') + '.';
}

export function renderMarkdown(run) {
  const s = run.summary;
  const L = [];
  L.push(`# Solana New-Pool Scout - daily brief ${run.started_at.slice(0, 10)}`);
  L.push('');
  L.push(`Run \`${run.run_id}\` (started ${run.started_at}), rules \`${run.rules_hash}\`. ${headline(run)}`);
  L.push(`Candidates: Solana pools created ${run.rules.intake.pool_age_hours_min}-${run.rules.intake.pool_age_hours_max} h before the run, ${s.screened} unique pools from the Coingecko megafilter sorted by ${(run.rules.intake.sorts || [run.rules.intake.sort]).map((x) => '\`' + x + '\`').join(' and ')}. Mint accounts read at Solana slot ${run.sources.solana.slot}.`);
  L.push('');
  L.push('## Funnel');
  L.push('');
  L.push('| Stage | Pools |');
  L.push('|---|---:|');
  for (const f of run.funnel) L.push(`| ${f.label} | ${f.count} |`);
  L.push('');
  L.push('## Why pools were rejected');
  L.push('');
  L.push('| Reason | Primary reason | Failed this rule (any) |');
  L.push('|---|---:|---:|');
  for (const r of run.reject_reasons) L.push(`| ${r.label} (\`${r.rule}\`) | ${r.primary} | ${r.any} |`);
  L.push('');
  L.push('## Passed');
  L.push('');
  const passes = run.decisions.filter((d) => d.decision.verdict === 'pass');
  if (!passes.length) L.push('_No pool passed every rule in this run._');
  for (const d of passes) {
    const P = links.pool(d.pool.address);
    L.push(`### ${d.token.symbol} - [${d.pool.name}](${P}) on ${d.pool.dex}`);
    L.push('');
    L.push(`- Age ${d.pool.age_h} h, liquidity ${md.usd(d.pool.reserve_usd, P)}, 24h volume ${md.usd(d.pool.volume_h24_usd, P)}, unique buyers ${md.n(d.pool.buyers_h24, P)}, price change ${md.pct(d.pool.price_change_h24, P)}`);
    L.push(`- On-chain mint [\`${d.token.address}\`](${links.mint(d.token.address)}): mint authority **${d.mint?.mint_authority ? 'LIVE' : 'revoked'}**, freeze authority **${d.mint?.freeze_authority ? 'LIVE' : 'revoked'}**, ${d.mint?.program} (slot ${d.mint?.slot})`);
    if (d.flow) L.push(`- Buyer flow (last ${d.flow.trades} trades): largest buyer [${d.flow.top_buyer?.slice(0, 6)}…](${links.wallet(d.flow.top_buyer)}) = [${fmt.pct(d.flow.top_buyer_share_pct)}](${P}) of ${fmt.usd(d.flow.buy_volume_usd)} buy volume, ${d.flow.unique_buyers} distinct buyers`);
    if (d.info) L.push(`- Token info: developer holding ${d.info.developer_holding_pct == null ? 'n/a' : `[${fmt.pct(d.info.developer_holding_pct)}](${links.token(d.token.address)})`}, holders ${d.info.holders_count == null ? 'n/a' : `[${d.info.holders_count}](${links.holders(d.token.address)})`}, honeypot: ${d.info.is_honeypot ?? 'n/a'}`);
    for (const fl of d.decision.flags) L.push(`- Flag: ${fl.label} - ${fl.text}`);
    L.push('');
  }
  if (run.recheck) {
    const rc = run.recheck;
    L.push(`## Watchlist re-check (passes from run \`${rc.of_run}\`)`);
    L.push('');
    if (!rc.items.length) L.push('_That run had no passes._');
    for (const it of rc.items) {
      const P = links.pool(it.pool);
      const pc = it.lines?.find((l) => l.k === 'price')?.change_pct ?? null;
      const au = it.mint_now ? ((it.mint_now.mint_authority || it.mint_now.freeze_authority) ? 'LIVE' : 'still revoked') : 'n/a';
      L.push(`- **${it.verdict.toUpperCase()}** [${it.name}](${P}): liquidity ${md.usd(it.then.reserve_usd, P)} -> ${md.usd(it.now?.reserve_usd ?? null, P)}, price ${md.pct(pc, P)} since pass, authorities [${au}](${links.mint(it.token)}) at slot ${it.mint_now?.slot ?? 'n/a'}${it.reasons.length ? '. ' + it.reasons.join('; ') : ''}`);
    }
    L.push('');
  }
  L.push('## Rejected (primary reason)');
  L.push('');
  L.push('| Pool | DEX | Primary reason | Other failed rules |');
  L.push('|---|---|---|---|');
  for (const d of run.decisions.filter((x) => x.decision.verdict === 'reject')) {
    L.push(`| [${d.pool.name}](${links.pool(d.pool.address)}) | ${d.pool.dex} | ${d.decision.primary_reason.text} | ${d.decision.reasons.slice(1).map((r) => r.label).join('; ') || '-'} |`);
  }
  L.push('');
  L.push(`Full decision log with every rule line and its source: \`data/runs/${run.run_id}.json\`. Coingecko API calls this run: ${run.sources.coingecko.calls}; Solana RPC calls: ${run.sources.solana.calls}.`);
  L.push('');
  L.push(`_${ATTR}_ Screening output is informational, not financial advice.`);
  // escape dollar signs so Markdown renderers with $...$ math support (GitHub, pandoc) show amounts literally
  return L.join('\n').replace(/\$/g, '\\$') + '\n';
}
