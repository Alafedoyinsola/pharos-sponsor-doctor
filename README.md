# Pharos Sponsor Doctor (`psd`)

A CLI that **preflights**, **diagnoses**, and **explains who paid** for Pharos native sponsored transactions (type `0x53`). It also includes a **sponsor-pool monitor**.

Built for *Build Gasless on Pharos*, Track 2 (Preflight Guard, Diagnostics, or Pool Monitor). It runs on Pharos Atlantic Testnet (chain 688689).

## Why

The fee rules for sponsorship are easy to get wrong:

| Situation | Who pays | Quota |
|---|---|---|
| Sponsor approves, call succeeds | sponsor | consumed |
| Sponsor approves, **app reverts** | sponsor (payer) | **still consumed** |
| Sponsor rejects, tx still **included** | **sender** | untouched |

Two failure modes cost real money and are hard to see from a receipt, because both show `status: 0`:

1. **Oversized gas limits.** Sponsors reserve `gasLimit × maxFeePerGas` against quota; the approval event's `reservedCost` field is exactly that product. A confirmed Atlantic tx ([`0x3422fc97…`](https://atlantic.pharosscan.xyz/tx/0x3422fc97cbdd9649b0d5e53956952d5fdcbce10f4aa645e320cf07d550427497)) asked for 12,000,000 gas. It **simulated successfully** (estimate 53,586), but the sponsor rejected it on-chain and **the sender paid**. Plain `eth_call` simulation does not catch this; `psd preflight` does.
2. **Reverting calls.** An approved call that reverts burns sponsor quota anyway.

`psd` decides who paid from **evidence**, not guesses. It reads the sender's balance at block N−1 and N through an archive RPC and reconciles that against `gasUsed × effectiveGasPrice`. The shared vault balance is never used as attribution evidence.

## Evidence

These were confirmed on Atlantic with this tool: sponsored success, an app revert that still consumed quota, an inflated gas limit draining 20% of a quota, a rejection at submission (no fee), a rejection that was included (sender paid), and B controls before and after. See **[evidence/README.md](evidence/README.md)**.

Key finding: the FaucetSponsor has **no fixed gas cap**. It reserves `gasLimit × price` against the sender's per-period quota and rejects once that reservation exceeds what's left. `psd inspect` reads the last on-chain quota and tells you when that's the cause.

## Install

```bash
npm install
npm test          # offline unit tests (encoder verified against confirmed txs)
npx psd --help    # or: node bin/psd.js --help
```

Node 18+. Set `PSD_RPC_URL` to a dedicated ZAN or Alchemy endpoint for heavy use. The public RPC allows 500 requests per 5 minutes, and `psd` retries with backoff.

## Commands

### `psd preflight`: check a request before you broadcast

```bash
psd preflight --from 0xYou --to warmup --payer warmup --data 0x06040618
```
```
Preflight verdict: OK
  [PASS] payer-code       payer is a contract (268 bytes)
  [PASS] value            value is 0
  [PASS] simulate         sponsored eth_call succeeded
  [PASS] gas-cap          gas limit 64303 within cap 300000
  [PASS] gas-fit          estimate 53586, limit 64303
  [PASS] sender-exposure  sender can cover worst-case rejection fee (0.00064303 PHRS)
```
The same request with `--gas 12000000`:
```
Preflight verdict: BLOCK
  [FAIL] gas-cap          gas limit 12000000 exceeds cap 300000; sponsor may reject on-chain and the SENDER pays
  [WARN] gas-oversized    gas limit is 223.9x the estimate (53586); sponsors reserve gasLimit*maxFee against quota
```

Checks:

| Check | What it catches |
|---|---|
| `payer-code` | the payer is not a contract (it can't run `willPay`) |
| `value` | nonzero value |
| `simulate` | a revert under a type-`0x53` `eth_call` with `payer`/`payerData`, which would burn quota |
| `gas-cap` / `gas-low` / `gas-oversized` | gas limit sizing against the estimate and the cap |
| `sender-exposure` | whether the sender can cover the fee if the sponsor rejects |

Exit code is `2` on `BLOCK`, so it can gate a relayer or CI step. The default cap (300,000) is a **local policy**, not a protocol limit. It stops a request from reserving far more quota than it needs. Set it with `--gas-cap` or `PSD_GAS_CAP`.

### `psd inspect <hash…>`: who paid, and why it failed

```bash
psd inspect 0x0e98…  0x3422…  --md attribution.md
```
```
0x3422fc97…  type 0x53  status failed
  gas 31070/12000000 @ 1000000000 wei  fee 0.00003107 PHRS
  sender balance 0.069979 PHRS -> 0.06994793 PHRS (-0.00003107)
  OUTCOME REJECTED_SENDER_PAID  paid by: SENDER
  hint: gas limit 12000000 exceeds the 300000 cap; sponsors reserve gasLimit*maxFee against quota
```

Each transaction gets one outcome: `SPONSORED_OK`, `SPONSORED_APP_REVERT`, `REJECTED_SENDER_PAID`, `SENDER_PAID_SUCCESS`, `SELF_PAID` or `AMBIGUOUS`.

- Value transfers are added back before comparing balances.
- Fees from the sender's other self-paid transactions in the same block are subtracted.
- Approval events are decoded and shown.
- `--md` writes a fee-attribution table ready to paste into a submission.

### `psd pool <sponsor>` and `psd events <sponsor>`: monitor the funding pool

```bash
psd pool core --interval 30 --alert-below 100
psd events warmup --blocks 1000
```
`pool` finds the sponsor's vault automatically. On each sample it prints:
- the vault balance
- how much has been burned since start, and the burn rate per minute
- an estimate of the time left until the vault runs out
- the number of recent approvals
- a `LOW` flag when the balance is under the threshold you set

`events` lists approval events, showing user, period, count, reserved cost and remaining quota.

### `psd send`: preflight, sign and broadcast a `0x53` tx

```bash
PSD_PRIVATE_KEY=… psd send --to 0xApp --data 0x… --payer core
```
Refuses to broadcast on `BLOCK` unless you pass `--force`, which is used deliberately for boundary tests. After sending, it runs `inspect` on the result.

### `psd selfcheck <hash…>`: verify the encoder

Re-encodes confirmed transactions and checks that the hash and the recovered signer match. This is how the wire format below was established.

## Type `0x53` wire format

Pharos publishes no spec for this format, so it was established by reproducing the hashes and signatures of confirmed Atlantic transactions (see `test/unit.test.js`):

```
0x53 || rlp([chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value,
             data, accessList, payer, payerData, yParity, r, s])
```
That is an EIP-1559 body with `payer` and `payerData` appended. Both are covered by the signature. The RPC returns `payer` and `payerData` on both transactions and receipts.

## Boundary verification (challenge requirement)

`scripts/boundary.js` runs the required cases with the assigned A/B/C accounts.

| # | Case | Expected |
|---|---|---|
| 1 | B control call | `SPONSORED_OK` |
| 2 | **Identity isolation**: C presents A's `payerData` | rejected; A's and B's quota untouched |
| 3 | **Gas cap**: A requests 12M gas | rejected, sender pays |
| 4 | **Fee attribution**: A calls the reference app with `0` | `SPONSORED_APP_REVERT` (quota consumed, payer charged) |
| 5 | B control again | `SPONSORED_OK`: B's quota still usable |

```bash
export PSD_KEY_A=… PSD_KEY_B=… PSD_KEY_C=…        # assigned keys, env only
export PSD_TARGET=0xReferenceApp PSD_TARGET_FN="yourFn(uint256)"
export PSD_RPC_URL=https://your-dedicated-endpoint
node scripts/boundary.js --dry-run   # preflight only, broadcasts nothing
node scripts/boundary.js             # broadcasts, then attributes every fee
```
It writes `evidence/run-*.json` and `evidence/report-*.md`. These contain:
- balance and nonce snapshots before and after the run, including the vault
- explorer links for every transaction
- per-case pass or fail
- the fee-attribution table

Keys are read from the environment and are never written to disk.

## Scripts for your own accounts

- `scripts/fund.js <phrs>`: split PHRS from A to B and C
- `scripts/warmup.js`: boundary cases against the FaucetSponsor, writing to `evidence/`
- `scripts/boundary.js`: the same, against the TargetedSponsor and the reference app with assigned A/B/C quotas

Keys go in `.env` (see `.env.example`), which git ignores.

## Limits and notes

- **Archive RPC needed for `inspect`.** The public Atlantic RPC served historical balances in testing.
- **Inferred event field names.** The approval event's fields (`count`, `reservedCost`, `remaining`) are named from on-chain data, not published ABI. `reservedCost == gasLimit × maxFeePerGas` was confirmed.
- **Two sponsored txs from one sender in one block** can't be separated by balance, so `inspect` reports `AMBIGUOUS` rather than guessing.
- **No activation check yet.** Simulation does not enforce activation, so `preflight` does not claim to check it.
