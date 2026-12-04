// Rule engine: pure, deterministic, dependency-free.
// The same file runs in Node (the agent) and in the browser (the "Check a pool"
// box on the dashboard), so a pool checked on the site gets exactly the verdict
// the agent would give it. `site/js/engine.mjs` is a byte-for-byte copy written
// by `scout run` / `scout build-site`.
//
// Input: `facts` (what was observed, each block tagged with where it came from)
// and `rules` (parsed rules.yaml). Output: a decision with one log line per rule.

export const STAGES = ['solana', 'market', 'token', 'flow'];

export const links = {
  pool: (a) => `https://www.geckoterminal.com/solana/pools/${a}`,
  token: (a) => `https://www.geckoterminal.com/solana/tokens/${a}`,
  mint: (a) => `https://explorer.solana.com/address/${a}`,
  solscanToken: (a) => `https://solscan.io/token/${a}`,
  holders: (a) => `https://solscan.io/token/${a}#holders`,
  wallet: (a) => `https://solscan.io/account/${a}`,
  tx: (s) => `https://solscan.io/tx/${s}`,
};

const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const fmtUsd = (v) => (v == null ? 'n/a' : '$' + (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : v.toFixed(2)));
const fmtPct = (v) => (v == null ? 'n/a' : (Math.round(v * 10) / 10).toLocaleString('en-US') + '%');
export const fmt = { usd: fmtUsd, pct: fmtPct };

