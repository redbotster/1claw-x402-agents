/**
 * Take an agent down fast (Pipeworx permission, condition 4: if a source owner objects or terms
 * change, we pull the agent). Hides the directory listing and stops the runtime. Funds stay in
 * the agent's wallet; sweep them with `npm run sweep`. Undo with `npm run register -- <slug>`.
 *
 *   npm run pull -- edgar-ledger
 */
import { parseArgs } from "node:util";
import { loadDotEnv } from "../src/core/env.js";
import { api, readState, writeState } from "./lib/admin.js";
loadDotEnv();

const { positionals } = parseArgs({ allowPositionals: true });
const slug = positionals[0];
if (!slug) throw new Error("usage: npm run pull -- <agent-slug>");
const state = readState();
const s = state[slug];
if (!s) throw new Error(`No registered agent "${slug}"`);

await api("PATCH", `/v1/agents/${s.agentId}/discovery`, { discoverable: false });
console.log(`✓ ${slug}: removed from the 1Claw directory`);
if (s.runtimeId) {
  await api("POST", `/v1/runtimes/${s.runtimeId}/stop`);
  console.log(`✓ ${slug}: runtime ${s.runtimeId} stopped (${s.publicUrl} no longer serves)`);
}
state[slug] = { ...s, pulledAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
writeState(state);
console.log(`Funds remain in ${s.walletAddress}; run \`npm run sweep -- --mainnet --execute\` to collect them.`);
