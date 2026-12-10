import { DATA_PROVIDER, type AgentConfig, type ToolSpec } from "./types.js";
import { UpstreamError, type Upstream } from "./upstream.js";

export class ToolInputError extends Error {}

export class ToolRunner {
  private readonly byName: Map<string, ToolSpec>;

  constructor(readonly agent: AgentConfig, private readonly upstream: Upstream) {
    this.byName = new Map(agent.tools.map((t) => [t.name, t]));
  }

  get(name: string): ToolSpec | undefined {
    return this.byName.get(name);
  }

  /** Cheap checks before any payment is verified, so bad input never costs anything. */
  validate(tool: ToolSpec, args: unknown): Record<string, unknown> {
    if (args === undefined || args === null) args = {};
    if (typeof args !== "object" || Array.isArray(args)) throw new ToolInputError("arguments must be a JSON object");
    const required = (tool.inputSchema.required as string[] | undefined) ?? [];
    const missing = required.filter((k) => (args as Record<string, unknown>)[k] === undefined);
    if (missing.length) throw new ToolInputError(`missing required argument(s): ${missing.join(", ")}`);
    return args as Record<string, unknown>;
  }

  async run(tool: ToolSpec, args: Record<string, unknown>): Promise<unknown> {
    const data = await this.upstream.call(tool.upstreamTool, args);
    // An upstream "no data" / error object must not be billed: throwing here skips settlement.
    if (data && typeof data === "object" && "error" in data && Object.keys(data).length <= 3) {
      throw new UpstreamError(`Upstream returned an error: ${JSON.stringify((data as { error: unknown }).error).slice(0, 300)}`);
    }
    return {
      data,
      source: {
        agent: this.agent.name,
        upstream: this.agent.upstream.sourceName,
        attribution: this.agent.upstream.attribution,
        via: `${DATA_PROVIDER.name} (${DATA_PROVIDER.url})`,
        tool: tool.name,
        retrieved_at: new Date().toISOString(),
      },
    };
  }
}