// Each check returns { status: 'pass'|'fail'|'missing', value, threshold, text, source }
// `source` is { label, url, api } so every number in the log is traceable.
const CHECKS = {
  min_liquidity(f, r) {
    const v = num(f.pool?.reserve_usd);
    const src = poolSrc(f);
    if (v == null) return { status: 'missing', text: 'Pool reserve not reported', source: src };
    return { status: v >= r.min_reserve_usd ? 'pass' : 'fail', value: v, threshold: r.min_reserve_usd,
      text: `Liquidity ${fmtUsd(v)} ${v >= r.min_reserve_usd ? '>=' : '<'} ${fmtUsd(r.min_reserve_usd)} minimum`, source: src };
  },
  min_unique_buyers(f, r) {
    const v = num(f.pool?.buyers_h24);
    const src = poolSrc(f);
    if (v == null) return { status: 'missing', text: 'Buyer count not reported', source: src };
    return { status: v >= r.min_buyers_h24 ? 'pass' : 'fail', value: v, threshold: r.min_buyers_h24,
      text: `${v} unique buyers ${v >= r.min_buyers_h24 ? '>=' : '<'} ${r.min_buyers_h24} minimum`, source: src };
  },
  max_price_spike(f, r) {
    const vals = ['price_change_h1', 'price_change_h6', 'price_change_h24'].map((k) => num(f.pool?.[k])).filter((x) => x != null);
    const src = poolSrc(f);
    if (!vals.length) return { status: 'missing', text: 'Price change not reported', source: src };
    const v = Math.max(...vals);
    return { status: v <= r.max_price_change_pct ? 'pass' : 'fail', value: v, threshold: r.max_price_change_pct,
      text: `Peak window price change ${v >= 0 ? '+' : ''}${fmtPct(v)} ${v <= r.max_price_change_pct ? '<=' : '>'} ${fmtPct(r.max_price_change_pct)} cap`, source: src };
  },
  max_volume_to_liquidity(f, r) {
    const vol = num(f.pool?.volume_h24_usd), res = num(f.pool?.reserve_usd);
    const src = poolSrc(f);
    if (vol == null || !res) return { status: 'missing', text: 'Volume or reserve not reported', source: src };
    const v = vol / res;
    return { status: v <= r.max_ratio ? 'pass' : 'fail', value: v, threshold: r.max_ratio,
      text: `24h volume ${fmtUsd(vol)} is ${v.toFixed(1)}x liquidity ${v <= r.max_ratio ? '<=' : '>'} ${r.max_ratio}x cap`, source: src };
  },
  mint_authority_revoked(f) {
    const src = mintSrc(f);
    if (!f.mint) return { status: 'missing', text: 'Mint account could not be read', source: src };
    const a = f.mint.mint_authority;
    return { status: a ? 'fail' : 'pass', value: a || null,
      text: a ? `Mint authority is live (${short(a)}): supply can still be inflated` : 'Mint authority revoked (null on-chain)', source: src };
  },
  freeze_authority_revoked(f) {
    const src = mintSrc(f);
    if (!f.mint) return { status: 'missing', text: 'Mint account could not be read', source: src };
    const a = f.mint.freeze_authority;
    return { status: a ? 'fail' : 'pass', value: a || null,
      text: a ? `Freeze authority is live (${short(a)}): holder accounts can be frozen` : 'Freeze authority revoked (null on-chain)', source: src };
  },
  no_risky_token2022_extensions(f, r) {
    const src = mintSrc(f);
    if (!f.mint) return { status: 'missing', text: 'Mint account could not be read', source: src };
    const risky = new Set(r.risky || []);
    const hits = (f.mint.extensions || []).filter((e) => risky.has(e.name) && e.active !== false).map((e) => e.name + (e.detail ? ` (${e.detail})` : ''));
    const prog = f.mint.program === 'spl-token-2022' ? 'Token-2022' : 'SPL Token';
    return { status: hits.length ? 'fail' : 'pass', value: hits,
      text: hits.length ? `${prog} mint has ${hits.join(', ')}` : `${prog} mint, no risky extensions`, source: src };
  },
  not_honeypot(f) {
    const src = infoSrc(f);
    const v = f.info?.is_honeypot;
    if (v == null || v === 'unknown') return { status: 'missing', text: 'Honeypot status unknown', source: src };
    const bad = v === true || v === 'yes';
    return { status: bad ? 'fail' : 'pass', value: v, text: bad ? 'Coingecko flags this token as a honeypot' : 'Not flagged as honeypot', source: src };
  },
  max_dev_holding(f, r) {
    const src = infoSrc(f);
    const v = num(f.info?.developer_holding_pct);
    if (v == null) return { status: 'missing', text: 'Developer holding not reported', source: src };
    return { status: v <= r.max_pct ? 'pass' : 'fail', value: v, threshold: r.max_pct,
      text: `Developer wallet holds ${fmtPct(v)} ${v <= r.max_pct ? '<=' : '>'} ${fmtPct(r.max_pct)} cap`, source: src };
  },
  max_top10_holders(f, r) {
    const src = infoSrc(f);
    const n = num(f.info?.holders_count), v = num(f.info?.top10_pct);
    if (v == null || n == null || n < (r.min_holder_count || 0))
      return { status: 'missing', text: n != null && v != null ? `Holder stats cover only ${n} holders (< ${r.min_holder_count})` : 'Holder distribution not reported', source: src };
    return { status: v <= r.max_pct ? 'pass' : 'fail', value: v, threshold: r.max_pct,
      text: `Top-10 holders own ${fmtPct(v)} of ${n.toLocaleString('en-US')} holders ${v <= r.max_pct ? '<=' : '>'} ${fmtPct(r.max_pct)} cap`, source: src };
  },
  max_single_wallet_buys(f, r) {
    const src = flowSrc(f);
    const fl = f.flow;
    if (!fl || fl.trades < (r.min_trades || 0))
      return { status: 'missing', text: fl ? `Only ${fl.trades} trades in sample (< ${r.min_trades})` : 'Trades not fetched', source: src };
    const v = fl.top_buyer_share_pct;
    return { status: v <= r.max_top_wallet_share_pct ? 'pass' : 'fail', value: v, threshold: r.max_top_wallet_share_pct,
      text: `Largest buyer ${short(fl.top_buyer)} = ${fmtPct(v)} of ${fmtUsd(fl.buy_volume_usd)} buy volume across ${fl.trades} trades / ${fl.unique_buyers} buyers ${v <= r.max_top_wallet_share_pct ? '<=' : '>'} ${fmtPct(r.max_top_wallet_share_pct)} cap`,
      source: { ...src, wallet_url: fl.top_buyer ? links.wallet(fl.top_buyer) : null } };
  },
};

function short(a) { return a ? `${String(a).slice(0, 4)}…${String(a).slice(-4)}` : ''; }
function poolSrc(f) { return { label: 'Coingecko pool data', url: links.pool(f.pool?.address), api: f.pool?.api || 'GET /onchain/pools/megafilter (networks=solana)', as_of: f.pool?.as_of }; }
function mintSrc(f) { return { label: 'Solana mint account', url: links.mint(f.token?.address), api: 'Solana RPC getMultipleAccounts (jsonParsed)', as_of: f.mint?.as_of, slot: f.mint?.slot }; }
function infoSrc(f) { return { label: 'Coingecko token info', url: links.token(f.token?.address), api: `GET /onchain/networks/solana/tokens/${f.token?.address}/info`, as_of: f.info?.as_of }; }
function flowSrc(f) { return { label: 'Coingecko pool trades', url: links.pool(f.pool?.address), api: `GET /onchain/networks/solana/pools/${f.pool?.address}/trades`, as_of: f.flow?.as_of }; }

