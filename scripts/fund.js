#!/usr/bin/env node
// Split testnet PHRS from account A to B and C with ordinary self-paid transfers.
// Usage: node scripts/fund.js <amountEachPHRS>   (keys from env PSD_KEY_A/B/C)
import { JsonRpcProvider, Wallet, parseEther, formatEther } from 'ethers';
import { ATLANTIC, txUrl } from '../src/config.js';
const p = new JsonRpcProvider(ATLANTIC.rpc, Number(ATLANTIC.chainId), { staticNetwork: true });
const A = new Wallet(process.env.PSD_KEY_A, p);
const amt = parseEther(process.argv[2] || '0.003');
for (const k of ['PSD_KEY_B', 'PSD_KEY_C']) {
  const to = new Wallet(process.env[k]).address;
  const tx = await A.sendTransaction({ to, value: amt });
  const rc = await tx.wait();
  console.log(`${k.slice(-1)} ${to} +${formatEther(amt)} PHRS  status ${rc.status}  ${txUrl(tx.hash)}`);
}
console.log(`A balance now ${formatEther(await p.getBalance(A.address))} PHRS`);
