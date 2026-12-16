import { encodeRlp, keccak256, concat, toBeHex, getAddress, Signature, recoverAddress } from 'ethers';

/**
 * Pharos native sponsored transaction (type 0x53).
 *
 * Wire format (verified against hashes and signatures of confirmed Atlantic txs, see test/):
 *   0x53 || rlp([chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value,
 *                data, accessList, payer, payerData, yParity, r, s])
 * i.e. an EIP-1559 body with `payer` and `payerData` appended before the signature.
 */
const q = (x) => {
  const n = BigInt(x ?? 0);
  return n === 0n ? '0x' : toBeHex(n);
};

function bodyFields(tx) {
  return [
    q(tx.chainId),
    q(tx.nonce),
    q(tx.maxPriorityFeePerGas),
    q(tx.maxFeePerGas),
    q(tx.gasLimit ?? tx.gas),
    tx.to ? getAddress(tx.to) : '0x',
    q(tx.value),
    tx.data ?? tx.input ?? '0x',
    (tx.accessList ?? []).map((e) => [getAddress(e.address), e.storageKeys]),
    getAddress(tx.payer),
    tx.payerData ?? '0x',
  ];
}

export function signingHash(tx) {
  return keccak256(concat(['0x53', encodeRlp(bodyFields(tx))]));
}

export function serializeSigned(tx, sig) {
  const s = Signature.from(sig);
  return concat(['0x53', encodeRlp([...bodyFields(tx), q(s.yParity), q(s.r), q(s.s)])]);
}

/** Sign with an ethers Wallet / SigningKey. Returns { raw, hash }. */
export function sign53(tx, signingKey) {
  const sig = signingKey.sign(signingHash(tx));
  const raw = serializeSigned(tx, sig);
  return { raw, hash: keccak256(raw) };
}

/** Recompute hash + signer for an RPC transaction object (used to self-check the encoding). */
export function verifyRpcTx(t) {
  const sig = { r: t.r, s: t.s, yParity: Number(BigInt(t.v ?? t.yParity)) };
  const raw = serializeSigned(t, sig);
  const signer = recoverAddress(signingHash(t), Signature.from(sig));
  return { hashOk: keccak256(raw) === t.hash, signerOk: signer.toLowerCase() === t.from.toLowerCase() };
}
