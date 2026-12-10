/**
 * Scaffold a specialized agent from a Pipeworx Data pack.
 *
 *   npm run new-agent -- --slug edgar-ledger --name "Edgar Ledger" --pack edgar \
 *     --tools edgar_company_snapshot,edgar_search_filings \
 *     --source-name "SEC EDGAR" --source-url https://www.sec.gov/edgar
 *
 * Pulls each tool's live schema, description and upstream cost from the gateway,
 * prices it (upstream cost × --markup, at least --min-price), refuses any tool whose
 * licence forbids resale, and writes agents/<slug>/agent.json. Edit the copy after.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadDotEnv } from "../src/core/env.js";
loadDotEnv();
import { AGENTS_DIR } from "../src/agents.js";
import { parseAgentConfig, type ToolSpec } from "../src/core/types.js";

const { values: a } = parseArgs({
  options: {
    slug: { type: "string" },
    name: { type: "string" },
    pack: { type: "string" },
    tools: { type: "string" },
    "source-name": { type: "string" },
    "source-url": { type: "string" },
    tagline: { type: "string" },
    description: { type: "string" },
    markup: { type: "string", default: "3" },
    "min-price": { type: "string", default: "0.01" },
    gateway: { type: "string", default: process.env.PIPEWORX_BASE_URL ?? "https://gateway.pipeworx.io" },
    force: { type: "boolean", default: false },
  },
});

for (const k of ["slug", "name", "pack", "source-name", "source-url"] as const) {
  if (!a[k]) throw new Error(`--${k} is required`);
}
const slug = a.slug!;
const dir = join(AGENTS_DIR, slug);
if (existsSync(join(dir, "agent.json")) && !a.force) throw new Error(`agents/${slug}/agent.json exists (use --force)`);

const gw = a.gateway!.replace(/\/+$/, "");
const toolNames = a.tools
  ? a.tools.split(",").map((s) => s.trim()).filter(Boolean)
  : await listPack(a.pack!);

const tools: ToolSpec[] = [];
const refused: string[] = [];
for (const name of toolNames) {
  const res = await fetch(`${gw}/v1/tools/${name}`);
  if (!res.ok) throw new Error(`Could not read tool ${name}: HTTP ${res.status}`);
  const t = (await res.json()) as any;
  const cost = t.disclosure?.cost ?? {};
  const licence = String(cost.licence ?? cost.license ?? "");
  const note = String(cost.note ?? "");
  if (t.attribution || /non-commercial/i.test(licence) || /forbids charging/i.test(note)) {
    refused.push(`${name} (${licence || "attribution-restricted"}${note ? `: ${note}` : ""})`);
    continue;
  }
  const upstreamUsd = Number(String(cost.usd ?? "$0").replace("$", "")) || 0;
  const price = Math.max(Number(a["min-price"]), upstreamUsd * Number(a.markup));
  const { examples = [], ...schema } = t.inputSchema ?? { type: "object", properties: {} };
  if (schema.properties) delete schema.properties._apiKey;
  if (Array.isArray(schema.required)) schema.required = schema.required.filter((r: string) => r !== "_apiKey");

  tools.push({
    name: t.name,
    upstreamTool: t.name,
    title: titleCase(t.name.replace(new RegExp(`^${a.pack!.replace(/-/g, "_")}_`), "")),
    summary: t.summary ?? firstSentence(t.description),
    description: t.description,
    inputSchema: schema,
    price: `$${(Math.ceil(price * 1000) / 1000).toFixed(3).replace(/0$/, "")}`,
    upstreamCostUsd: upstreamUsd,
    examples,
    tags: [],
    license:
      cost.category === "gov"
        ? { redistribution: "public-domain", note: `US government data (${a["source-name"]}); not subject to copyright.` }
        : { redistribution: "permitted", note: `Upstream category "${cost.category ?? "unknown"}". Confirm this source allows commercial use before going live (Pipeworx permission condition 2).` },
  });
}

if (refused.length) console.warn(`Skipped (licence forbids resale):\n  ${refused.join("\n  ")}`);
if (!tools.length) throw new Error("No resellable tools left.");

const template = JSON.parse(readFileSync(join(AGENTS_DIR, "_template", "agent.json"), "utf8"));
const cfg = parseAgentConfig({
  ...template,
  slug,
  name: a.name,
  tagline: a.tagline ?? `${a["source-name"]} data for AI agents, pay per call`,
  description:
    a.description ??
    `${a.name} gives AI agents live ${a["source-name"]} data over MCP, A2A and HTTP. Pay per call in USDC with x402, no API key.`,
  about: `${a.name} is a specialized data agent on the 1Claw directory. It answers with live ${a["source-name"]} data, delivered via Pipeworx Data (pipeworx.io). TODO: two or three sentences on who uses this and why.`,
  upstream: {
    provider: "pipeworx",
    pack: a.pack,
    sourceName: a["source-name"],
    sourceUrl: a["source-url"],
    attribution: `Source: ${a["source-name"]} (${a["source-url"]}).`, // the page adds "via Pipeworx Data"
  },
  tags: [a.pack!, "x402", "mcp", "a2a", "data"].slice(0, 10),
  keywords: [a["source-name"]!, `${a["source-name"]} API`, `${a["source-name"]} MCP server`, "x402", "AI agent data"],
  faq: [],
  tools,
});

mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "agent.json"), JSON.stringify(cfg, null, 2) + "\n");
console.log(`Wrote agents/${slug}/agent.json with ${tools.length} tool(s):`);
for (const t of tools) console.log(`  ${t.name.padEnd(36)} ${t.price.padStart(7)}  (upstream $${t.upstreamCostUsd})`);
console.log(`\nNext: edit tagline/about/faq, then \`AGENT=${slug} npm run dev\` and \`npm run register -- ${slug}\`.`);

async function listPack(pack: string): Promise<string[]> {
  const res = await fetch(`${gw}/tools?pack=${encodeURIComponent(pack)}&limit=50`);
  const body = (await res.json()) as { packs?: Array<{ slug: string; tools: Array<{ name: string }> }> };
  const p = body.packs?.find((x) => x.slug === pack);
  if (!p) throw new Error(`Pack "${pack}" not found`);
  return p.tools.map((t) => t.name);
}

function titleCase(s: string) {
  return s.split("_").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
}
function firstSentence(s = "") {
  return s.split(/(?<=\.)\s/)[0]!.slice(0, 200);
}
