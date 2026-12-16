import { AbiCoder, getAddress, formatEther } from 'ethers';
import { SPONSOR_EVENT_TOPIC, SPONSORED_TX_TYPE, DEFAULT_GAS_CAP } from './config.js';
import { hex } from './rpc.js';

export const Outcome = {
  SPONSORED_OK: 'SPONSORED_OK', // sponsor approved, call succeeded, sponsor paid
  SPONSORED_APP_REVERT: 'SPONSORED_APP_REVERT', // sponsor approved, app reverted: quota consumed, payer paid
  REJECTED_SENDER_PAID: 'REJECTED_SENDER_PAID', // sponsor rejected but tx included: sender paid gas
  SENDER_PAID_SUCCESS: 'SENDER_PAID_SUCCESS', // 0x53 executed but sender was charged (unexpected)
  SELF_PAID: 'SELF_PAID', // ordinary (non-0x53) transaction
  AMBIGUOUS: 'AMBIGUOUS', // balance evidence does not isolate this tx
};

const EXPLAIN = {
  SPONSORED_OK: 'Sponsor approved and paid the fee. Sender balance unchanged.',
  SPONSORED_APP_REVERT:
    'Sponsor approved, but the application reverted. Per protocol rules the revert still consumes sponsor quota and the payer is charged; the sender paid nothing.',
  REJECTED_SENDER_PAID:
    'Sponsor did not cover this transaction, but it was still included on-chain, so the SENDER paid the gas.',
  SENDER_PAID_SUCCESS: 'Executed successfully, but the sender was charged instead of the sponsor.',
  SELF_PAID: 'Ordinary self-paid transaction.',
  AMBIGUOUS:
    'Sender balance change does not match a single outcome (other activity from this sender in the same block?). Check the block manually.',
};

/**
 * Pure classifier: given the receipt status, fee and the sender's balance delta for the block
 * (with value transfers already added back), decide who paid.
 */
export function classify({ type, status, fee, senderDelta, senderOtherFees = 0n }) {
  if (type !== SPONSORED_TX_TYPE) return Outcome.SELF_PAID;
  const own = senderDelta + senderOtherFees; // remove fees of the sender's other txs in the block
  if (own === 0n) return status ? Outcome.SPONSORED_OK : Outcome.SPONSORED_APP_REVERT;
  if (own === -fee) return status ? Outcome.SENDER_PAID_SUCCESS : Outcome.REJECTED_SENDER_PAID;
  return Outcome.AMBIGUOUS;
}

export function decodeSponsorLogs(logs) {
  const coder = AbiCoder.defaultAbiCoder();
  return logs
    .filter((l) => l.topics[0] === SPONSOR_EVENT_TOPIC)
    .map((l) => {
      const [count, reservedCost, remaining] = coder.decode(['uint256', 'uint256', 'uint256'], l.data);
      return {
        sponsor: getAddress(l.address),
        user: getAddress('0x' + l.topics[1].slice(26)),
        period: BigInt(l.topics[2]),
        count,
        reservedCost,
        remaining,
      };
    });
}

/**
 * Latest sponsor approval event for `user` at or before `toBlock`, searched backwards in
 * 1,000-block windows (RPC limit). Returns { remaining, block } or null.
 */
export async function lastKnownQuota(rpc, sponsor, user, toBlock, windows = 5) {
  const userTopic = '0x' + user.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  for (let i = 0, end = toBlock; i < windows && end > 0n; i++, end -= 1000n) {
    const from = end > 999n ? end - 999n : 0n;
    const logs = await rpc.call('eth_getLogs', [{ address: sponsor, topics: [SPONSOR_EVENT_TOPIC, userTopic], fromBlock: hex(from), toBlock: hex(end) }]);
    if (logs.length) {
      const last = logs[logs.length - 1];
      return { remaining: decodeSponsorLogs([last])[0].remaining, block: BigInt(last.blockNumber) };
    }
  }
  return null;
}

