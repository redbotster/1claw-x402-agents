/**
 * Provision an agent on 1Claw and list it publicly in the directory. Idempotent.
 *
 *   ONECLAW_USER_API_KEY=... npm run register -- edgar-ledger \
 *     [--image ghcr.io/you/1claw-x402-agents:latest | --source-repo https://github.com/you/repo] \
 *     [--treasury 0xYourTreasury] [--vault <vault-id>] [--network eip155:8453] [--dry-run]
 *
 * Steps:
 *   1. create the 1Claw agent (once)                         POST  /v1/agents
 *   2. give it its own EVM wallet (HSM key, used on Base)    POST  /v1/agents/{id}/signing-keys
 *   3. refuse if that wallet is shared with another agent
 *   4. lock the wallet down: may only send USDC to --treasury PATCH /v1/agents/{id}
 *   5. make it public + discoverable in the directory        PATCH /v1/agents/{id}/discovery
 *   6. create/update the Cloud Runtime at {slug}.run.1claw.co with PAY_TO = that wallet
 */
import { parseArgs } from "node:util";
import { loadDotEnv } from "../src/core/env.js";
loadDotEnv();
import { getAddress, isAddress } from "viem";
import { loadAgent } from "../src/agents.js";
import { DEFAULT_TREASURY } from "./sweep-config.js";
import { api, evmKeys, readState, readVaultId, writeSecret, writeState, type AgentState } from "./lib/admin.js";

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    image: { type: "string" },
    "source-repo": { type: "string" },
    "source-branch": { type: "string", default: "main" },
    treasury: { type: "string" },
    vault: { type: "string" },
    network: { type: "string", default: "eip155:84532" },
    preset: { type: "string" },
    /** Keep the runtime always on (1Claw requires preset medium or larger). */
    "keep-warm": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    /** Create everything but keep the directory listing hidden (for testing before the runtime is live). */
    private: { type: "boolean", default: false },
  },
});

const slug = positionals[0];
if (!slug) throw new Error("usage: npm run register -- <agent-slug> [options]");
const agent = loadAgent(slug);
const dry = a["dry-run"];
const state = readState();
const prev = state[slug];
const treasury = a.treasury ?? prev?.treasury ?? DEFAULT_TREASURY;
if (treasury && !isAddress(treasury)) throw new Error(`--treasury is not an address: ${treasury}`);

const step = (s: string) => console.log(`\n▸ ${s}`);
/** Save progress after each step so a failure never orphans a created agent or wallet. */
function save(patch: Partial<AgentState>) {
  if (dry) return;
  state[slug!] = { ...(state[slug!] as AgentState), ...patch, updatedAt: new Date().toISOString() };
  writeState(state);
}
const publicUrl = `https://${agent.slug}.run.1claw.co`;

// 1. Agent ────────────────────────────────────────────────────────────────
step("1Claw agent");
let agentId = prev?.agentId;
if (agentId) {
  console.log(`  exists: ${agentId}`);
} else if (dry) {
  console.log(`  would create "${agent.name}"`);
  agentId = "<new-agent-id>";
} else {
  const created = await api<{ agent: { id: string }; api_key: string }>("POST", "/v1/agents", {
    name: agent.name,
    description: agent.description,
    intents_api_enabled: true, // lets the agent sign withdrawals from its own wallet, within the guardrails below
  });
  agentId = created.agent.id;
  const file = writeSecret(slug, `ONECLAW_AGENT_ID=${agentId}\nONECLAW_AGENT_API_KEY=${created.api_key}\n`);
  save({ agentId });
  console.log(`  created: ${agentId}\n  agent API key (shown once by 1Claw) saved to ${file}`);
}

// 2. Wallet ───────────────────────────────────────────────────────────────
step("Agent wallet (receives every x402 payment for this agent)");
let wallet: { id: string; address: `0x${string}` };
if (dry && !prev) {
  wallet = { id: "<new-key>", address: "0x0000000000000000000000000000000000000001" };
  console.log("  would create an ethereum signing key (used on Base)");
} else {
  let keys = await evmKeys(agentId);
  if (keys.length === 0 && !dry) {
    await api("POST", `/v1/agents/${agentId}/signing-keys`, { chain: "ethereum" });
    keys = await evmKeys(agentId);
  }
  if (keys.length !== 1) throw new Error(`Expected exactly 1 active ethereum key on ${agentId}, found ${keys.length}`);
  wallet = { id: keys[0]!.id, address: getAddress(keys[0]!.address!) };
  console.log(`  ${wallet.address}`);
  save({ agentId, walletAddress: wallet.address, signingKeyId: wallet.id });
  if (prev && prev.walletAddress !== wallet.address) {
    console.warn(`  ⚠ wallet changed from ${prev.walletAddress}. Funds at the old address stay there; withdraw them.`);
  }
}

// 3. Uniqueness ───────────────────────────────────────────────────────────
for (const [other, s] of Object.entries(state)) {
  if (other !== slug && s.walletAddress === wallet.address) {
    throw new Error(`Wallet ${wallet.address} already belongs to agent "${other}". Each agent needs its own wallet.`);
  }
  if (other !== slug && s.agentId === agentId) throw new Error(`1Claw agent ${agentId} is already used by "${other}".`);
}

