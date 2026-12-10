/**
 * Monthly paid-call volume per agent (Pipeworx permission, condition 5).
 *
 * Every paid call settles as one USDC transfer into that agent's own wallet, so the chain is the
 * record: count incoming USDC Transfer events per wallet over the month. Nothing to store or lose.
 *
 *   npm run usage                         # last calendar month, Base mainnet
 *   npm run usage -- --month 2026-12      # a given month
 *   npm run usage -- --testnet --csv      # Base Sepolia, CSV output
 *
 * Set BASE_RPC_URL to a provider that allows eth_getLogs over wide ranges (public RPCs are slow).
 */
import { parseArgs } from "node:util";
import { createPublicClient, formatUnits, http, parseAbiItem, type PublicClient } from "viem";
import { base, baseSepolia } from "viem/chains";
import { listAgentSlugs, loadAgent } from "../src/agents.js";
import { loadDotEnv } from "../src/core/env.js";
import { readState } from "./lib/admin.js";
loadDotEnv();

const { values: a } = parseArgs({
  options: { month: { type: "string" }, days: { type: "string" }, testnet: { type: "boolean", default: false }, csv: { type: "boolean", default: false } },
});
const chain = a.testnet ? baseSepolia : base;
const USDC = a.testnet ? "0x036CbD53842c5426634e7929541eC2318f3dCF7e" : "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const client = createPublicClient({ chain, transport: http(process.env.BASE_RPC_URL) }) as PublicClient;
const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

const now = new Date();
const [y, m] = (a.month ?? `${now.getUTCFullYear()}-${String(now.getUTCMonth() || 12).padStart(2, "0")}`).split("-").map(Number);
const year = a.month ? y! : now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
const nowS = Math.floor(Date.now() / 1000);
const from = a.days ? nowS - Math.round(Number(a.days) * 86400) : Date.UTC(year, m! - 1, 1) / 1000;
const to = a.days ? nowS : Math.min(Date.UTC(year, m!, 1) / 1000, nowS);
const label = a.days ? `last ${a.days} days` : `${year}-${String(m).padStart(2, "0")}`;

const [startBlock, endBlock] = [await blockAt(from), await blockAt(to)];
const state = readState();
const rows: Array<{ slug: string; name: string; source: string; calls: number; payers: number; usdc: string }> = [];

for (const slug of listAgentSlugs()) {
  const s = state[slug];
  if (!s) continue;
  const agent = loadAgent(slug);
  const logs = await getLogs(s.walletAddress, startBlock, endBlock);
  const total = logs.reduce((n, l) => n + (l.args.value ?? 0n), 0n);
  rows.push({
    slug,
    name: agent.name,
    source: agent.upstream.sourceName,
    calls: logs.length,
    payers: new Set(logs.map((l) => l.args.from)).size,
    usdc: formatUnits(total, 6),
  });
}

if (a.csv) {
  console.log("month,agent,name,source,paid_calls,unique_payers,usdc");
  for (const r of rows) console.log([label, r.slug, r.name, r.source, r.calls, r.payers, r.usdc].join(","));
} else {
  console.log(`Paid calls per agent, ${label} (${chain.name}, blocks ${startBlock}-${endBlock})\n`);
  console.log("| Agent | Source | Paid calls | Unique payers | USDC |\n| --- | --- | --- | --- | --- |");
  for (const r of rows) console.log(`| ${r.name} | ${r.source} | ${r.calls} | ${r.payers} | ${r.usdc} |`);
  console.log("\nCounted from x402 settlements: incoming USDC transfers to each agent's own wallet.");
}

/** First block at or after `ts`. Base makes a block every 2 s, so estimate, then correct locally. */
async function blockAt(ts: number): Promise<bigint> {
  const latest = await client.getBlock();
  if (Number(latest.timestamp) <= ts) return latest.number;
  let n = latest.number - BigInt(Math.ceil((Number(latest.timestamp) - ts) / 2));
  for (let i = 0; i < 6; i++) {
    const diff = Number((await client.getBlock({ blockNumber: n })).timestamp) - ts;
    if (diff >= 0 && diff < 2) break;
    n -= BigInt(Math.floor(diff / 2)) || (diff < 0 ? -1n : 1n);
  }
  return n;
}

async function getLogs(wallet: `0x${string}`, start: bigint, end: bigint) {
  const out = [];
  let step = BigInt(process.env.LOG_CHUNK ?? 10_000);
  for (let b = start; b <= end; ) {
    const e = b + step - 1n > end ? end : b + step - 1n;
    try {
      out.push(...(await client.getLogs({ address: USDC, event: transfer, args: { to: wallet }, fromBlock: b, toBlock: e })));
      b = e + 1n;
    } catch (err) {
      // Provider range limit: use the limit it names (e.g. "limited to a 200 range"), else halve.
      const named = /limited to an? (\d+)/.exec(String((err as any)?.cause?.message ?? (err as Error).message))?.[1];
      const next = named ? BigInt(named) : step / 2n;
      if (next >= step || next < 10n) throw err;
      step = next;
    }
  }
  return out;
}
