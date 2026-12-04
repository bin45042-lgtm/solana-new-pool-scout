import { evaluate, links, fmt, poolFacts, mintFacts, infoFacts, flowFacts } from './engine.mjs';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const A = (url, text, cls = '') => `<a href="${esc(url)}" target="_blank" rel="noopener" class="${cls}">${esc(text)}</a>`;
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');
const n = (v) => (v == null ? 'n/a' : Number(v).toLocaleString('en-US'));
const pctS = (v) => (v == null ? 'n/a' : `${v >= 0 ? '+' : ''}${fmt.pct(v)}`);
const utc = (iso) => iso ? iso.replace('T', ' ').slice(0, 16) + ' UTC' : '';

let RUN = null, RULES = null, FILTER = 'all';

async function j(url) { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }

async function init() {
  const [runs, rules] = await Promise.all([j('data/runs.json'), j('data/rules.json')]);
  RULES = rules;
  const sel = $('#run-select');
  sel.innerHTML = runs.map((r) => `<option value="${r.run_id}">${utc(r.started_at)} · ${r.summary.passed}/${r.summary.screened} passed</option>`).join('');
  sel.onchange = () => load(sel.value);
  renderRules(rules);
  await load(runs[0].run_id);
  setupFilters();
  setupCheck();
}

async function load(id) {
  RUN = await j(`data/runs/${id}.json`);
  renderHero(); renderFunnel(); renderReasons(); renderPassed(); renderRecheck(); renderTable();
  renderTry();
}

function renderHero() {
  const r = RUN, s = r.summary, top = r.reject_reasons[0];
  $('#run-date').textContent = r.started_at.slice(0, 10);
  $('#headline').innerHTML = `${s.screened} new Solana pools screened. <span style="color:var(--green)">${s.passed} passed</span>, <span style="color:var(--red)">${s.rejected} rejected</span>.`;
  $('#sub').innerHTML = `Pools created ${r.rules.intake.pool_age_hours_min}–${r.rules.intake.pool_age_hours_max} h before the run, pulled from the Coingecko megafilter (${(r.rules.intake.sorts || []).map((x) => `<code>${x}</code>`).join(' + ')}).` + (top ? ` Most common reason to drop a pool: <b>${esc(top.label.toLowerCase())}</b> (${top.primary}).` : '');
  $('#run-meta').innerHTML = `run ${r.run_id} · rules ${r.rules_hash} · Solana slot ${A(`https://explorer.solana.com/block/${r.sources.solana.slot}`, r.sources.solana.slot)}`;
  const rc = r.recheck;
  $('#stats').innerHTML = [
    ['Screened', s.screened, '', 'unique pools, 1 intake pass'],
    ['Passed', s.passed, 'g', s.flagged_passes ? `${s.flagged_passes} with a visible flag` : 'no open flags'],
    ['Rejected', s.rejected, 'r', 'each with a stated reason'],
    rc && rc.items.length ? ['Re-check', `${rc.survived}/${rc.items.length}`, 'g', `earlier passes still standing`] : ['API calls', r.sources.coingecko.calls, '', `Coingecko · ${r.sources.solana.calls} Solana RPC`],
  ].map(([k, v, c, s2]) => `<div class="stat"><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${s2}</div></div>`).join('');
}

function renderFunnel() {
  const max = RUN.funnel[0].count || 1;
  $('#funnel').innerHTML = RUN.funnel.map((f) => `<div class="row"><div class="lab">${esc(f.label)}</div><div class="bar"><i style="width:${Math.max(2, (f.count / max) * 100)}%"></i></div><div class="n">${f.count}</div></div>`).join('');
}

function renderReasons() {
  const max = Math.max(1, ...RUN.reject_reasons.map((r) => r.any));
  $('#reasons').innerHTML = RUN.reject_reasons.map((r) => `<div class="row"><div>${esc(r.label)}</div><div class="rbar"><span class="a" style="width:${(r.any / max) * 100}%"></span><span class="p" style="width:${(r.primary / max) * 100}%"></span></div><div class="n">${r.primary} / ${r.any}</div></div>`).join('') || '<p class="empty">Nothing rejected.</p>';
}

function logHtml(d) {
  return `<div class="loglines">${d.decision.log.map((l) => `<div class="ll"><span class="o ${l.outcome}">${l.outcome.replace('_', ' ')}</span><div>${esc(l.text)}${l.source ? `<span class="src">${A(l.source.url, l.source.label)} · <code>${esc(l.source.api)}</code>${l.source.slot ? ` · slot ${l.source.slot}` : ''}${l.source.wallet_url ? ` · ${A(l.source.wallet_url, 'wallet')}` : ''}</span>` : ''}</div></div>`).join('')}</div>`;
}

