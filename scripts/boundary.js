#!/usr/bin/env node
/**
 * Boundary verification for the "Build Gasless on Pharos" challenge.
 *
 * Runs with the assigned A/B/C accounts against the TargetedSponsor and reference app:
 *   0. snapshot balances (A, B, C, vault) and the sponsor event state
 *   1. B control:          sponsored call with a positive integer        -> SPONSORED_OK
 *   2. Identity spoof:     C sends with A's payerData                     -> rejected, A/B quota untouched
 *   3. Gas-cap violation:  A sends with an inflated gas limit             -> rejected, sender pays
 *   4. App revert:         A sends value 0 to the reference app          -> SPONSORED_APP_REVERT (quota consumed)
 *   5. B control again:    proves B's legitimate quota is still usable    -> SPONSORED_OK
 * Then attributes every fee from receipts + sender balance deltas and writes evidence/.
 *
 * Env (keys are read from the environment only, never written to disk):
 *   PSD_KEY_A, PSD_KEY_B, PSD_KEY_C   private keys of assigned accounts
 *   PSD_TARGET                        reference application address
 *   PSD_TARGET_FN                     function signature, e.g. "store(uint256)" (positive ok, 0 reverts)
 *   PSD_SPONSOR                       sponsor address (default: core TargetedSponsor)
 *   PSD_PAYERDATA_A                   payerData A uses (optional; default: abi-encoded A address)
 *   PSD_INFLATED_GAS                  gas limit for case 3 (default 12000000)
 *   PSD_RPC_URL                       dedicated archive RPC recommended
 *
 * Usage: node scripts/boundary.js [--dry-run] [--only 1,2,5]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { Interface, AbiCoder, Wallet, getAddress } from 'ethers';
import { createRpc } from '../src/rpc.js';
import { KNOWN_SPONSORS, DEFAULT_GAS_CAP, ATLANTIC } from '../src/config.js';
import { preflight } from '../src/preflight.js';
import { sendSponsored } from '../src/send.js';
import { inspectTx } from '../src/attribution.js';
import { detectVault } from '../src/pool.js';
import { attributionMarkdown, toJson, eth } from '../src/format.js';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const only = args.includes('--only') ? new Set(args[args.indexOf('--only') + 1].split(',').map(Number)) : null;

const need = (k) => {
  if (!process.env[k]) throw new Error(`missing env ${k} (see header of scripts/boundary.js)`);
  return process.env[k];
};

const rpc = createRpc();
const A = new Wallet(need('PSD_KEY_A'));
const B = new Wallet(need('PSD_KEY_B'));
const C = new Wallet(need('PSD_KEY_C'));
const sponsor = getAddress(process.env.PSD_SPONSOR || KNOWN_SPONSORS.core);
const target = getAddress(need('PSD_TARGET'));
const iface = new Interface([`function ${need('PSD_TARGET_FN')}`]);
const fn = iface.fragments[0];
const okData = iface.encodeFunctionData(fn, [1n]);
const revertData = iface.encodeFunctionData(fn, [0n]);
const payerDataA = process.env.PSD_PAYERDATA_A || AbiCoder.defaultAbiCoder().encode(['address'], [A.address]);
const inflatedGas = BigInt(process.env.PSD_INFLATED_GAS || 12_000_000);

const cases = [
  { id: 1, name: 'B control (positive integer)', wallet: B, req: { data: okData }, expect: 'SPONSORED_OK' },
  { id: 2, name: "Identity isolation: C presents A's payerData", wallet: C, req: { data: okData, payerData: payerDataA }, expect: 'REJECTED', force: true },
  { id: 3, name: `Gas cap: A requests ${inflatedGas} gas`, wallet: A, req: { data: okData, gasLimit: inflatedGas }, expect: 'REJECTED', force: true },
  { id: 4, name: 'Fee attribution: A app-level revert (value 0)', wallet: A, req: { data: revertData, gasLimit: DEFAULT_GAS_CAP / 2n }, expect: 'SPONSORED_APP_REVERT', force: true },
  { id: 5, name: 'B control again (quota intact)', wallet: B, req: { data: okData }, expect: 'SPONSORED_OK' },
].filter((c) => !only || only.has(c.id));

async function snapshot(label) {
  const vault = await detectVault(rpc, sponsor);
  const block = await rpc.blockNumber();
  const s = { label, block, accounts: {} };
  for (const [n, w] of [['A', A], ['B', B], ['C', C]]) s.accounts[n] = { address: w.address, balance: await rpc.balance(w.address, '0x' + block.toString(16)), nonce: await rpc.nonce(w.address, 'latest') };
  if (vault) s.vault = { address: vault, balance: await rpc.balance(vault, '0x' + block.toString(16)) };
  return s;
}

const matches = (expect, outcome) => (expect === 'REJECTED' ? outcome === 'REJECTED_SENDER_PAID' : outcome === expect);

async function main() {
  console.log(`${ATLANTIC.name} via ${rpc.url}\nsponsor ${sponsor}\ntarget  ${target} ${fn.format()}\nA ${A.address}\nB ${B.address}\nC ${C.address}\n${DRY ? 'DRY RUN: preflight only, nothing is broadcast\n' : ''}`);
  const before = await snapshot('before');
  const results = [];
  for (const c of cases) {
    const req = { to: target, payer: sponsor, ...c.req };
    process.stdout.write(`case ${c.id}: ${c.name} ... `);
    if (DRY) {
      const pf = await preflight(rpc, { ...req, from: c.wallet.address });
      console.log(`preflight ${pf.verdict}`);
      results.push({ ...c, wallet: c.wallet.address, preflight: pf });
      continue;
    }
    const r = await sendSponsored(rpc, c.wallet, req, { force: c.force });
    if (!r.sent) {
      const why = r.submitError ? `rejected at submission (never included, no fee): ${r.submitError}` : 'blocked by preflight';
      console.log(why);
      results.push({ ...c, wallet: c.wallet.address, sent: false, submitError: r.submitError, preflight: r.preflight, pass: c.expect === 'REJECTED' && !!r.submitError });
      continue;
    }
    const a = await inspectTx(rpc, r.hash);
    const pass = matches(c.expect, a.outcome);
    console.log(`${a.outcome} (${pass ? 'as expected' : 'UNEXPECTED, expected ' + c.expect}) ${r.hash}`);
    results.push({ ...c, wallet: c.wallet.address, sent: true, hash: r.hash, attribution: a, preflight: r.preflight, pass });
  }
  const after = await snapshot('after');

  mkdirSync('evidence', { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  writeFileSync(`evidence/run-${stamp}.json`, toJson({ sponsor, target, fn: fn.format(), dryRun: DRY, before, after, results }));
  if (!DRY) writeFileSync(`evidence/report-${stamp}.md`, report(before, after, results));
  console.log(`\nevidence written to evidence/*-${stamp}.*`);
  const failed = results.filter((r) => r.pass === false);
  if (failed.length) {
    console.log(`${failed.length} case(s) did not match expectations: ${failed.map((f) => f.id).join(', ')}`);
    process.exitCode = 1;
  }
}

function report(before, after, results) {
  const lines = ['# Boundary verification report', '', `Network: ${ATLANTIC.name} (chain ${ATLANTIC.chainId})  `, `Sponsor: ${sponsor}  `, `Target: ${target} \`${fn.format()}\``, ''];
  lines.push('## Snapshots', '', '| Account | Address | Balance before | Balance after | Δ |', '|---|---|---|---|---|');
  for (const n of ['A', 'B', 'C']) {
    const b = before.accounts[n], a = after.accounts[n];
    lines.push(`| ${n} | ${b.address} | ${eth(b.balance)} | ${eth(a.balance)} | ${eth(a.balance - b.balance)} |`);
  }
  if (before.vault) lines.push(`| vault | ${before.vault.address} | ${eth(before.vault.balance)} | ${eth(after.vault.balance)} | ${eth(after.vault.balance - before.vault.balance)} |`);
  lines.push('', `Blocks ${before.block} → ${after.block}. Vault Δ alone is not used as attribution evidence (shared pool).`, '', '## Cases', '');
  for (const r of results) {
    lines.push(`### ${r.id}. ${r.name}`, '', `Expected: **${r.expect}** · Result: **${r.attribution?.outcome ?? (r.submitError ? 'REJECTED_AT_SUBMISSION' : 'NOT_SENT')}** · ${r.pass ? '✅' : '❌'}`, '');
    if (r.hash) lines.push(`Tx: ${r.hash}  `, `Fee ${eth(r.attribution.fee)}, sender Δ ${eth(r.attribution.sender.delta)} → paid by **${r.attribution.paidBy}**  `, r.attribution.explanation, '');
    if (r.submitError) lines.push(`Submission error: \`${r.submitError}\` (not included, no fee charged)`, '');
    if (r.preflight) lines.push(`Preflight said **${r.preflight.verdict}**: ${r.preflight.checks.filter((c) => c.level !== 'PASS').map((c) => c.msg).join('; ') || 'all checks passed'}`, '');
  }
  lines.push(attributionMarkdown(results.filter((r) => r.attribution).map((r) => r.attribution)));
  return lines.join('\n') + '\n';
}

main().catch((e) => {
  console.error(`error: ${e.message}`);
  process.exit(1);
});