/** Likely causes for a rejection, derived from the tx itself. */
export async function rejectionHints(rpc, t, gasCap = DEFAULT_GAS_CAP) {
  const hints = [];
  const gas = BigInt(t.gas);
  if (gas > gasCap)
    hints.push(`gas limit ${gas} exceeds the ${gasCap} cap; sponsors reserve gasLimit*maxFee against quota`);
  if (BigInt(t.value) !== 0n) hints.push(`nonzero value (${t.value}) is usually not sponsorable`);
  const payerCode = await rpc.code(t.payer, hex(BigInt(t.blockNumber) - 1n));
  if (payerCode === '0x') hints.push(`payer ${t.payer} has no contract code (not a sponsor)`);
  if (t.payerData && t.payerData !== '0x') hints.push(`payerData present (${(t.payerData.length - 2) / 2} bytes): check it matches what the sponsor expects for this sender`);
  // Quota check: compare this request's reservation with the sender's last known remaining quota.
  if (payerCode !== '0x') {
    const q = await lastKnownQuota(rpc, t.payer, t.from, BigInt(t.blockNumber) - 1n);
    if (q) {
      const reservation = gas * BigInt(t.gasPrice ?? t.maxFeePerGas);
      if (reservation > q.remaining)
        hints.unshift(`reservation ${formatEther(reservation)} PHRS (gasLimit × price) exceeds the sender's remaining quota ${formatEther(q.remaining)} PHRS (sponsor event at block ${q.block}): quota exhausted for this request`);
    }
  }
  return hints;
}

/** Full on-chain attribution of one transaction. Needs an archive-capable RPC. */
export async function inspectTx(rpc, hash, { gasCap } = {}) {
  const [t, rc] = await Promise.all([rpc.tx(hash), rpc.receipt(hash)]);
  if (!t) throw new Error(`transaction ${hash} not found`);
  if (!rc) return { hash, pending: true, tx: t };
  const type = Number(BigInt(t.type));
  const block = BigInt(t.blockNumber);
  const status = BigInt(rc.status) === 1n;
  const fee = BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice);

  const [before, after, blk] = await Promise.all([
    rpc.balance(t.from, hex(block - 1n)),
    rpc.balance(t.from, hex(block)),
    rpc.block(block, true),
  ]);
  // Value leaves the sender regardless of who pays gas; add it back if the call succeeded.
  const valueOut = status ? BigInt(t.value) : 0n;
  const senderDelta = after - before + valueOut;

  // Other txs from this sender in the same block distort the delta. Account for those we can.
  const others = blk.transactions.filter((x) => x.from.toLowerCase() === t.from.toLowerCase() && x.hash !== t.hash);
  let senderOtherFees = 0n;
  let othersResolved = true;
  for (const o of others) {
    const r = await rpc.receipt(o.hash);
    const oType = Number(BigInt(o.type));
    if (oType !== SPONSORED_TX_TYPE) senderOtherFees += BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice) + (BigInt(r.status) ? BigInt(o.value) : 0n);
    else othersResolved = false; // another 0x53 in the same block: cannot separate
  }

  let outcome = classify({ type, status, fee, senderDelta, senderOtherFees });
  if (!othersResolved) outcome = Outcome.AMBIGUOUS;

  const payerBefore = t.payer ? await rpc.balance(t.payer, hex(block - 1n)) : null;
  const payerAfter = t.payer ? await rpc.balance(t.payer, hex(block)) : null;

  const result = {
    hash,
    block,
    type: '0x' + type.toString(16),
    from: getAddress(t.from),
    to: t.to ? getAddress(t.to) : null,
    payer: t.payer ? getAddress(t.payer) : null,
    payerData: t.payerData ?? null,
    gasLimit: BigInt(t.gas),
    gasUsed: BigInt(rc.gasUsed),
    effectiveGasPrice: BigInt(rc.effectiveGasPrice),
    fee,
    status,
    sender: { before, after, delta: after - before },
    payerAccount: t.payer ? { before: payerBefore, after: payerAfter, delta: payerAfter - payerBefore } : null,
    sameBlockTxsFromSender: others.length,
    outcome,
    explanation: EXPLAIN[outcome],
    paidBy:
      outcome === Outcome.SPONSORED_OK || outcome === Outcome.SPONSORED_APP_REVERT
        ? 'sponsor'
        : outcome === Outcome.AMBIGUOUS
          ? 'unknown'
          : 'sender',
    sponsorEvents: decodeSponsorLogs(rc.logs),
    hints: [],
  };
  if (outcome === Outcome.REJECTED_SENDER_PAID || outcome === Outcome.SENDER_PAID_SUCCESS)
    result.hints = await rejectionHints(rpc, t, gasCap);
  return result;
}