function renderPassed() {
  const ps = RUN.decisions.filter((d) => d.decision.verdict === 'pass');
  $('#passed').innerHTML = ps.map((d) => {
    const P = links.pool(d.pool.address), M = links.mint(d.token.address);
    return `<div class="pcard">
      <div class="t">${d.token.image ? `<img src="${esc(d.token.image)}" alt="" onerror="this.style.visibility='hidden'">` : '<img alt="">'}<div><b>${esc(d.token.symbol)}</b><small>${esc(d.pool.name)} · ${esc(d.pool.dex)} · ${d.pool.age_h} h old</small></div></div>
      <div class="kv">
        <div><span>Liquidity</span>${A(P, fmt.usd(d.pool.reserve_usd))}</div>
        <div><span>24h volume</span>${A(P, fmt.usd(d.pool.volume_h24_usd))}</div>
        <div><span>Unique buyers</span>${A(P, n(d.pool.buyers_h24))}</div>
        <div><span>Price change</span>${A(P, pctS(d.pool.price_change_h24))}</div>
        <div><span>Largest buyer share</span>${d.flow ? A(d.flow.top_buyer ? links.wallet(d.flow.top_buyer) : P, fmt.pct(d.flow.top_buyer_share_pct)) : 'n/a'}</div>
        <div><span>Dev holding</span>${d.info?.developer_holding_pct != null ? A(links.token(d.token.address), fmt.pct(d.info.developer_holding_pct)) : 'n/a'}</div>
      </div>
      <div class="chips">
        <a class="chip ${d.mint?.mint_authority ? 'bad' : 'ok'}" href="${M}" target="_blank" rel="noopener">mint auth: ${d.mint ? (d.mint.mint_authority ? 'LIVE' : 'revoked ✓') : 'n/a'}</a>
        <a class="chip ${d.mint?.freeze_authority ? 'bad' : 'ok'}" href="${M}" target="_blank" rel="noopener">freeze auth: ${d.mint ? (d.mint.freeze_authority ? 'LIVE' : 'revoked ✓') : 'n/a'}</a>
        ${d.decision.flags.map((f) => `<span class="chip warn" title="${esc(f.text)}">⚑ ${esc(f.label)}</span>`).join('')}
      </div>
      <details class="log"><summary>Decision log (${d.decision.log.length} rules)</summary>${logHtml(d)}</details>
    </div>`;
  }).join('') || '<p class="empty">No pool passed every rule in this run.</p>';
}

function renderRecheck() {
  const rc = RUN.recheck;
  if (!rc) { $('#rc-hint').textContent = ''; $('#rc').innerHTML = '<p class="empty">This was the first run, so there was nothing to revisit yet. The next run re-checks these passes.</p>'; return; }
  const mins = Math.round((Date.parse(rc.checked_at) - Date.parse(rc.of_run_at)) / 60000);
  $('#rc-hint').textContent = `passes from run ${rc.of_run}, revisited ${mins >= 120 ? (mins / 60).toFixed(1) + ' h' : mins + ' min'} later`;
  $('#rc').innerHTML = rc.items.length ? `<table class="rctable"><thead><tr><th>Pool</th><th>Verdict</th><th>Liquidity then → now</th><th>Price since pass</th><th>Authorities now</th><th>Why</th></tr></thead><tbody>${rc.items.map((it) => {
    const P = links.pool(it.pool);
    const pc = it.lines.find((l) => l.k === 'price')?.change_pct;
    return `<tr><td>${A(P, it.name)}</td><td class="${it.verdict === 'survived' ? 'v-pass' : 'v-reject'}">${it.verdict}</td><td class="mono">${A(P, fmt.usd(it.then.reserve_usd))} → ${A(P, fmt.usd(it.now?.reserve_usd ?? null))}</td><td class="mono">${A(P, pctS(pc ?? null))}</td><td class="auth">${it.mint_now ? A(links.mint(it.token), (it.mint_now.mint_authority || it.mint_now.freeze_authority) ? 'LIVE' : 'revoked ✓') + ` <span class="dim">slot ${it.mint_now.slot}</span>` : 'n/a'}</td><td>${esc(it.reasons.join('; ') || 'all re-check rules held')}</td></tr>`;
  }).join('')}</tbody></table>` : '<p class="empty">That run had no passes to revisit.</p>';
}

