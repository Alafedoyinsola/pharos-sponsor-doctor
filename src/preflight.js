import { getAddress, formatEther } from 'ethers';
import { DEFAULT_GAS_CAP } from './config.js';
import { RpcError, hex } from './rpc.js';

/**
 * Preflight a 0x53 request before broadcast. Each check is PASS / WARN / FAIL.
 *
 * Why this matters: a sponsored request that is *included* but not approved charges the
 * sender, and an approved request that reverts still burns sponsor quota. Simulation alone
 * is not enough: confirmed Atlantic txs show a 12,000,000-gas request that simulated fine
 * but was rejected on-chain (sender paid), because the gas limit was outside the cap.
 */
export async function preflight(rpc, req, { gasCap = DEFAULT_GAS_CAP, block = 'latest' } = {}) {
  const checks = [];
  const add = (id, level, msg, extra) => checks.push({ id, level, msg, ...extra });

  const from = getAddress(req.from);
  const payer = getAddress(req.payer);
  const to = req.to ? getAddress(req.to) : null;
  const value = BigInt(req.value ?? 0);
  const data = req.data ?? '0x';
  const payerData = req.payerData ?? '0x';

  // 1. payer must be a contract
  const payerCode = await rpc.code(payer, block);
  if (payerCode === '0x') add('payer-code', 'FAIL', `payer ${payer} has no code; it cannot run willPay`);
  else add('payer-code', 'PASS', `payer is a contract (${(payerCode.length - 2) / 2} bytes)`);

  // 2. value
  if (value !== 0n) add('value', 'WARN', `nonzero value ${value}: most sponsor policies reject value transfers`);
  else add('value', 'PASS', 'value is 0');

  // 3. simulate as a sponsored call
  const base = { type: '0x53', from, to, data, value: hex(value), payer, payerData };
  let simOk = false;
  try {
    const ret = await rpc.call('eth_call', [{ ...base, gas: hex(req.gasLimit ?? gasCap) }, block]);
    simOk = true;
    add('simulate', 'PASS', 'sponsored eth_call succeeded', { returnData: ret });
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    add('simulate', 'FAIL', `sponsored call reverts: ${e.rpcMessage || 'execution reverted'}`, {
      revertData: e.data,
      note: 'if broadcast and approved, this still CONSUMES sponsor quota (app-level revert)',
    });
  }

  // 4. gas sizing
  let estimate = null;
  if (simOk) {
    try {
      estimate = BigInt(await rpc.call('eth_estimateGas', [base, block]));
    } catch (e) {
      add('estimate', 'WARN', `estimateGas failed: ${e.message}`);
    }
  }
  const gasLimit = req.gasLimit != null ? BigInt(req.gasLimit) : estimate != null ? (estimate * 12n) / 10n : null;
  if (gasLimit != null) {
    if (gasLimit > gasCap)
      add('gas-cap', 'FAIL', `gas limit ${gasLimit} exceeds cap ${gasCap}; sponsor may reject on-chain and the SENDER pays`);
    else add('gas-cap', 'PASS', `gas limit ${gasLimit} within cap ${gasCap}`);
    if (estimate != null) {
      if (gasLimit < estimate) add('gas-low', 'FAIL', `gas limit ${gasLimit} below estimate ${estimate}: out-of-gas revert would burn quota`);
      else if (gasLimit > estimate * 3n)
        add('gas-oversized', 'WARN', `gas limit is ${Number((gasLimit * 10n) / estimate) / 10}x the estimate (${estimate}); sponsors reserve gasLimit*maxFee against quota`);
      else add('gas-fit', 'PASS', `estimate ${estimate}, limit ${gasLimit}`);
    }
  }

  // 5. fee exposure if rejected (sender pays when an unapproved request is included)
  const maxFee = BigInt(req.maxFeePerGas ?? (await rpc.gasPrice()));
  const exposure = (gasLimit ?? gasCap) * maxFee;
  const bal = await rpc.balance(from, block);
  if (bal < exposure)
    add('sender-exposure', 'WARN', `sender balance ${formatEther(bal)} PHRS < worst-case fee ${formatEther(exposure)} PHRS if the sponsor rejects`);
  else add('sender-exposure', 'PASS', `sender can cover worst-case rejection fee (${formatEther(exposure)} PHRS)`);

  const verdict = checks.some((c) => c.level === 'FAIL') ? 'BLOCK' : checks.some((c) => c.level === 'WARN') ? 'CAUTION' : 'OK';
  return { verdict, gasLimit, estimate, maxFeePerGas: maxFee, checks };
}