export function hasCheck(id) { return !!CHECKS[id]; }

// Evaluate the rules whose stage is in `stages` (default: all). Returns per-rule
// log lines plus a verdict for the stages evaluated so far.
export function evaluate(facts, rules, { stages = STAGES } = {}) {
  const log = [];
  for (const rule of rules.rules || []) {
    if (!stages.includes(rule.stage)) continue;
    const fn = CHECKS[rule.id];
    if (!fn) { log.push({ rule: rule.id, stage: rule.stage, status: 'error', text: `Unknown rule id "${rule.id}"` }); continue; }
    let res;
    try { res = fn(facts, rule); } catch (e) { res = { status: 'missing', text: `Check failed: ${e.message}` }; }
    let outcome = res.status;
    if (res.status === 'missing') outcome = rule.on_missing === 'reject' ? 'fail' : rule.on_missing === 'skip' ? 'skip' : 'flag';
    log.push({ rule: rule.id, stage: rule.stage, label: rule.label, outcome, ...res });
  }
  const fails = log.filter((l) => l.outcome === 'fail');
  return {
    verdict: fails.length ? 'reject' : 'pass',
    primary_reason: fails[0] ? { rule: fails[0].rule, label: fails[0].label, text: fails[0].text } : null,
    reasons: fails.map((l) => ({ rule: l.rule, label: l.label, text: l.text })),
    flags: log.filter((l) => l.outcome === 'flag').map((l) => ({ rule: l.rule, label: l.label, text: l.text })),
    log,
  };
}

// --- normalisers shared by Node and browser --------------------------------

