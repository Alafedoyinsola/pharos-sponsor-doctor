import { getAddress, formatEther } from 'ethers';
import { SPONSOR_EVENT_TOPIC } from './config.js';
import { decodeSponsorLogs } from './attribution.js';
import { hex, sleep } from './rpc.js';

// Selector observed on both sponsor implementations that returns the funding vault address.
const VAULT_SELECTOR = '0x7b103999';

export async function detectVault(rpc, sponsor) {
  try {
    const r = await rpc.call('eth_call', [{ to: sponsor, data: VAULT_SELECTOR }, 'latest']);
    if (r && r.length === 66) {
      const a = getAddress('0x' + r.slice(26));
      if ((await rpc.code(a)) !== '0x') return a;
    }
  } catch {}
  return null;
}

/** Sponsor approvals in the last `lookback` blocks (RPC caps getLogs at 1,000 blocks). */
export async function recentSponsorships(rpc, sponsor, lookback = 1000n) {
  const head = await rpc.blockNumber();
  const from = head > lookback ? head - lookback + 1n : 0n;
  const logs = await rpc.call('eth_getLogs', [{ address: sponsor, topics: [SPONSOR_EVENT_TOPIC], fromBlock: hex(from), toBlock: hex(head) }]);
  return { head, from, events: decodeSponsorLogs(logs) };
}

/**
 * Watch a sponsor pool. Prints balance, burn rate and ETA to depletion; flags when below threshold.
 * onSample is called with each sample (used for JSON output).
 */
export async function watchPool(rpc, { sponsor, vault, intervalMs = 30_000, thresholdWei = 0n, samples = Infinity, onSample }) {
  const history = [];
  for (let i = 0; i < samples; i++) {
    const head = await rpc.blockNumber();
    const bal = await rpc.balance(vault, hex(head));
    const now = Date.now();
    history.push({ t: now, head, bal });
    const first = history[0];
    const dt = (now - first.t) / 1000;
    const burned = first.bal - bal;
    const ratePerMin = dt > 0 ? Number(formatEther(burned)) / (dt / 60) : 0;
    const etaMin = ratePerMin > 0 ? Number(formatEther(bal)) / ratePerMin : null;
    let recent = null;
    if (sponsor) {
      try {
        recent = (await recentSponsorships(rpc, sponsor, 200n)).events.length;
      } catch {}
    }
    const alert = thresholdWei > 0n && bal < thresholdWei ? 'LOW' : null;
    onSample({ head, vault, balance: bal, burnedSinceStart: burned, ratePerMin, etaMin, approvalsLast200Blocks: recent, alert });
    if (i + 1 < samples) await sleep(intervalMs);
  }
}