function authCell(d) {
  if (!d.mint) return '<span class="dim">unreadable</span>';
  const m = d.mint.mint_authority, f = d.mint.freeze_authority;
  const M = links.mint(d.token.address);
  return `${A(M, m ? 'mint LIVE' : 'mint ✓', m ? 'bad' : '')} / ${A(M, f ? 'freeze LIVE' : 'freeze ✓', f ? 'bad' : '')}`;
}

function renderTable() {
  const q = ($('#q').value || '').toLowerCase();
  const rows = RUN.decisions.filter((d) => FILTER === 'all' || d.decision.verdict === FILTER).filter((d) => !q || JSON.stringify([d.pool.name, d.pool.dex, d.pool.address, d.token.address, d.decision.primary_reason?.text, d.decision.flags]).toLowerCase().includes(q));
  $('#dbody').innerHTML = rows.map((d, i) => {
    const P = links.pool(d.pool.address);
    const v = d.decision.verdict;
    const why = v === 'pass' ? (d.decision.flags.length ? `passed · ⚑ ${esc(d.decision.flags.map((x) => x.label).join('; '))}` : 'passed every rule') : esc(d.decision.primary_reason.text) + (d.decision.reasons.length > 1 ? ` <span class="dim">(+${d.decision.reasons.length - 1} more)</span>` : '');
    return `<tr class="main" data-i="${i}"><td>${A(P, d.pool.name)}</td><td class="dim">${esc(d.pool.dex)}</td><td class="r">${d.pool.age_h ?? ''}h</td><td class="r">${A(P, fmt.usd(d.pool.reserve_usd))}</td><td class="r">${A(P, n(d.pool.buyers_h24))}</td><td class="auth">${authCell(d)}</td><td><span class="v-${v}">${v.toUpperCase()}</span> · ${why}</td></tr><tr class="det" hidden><td colspan="7">${logHtml(d)}</td></tr>`;
  }).join('');
  document.querySelectorAll('#dbody tr.main').forEach((tr) => tr.addEventListener('click', (e) => { if (e.target.closest('a')) return; tr.nextElementSibling.hidden = !tr.nextElementSibling.hidden; }));
}

function setupFilters() {
  document.querySelectorAll('.filters button').forEach((b) => b.onclick = () => { document.querySelectorAll('.filters button').forEach((x) => x.classList.remove('on')); b.classList.add('on'); FILTER = b.dataset.f; renderTable(); });
  $('#q').oninput = renderTable;
}

function renderRules(r) {
  $('#rules-hash').textContent = r.hash;
  const th = (x) => Object.entries(x).filter(([k]) => !['id', 'stage', 'label', 'on_missing'].includes(k)).map(([k, v]) => `${k} = ${Array.isArray(v) ? v.join(', ') : v}`).join(' · ');
  const fixed = { mint_authority_revoked: 'mintAuthority must be null on-chain', freeze_authority_revoked: 'freezeAuthority must be null on-chain', not_honeypot: 'Coingecko is_honeypot must not be "yes"' };
  $('#rules-list').innerHTML = r.rules.map((x) => `<div class="rule"><div class="st">${x.stage}</div><div><b>${esc(x.label)}</b> <code class="dim">${x.id}</code><small>${esc(th(x) || fixed[x.id] || '')} · if data missing: <b>${x.on_missing}</b></small></div></div>`).join('');
}

// ---------------------------------------------------------------- live check
function renderTry() {
  const ex = RUN.decisions.filter((d) => d.decision.verdict === 'pass').slice(0, 1).concat(RUN.decisions.filter((d) => d.decision.verdict === 'reject' && ['mint_authority_revoked', 'freeze_authority_revoked', 'max_single_wallet_buys'].includes(d.decision.primary_reason.rule)).slice(0, 2));
  $('#try').innerHTML = 'Try: ' + ex.map((d) => `<a data-a="${d.pool.address}">${esc(d.pool.name)}</a>`).join(' · ');
  document.querySelectorAll('#try a').forEach((a) => a.onclick = () => { $('#addr').value = a.dataset.a; runCheck(); });
}

function setupCheck() {
  $('#src').onchange = () => { $('#key').hidden = $('#src').value === 'gt'; };
  $('#check-form').onsubmit = (e) => { e.preventDefault(); runCheck(); };
}

