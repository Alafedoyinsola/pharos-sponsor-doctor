// Network constants for the "Build Gasless on Pharos" challenge (Atlantic Testnet).
export const ATLANTIC = {
  name: 'Pharos Atlantic Testnet',
  chainId: 688689n,
  rpc: process.env.PSD_RPC_URL || 'https://atlantic.dplabs-internal.com',
  explorer: 'https://atlantic.pharosscan.xyz',
  symbol: 'PHRS',
};

export const KNOWN_SPONSORS = {
  warmup: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356', // permissionless FaucetSponsor
  core: '0x78e4F60a08118F57b63f063bAC296cC38a4adA66', // TargetedSponsor (core challenge)
};

export const SPONSORED_TX_TYPE = 0x53;

// Default per-call gas cap used by `preflight`. Sponsors reserve gasLimit * maxFeePerGas
// against the quota, so an inflated gas limit locks budget and can get the request rejected
// on-chain (with the *sender* paying). Observed accepted warmup calls use 300,000.
export const DEFAULT_GAS_CAP = BigInt(process.env.PSD_GAS_CAP || 300_000);

// Event emitted by the observed sponsor implementations on each approved sponsorship.
// topics: [sig, user, period]; data: (uint256 count, uint256 reservedCost, uint256 remaining)
// Field names are inferred from on-chain data, not from published source.
export const SPONSOR_EVENT_TOPIC =
  '0x7aeb3a6fc5527c1e9210b99d13a68b8456610b8d2d24aa64cf8ae060a911f372';

export const txUrl = (h) => `${ATLANTIC.explorer}/tx/${h}`;
export const addrUrl = (a) => `${ATLANTIC.explorer}/address/${a}`;
