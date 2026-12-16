import { Wallet, getAddress } from 'ethers';
import { ATLANTIC } from './config.js';
import { sign53 } from './tx53.js';
import { preflight } from './preflight.js';
import { hex, sleep } from './rpc.js';

export function walletFromEnv(name) {
  const key = process.env[name];
  if (!key) throw new Error(`set ${name} to the private key of the sending account (never commit it)`);
  return new Wallet(key);
}

/**
 * Build, (optionally) preflight, sign and broadcast a 0x53 sponsored transaction.
 * `force` broadcasts even if preflight says BLOCK, which is how the boundary script
 * deliberately produces on-chain rejection evidence.
 */
export async function sendSponsored(rpc, wallet, req, { force = false, gasCap, wait = true, skipPreflight = false } = {}) {
  const from = getAddress(wallet.address);
  let pf = null;
  if (!skipPreflight) {
    pf = await preflight(rpc, { ...req, from }, { gasCap });
    if (pf.verdict === 'BLOCK' && !force) return { sent: false, preflight: pf };
  }
  const maxFeePerGas = BigInt(req.maxFeePerGas ?? (await rpc.gasPrice()));
  const gasLimit = BigInt(req.gasLimit ?? pf?.gasLimit ?? gasCap);
  const tx = {
    chainId: ATLANTIC.chainId,
    nonce: await rpc.nonce(from),
    maxPriorityFeePerGas: BigInt(req.maxPriorityFeePerGas ?? 0),
    maxFeePerGas,
    gasLimit,
    to: req.to,
    value: BigInt(req.value ?? 0),
    data: req.data ?? '0x',
    accessList: [],
    payer: req.payer,
    payerData: req.payerData ?? '0x',
  };
  const { raw, hash } = sign53(tx, wallet.signingKey);
  let submitError = null;
  try {
    await rpc.call('eth_sendRawTransaction', [raw]);
  } catch (e) {
    // Rejected at the RPC/mempool: never included, nobody pays. Record it, it is evidence too.
    submitError = e.message;
  }
  let receipt = null;
  if (!submitError && wait) receipt = await waitReceipt(rpc, hash);
  return { sent: !submitError, hash, submitError, receipt, preflight: pf, tx: { ...tx, nonce: hex(tx.nonce) } };
}

export async function waitReceipt(rpc, hash, timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await rpc.receipt(hash);
    if (r) return r;
    await sleep(2000);
  }
  throw new Error(`timed out waiting for ${hash}`);
}
