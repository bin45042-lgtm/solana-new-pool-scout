// The scout agent: intake -> staged screening -> decision log -> brief.
// Deterministic by design: every verdict comes from rules.yaml applied to data
// that is stored with the decision, so any figure in the brief can be traced
// back to the API response (and its public page) it came from.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import { evaluate, poolFacts, mintFacts, infoFacts, flowFacts, recheckVerdict, STAGES } from './engine.mjs';
import { makeCoingecko, makeSolana } from './clients.mjs';

const c = { dim: (s) => `\x1b[2m${s}\x1b[0m`, g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m`, cy: (s) => `\x1b[36m${s}\x1b[0m` };

export function loadRules(root) {
  const text = fs.readFileSync(path.join(root, 'rules.yaml'), 'utf8');
  const rules = YAML.parse(text);
  rules.hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
  return rules;
}

export async function runScout(root, { quiet = false, recheck = true } = {}) {
  const say = quiet ? () => {} : (...a) => console.log(...a);
  const rules = loadRules(root);
  const cg = makeCoingecko();
  const sol = makeSolana();
  const started = new Date();
  const asOf = started.toISOString();
  const runId = asOf.slice(0, 16).replace(/:/g, '') + 'Z';
  say(c.b(`\nSolana New-Pool Scout - run ${runId}`));
  say(c.dim(`rules.yaml ${rules.hash} | Coingecko ${cg.plan}${cg.hasKey ? ' (key)' : ' (no key)'} | RPC ${sol.url}`));

  // 1. Intake -----------------------------------------------------------------
  const it = rules.intake;
  const pools = [];
  const included = [];
  const foundBy = {};
  for (const sort of it.sorts || [it.sort]) {
    for (let page = 1; page <= (it.pages_per_sort || it.pages || 1); page++) {
      const q = `/pools/megafilter?networks=${it.network}&pool_created_hour_min=${it.pool_age_hours_min}&pool_created_hour_max=${it.pool_age_hours_max}&sort=${sort}&include=base_token,quote_token,dex&page=${page}`;
      const d = await cg.get(q);
      for (const p of d.data || []) { pools.push(p); (foundBy[p.attributes.address] ||= []).includes(sort) || foundBy[p.attributes.address].push(sort); }
      included.push(...(d.included || []));
      if ((d.data || []).length < 20) break;
    }
  }
  const seen = new Set();
  const cands = pools.filter((p) => !seen.has(p.attributes.address) && seen.add(p.attributes.address)).map((p) => ({ ...poolFacts(p, included, asOf), found_by: foundBy[p.attributes.address] }));
  say(`\n${c.cy('intake')}  ${cands.length} unique Solana pools created ${it.pool_age_hours_min}-${it.pool_age_hours_max}h ago (Coingecko megafilter, sorts: ${(it.sorts || [it.sort]).join(' + ')})`);

    for (const f of cands) f.stages_run = [];

  // 3. Solana stage: one batched getMultipleAccounts for every mint -------------
  const mintAddrs = [...new Set(cands.map((f) => f.token.address))];
  let mintRead = { accounts: {}, slot: null };
  try { mintRead = await sol.mints(mintAddrs); } catch (e) { say(c.y(`solana  RPC failed: ${e.message} (mint rules will reject: cannot verify)`)); }
  for (const f of cands) { f.mint = mintFacts(mintRead.accounts[f.token.address], { slot: mintRead.slot, asOf: new Date().toISOString() }); f.stages_run.push('solana', 'market'); }
  say(`${c.cy('solana')}  read ${mintAddrs.length} mint accounts at slot ${mintRead.slot} (getMultipleAccounts, jsonParsed)`);

  // 4/5. Paid per-pool checks only for pools still alive -----------------------
  const alive = (f) => evaluate(f, rules, { stages: f.stages_run }).verdict === 'pass';
  const infoCache = {};
  for (const f of cands.filter(alive)) {
    const t = f.token.address;
    if (!(t in infoCache)) {
      try { const d = await cg.get(`/networks/solana/tokens/${t}/info`, { allow404: true }); infoCache[t] = infoFacts(d?.data?.attributes, new Date().toISOString()); }
      catch (e) { infoCache[t] = null; }
    }
    f.info = infoCache[t];
    f.stages_run.push('token');
  }
  for (const f of cands.filter(alive)) {
    try { const d = await cg.get(`/networks/solana/pools/${f.pool.address}/trades`, { allow404: true }); f.flow = flowFacts(d?.data || null, new Date().toISOString()); }
    catch (e) { f.flow = null; }
    f.stages_run.push('flow');
  }

  // 6. Decide + log -------------------------------------------------------------
  const decisions = cands.map((f) => {
    const d = evaluate(f, rules, { stages: f.stages_run });
    const skipped = STAGES.filter((s) => !f.stages_run.includes(s));
    for (const r of rules.rules) if (skipped.includes(r.stage)) d.log.push({ rule: r.id, stage: r.stage, label: r.label, outcome: 'not_run', text: 'Not evaluated: pool already rejected (saves API calls)' });
    return { ...f, decision: d };
  });
  say('');
  for (const d of decisions) {
    const tag = d.decision.verdict === 'pass' ? c.g('PASS  ') : c.r('REJECT');
    const why = d.decision.verdict === 'pass' ? (d.decision.flags.length ? c.y(`${d.decision.flags.length} flag(s): ${d.decision.flags.map((x) => x.label).join('; ')}`) : 'all rules passed') : d.decision.primary_reason.text;
    say(`${tag} ${(d.pool.name || '').slice(0, 22).padEnd(22)} ${c.dim(d.pool.dex?.padEnd(14) || '')} ${why}`);
  }

  const funnel = [{ stage: 'intake', label: 'New pools screened', count: decisions.length }];
  for (const s of STAGES) {
    const survivors = decisions.filter((d) => !d.decision.log.some((l) => l.outcome === 'fail' && STAGES.indexOf(l.stage) <= STAGES.indexOf(s))).length;
    funnel.push({ stage: s, label: { market: 'Pass market checks', solana: 'Pass on-chain mint checks', token: 'Pass token checks', flow: 'Pass buyer-flow checks' }[s], count: survivors });
  }
  const byReason = {};
  for (const d of decisions.filter((x) => x.decision.verdict === 'reject')) {
    const k = d.decision.primary_reason.rule;
    byReason[k] = byReason[k] || { rule: k, label: d.decision.primary_reason.label, primary: 0, any: 0 };
    byReason[k].primary++;
  }
  for (const d of decisions) for (const r of d.decision.reasons) {
    byReason[r.rule] = byReason[r.rule] || { rule: r.rule, label: r.label, primary: 0, any: 0 };
    byReason[r.rule].any++;
  }

  // 7. Watchlist re-check of the previous run's passes --------------------------
  let rc = null;
  if (recheck) rc = await recheckPrevious(root, rules, cg, sol, runId, say);

  const run = {
    run_id: runId,
    started_at: asOf,
    finished_at: new Date().toISOString(),
    rules_hash: rules.hash,
    rules,
    sources: { coingecko: { base: cg.base, plan: cg.plan, calls: cg.calls() }, solana: { rpc: sol.url, calls: sol.calls(), slot: mintRead.slot } },
    summary: {
      screened: decisions.length,
      passed: decisions.filter((d) => d.decision.verdict === 'pass').length,
      rejected: decisions.filter((d) => d.decision.verdict === 'reject').length,
      flagged_passes: decisions.filter((d) => d.decision.verdict === 'pass' && d.decision.flags.length).length,
    },
    funnel,
    reject_reasons: Object.values(byReason).sort((a, b) => b.primary - a.primary || b.any - a.any),
    decisions,
    recheck: rc,
  };
  say(`\n${c.b('summary')} screened ${run.summary.screened}, passed ${c.g(run.summary.passed)}, rejected ${c.r(run.summary.rejected)} | Coingecko calls ${cg.calls()}, Solana RPC calls ${sol.calls()}`);
  return run;
}

export async function recheckPrevious(root, rules, cg, sol, runId, say = () => {}) {
  const dir = path.join(root, 'data', 'runs');
  const prev = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f.replace('.json', '') < runId).sort() : [];
  if (!prev.length) { say(c.dim('\nrecheck  no earlier run to revisit')); return null; }
  const prevRun = JSON.parse(fs.readFileSync(path.join(dir, prev[prev.length - 1]), 'utf8'));
  const passes = prevRun.decisions.filter((d) => d.decision.verdict === 'pass');
  const asOf = new Date().toISOString();
  const out = { of_run: prevRun.run_id, of_run_at: prevRun.started_at, checked_at: asOf, items: [] };
  if (!passes.length) { say(c.dim(`\nrecheck  run ${prevRun.run_id} had no passes`)); return out; }
  const now = {};
  const addrs = passes.map((d) => d.pool.address);
  for (let i = 0; i < addrs.length; i += 30) {
    const d = await cg.get(`/networks/solana/pools/multi/${addrs.slice(i, i + 30).join(',')}?include=base_token,quote_token,dex`);
    for (const p of d.data || []) { now[p.attributes.address] = poolFacts(p, d.included || [], asOf); now[p.attributes.address].pool.api = 'GET /onchain/networks/solana/pools/multi/{addresses}'; }
  }
  let mints = { accounts: {}, slot: null };
  try { mints = await sol.mints([...new Set(passes.map((d) => d.token.address))]); } catch (e) { /* recorded as missing */ }
  say(`\n${c.cy('recheck')} revisiting ${passes.length} pass(es) from run ${prevRun.run_id}`);
  for (const d of passes) {
    const n = { pool: now[d.pool.address]?.pool || null, mint: mintFacts(mints.accounts[d.token.address], { slot: mints.slot, asOf }) };
    const v = recheckVerdict(d, n, rules.recheck);
    out.items.push({ pool: d.pool.address, name: d.pool.name, token: d.token.address, symbol: d.token.symbol, then: { reserve_usd: d.pool.reserve_usd, price_usd: d.pool.price_usd, as_of: d.pool.as_of }, now: n.pool ? { reserve_usd: n.pool.reserve_usd, price_usd: n.pool.price_usd, trades_h1: n.pool.trades_h1, as_of: asOf } : null, mint_now: n.mint ? { mint_authority: n.mint.mint_authority, freeze_authority: n.mint.freeze_authority, slot: n.mint.slot } : null, ...v });
    say(`  ${v.verdict === 'survived' ? c.g('SURVIVED') : c.r(v.verdict.toUpperCase().padEnd(8))} ${d.pool.name} ${v.reasons.join('; ')}`);
  }
  out.survived = out.items.filter((x) => x.verdict === 'survived').length;
  return out;
}
