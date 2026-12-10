/** Human-authenticated 1Claw API calls used by the ops scripts. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENTS_DIR } from "../../src/agents.js";

const API = () => (process.env.ONECLAW_API_URL ?? "https://api.1claw.co").replace(/\/+$/, "");
export const STATE_DIR = join(AGENTS_DIR, "..", ".1claw");
const STATE_FILE = join(STATE_DIR, "state.json");

/** Non-secret record of what was provisioned. Safe to commit. */
export interface AgentState {
  agentId: string;
  walletAddress: `0x${string}`;
  signingKeyId: string;
  runtimeId?: string;
  publicUrl?: string;
  treasury?: string;
  /** Set by `npm run pull`. */
  pulledAt?: string;
  updatedAt: string;
}
export type State = Record<string, AgentState>;

export function readState(): State {
  return existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
}
export function writeState(state: State) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
}
/** Agent API keys are shown once by 1Claw; keep them out of git. */
export function writeSecret(slug: string, contents: string) {
  const dir = join(STATE_DIR, "secrets");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${slug}.env`);
  writeFileSync(file, contents, { mode: 0o600 });
  return file;
}

let token: string | undefined;
export async function humanToken(): Promise<string> {
  if (token) return token;
  if (process.env.ONECLAW_USER_TOKEN) return (token = process.env.ONECLAW_USER_TOKEN);
  const key = process.env.ONECLAW_USER_API_KEY ?? process.env.ONECLAW_API_KEY;
  if (!key) throw new Error("Set ONECLAW_USER_API_KEY or ONECLAW_API_KEY (a personal 1Claw API key), or ONECLAW_USER_TOKEN.");
  const res = await fetch(`${API()}/v1/auth/api-key-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: key }),
  });
  if (!res.ok) throw new Error(`1Claw login failed: HTTP ${res.status} ${await res.text()}`);
  return (token = ((await res.json()) as { access_token: string }).access_token);
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await humanToken()}`,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → HTTP ${res.status}: ${text.slice(0, 500)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface SigningKey {
  id: string;
  chain: string;
  address: string | null;
  is_active: boolean;
}

export async function evmKeys(agentId: string): Promise<SigningKey[]> {
  const { keys } = await api<{ keys: SigningKey[] }>("GET", `/v1/agents/${agentId}/signing-keys`);
  return keys.filter((k) => k.chain === "ethereum" && k.is_active && k.address);
}

/** Vault created by `npm run vault`, if any. */
export function readVaultId(): string | undefined {
  const f = join(STATE_DIR, "vault.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).vaultId : undefined;
}
