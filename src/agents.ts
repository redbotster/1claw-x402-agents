import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAgentConfig, type AgentConfig } from "./core/types.js";

const here = dirname(fileURLToPath(import.meta.url));
/** ./agents at the repo root, from src/ (tsx) or dist/src/ (built); AGENTS_DIR env overrides. */
export const AGENTS_DIR =
  process.env.AGENTS_DIR ?? [join(here, "..", "agents"), join(here, "..", "..", "agents")].find((d) => existsSync(d)) ?? join(here, "..", "agents");

export function listAgentSlugs(): string[] {
  return readdirSync(AGENTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("_") && existsSync(join(AGENTS_DIR, d.name, "agent.json")))
    .map((d) => d.name)
    .sort();
}

export function loadAgent(slug: string): AgentConfig {
  const file = join(AGENTS_DIR, slug, "agent.json");
  if (!existsSync(file)) throw new Error(`No agent "${slug}" (expected ${file}). Known: ${listAgentSlugs().join(", ")}`);
  const cfg = parseAgentConfig(JSON.parse(readFileSync(file, "utf8")));
  if (cfg.slug !== slug) throw new Error(`agents/${slug}/agent.json has slug "${cfg.slug}"; they must match`);
  return cfg;
}
