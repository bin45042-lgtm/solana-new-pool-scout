#!/usr/bin/env node
// scout run        screen new Solana pools, re-check the previous run's passes, write the brief
// scout recheck    only re-check the latest run's passes (no new screening)
// scout check <pool-address>   run the rules on one pool and print the decision log
// scout replay [run-id]      re-apply the current rules.yaml to the facts stored in a run log (no API calls)
// scout build-site copy engine + rules into site/ (run automatically by `scout run`)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, makeCoingecko, makeSolana } from '../src/clients.mjs';
import { runScout, loadRules, recheckPrevious } from '../src/agent.mjs';
import { writeOutputs } from '../src/brief.mjs';
import { evaluate, poolFacts, mintFacts, infoFacts, flowFacts } from '../src/engine.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(root);
const [cmd = 'run', ...args] = process.argv.slice(2);

function buildSite() {
  fs.mkdirSync(path.join(root, 'site/js'), { recursive: true });
  fs.mkdirSync(path.join(root, 'site/data'), { recursive: true });
  fs.copyFileSync(path.join(root, 'src/engine.mjs'), path.join(root, 'site/js/engine.mjs'));
  fs.writeFileSync(path.join(root, 'site/data/rules.json'), JSON.stringify(loadRules(root), null, 1));
}

if (!process.env.COINGECKO_API_KEY && cmd !== 'build-site') {
  console.warn('warning: COINGECKO_API_KEY is empty; requests go out without a key (copy .env.example to .env).');
}

if (cmd === 'run') {
  const run = await runScout(root, { recheck: !args.includes('--no-recheck') });
  const out = writeOutputs(root, run);
  buildSite();
  console.log(`\nwrote ${out.brief}, ${out.json}, ${out.run}`);
} else if (cmd === 'recheck') {
  const rules = loadRules(root);
  const rc = await recheckPrevious(root, rules, makeCoingecko(), makeSolana(), '9999', console.log);
  console.log(JSON.stringify({ of_run: rc?.of_run, survived: rc?.survived, of: rc?.items.length }, null, 1));
} else if (cmd === 'check') {
  const addr = args[0];
  if (!addr) { console.error('usage: scout check <pool-address>'); process.exit(1); }
  const rules = loadRules(root);
  const cg = makeCoingecko(), sol = makeSolana();
  const d = await cg.get(`/networks/solana/pools/${addr}?include=base_token,quote_token,dex`);
  const f = poolFacts(d.data, d.included || []);
  f.pool.api = `GET /onchain/networks/solana/pools/${addr}`;
  f.mint = mintFacts((await sol.mints([f.token.address])).accounts[f.token.address]);
  f.info = infoFacts((await cg.get(`/networks/solana/tokens/${f.token.address}/info`, { allow404: true }))?.data?.attributes);
  f.flow = flowFacts((await cg.get(`/networks/solana/pools/${addr}/trades`, { allow404: true }))?.data);
  const res = evaluate(f, rules);
  console.log(`\n${f.pool.name} (${f.pool.dex}) -> ${res.verdict.toUpperCase()}`);
  for (const l of res.log) console.log(`  ${l.outcome.padEnd(5)} ${l.rule.padEnd(30)} ${l.text}  <${l.source?.url || ''}>`);
} else if (cmd === 'replay') {
  const dir = path.join(root, 'data/runs');
  const id = args[0] || fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().pop().replace('.json', '');
  const run = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'));
  const rules = loadRules(root);
  let same = 0, changed = [];
  for (const d of run.decisions) {
    const v = evaluate(d, rules, { stages: d.stages_run }).verdict;
    if (v === d.decision.verdict) same++; else changed.push(`${d.pool.name}: ${d.decision.verdict} -> ${v}`);
  }
  console.log(`replayed ${run.decisions.length} stored decisions from run ${id} with rules ${rules.hash} (run used ${run.rules_hash})`);
  console.log(`${same} unchanged, ${changed.length} changed`);
  changed.forEach((x) => console.log('  ' + x));
  console.log('note: pools rejected early have no token/flow facts stored, so loosening a rule cannot promote them without a new run.');
} else if (cmd === 'build-site') {
  buildSite();
  console.log('site/js/engine.mjs and site/data/rules.json updated');
} else {
  console.error(`unknown command: ${cmd}`);
  process.exit(1);
}
