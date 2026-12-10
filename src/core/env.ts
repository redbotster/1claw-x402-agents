import { z } from "zod";

export const NETWORKS = {
  "eip155:8453": { name: "Base", testnet: false },
  "eip155:84532": { name: "Base Sepolia", testnet: true },
} as const;
export type NetworkId = keyof typeof NETWORKS;

const Env = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(8000),
  /** Which agent in ./agents this process serves. */
  AGENT: z.string().default("edgar-ledger"),
  /** Canonical public origin, no trailing slash. Defaults to the 1Claw runtime URL. */
  PUBLIC_URL: z.string().url().optional(),

  // ── x402 ──────────────────────────────────────────────────────────────
  X402_NETWORK: z.enum(["eip155:8453", "eip155:84532"]).default("eip155:84532"),
  /** Keyless testnet fallback, used only when CDP keys are absent. */
  X402_FACILITATOR_URL: z.string().url().default("https://x402.org/facilitator"),
  CDP_API_KEY_ID: z.string().optional(),
  CDP_API_KEY_SECRET: z.string().optional(),

  // ── Wallet: where this agent's revenue goes ───────────────────────────
  /** Expected payout address. Cross-checked against the agent's 1Claw wallet. */
  PAY_TO: z.string().optional(),
  /** Only for local dev: allow PAY_TO without a 1Claw wallet to check it against. */
  ALLOW_UNVERIFIED_PAY_TO: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),

  // ── 1Claw ─────────────────────────────────────────────────────────────
  ONECLAW_API_URL: z.string().url().default("https://api.1claw.co"),
  ONECLAW_AGENT_ID: z.string().optional(),
  /** Injected by 1Claw Cloud Runtimes. */
  ONECLAW_AGENT_TOKEN: z.string().optional(),
  /** Also injected by Cloud Runtimes; tried when ONECLAW_AGENT_TOKEN is rejected. */
  ONECLAW_TOKEN: z.string().optional(),
  /** Injected by Cloud Runtimes; runtime-bound tokens must be sent with X-1Claw-Runtime-Id. */
  ONECLAW_RUNTIME_ID: z.string().optional(),
  /** For running outside a 1Claw runtime: exchanged for a token at boot. */
  ONECLAW_AGENT_API_KEY: z.string().optional(),
  /** Vault holding CDP / Pipeworx keys (see VAULT_SECRETS in oneclaw.ts). */
  ONECLAW_VAULT_ID: z.string().optional(),

  // ── Upstream (Pipeworx Data) ───────────────────────────────────────────
  PIPEWORX_BASE_URL: z.string().url().default("https://gateway.pipeworx.io"),
  PIPEWORX_API_KEY: z.string().optional(),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().default(30_000),
  /** Tests and local experiments only. Pipeworx requires every production call to be paid. */
  ALLOW_ANONYMOUS_UPSTREAM: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});
export type Env = z.infer<typeof Env>;

/** Load ./.env into process.env if present (real env vars win). */
export function loadDotEnv(file = ".env") {
  if (typeof process.loadEnvFile !== "function") return; // Node < 20.12
  try {
    process.loadEnvFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  // Treat empty strings as unset so `.env` placeholders don't defeat defaults.
  const cleaned: Record<string, string> = Object.fromEntries(
    Object.entries(source).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== ""),
  );
  // Accept Coinbase's alternate names for the CDP key pair.
  if (cleaned.COINBASE_API_KEY_ID) cleaned.CDP_API_KEY_ID ??= cleaned.COINBASE_API_KEY_ID;
  if (cleaned.COINBASE_API_KEY_SECRET) cleaned.CDP_API_KEY_SECRET ??= cleaned.COINBASE_API_KEY_SECRET;
  // 1Claw runtimes: PORT is the sidecar's own port (8080); the sidecar forwards to the app on
  // USER_PORT, i.e. the runtime's http_port (8000). Listening on PORT there means no traffic.
  if (cleaned.USER_PORT) cleaned.PORT = cleaned.USER_PORT;
  else if (cleaned.ONECLAW_SIDECAR_ENABLED === "1") cleaned.PORT = cleaned.ONECLAW_HTTP_PORT ?? "8000";
  return Env.parse(cleaned);
}

export function publicUrl(env: Env, slug: string): string {
  return (env.PUBLIC_URL ?? `https://${slug}.run.1claw.co`).replace(/\/+$/, "");
}
