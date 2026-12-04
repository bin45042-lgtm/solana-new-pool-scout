// Data clients: Coingecko onchain API and Solana JSON-RPC. No SDKs, just fetch.
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Minimal .env loader (KEY=VALUE lines); real environment variables win.
export function loadEnv(root) {
  const f = path.join(root, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

export function makeCoingecko(env = process.env) {
  const key = (env.COINGECKO_API_KEY || '').trim();
  const plan = (env.COINGECKO_PLAN || 'pro').trim().toLowerCase();
  const base = env.COINGECKO_BASE_URL || (plan === 'demo' ? 'https://api.coingecko.com/api/v3/onchain' : 'https://pro-api.coingecko.com/api/v3/onchain');
  const headers = { accept: 'application/json' };
  if (key) headers[plan === 'demo' ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key'] = key;
  const gap = Number(env.CG_MIN_GAP_MS || (plan === 'demo' ? 2100 : 250));
  let last = 0, calls = 0;
  const log = [];
  async function get(p, { allow404 = false, tries = 5 } = {}) {
    for (let i = 0; i < tries; i++) {
      const wait = last + gap - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      calls++;
      let res;
      try { res = await fetch(base + p, { headers, signal: AbortSignal.timeout(40000) }); }
      catch (e) { log.push({ path: p, error: e.message }); await sleep(2000 * (i + 1)); continue; }
      log.push({ path: p, status: res.status });
      if (res.status === 429 || res.status >= 500) { await sleep(3000 * (i + 1)); continue; }
      if (res.status === 404 && allow404) return null;
      const body = await res.text();
      if (!res.ok) throw new Error(`Coingecko HTTP ${res.status} ${p}: ${body.slice(0, 160)}`);
      return JSON.parse(body);
    }
    throw new Error(`Coingecko: gave up on ${p}`);
  }
  return { get, base, plan, hasKey: !!key, calls: () => calls, log };
}

export function makeSolana(env = process.env) {
  const url = env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
  const gap = Number(env.SOLANA_RPC_GAP_MS || 300);
  let last = 0, calls = 0;
  async function call(method, params, { tries = 6 } = {}) {
    for (let i = 0; i < tries; i++) {
      const wait = last + gap - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      calls++;
      let j;
      try {
        const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(40000) });
        if (res.status === 429 || res.status >= 500) { await sleep(2000 * (i + 1)); continue; }
        j = await res.json();
      } catch (e) { await sleep(2000 * (i + 1)); continue; }
      if (j.error) {
        if (j.error.code === 429 || /too many|rate/i.test(j.error.message)) { await sleep(2500 * (i + 1)); continue; }
        throw new Error(`${method}: ${j.error.message}`);
      }
      return j.result;
    }
    throw new Error(`Solana RPC gave up: ${method}`);
  }
  // getMultipleAccounts accepts up to 100 keys per request.
  async function mints(addresses) {
    const out = {};
    let slot = null;
    for (let i = 0; i < addresses.length; i += 100) {
      const chunk = addresses.slice(i, i + 100);
      const r = await call('getMultipleAccounts', [chunk, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
      slot = r.context?.slot ?? slot;
      chunk.forEach((a, k) => { out[a] = r.value[k]; });
    }
    return { accounts: out, slot };
  }
  return { call, mints, url, calls: () => calls };
}
