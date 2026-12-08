/**
 * Put the shared service secrets in a 1Claw vault and let each registered agent read them.
 *
 *   npm run vault            # create/reuse vault "x402-agents", sync secrets from .env, grant all registered agents
 *
 * Secrets synced (from your local env / .env, only those that are set):
 *   CDP_API_KEY_ID (or COINBASE_API_KEY_ID)          → x402/cdp-api-key-id
 *   CDP_API_KEY_SECRET (or COINBASE_API_KEY_SECRET)  → x402/cdp-api-key-secret
 *   PIPEWORX_API_KEY                                 → pipeworx/api-key
 * Each agent gets a read policy on x402/* and pipeworx/*. The runtime gets ONECLAW_VAULT_ID and
 * loads them at boot with its own agent token (src/core/oneclaw.ts), so no secret sits in env_public.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadDotEnv } from "../src/core/env.js";
import { VAULT_SECRETS } from "../src/core/oneclaw.js";
import { api, readState, STATE_DIR } from "./lib/admin.js";
loadDotEnv();

const VAULT_FILE = join(STATE_DIR, "vault.json");
const NAME = "x402-agents";

let vaultId: string | undefined = existsSync(VAULT_FILE) ? JSON.parse(readFileSync(VAULT_FILE, "utf8")).vaultId : undefined;
if (!vaultId) {
  const { vaults = [] } = await api<{ vaults?: Array<{ id: string; name: string }> }>("GET", "/v1/vaults");
  vaultId = vaults.find((v) => v.name === NAME)?.id;
  if (!vaultId) vaultId = (await api<{ id: string }>("POST", "/v1/vaults", { name: NAME, description: "Shared keys for 1Claw x402 data agents" })).id;
  writeFileSync(VAULT_FILE, JSON.stringify({ vaultId, name: NAME }, null, 2) + "\n");
}
console.log(`vault ${NAME}: ${vaultId}`);

const aliases: Record<string, string> = { CDP_API_KEY_ID: "COINBASE_API_KEY_ID", CDP_API_KEY_SECRET: "COINBASE_API_KEY_SECRET" };
for (const [envName, path] of Object.entries(VAULT_SECRETS)) {
  const value = process.env[envName] || process.env[aliases[envName] ?? ""];
  if (!value) {
    console.log(`  - ${path}: not set locally, skipped`);
    continue;
  }
  await api("PUT", `/v1/vaults/${vaultId}/secrets/${path}`, { type: "api_key", value });
  console.log(`  ✓ ${path}`);
}

const { policies = [] } = await api<{ policies?: Array<{ principal_id: string; secret_path_pattern: string }> }>("GET", `/v1/vaults/${vaultId}/policies`);
for (const [slug, s] of Object.entries(readState())) {
  for (const pattern of ["x402/*", "pipeworx/*"]) {
    if (policies.some((p) => p.principal_id === s.agentId && p.secret_path_pattern === pattern)) continue;
    await api("POST", `/v1/vaults/${vaultId}/policies`, {
      secret_path_pattern: pattern,
      principal_type: "agent",
      principal_id: s.agentId,
      permissions: ["read"],
    });
  }
  console.log(`  ✓ ${slug} (${s.agentId}) can read x402/* and pipeworx/*`);
}