function apiFor(src, key) {
  if (src === 'gt') return { base: 'https://api.geckoterminal.com/api/v2', headers: {}, name: 'GeckoTerminal public API (by CoinGecko)' };
  if (src === 'demo') return { base: 'https://api.coingecko.com/api/v3/onchain', headers: { 'x-cg-demo-api-key': key }, name: 'CoinGecko API (Demo)' };
  return { base: 'https://pro-api.coingecko.com/api/v3/onchain', headers: { 'x-cg-pro-api-key': key }, name: 'CoinGecko API (Pro)' };
}

async function cgGet(api, p, allow404) {
  let r;
  for (let i = 0; i < 4; i++) {
    r = await fetch(api.base + p, { headers: { accept: 'application/json', ...api.headers } });
    if (r.status !== 429) break;
    await new Promise((ok) => setTimeout(ok, 2500 * (i + 1))); // public API rate limit: back off and retry
  }
  if (r.status === 404 && allow404) return null;
  if (!r.ok) throw new Error(`${api.name} answered HTTP ${r.status} for ${p}`);
  return r.json();
}

async function rpcMint(mint) {
  const r = await fetch('https://api.mainnet-beta.solana.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [[mint], { encoding: 'jsonParsed', commitment: 'confirmed' }] }) });
  const jj = await r.json();
  if (jj.error) throw new Error(jj.error.message);
  return mintFacts(jj.result.value[0], { slot: jj.result.context.slot });
}

async function runCheck() {
  const addr = $('#addr').value.trim();
  const out = $('#check-out');
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) { out.innerHTML = '<p class="empty">That does not look like a Solana address.</p>'; return; }
  const stored = RUN.decisions.find((d) => d.pool.address === addr || d.token.address === addr);
  if (stored) {
    const again = evaluate(stored, RULES, { stages: stored.stages_run });
    out.innerHTML = resultHtml(stored, again, `From run ${RUN.run_id} (stored evidence, re-evaluated in your browser with the same engine)`);
    return;
  }
  const src = $('#src').value, key = $('#key').value.trim();
  if (src !== 'gt' && !key) { out.innerHTML = '<p class="empty">Paste your API key, or pick the keyless GeckoTerminal source.</p>'; return; }
  const api = apiFor(src, key);
  out.innerHTML = `<p class="dim">Fetching live from ${esc(api.name)} and Solana RPC…</p>`;
  try {
    let pd = await cgGet(api, `/networks/solana/pools/${addr}?include=base_token,quote_token,dex`, true);
    let pool = pd?.data, inc = pd?.included || [];
    if (!pool) {
      const tp = await cgGet(api, `/networks/solana/tokens/${addr}/pools?include=base_token,quote_token,dex&page=1`, true);
      pool = tp?.data?.[0]; inc = tp?.included || [];
      if (!pool) throw new Error('No Solana pool or token found at that address');
    }
    const f = poolFacts(pool, inc);
    f.pool.api = `GET /onchain/networks/solana/pools/${f.pool.address}`;
    // sequential on purpose: the keyless public API allows only a few calls per minute
    const mint = await rpcMint(f.token.address).catch(() => null);
    const info = await cgGet(api, `/networks/solana/tokens/${f.token.address}/info`, true).then((x) => infoFacts(x?.data?.attributes)).catch(() => null);
    const trades = await cgGet(api, `/networks/solana/pools/${f.pool.address}/trades`, true).then((x) => flowFacts(x?.data)).catch(() => null);
    Object.assign(f, { mint, info, flow: trades });
    out.innerHTML = resultHtml(f, evaluate(f, RULES), `Live from ${api.name} + Solana RPC at ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`);
  } catch (e) {
    out.innerHTML = `<p class="empty">Could not check this address: ${esc(e.message)}</p>`;
  }
}

function resultHtml(f, d, note) {
  const v = d.verdict;
  return `<div class="res"><h3><span class="v-${v}">${v.toUpperCase()}</span> · ${A(links.pool(f.pool.address), f.pool.name)} <span class="dim" style="font-size:13px">${esc(f.pool.dex || '')}</span></h3>
    <div class="dim" style="font-size:12px">${esc(note)}</div>
    <div class="why">${v === 'reject' ? `Primary reason: <b>${esc(d.primary_reason.text)}</b>` : d.flags.length ? `Passed with flags: ${esc(d.flags.map((x) => x.label).join('; '))}` : 'Passed every rule.'}</div>
    ${logHtml({ decision: d })}</div>`;
}

init().catch((e) => { $('#headline').textContent = 'Could not load data: ' + e.message; });
