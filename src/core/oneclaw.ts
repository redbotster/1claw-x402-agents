/** Minimal 1Claw API helpers used at runtime (agent identity). */
import type { Env } from "./env.js";

const PUBLIC_API = "https://api.1claw.co";
let cached: { token: string; until: number } | undefined;
/** The base + token pair that last worked, so later calls skip the search. */
let winner: { base: string; token: string; label: string } | undefined;

async function exchangedToken(env: Env, fetchImpl: typeof fetch): Promise<string | undefined> {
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

/** True when this process has some way to authenticate as its 1Claw agent. */
export function hasAgentIdentity(env: Env): boolean {
  return Boolean(env.ONECLAW_AGENT_ID && (env.ONECLAW_AGENT_TOKEN || env.ONECLAW_TOKEN || env.ONECLAW_AGENT_API_KEY));
}

/** Which credential pair is in use, for /health. Never the token itself. */
export function authInUse(): string | undefined {
  return winner?.label;
}

/**
 * GET a 1Claw API path as this agent. Inside a Cloud Runtime there are two injected tokens and an
 * internal API base; which pair the API accepts is not documented, so try each until one is not
 * rejected (401/403) and remember it.
 */
export async function agentGet(env: Env, path: string, fetchImpl: typeof fetch = fetch): Promise<Response> {
  // A runtime-bound agent JWT is only accepted together with its runtime id.
  const runtimeHeader: Record<string, string> = env.ONECLAW_RUNTIME_ID ? { "X-1Claw-Runtime-Id": env.ONECLAW_RUNTIME_ID } : {};
  const call = (base: string, token: string) =>
    fetchImpl(`${base}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...runtimeHeader } });
  if (winner) return call(winner.base, winner.token);

  const tokens: Array<[string, string | undefined]> = [
    ["ONECLAW_AGENT_TOKEN", env.ONECLAW_AGENT_TOKEN],
    ["ONECLAW_TOKEN", env.ONECLAW_TOKEN],
    ["agent API key", await exchangedToken(env, fetchImpl).catch(() => undefined)],
  ];
  const bases = [...new Set([env.ONECLAW_API_URL.replace(/\/+$/, ""), PUBLIC_API])];
  const tried: string[] = [];
  let last: Response | undefined;
  for (const [name, token] of tokens) {
    if (!token) continue;
    for (const base of bases) {
      const res = await call(base, token);
      const label = `${name} @ ${base === PUBLIC_API ? "public API" : "ONECLAW_API_URL"}`;
      if (res.status !== 401 && res.status !== 403) {
        winner = { base, token, label };
        return res;
      }
      tried.push(`${label}: ${res.status}`);
      last = res;
    }
  }
  // Last resort: the injected token may have outlived its TTL; renew it in place and retry once.
  if (env.ONECLAW_RUNTIME_ID && env.ONECLAW_AGENT_TOKEN) {
    for (const base of bases) {
      const r = await fetchImpl(`${base}/v1/runtimes/${env.ONECLAW_RUNTIME_ID}/agent-token/renew`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.ONECLAW_AGENT_TOKEN}`, ...runtimeHeader },
      });
      tried.push(`renew @ ${base === PUBLIC_API ? "public API" : "ONECLAW_API_URL"}: ${r.status}`);
      if (!r.ok) continue;
      const { access_token } = (await r.json()) as { access_token: string };
      const res = await call(base, access_token);
      if (res.status !== 401 && res.status !== 403) {
        winner = { base, token: access_token, label: "renewed ONECLAW_AGENT_TOKEN" };
        return res;
      }
      tried.push(`renewed token: ${res.status}`);
    }
  }
  if (!last) throw new Error("No 1Claw agent credentials (ONECLAW_AGENT_TOKEN, ONECLAW_TOKEN or ONECLAW_AGENT_API_KEY)");
  throw new Error(`1Claw rejected every agent credential for ${path.split("?")[0]}: ${tried.join("; ")}`);
}

/** Vault paths for the secrets this service needs. Missing secrets are skipped. */
export const VAULT_SECRETS = {
  CDP_API_KEY_ID: "x402/cdp-api-key-id",
  CDP_API_KEY_SECRET: "x402/cdp-api-key-secret",
  PIPEWORX_API_KEY: "pipeworx/api-key",
} as const;

/** Fill unset secret env vars from the agent's 1Claw vault (ONECLAW_VAULT_ID). */
export async function withVaultSecrets(env: Env, fetchImpl: typeof fetch = fetch): Promise<Env> {
  if (!env.ONECLAW_VAULT_ID || !hasAgentIdentity(env)) return env;
  const out = { ...env };
  for (const [key, path] of Object.entries(VAULT_SECRETS) as Array<[keyof typeof VAULT_SECRETS, string]>) {
    if (out[key]) continue;
    const res = await agentGet(env, `/v1/vaults/${env.ONECLAW_VAULT_ID}/secrets/${path}`, fetchImpl);
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`1Claw vault read ${path} failed: HTTP ${res.status}`);
    out[key] = ((await res.json()) as { value: string }).value;
  }
  return out;
}
