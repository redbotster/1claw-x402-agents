/**
 * Sweep each agent's USDC revenue to the treasury (1claw.eth by default).
 *
 *   npm run sweep                       # dry run, Base Sepolia
 *   npm run sweep -- --execute          # actually send
 *   npm run sweep -- --mainnet --execute --min 5
 *
 * The transfer is signed by 1Claw (Intents API) with the agent's own HSM key, using the agent's
 * credentials from .1claw/secrets/<slug>.env. The destination is the agent's recorded treasury,
 * and the agent's tx_to_allowlist should contain only that address (set it in the 1Claw dashboard).
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createPublicClient, encodeFunctionData, erc20Abi, formatUnits, getAddress, http, parseUnits } from "viem";
import { base, baseSepolia } from "viem/chains";
import { loadDotEnv } from "../src/core/env.js";
import { readState, STATE_DIR } from "./lib/admin.js";
import { DEFAULT_TREASURY } from "./sweep-config.js";
loadDotEnv();


const { values: a } = parseArgs({
  options: {
    mainnet: { type: "boolean", default: false },
    execute: { type: "boolean", default: false },
    min: { type: "string", default: "1" },
    gasless: { type: "boolean", default: true },
  },
});
const chain = a.mainnet ? base : baseSepolia;
const USDC = a.mainnet ? "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" : "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const client = createPublicClient({ chain, transport: http(process.env.BASE_RPC_URL) });
const API = (process.env.ONECLAW_API_URL ?? "https://api.1claw.co").replace(/\/+$/, "");
const min = parseUnits(a.min!, 6);

for (const [slug, s] of Object.entries(readState())) {
  const treasury = getAddress(s.treasury ?? process.env.TREASURY_ADDRESS ?? DEFAULT_TREASURY);
  const bal = await client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [s.walletAddress] });
  const line = `${slug.padEnd(22)} ${s.walletAddress}  ${formatUnits(bal, 6).padStart(12)} USDC → ${treasury}`;
  if (bal < min) {
    console.log(`${line}  (below --min ${a.min}, skip)`);
    continue;
  }
  if (!a.execute) {
    console.log(`${line}  (dry run)`);
    continue;
  }
  const creds = agentCreds(slug);
  const tokenRes = await fetch(`${API}/v1/auth/agent-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent_id: s.agentId, api_key: creds.ONECLAW_AGENT_API_KEY }),
  });
  if (!tokenRes.ok) throw new Error(`${slug}: agent-token failed HTTP ${tokenRes.status}`);
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  const res = await fetch(`${API}/v1/agents/${s.agentId}/transactions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      chain: String(chain.id),
      to: USDC,
      value: "0",
      data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [treasury, bal] }),
      simulate_first: true,
      gasless: a.gasless,
    }),
  });
  const body = await res.text();
  console.log(`${line}  ${res.ok ? "sent" : `FAILED HTTP ${res.status}`}: ${body.slice(0, 300)}`);
}

function agentCreds(slug: string): Record<string, string> {
  const f = join(STATE_DIR, "secrets", `${slug}.env`);
  if (!existsSync(f)) throw new Error(`${slug}: no ${f}; agent API key needed to sign the sweep`);
  return Object.fromEntries(readFileSync(f, "utf8").trim().split("\n").map((l) => l.split("=", 2) as [string, string]));
}
