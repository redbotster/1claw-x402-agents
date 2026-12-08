/** Minimal 1Claw API helpers used at runtime (agent identity). */
import type { Env } from "./env.js";

let cached: { token: string; until: number } | undefined;

/** Agent JWT: injected by Cloud Runtimes, or exchanged from the agent API key. */
export async function agentToken(env: Env, fetchImpl: typeof fetch = fetch): Promise<string | undefined> {
  if (env.ONECLAW_AGENT_TOKEN) return env.ONECLAW_AGENT_TOKEN;
  if (!env.ONECLAW_AGENT_ID || !env.ONECLAW_AGENT_API_KEY) return undefined;
  if (cached && cached.until > Date.now()) return cached.token;
  const res = await fetchImpl(`${env.ONECLAW_API_URL}/v1/auth/agent-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent_id: env.ONECLAW_AGENT_ID, api_key: env.ONECLAW_AGENT_API_KEY }),
  });
  if (!res.ok) throw new Error(`1Claw agent-token exchange failed: HTTP ${res.status}`);
  const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in?: number };
  cached = { token: access_token, until: Date.now() + Math.max(60, (expires_in ?? 900) - 60) * 1000 };
  return access_token;
}

/** Vault paths for the secrets this service needs. Missing secrets are skipped. */
export const VAULT_SECRETS = {
  CDP_API_KEY_ID: "x402/cdp-api-key-id",
  CDP_API_KEY_SECRET: "x402/cdp-api-key-secret",
  PIPEWORX_API_KEY: "pipeworx/api-key",
} as const;

/** Fill unset secret env vars from the agent's 1Claw vault (ONECLAW_VAULT_ID). */
export async function withVaultSecrets(env: Env, fetchImpl: typeof fetch = fetch): Promise<Env> {
  if (!env.ONECLAW_VAULT_ID) return env;
  const token = await agentToken(env, fetchImpl);
  if (!token) return env;
  const out = { ...env };
  for (const [key, path] of Object.entries(VAULT_SECRETS) as Array<[keyof typeof VAULT_SECRETS, string]>) {
    if (out[key]) continue;
    const res = await fetchImpl(`${env.ONECLAW_API_URL}/v1/vaults/${env.ONECLAW_VAULT_ID}/secrets/${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`1Claw vault read ${path} failed: HTTP ${res.status}`);
    out[key] = ((await res.json()) as { value: string }).value;
  }
  return out;
}
