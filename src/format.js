import { formatEther } from 'ethers';
import { txUrl } from './config.js';

export const eth = (w) => (w == null ? '-' : `${formatEther(w)} PHRS`);
const signed = (w) => (w > 0n ? '+' : '') + formatEther(w);

export const jsonReplacer = (_k, v) => (typeof v === 'bigint' ? v.toString() : v);
export const toJson = (x) => JSON.stringify(x, jsonReplacer, 2);

const COLOR = { PASS: '\x1b[32m', WARN: '\x1b[33m', FAIL: '\x1b[31m', OK: '\x1b[32m', CAUTION: '\x1b[33m', BLOCK: '\x1b[31m' };
const R = '\x1b[0m';
const c = (lvl, s) => (process.stdout.isTTY ? `${COLOR[lvl] || ''}${s}${R}` : s);

export function printPreflight(pf) {
  console.log(`Preflight verdict: ${c(pf.verdict, pf.verdict)}`);
  for (const k of pf.checks) console.log(`  [${c(k.level, k.level.padEnd(4))}] ${k.id.padEnd(16)} ${k.msg}`);
}

export function printInspect(r) {
  if (r.pending) return console.log(`${r.hash}: pending`);
  console.log(`${r.hash}  (${txUrl(r.hash)})`);
  console.log(`  type ${r.type}  block ${r.block}  status ${r.status ? 'success' : 'failed'}`);
  console.log(`  from ${r.from}\n  to   ${r.to}\n  payer ${r.payer ?? '-'}  payerData ${r.payerData ?? '-'}`);
  console.log(`  gas ${r.gasUsed}/${r.gasLimit} @ ${r.effectiveGasPrice} wei  fee ${eth(r.fee)}`);
  console.log(`  sender balance ${eth(r.sender.before)} -> ${eth(r.sender.after)} (${signed(r.sender.delta)})`);
  if (r.sameBlockTxsFromSender) console.log(`  note: ${r.sameBlockTxsFromSender} other tx(s) from sender in this block`);
  console.log(`  OUTCOME ${r.outcome}  paid by: ${r.paidBy.toUpperCase()}`);
  console.log(`  ${r.explanation}`);
  for (const e of r.sponsorEvents)
    console.log(`  sponsor event: user ${e.user} period ${e.period} count ${e.count} reserved ${eth(e.reservedCost)} remaining ${eth(e.remaining)}`);
  for (const h of r.hints) console.log(`  hint: ${h}`);
}

/** Markdown fee-attribution table for submission write-ups. */
export function attributionMarkdown(rows, title = 'Fee attribution') {
  const out = [`## ${title}`, '', '| Tx | Sender | Status | Fee (PHRS) | Sender Δ | Outcome | Paid by |', '|---|---|---|---|---|---|---|'];
  for (const r of rows) {
    if (r.error) {
      out.push(`| ${r.hash} | - | - | - | - | error: ${r.error} | - |`);
      continue;
    }
    out.push(
      `| [${r.hash.slice(0, 10)}…](${txUrl(r.hash)}) | ${r.from.slice(0, 8)}… | ${r.status ? 'success' : 'failed'} | ${formatEther(r.fee)} | ${signed(r.sender.delta)} | ${r.outcome} | ${r.paidBy} |`,
    );
  }
  out.push('', 'Method: sender balance read at block N-1 and N (archive RPC); value transfers added back; other same-block txs from the sender are subtracted. Sender Δ = 0 ⇒ sponsor paid; Sender Δ = −fee ⇒ sender paid.');
  return out.join('\n');
}
