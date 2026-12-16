#!/usr/bin/env node
/**
 * Warmup + boundary evidence against the permissionless FaucetSponsor (no assigned quotas needed).
 *   1. B control: valid sponsored call                         -> expect SPONSORED_OK
 *   2. C over-cap gas limit (preflight BLOCKs; sent with force) -> expect REJECTED_SENDER_PAID
 *   3. A calls an unknown selector (app-level revert)          -> expect SPONSORED_APP_REVERT
 *   4. B control again                                          -> expect SPONSORED_OK
 * Keys from env PSD_KEY_A/B/C. Writes evidence/warmup-*.json and .md
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { Wallet } from 'ethers';
import { createRpc } from '../src/rpc.js';
import { KNOWN_SPONSORS } from '../src/config.js';
import { sendSponsored } from '../src/send.js';
import { inspectTx } from '../src/attribution.js';
import { attributionMarkdown, toJson, eth } from '../src/format.js';

const rpc = createRpc();
const W = { A: new Wallet(process.env.PSD_KEY_A), B: new Wallet(process.env.PSD_KEY_B), C: new Wallet(process.env.PSD_KEY_C) };
const S = KNOWN_SPONSORS.warmup;
const OVERCAP = BigInt(process.env.PSD_OVERCAP_GAS || 2_000_000);
const cases = [
  { id: 1, name: 'B control: valid sponsored call', w: 'B', req: { data: '0x06040618', gasLimit: 100000n }, expect: 'SPONSORED_OK' },
  { id: 2, name: `C over-cap gas limit (${OVERCAP})`, w: 'C', req: { data: '0x06040618', gasLimit: OVERCAP }, expect: 'REJECTED_SENDER_PAID', force: true },
  { id: 3, name: 'A app-level revert (unknown selector)', w: 'A', req: { data: '0xdeadbeef', gasLimit: 100000n }, expect: 'SPONSORED_APP_REVERT', force: true },
  { id: 4, name: 'B control again', w: 'B', req: { data: '0x06040618', gasLimit: 100000n }, expect: 'SPONSORED_OK' },
];

const snap = async () => Object.fromEntries(await Promise.all(Object.entries(W).map(async ([k, w]) => [k, { address: w.address, balance: await rpc.balance(w.address) }])));
const before = await snap();
const results = [];
for (const c of cases) {
  const r = await sendSponsored(rpc, W[c.w], { to: S, payer: S, ...c.req }, { force: c.force });
  const base = { id: c.id, name: c.name, sender: c.w, expect: c.expect, preflight: r.preflight?.verdict, preflightIssues: r.preflight?.checks.filter((x) => x.level !== 'PASS').map((x) => x.msg) };
  if (!r.sent) {
    results.push({ ...base, sent: false, submitError: r.submitError, pass: false });
    console.log(`case ${c.id}: not included (${r.submitError ?? 'preflight block'})`);
    continue;
  }
  const a = await inspectTx(rpc, r.hash);
  const pass = a.outcome === c.expect;
  results.push({ ...base, sent: true, hash: r.hash, attribution: a, pass });
  console.log(`case ${c.id}: ${c.name} -> ${a.outcome} (${pass ? 'as expected' : 'expected ' + c.expect}) preflight ${base.preflight} ${r.hash}`);
}
const after = await snap();

mkdirSync('evidence', { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
writeFileSync(`evidence/warmup-${stamp}.json`, toJson({ sponsor: S, before, after, results }));
const md = ['# Warmup / boundary evidence (FaucetSponsor)', '', `Sponsor: ${S}`, '', '| Account | Address | Before | After |', '|---|---|---|---|',
  ...Object.keys(W).map((k) => `| ${k} | ${before[k].address} | ${eth(before[k].balance)} | ${eth(after[k].balance)} |`), '', '## Cases', '',
  ...results.flatMap((r) => [`### ${r.id}. ${r.name}`, '', `Expected **${r.expect}** → got **${r.attribution?.outcome ?? 'NOT_INCLUDED: ' + r.submitError}** ${r.pass ? '✅' : '❌'}  `, `Preflight verdict: ${r.preflight}${r.preflightIssues?.length ? ' — ' + r.preflightIssues.join('; ') : ''}`, '']),
  attributionMarkdown(results.filter((r) => r.attribution).map((r) => r.attribution))].join('\n');
writeFileSync(`evidence/warmup-${stamp}.md`, md + '\n');
console.log(`evidence/warmup-${stamp}.{json,md}`);
