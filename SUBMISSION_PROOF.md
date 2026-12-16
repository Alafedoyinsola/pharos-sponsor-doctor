# Submission proof: Pharos Sponsor Doctor (Track 2: Preflight Guard / Diagnostics / Pool Monitor)

**Account B control tx:** [0x1f89bd2745eb8f89cde60843e5cfea12cd0f773a1907762ca54a703cacb17946](https://atlantic.pharosscan.xyz/tx/0x1f89bd2745eb8f89cde60843e5cfea12cd0f773a1907762ca54a703cacb17946) (also [0x1841d64e…](https://atlantic.pharosscan.xyz/tx/0x1841d64e0150560b57fed05cbc87a6ee6d20fa9164a1ec21902f67b040bb1d59))

All of these transactions were sent with this tool against the permissionless **FaucetSponsor** (`0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356`). The test accounts are our own addresses (registration option "bring your own addresses").

## Accounts

| Role | Address |
|---|---|
| A | `0x41362ec6503bB173bb293038BB78224Fd65f4D9F` |
| B | `0x3Fe912f79bf236Fc4Be430114efBbbD33Eaeb986` |
| C | `0xDeEe3Bff0147A27F7028c232A9124fc1e6661909` |

## Funding, before the tests

A was funded from the ZAN faucet with 0.01 PHRS. The funds were then moved around with ordinary self-paid transfers:

| Transfer | Amount | Tx |
|---|---|---|
| A → B | 0.003 PHRS | [`0x99956c7f…`](https://atlantic.pharosscan.xyz/tx/0x99956c7f8f35a8aaeff7eb1360859b65215ab0ab3c44a6dbe89534c12324143e) |
| A → C | 0.003 PHRS | [`0xdb4c7854…`](https://atlantic.pharosscan.xyz/tx/0xdb4c78540f44eb972cfcbfeb8c0b1656679ddb018c9937518365d8c704b2b0cc) |
| B → A | 0.0026 PHRS | [`0xee252d7b…`](https://atlantic.pharosscan.xyz/tx/0xee252d7bf8432138407cf1aed2769b130c7d68ff6599494713abe5378264be32) |
| C → A | 0.0026 PHRS | [`0x1d4eda61…`](https://atlantic.pharosscan.xyz/tx/0x1d4eda6146e6afef5a04f0735982df159f589e4ae1271a3e48841b6f80a7024c) |

The B → A and C → A transfers consolidated funds in A for the case-6 rejection test.

The per-period quota (period 20803) was 0.01 PHRS per sender.

## Boundary cases

| # | Case | Tx | Result |
|---|---|---|---|
| 1 | **Account B control**: valid sponsored call | [`0x1841d64e…`](https://atlantic.pharosscan.xyz/tx/0x1841d64e0150560b57fed05cbc87a6ee6d20fa9164a1ec21902f67b040bb1d59), [`0x104e1957…`](https://atlantic.pharosscan.xyz/tx/0x104e1957616b2e97797e0d938c2d8b07889dbf81f40e8613d8163147bb13a25b) | `SPONSORED_OK`. Sponsor paid; B's balance Δ = 0. |
| 2 | **Fee attribution: application revert** (A calls unknown selector `0xdeadbeef`) | [`0xf4c3817e…`](https://atlantic.pharosscan.xyz/tx/0xf4c3817e2412e8d0f406e6838bf8e92728b350398c3569469cec7ff523b1a89e) | `SPONSORED_APP_REVERT`. Status failed, but the sponsor approved (approval event emitted, 0.0001 PHRS reserved) and the **payer was charged 0.000060242 PHRS**. A's balance Δ = 0. The revert still consumed quota. |
| 3 | **Gas-limit quota drain** (C requests 2,000,000 gas) | [`0xba7c5f3f…`](https://atlantic.pharosscan.xyz/tx/0xba7c5f3fe7908d7baa4972c9b920ca2713321951beecec0ab5c4cba957fc4063) | Approved, but it used only 60,527 gas while **reserving 0.002 PHRS = 20% of C's period quota**. A right-sized limit reserves 0.0001. `psd preflight` flagged it before broadcast (verdict BLOCK). |
| 4 | Same pattern for A (2,900,000 gas) | [`0x62a8f33a…`](https://atlantic.pharosscan.xyz/tx/0x62a8f33ad34235754f4f7d852fb1e78d195c09fc69eff05a700e4f21a1fabf28) | Approved; reserved 0.0029 PHRS. A's remaining quota fell to 0.007. |
| 5 | **Rejected at submission**: C names an EOA (A) as `payer` | none (never included) | RPC refused it with `errcode 165 TX_SPONSOR_GASPRICE_TOO_HIGH`. Nothing was included and no fee was charged. Preflight said BLOCK (`payer-code`, `simulate`). |
| 6 | **Rejected and included: quota exhausted** (A requests 8,000,000 gas, needing a 0.008 reservation against 0.007 remaining) | [`0xc5cfeaf9…`](https://atlantic.pharosscan.xyz/tx/0xc5cfeaf99ab19f03b5a31c89bf46d276ea8452f36c34f8465ffe17752afc0ad9) | `REJECTED_SENDER_PAID`. No approval event. The **sender paid exactly the fee** (Δ = −0.000034942 = gasUsed × price). `psd inspect` gives the reason from the last on-chain quota. |
| 7 | **Account B control after all of the above** | [`0x1f89bd27…`](https://atlantic.pharosscan.xyz/tx/0x1f89bd2745eb8f89cde60843e5cfea12cd0f773a1907762ca54a703cacb17946) | `SPONSORED_OK`. B's quota was untouched by A's and C's activity (remaining 0.0097 after its own three calls). |

## What this shows

- Fees are attributed from **sender balances at block N−1 and N plus receipts**, not from the shared vault.
- **An application revert still consumes quota and charges the payer** (case 2).
- **A rejected request that is still included charges the sender** (case 6).
- **A request refused at submission costs nothing** (case 5).
- **Sponsors reserve `gasLimit × price` against quota, not the gas actually used.** Inflated gas limits drain quota even when approved (cases 3 and 4), and get rejected once they exceed what remains (case 6). This sponsor has no fixed gas cap; the limit is the remaining quota.

## Files

- `evidence/attribution.md`: fee-attribution table (`psd inspect --md`)
- `evidence/inspect.txt` / `evidence/inspect.json`: full per-transaction diagnosis, including decoded sponsor events
- `evidence/warmup-*.json` / `evidence/warmup-*.md`: raw output of `scripts/warmup.js`, with balance snapshots before and after

## Reproduce

```bash
cp env.example .env    # put your own A/B/C keys in .env, which git ignores
node scripts/fund.js 0.003
node scripts/warmup.js
node bin/psd.js inspect <hashes...> --md evidence/attribution.md
```
