import { ATLANTIC } from './config.js';

export class RpcError extends Error {
  constructor(method, err) {
    super(`${method}: ${err.message}${err.data && err.data !== '0x' ? ` (data ${err.data})` : ''}`);
    this.code = err.code;
    this.data = err.data;
    this.rpcMessage = err.message;
  }
}

/**
 * Minimal JSON-RPC client. Uses raw fetch rather than an ethers provider because the
 * Pharos-specific fields (type 0x53, payer, payerData) must pass through untouched.
 * Retries on HTTP 429/5xx with backoff: the public RPC allows 500 requests / 5 min.
 */
export function createRpc(url = ATLANTIC.rpc, { retries = 4 } = {}) {
  let id = 0;
  async function call(method, params = []) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        });
      } catch (e) {
        if (attempt >= retries) throw e;
        await sleep(500 * 2 ** attempt);
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      const j = await res.json();
      if (j.error) throw new RpcError(method, j.error);
      return j.result;
    }
  }
  return {
    url,
    call,
    blockNumber: async () => BigInt(await call('eth_blockNumber')),
    balance: async (a, tag = 'latest') => BigInt(await call('eth_getBalance', [a, tag])),
    code: (a, tag = 'latest') => call('eth_getCode', [a, tag]),
    nonce: async (a, tag = 'pending') => BigInt(await call('eth_getTransactionCount', [a, tag])),
    tx: (h) => call('eth_getTransactionByHash', [h]),
    receipt: (h) => call('eth_getTransactionReceipt', [h]),
    block: (n, full = false) => call('eth_getBlockByNumber', [hex(n), full]),
    gasPrice: async () => BigInt(await call('eth_gasPrice')),
  };
}

export const hex = (n) => (typeof n === 'string' ? n : '0x' + BigInt(n).toString(16));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
