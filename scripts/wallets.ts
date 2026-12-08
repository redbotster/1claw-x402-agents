/**
 * Audit that every agent is paid into its own wallet, and show revenue.
 *
 *   npm run wallets                 # all registered agents, Base Sepolia balances
 *   npm run wallets -- --mainnet    # Base mainnet balances
 *   npm run wallets -- --offline    # skip 1Claw API calls (state file + live endpoints only)
 *
 * For each agent it checks, and exits non-zero on any failure:
 *   ✓ 1Claw still reports the same single active EVM key as .1claw/state.json
 *   ✓ the live /.well-known/x402 and every accepts[].payTo equal that wallet
 *   ✓ the live /health reports payToSource "1claw" (wallet was verified at boot)
 *   ✓ no two agents share a wallet
 * then prints each wallet's USDC balance on Base.
 */
import { parseArgs } from "node:util";
import { loadDotEnv } from "../src/core/env.js";
loadDotEnv();
import { createPublicClient, erc20Abi, formatUnits, getAddress, http } from "viem";
import { base, baseSepolia } from "viem/chains";
import { listAgentSlugs } from "../src/agents.js";
import { evmKeys, readState } from "./lib/admin.js";

const { values: a } = parseArgs({
  options: { mainnet: { type: "boolean", default: false }, offline: { type: "boolean", default: false } },
});
const chain = a.mainnet ? base : baseSepolia;
const USDC = a.mainnet ? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" : "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const client = createPublicClient({ chain, transport: http(process.env.BASE_RPC_URL) });

const state = readState();
const problems: string[] = [];
const seen = new Map<string, string>();

for (const slug of listAgentSlugs()) {
  const s = state[slug];
  if (!s) {
    console.log(`\n${slug}: not registered (npm run register -- ${slug})`);
    continue;
  }
  const fail = (m: string) => problems.push(`${slug}: ${m}`);
  console.log(`\n${slug}  ${s.walletAddress}`);

  const owner = seen.get(s.walletAddress);
  if (owner) fail(`shares wallet with ${owner}`);
  seen.set(s.walletAddress, slug);

  if (!a.offline) {
    const keys = await evmKeys(s.agentId);
    if (keys.length !== 1) fail(`1Claw agent has ${keys.length} active EVM keys (want 1)`);
    else if (getAddress(keys[0]!.address!) !== s.walletAddress) fail(`1Claw key is ${keys[0]!.address}, state says ${s.walletAddress}`);
    else console.log("  ✓ 1Claw key matches");
  }

  if (s.publicUrl) {
    try {
      const x = (await (await fetch(`${s.publicUrl}/.well-known/x402`)).json()) as {
        payTo: string;
        resources: Array<{ accepts: Array<{ payTo: string }> }>;
      };
      const payTos = new Set([x.payTo, ...x.resources.flatMap((r) => r.accepts.map((q) => q.payTo))].map((p) => getAddress(p)));
      if (payTos.size !== 1 || !payTos.has(s.walletAddress)) fail(`live payTo ${[...payTos].join(", ")} ≠ ${s.walletAddress}`);
      else console.log("  ✓ live x402 payTo matches");
      const h = (await (await fetch(`${s.publicUrl}/health`)).json()) as { payToSource?: string };
      if (h.payToSource !== "1claw") fail(`live payToSource is "${h.payToSource}" (want "1claw")`);
      else console.log("  ✓ wallet verified against 1Claw at boot");
    } catch (e) {
      fail(`could not reach ${s.publicUrl}: ${(e as Error).message}`);
    }
  }

  const bal = await client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [s.walletAddress] });
  console.log(`  USDC on ${chain.name}: ${formatUnits(bal, 6)}`);
}

if (problems.length) {
  console.error(`\n✗ ${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log("\n✓ every agent is paid into its own wallet");