const tsMs = (s) => {
  if (s == null) return null;
  let t = Date.parse(s);
  if (!Number.isNaN(t)) return t;
  // tolerate "Fri 2026-12-04 11:40 AM EST (UTC-05:00)" style renderings
  const m = String(s).match(/(\d{4}-\d{2}-\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?.*?UTC([+-]\d{2}):(\d{2})/);
  if (!m) return null;
  let h = Number(m[2]);
  if (m[5] === 'PM' && h < 12) h += 12;
  if (m[5] === 'AM' && h === 12) h = 0;
  t = Date.parse(`${m[1]}T${String(h).padStart(2, '0')}:${m[3]}:${m[4] || '00'}${m[6]}:${m[7]}`);
  return Number.isNaN(t) ? null : t;
};
export const parseTime = tsMs;

// Coingecko pool resource (+ `included`) -> facts.pool / facts.token
export function poolFacts(p, included = [], asOf = new Date().toISOString()) {
  const a = p.attributes || {};
  const baseId = p.relationships?.base_token?.data?.id || '';
  const quoteId = p.relationships?.quote_token?.data?.id || '';
  const inc = (id) => included.find((x) => x.id === id)?.attributes || {};
  const created = tsMs(a.pool_created_at);
  const tx = a.transactions?.h24 || {};
  return {
    pool: {
      address: a.address,
      name: a.name,
      dex: p.relationships?.dex?.data?.id || null,
      created_at: created ? new Date(created).toISOString() : null,
      age_h: created ? Math.round(((Date.parse(asOf) - created) / 36e5) * 100) / 100 : null,
      reserve_usd: num(a.reserve_in_usd),
      fdv_usd: num(a.fdv_usd),
      market_cap_usd: num(a.market_cap_usd),
      price_usd: num(a.base_token_price_usd),
      volume_h24_usd: num(a.volume_usd?.h24),
      price_change_h1: num(a.price_change_percentage?.h1),
      price_change_h6: num(a.price_change_percentage?.h6),
      price_change_h24: num(a.price_change_percentage?.h24),
      buys_h24: num(tx.buys), sells_h24: num(tx.sells), buyers_h24: num(tx.buyers), sellers_h24: num(tx.sellers),
      trades_h1: num(a.transactions?.h1?.buys) != null ? num(a.transactions.h1.buys) + num(a.transactions.h1.sells) : null,
      as_of: asOf,
    },
    token: {
      address: baseId.replace(/^solana_/, ''),
      symbol: inc(baseId).symbol || (a.name || '').split(' / ')[0],
      name: inc(baseId).name || null,
      image: inc(baseId).image_url || null,
      quote: quoteId.replace(/^solana_/, ''),
      quote_symbol: inc(quoteId).symbol || (a.name || '').split(' / ')[1] || null,
    },
  };
}

// Solana jsonParsed mint account -> facts.mint
export function mintFacts(acc, { slot = null, asOf = new Date().toISOString() } = {}) {
  if (!acc || !acc.data || acc.data.parsed?.type !== 'mint') return null;
  const info = acc.data.parsed.info;
  const extensions = (info.extensions || []).map((e) => {
    const s = e.state || {};
    let active = true, detail = '';
    if (e.extension === 'transferFeeConfig') {
      const bps = Math.max(Number(s.newerTransferFee?.transferFeeBasisPoints || 0), Number(s.olderTransferFee?.transferFeeBasisPoints || 0));
      active = bps > 0; detail = `${bps / 100}% fee`;
    } else if (e.extension === 'transferHook') {
      active = !!s.programId; detail = s.programId ? `program ${short(s.programId)}` : '';
    } else if (e.extension === 'permanentDelegate') {
      active = !!s.delegate; detail = s.delegate ? `delegate ${short(s.delegate)}` : '';
    } else if (e.extension === 'defaultAccountState') {
      active = /frozen/i.test(s.accountState || ''); detail = s.accountState || '';
    }
    return { name: e.extension, active, detail };
  });
  return {
    program: acc.owner === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' ? 'spl-token-2022' : 'spl-token',
    mint_authority: info.mintAuthority || null,
    freeze_authority: info.freezeAuthority || null,
    supply: info.supply, decimals: info.decimals,
    extensions, slot, as_of: asOf,
  };
}

// Coingecko token info -> facts.info
export function infoFacts(a, asOf = new Date().toISOString()) {
  if (!a) return null;
  return {
    is_honeypot: a.is_honeypot ?? null,
    developer_holding_pct: num(a.developer_holding_percentage),
    holders_count: num(a.holders?.count),
    top10_pct: num(a.holders?.distribution_percentage?.top_10),
    gt_score: num(a.gt_score),
    categories: a.categories || [],
    as_of: asOf,
  };
}

// Coingecko pool trades -> facts.flow (who is doing the buying)
export function flowFacts(trades, asOf = new Date().toISOString()) {
  if (!Array.isArray(trades)) return null;
  const byWallet = new Map();
  let buyVol = 0, buys = 0;
  for (const t of trades) {
    const a = t.attributes || t;
    if (a.kind !== 'buy') continue;
    const v = num(a.volume_in_usd) || 0;
    buys++; buyVol += v;
    byWallet.set(a.tx_from_address, (byWallet.get(a.tx_from_address) || 0) + v);
  }
  let top = null, topV = 0;
  for (const [w, v] of byWallet) if (v > topV) { top = w; topV = v; }
  const first = trades.length ? tsMs((trades[trades.length - 1].attributes || {}).block_timestamp) : null;
  const last = trades.length ? tsMs((trades[0].attributes || {}).block_timestamp) : null;
  return {
    trades: trades.length, buys, unique_buyers: byWallet.size,
    buy_volume_usd: Math.round(buyVol * 100) / 100,
    top_buyer: top, top_buyer_usd: Math.round(topV * 100) / 100,
    top_buyer_share_pct: buyVol > 0 ? Math.round((topV / buyVol) * 1000) / 10 : 0,
    window: first && last ? { from: new Date(first).toISOString(), to: new Date(last).toISOString() } : null,
    as_of: asOf,
  };
}

// Watchlist re-check of an earlier pass: compares then vs now.
export function recheckVerdict(then, now, rc) {
  const reasons = [];
  const lines = [];
  if (!now.pool) return { verdict: 'gone', reasons: ['Pool no longer returned by Coingecko'], lines };
  const r0 = then.pool.reserve_usd, r1 = now.pool.reserve_usd;
  const p0 = then.pool.price_usd, p1 = now.pool.price_usd;
  const kept = r0 && r1 != null ? (r1 / r0) * 100 : null;
  const chg = p0 && p1 != null ? ((p1 - p0) / p0) * 100 : null;
  lines.push({ k: 'liquidity', then: r0, now: r1, change_pct: kept != null ? kept - 100 : null });
  lines.push({ k: 'price', then: p0, now: p1, change_pct: chg });
  if (kept != null && kept < rc.min_liquidity_retained_pct) reasons.push(`Liquidity fell to ${fmtPct(kept)} of pass-time level (${fmtUsd(r0)} -> ${fmtUsd(r1)})`);
  if (chg != null && chg < -rc.max_drawdown_pct) reasons.push(`Price down ${fmtPct(-chg)} since pass`);
  if (rc.require_authorities_revoked && now.mint && (now.mint.mint_authority || now.mint.freeze_authority)) reasons.push('An authority is live again on-chain');
  if (now.pool.trades_h1 != null && now.pool.trades_h1 < rc.min_trades_h1) reasons.push(`No trades in the last hour`);
  return { verdict: reasons.length ? 'faded' : 'survived', reasons, lines };
}
