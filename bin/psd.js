#!/usr/bin/env node
import { Command } from 'commander';
import { parseEther, getAddress } from 'ethers';
import { writeFileSync } from 'node:fs';
import { createRpc } from '../src/rpc.js';
import { ATLANTIC, KNOWN_SPONSORS, DEFAULT_GAS_CAP } from '../src/config.js';
import { preflight } from '../src/preflight.js';
import { inspectTx } from '../src/attribution.js';
import { verifyRpcTx } from '../src/tx53.js';
import { detectVault, recentSponsorships, watchPool } from '../src/pool.js';
import { sendSponsored, walletFromEnv } from '../src/send.js';
import { printPreflight, printInspect, attributionMarkdown, toJson, eth } from '../src/format.js';

const program = new Command();
program
  .name('psd')
  .description('Pharos Sponsor Doctor: preflight, diagnose and attribute native sponsored (0x53) transactions')
  .option('--rpc <url>', 'JSON-RPC endpoint (archive needed for inspect)', ATLANTIC.rpc)
  .option('--json', 'machine-readable output')
  .option('--gas-cap <n>', 'per-call gas cap to enforce', String(DEFAULT_GAS_CAP));

const ctx = () => {
  const o = program.opts();
  return { rpc: createRpc(o.rpc), json: !!o.json, gasCap: BigInt(o.gasCap) };
};
const sponsorAddr = (s) => getAddress(KNOWN_SPONSORS[s] ?? s);

program
  .command('preflight')
  .description('check a sponsored request before broadcasting it')
  .requiredOption('--from <addr>', 'sender address')
  .requiredOption('--to <addr>', 'target contract')
  .option('--data <hex>', 'calldata', '0x')
  .option('--value <wei>', 'value in wei', '0')
  .requiredOption('--payer <addr|warmup|core>', 'sponsor contract')
  .option('--payer-data <hex>', 'payerData', '0x')
  .option('--gas <n>', 'gas limit you intend to use (default: estimate * 1.2)')
  .action(async (o) => {
    const { rpc, json, gasCap } = ctx();
    const pf = await preflight(rpc, { from: o.from, to: sponsorAddr(o.to), data: o.data, value: o.value, payer: sponsorAddr(o.payer), payerData: o.payerData, gasLimit: o.gas }, { gasCap });
    json ? console.log(toJson(pf)) : printPreflight(pf);
    process.exitCode = pf.verdict === 'BLOCK' ? 2 : 0;
  });

program
  .command('inspect <hashes...>')
  .description('explain who paid each transaction fee, and why a sponsored request failed')
  .option('--md <file>', 'also write a markdown attribution table')
  .action(async (hashes, o) => {
    const { rpc, json, gasCap } = ctx();
    const rows = [];
    for (const h of hashes) {
      try {
        rows.push(await inspectTx(rpc, h, { gasCap }));
      } catch (e) {
        rows.push({ hash: h, error: e.message });
      }
    }
    if (json) console.log(toJson(rows));
    else rows.forEach((r) => (r.error ? console.log(`${r.hash}: ERROR ${r.error}`) : printInspect(r), console.log()));
    if (o.md) writeFileSync(o.md, attributionMarkdown(rows) + '\n');
  });

program
  .command('status <address>')
  .description('account readiness: balance, nonce, code')
  .action(async (a) => {
    const { rpc, json } = ctx();
    const [bal, nonce, code] = await Promise.all([rpc.balance(a), rpc.nonce(a, 'latest'), rpc.code(a)]);
    const r = { address: getAddress(a), balance: bal, nonce, isContract: code !== '0x' };
    json ? console.log(toJson(r)) : console.log(`${r.address}\n  balance ${eth(bal)}\n  nonce ${nonce}\n  contract ${r.isContract}`);
  });