// 4. Guardrails ───────────────────────────────────────────────────────────
step("Wallet guardrails");
const guardrails = {
  tx_allowed_chains: ["base"],
  ...(treasury ? { tx_to_allowlist: [getAddress(treasury)] } : {}),
};
if (!treasury) console.log("  no --treasury given: outbound transfers are limited to Base, recipient not restricted");
else console.log(`  outbound transfers allowed only to treasury ${getAddress(treasury)} on Base`);
if (!dry) {
  try {
    await api("PATCH", `/v1/agents/${agentId}`, guardrails);
    console.log("  applied");
  } catch (e) {
    if (!/HTTP 403/.test(String(e))) throw e;
    // 1Claw requires a human re-auth (password/passkey) for guardrail changes.
    console.warn(`  ⚠ 1Claw wants re-authentication for guardrail changes. Set them in the dashboard for agent ${agentId}:`);
    console.warn(`    ${JSON.stringify(guardrails)}`);
  }
}

// 5. Directory ────────────────────────────────────────────────────────────
step(a.private ? "Directory listing (hidden: --private)" : "Directory listing (public, discoverable)");
const discovery = {
  discoverable: !a.private,
  public_description: `${agent.description}\n\n${agent.about}`.slice(0, 2000),
  public_tags: agent.tags.slice(0, 10).map((t) => t.slice(0, 50)),
};
if (dry) console.log(`  would PATCH discovery: ${JSON.stringify(discovery).slice(0, 160)}…`);
else {
  const card = await api("PATCH", `/v1/agents/${agentId}/discovery`, discovery);
  console.log(`  listed. card: GET /v1/agents/${agentId}/card → a2a_url=${card?.a2a_url ?? "(set from runtime URL)"}`);
}

// 6. Runtime ──────────────────────────────────────────────────────────────
step(`Cloud Runtime at ${publicUrl}`);
const env_public: Record<string, string> = {
  AGENT: agent.slug,
  PUBLIC_URL: publicUrl,
  PAY_TO: wallet.address, // cross-checked against the 1Claw key at boot; mismatch = refuse to start
  // ONECLAW_AGENT_ID, ONECLAW_AGENT_TOKEN and PORT are injected by 1Claw at runtime start.
  X402_NETWORK: a.network!,
  NODE_ENV: "production",
  ...((a.vault ?? readVaultId()) ? { ONECLAW_VAULT_ID: (a.vault ?? readVaultId())! } : {}),
};
const runtimeBody = {
  name: agent.slug,
  slug: agent.slug,
  agent_id: agentId,
  preset: a.preset ?? (a["keep-warm"] ? "medium" : "small"),
  expose_http: true,
  http_port: 8000,
  inbound_auth: "public", // x402 is the auth: anyone can call, every paid call settles first
  keep_warm: a["keep-warm"],
  env_public,
  ...(a.image ? { image: a.image } : {}),
  ...(a["source-repo"]
    ? {
        template: "node",
        source_repo: a["source-repo"],
        source_branch: a["source-branch"],
        // Run the committed single-file bundle (npm run bundle): no install or build at start,
        // so it listens on $PORT (8000) within seconds. Installing at start misses 1Claw's startup timeout.
        // The clone location inside the container is not documented, so find the bundle first.
        startup_command:
          'D=$(find / -path "*/dist/server.mjs" -not -path "*/node_modules/*" -not -path "/proc/*" 2>/dev/null | head -n1); ' +
          'cd "$(dirname "$D")/.." && exec node dist/server.mjs',
      }
    : {}),
};
let runtimeId = prev?.runtimeId;
if (!a.image && !a["source-repo"] && !runtimeId) {
  console.log("  skipped: pass --image or --source-repo to deploy. Env the runtime needs:");
  for (const [k, v] of Object.entries(env_public)) console.log(`    ${k}=${v}`);
} else if (dry) {
  console.log(`  would ${runtimeId ? "PATCH" : "POST"} runtime: ${JSON.stringify(runtimeBody)}`);
} else if (runtimeId) {
  const { agent_id: _ignored, ...update } = runtimeBody;
  // 1Claw checks keep_warm against the runtime's current preset, so resize first.
  if (update.keep_warm) await api("PATCH", `/v1/runtimes/${runtimeId}`, { preset: update.preset });
  await api("PATCH", `/v1/runtimes/${runtimeId}`, update);
  await api("POST", `/v1/runtimes/${runtimeId}/restart`);
  console.log(`  updated + restarted ${runtimeId}`);
} else {
  const rt = await api<{ id: string; public_url?: string }>("POST", "/v1/runtimes", runtimeBody);
  runtimeId = rt.id;
  save({ runtimeId, publicUrl });
  await api("POST", `/v1/runtimes/${runtimeId}/start`); // created runtimes start stopped
  console.log(`  created ${runtimeId} → ${rt.public_url ?? publicUrl}`);
}

if (!dry) {
  const next: AgentState = {
    agentId,
    walletAddress: wallet.address,
    signingKeyId: wallet.id,
    runtimeId,
    publicUrl,
    treasury: treasury ? getAddress(treasury) : undefined,
    updatedAt: new Date().toISOString(),
  };
  state[slug] = next;
  writeState(state);
}

console.log(`
Done. ${agent.name}
  wallet     ${wallet.address}   (all x402 revenue lands here)
  site       ${publicUrl}/
  A2A card   ${publicUrl}/.well-known/agent-card.json
  MCP        ${publicUrl}/mcp
  directory  https://1claw.co/directory
Check with: npm run wallets`);
