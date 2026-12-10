/** Client for Pipeworx Data (pipeworx.io), the upstream data layer. */
import type { Env } from "./env.js";

export class UpstreamError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export interface Upstream {
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
}

/**
 * Pipeworx permission, condition 1: every upstream call is paid (our key or x402), never the
 * anonymous free tier. So: no key, no start; and a response the gateway serves on the anonymous
 * tier is refused, which also means the buyer is not charged for it.
 */
export function pipeworx(env: Env, fetchImpl: typeof fetch = fetch): Upstream {
  if (!env.PIPEWORX_API_KEY && !env.ALLOW_ANONYMOUS_UPSTREAM) {
    throw new UpstreamError(
      "PIPEWORX_API_KEY is required: Pipeworx permits this service only with paid upstream calls. " +
        "Put the key in the 1Claw vault at pipeworx/api-key (npm run vault) or in .env.",
    );
  }
  return {
    async call(tool, args) {
      const res = await fetchImpl(`${env.PIPEWORX_BASE_URL}/v1/tools/${encodeURIComponent(tool)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(env.PIPEWORX_API_KEY ? { "X-API-Key": env.PIPEWORX_API_KEY } : {}),
        },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(env.UPSTREAM_TIMEOUT_MS),
      });
      const tier = res.headers.get("x-ratelimit-tier");
      if (tier === "anonymous" && !env.ALLOW_ANONYMOUS_UPSTREAM) {
        throw new UpstreamError("Pipeworx served this call on the anonymous tier; refusing it (paid calls only).", 402);
      }
      const text = await res.text();
      if (!res.ok) throw new UpstreamError(`Upstream ${tool} failed: HTTP ${res.status} ${text.slice(0, 300)}`, res.status);
      try {
        return JSON.parse(text);
      } catch {
        return { text };
      }
    },
  };
}