program
  .command('pool <sponsor>')
  .description('monitor a sponsor funding pool (sponsor address, or "warmup" / "core")')
  .option('--vault <addr>', 'vault address (auto-detected if omitted)')
  .option('--interval <sec>', 'poll interval', '30')
  .option('--samples <n>', 'number of samples (default: run forever)')
  .option('--alert-below <phrs>', 'flag when vault balance drops below this', '0')
  .action(async (s, o) => {
    const { rpc, json } = ctx();
    const sponsor = sponsorAddr(s);
    const vault = o.vault ? getAddress(o.vault) : await detectVault(rpc, sponsor);
    if (!vault) throw new Error('could not detect vault; pass --vault');
    if (!json) console.log(`sponsor ${sponsor}\nvault   ${vault}`);
    await watchPool(rpc, {
      sponsor,
      vault,
      intervalMs: Number(o.interval) * 1000,
      samples: o.samples ? Number(o.samples) : Infinity,
      thresholdWei: parseEther(o.alertBelow),
      onSample: (x) =>
        json
          ? console.log(toJson(x))
          : console.log(
              `[${new Date().toISOString()}] block ${x.head} balance ${eth(x.balance)} burned ${eth(x.burnedSinceStart)}` +
                (x.ratePerMin ? ` rate ${x.ratePerMin.toFixed(6)}/min` : '') +
                (x.etaMin != null ? ` eta ${x.etaMin.toFixed(0)} min` : '') +
                (x.approvalsLast200Blocks != null ? ` approvals(200 blk) ${x.approvalsLast200Blocks}` : '') +
                (x.alert ? '  *** LOW ***' : ''),
            ),
    });
  });

program
  .command('events <sponsor>')
  .description('list recent sponsorship approvals (last <=1000 blocks)')
  .option('--blocks <n>', 'lookback', '1000')
  .action(async (s, o) => {
    const { rpc, json } = ctx();
    const r = await recentSponsorships(rpc, sponsorAddr(s), BigInt(o.blocks));
    if (json) return console.log(toJson(r));
    console.log(`blocks ${r.from}..${r.head}: ${r.events.length} approvals`);
    for (const e of r.events) console.log(`  ${e.user} period ${e.period} count ${e.count} reserved ${eth(e.reservedCost)} remaining ${eth(e.remaining)}`);
  });

program
  .command('send')
  .description('preflight, sign and broadcast a 0x53 tx (key from env PSD_PRIVATE_KEY or --key-env)')
  .requiredOption('--to <addr>')
  .option('--data <hex>', 'calldata', '0x')
  .option('--value <wei>', 'value in wei', '0')
  .requiredOption('--payer <addr|warmup|core>')
  .option('--payer-data <hex>', 'payerData', '0x')
  .option('--gas <n>', 'gas limit')
  .option('--key-env <name>', 'env var holding the private key', 'PSD_PRIVATE_KEY')
  .option('--force', 'broadcast even if preflight blocks (for boundary tests)')
  .action(async (o) => {
    const { rpc, json, gasCap } = ctx();
    const w = walletFromEnv(o.keyEnv);
    const r = await sendSponsored(rpc, w, { to: sponsorAddr(o.to), data: o.data, value: o.value, payer: sponsorAddr(o.payer), payerData: o.payerData, gasLimit: o.gas }, { force: !!o.force, gasCap });
    if (json) return console.log(toJson(r));
    if (r.preflight) printPreflight(r.preflight);
    if (!r.sent && !r.submitError) return console.log('not sent: preflight blocked (use --force to send anyway)');
    if (r.submitError) return console.log(`rejected at submission (not included, no fee): ${r.submitError}`);
    console.log(`sent ${r.hash}`);
    printInspect(await inspectTx(rpc, r.hash, { gasCap }));
  });

program
  .command('selfcheck <hashes...>')
  .description('verify this tool’s 0x53 encoder reproduces the hash and signer of confirmed txs')
  .action(async (hashes) => {
    const { rpc } = ctx();
    let ok = true;
    for (const h of hashes) {
      const t = await rpc.tx(h);
      const v = verifyRpcTx(t);
      ok &&= v.hashOk && v.signerOk;
      console.log(`${h} hash ${v.hashOk ? 'OK' : 'MISMATCH'} signer ${v.signerOk ? 'OK' : 'MISMATCH'}`);
    }
    process.exitCode = ok ? 0 : 1;
  });

program.parseAsync().catch((e) => {
  console.error(`error: ${e.message}`);
  process.exit(1);
});
