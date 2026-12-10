import { z } from "zod";

/** Upstream data provider credit. Pipeworx asks to be named "Pipeworx Data" / Pipeworx.io. */
export const DATA_PROVIDER = { name: "Pipeworx Data", url: "https://pipeworx.io" } as const;

/**
 * How the upstream data may be redistributed. Only `public-domain` and
 * `permitted` tools can be sold; `restricted` tools are refused at boot.
 */
export const Redistribution = z.enum(["public-domain", "permitted", "restricted"]);

export const ToolSpec = z.object({
  /** Public tool name this agent exposes (MCP tool name, A2A skill id, REST path). */
  name: z.string().regex(/^[a-z][a-z0-9_]{2,63}$/),
  /** Tool name on the upstream gateway (Pipeworx). */
  upstreamTool: z.string(),
  title: z.string(),
  /** Short, plain description: used in SEO copy, MCP tools/list, A2A skills. */
  summary: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  /** Price per call, in USD, charged in USDC. E.g. "$0.01". */
  price: z.string().regex(/^\$\d+(\.\d+)?$/),
  /** Upstream cost per call in USD, for margin reporting. */
  upstreamCostUsd: z.number().nonnegative().default(0),
  examples: z.array(z.record(z.string(), z.unknown())).default([]),
  tags: z.array(z.string()).default([]),
  license: z.object({
    redistribution: Redistribution,
    note: z.string(),
  }),
});
export type ToolSpec = z.infer<typeof ToolSpec>;

export const AgentConfig = z.object({
  /** URL-safe id. Also the 1Claw runtime slug: {slug}.run.1claw.co */
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
  /** Brand name, unique per upstream source. */
  name: z.string().min(2).max(60),
  /** One line, under 90 chars: the page <title> suffix and directory blurb. */
  tagline: z.string().max(90),
  /** 1-3 sentences, under 300 chars: meta description and A2A card description. */
  description: z.string().max(300),
  /** Long-form copy for the landing page and the 1Claw public_description (max 2000). */
  about: z.string().max(2000),
  version: z.string().default("1.0.0"),
  upstream: z.object({
    provider: z.literal("pipeworx"),
    pack: z.string(),
    sourceName: z.string(),
    sourceUrl: z.string().url(),
    attribution: z.string(),
  }),
  /** 1Claw directory tags: max 10, each max 50 chars. */
  tags: z.array(z.string().max(50)).max(10),
  keywords: z.array(z.string()).default([]),
  faq: z.array(z.object({ q: z.string(), a: z.string() })).default([]),
  tools: z.array(ToolSpec).min(1),
});
export type AgentConfig = z.infer<typeof AgentConfig>;

export function parseAgentConfig(raw: unknown): AgentConfig {
  const cfg = AgentConfig.parse(raw);
  const restricted = cfg.tools.filter((t) => t.license.redistribution === "restricted");
  if (restricted.length) {
    throw new Error(
      `Agent "${cfg.slug}" exposes license-restricted tools that cannot be resold: ` +
        restricted.map((t) => t.name).join(", "),
    );
  }
  const names = new Set<string>();
  for (const t of cfg.tools) {
    if (names.has(t.name)) throw new Error(`Duplicate tool name "${t.name}" in ${cfg.slug}`);
    names.add(t.name);
  }
  return cfg;
}
