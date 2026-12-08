/** Client for the mojibake data layer (Pipeworx gateway). */
import type { Env } from "./env.js";

export class UpstreamError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export interface Upstream {
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
}

export function pipeworx(env: Env, fetchImpl: typeof fetch = fetch): Upstream {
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
