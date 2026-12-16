import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Wallet, keccak256 } from 'ethers';
import { verifyRpcTx, sign53, signingHash } from '../src/tx53.js';
import { classify, decodeSponsorLogs, Outcome } from '../src/attribution.js';

// Confirmed Atlantic Testnet 0x53 txs (as returned by eth_getTransactionByHash).
const FIXTURES = [
  {
    hash: '0x0e986b3e70499f902ff70106a362ad62ece2220276fc7d11b096ba347f6daa0c',
    chainId: '0xa8231', nonce: '0x2', maxPriorityFeePerGas: '0x0', maxFeePerGas: '0x3b9aca00', gas: '0x493e0',
    to: '0x0873e89858d3b08da1b7bd63a8846a12ffdb1356', value: '0x0', input: '0x06040618', accessList: [],
    payer: '0x0873e89858d3b08da1b7bd63a8846a12ffdb1356', payerData: '0x',
    v: '0x0', r: '0xe84a2ccd9c41ddf0f93ee5b58c3b5cc3a78fa32f23f46a7c45f804198945118e', s: '0x4624477cf71632a4705e97f58ba6ae4104f10c6a55ef025c60363d3ae3f5e912',
    from: '0x189768955b0cbc6e86146726486b22e74f110984',
  },
  {
    hash: '0x109309c9f120334668d0d70a356ded8c7500f43f35dca0955c147b3af8f7f753',
    chainId: '0xa8231', nonce: '0x0', maxPriorityFeePerGas: '0x0', maxFeePerGas: '0x3b9aca00', gas: '0xea60',
    to: '0x0873e89858d3b08da1b7bd63a8846a12ffdb1356', value: '0x0', input: '0x01ffc9a701ffc9a700000000000000000000000000000000000000000000000000000000', accessList: [],
    payer: '0xfa219f1493d5ee63cebc266327e40f0a299d431b', payerData: '0x',
    v: '0x1', r: '0x2c8ee803d50b2533dfd3187d3764f879d61b367f6889fc54fabb1915c50730a3', s: '0x11b9358cd799fa35914a746dd4a11006cb383f9f57e6d5e9701642b0f935afc8',
    from: '0xdfc55af7a6456a49d9859ec766bb6dd372d63b6a',
  },
];

test('0x53 encoder reproduces hash and signer of confirmed txs', () => {
  for (const t of FIXTURES) assert.deepEqual(verifyRpcTx(t), { hashOk: true, signerOk: true }, t.hash);
});

test('sign53 round-trips: signer recovers to wallet', () => {
  const w = Wallet.createRandom();
  const tx = { chainId: 688689n, nonce: 5n, maxPriorityFeePerGas: 0n, maxFeePerGas: 10n ** 9n, gasLimit: 100000n, to: FIXTURES[0].to, value: 0n, data: '0x1234', payer: FIXTURES[0].payer, payerData: '0xabcd' };
  const { raw, hash } = sign53(tx, w.signingKey);
  assert.equal(raw.slice(0, 4), '0x53');
  assert.equal(hash, keccak256(raw));
  const sig = w.signingKey.sign(signingHash(tx));
  assert.ok(verifyRpcTx({ ...tx, gas: tx.gasLimit, input: tx.data, from: w.address, hash, v: sig.yParity, r: sig.r, s: sig.s }).signerOk);
});

test('payer and payerData are covered by the signature', () => {
  const base = { ...FIXTURES[0] };
  assert.notEqual(signingHash(base), signingHash({ ...base, payerData: '0x01' }));
  assert.notEqual(signingHash(base), signingHash({ ...base, payer: FIXTURES[1].payer }));
});

test('classify: fee attribution outcomes', () => {
  const fee = 43792000000000n;
  assert.equal(classify({ type: 0x53, status: true, fee, senderDelta: 0n }), Outcome.SPONSORED_OK);
  assert.equal(classify({ type: 0x53, status: false, fee, senderDelta: 0n }), Outcome.SPONSORED_APP_REVERT);
  assert.equal(classify({ type: 0x53, status: false, fee, senderDelta: -fee }), Outcome.REJECTED_SENDER_PAID);
  assert.equal(classify({ type: 0x53, status: true, fee, senderDelta: -fee }), Outcome.SENDER_PAID_SUCCESS);
  assert.equal(classify({ type: 0x53, status: true, fee, senderDelta: -123n }), Outcome.AMBIGUOUS);
  assert.equal(classify({ type: 2, status: true, fee, senderDelta: -fee }), Outcome.SELF_PAID);
  // another self-paid tx from the sender in the same block is subtracted out
  assert.equal(classify({ type: 0x53, status: true, fee, senderDelta: -500n, senderOtherFees: 500n }), Outcome.SPONSORED_OK);
});

test('decodeSponsorLogs parses the observed approval event', () => {
  const [e] = decodeSponsorLogs([
    {
      address: '0x0873e89858d3b08da1b7bd63a8846a12ffdb1356',
      topics: ['0x7aeb3a6fc5527c1e9210b99d13a68b8456610b8d2d24aa64cf8ae060a911f372', '0x000000000000000000000000189768955b0cbc6e86146726486b22e74f110984', '0x0000000000000000000000000000000000000000000000000000000000005143'],
      data: '0x0000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000110d9316ec000000000000000000000000000000000000000000000000000002165400ce38000',
    },
  ]);
  assert.equal(e.period, 20803n);
  assert.equal(e.count, 2n);
  assert.equal(e.reservedCost, 300000n * 10n ** 9n); // = gasLimit * maxFeePerGas
});
