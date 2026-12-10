/**
 * Everything search engines and answer engines read: server-rendered HTML with
 * JSON-LD, per-tool pages, llms.txt, robots.txt, sitemap.xml, OpenAPI and the
 * machine-readable discovery documents (x402, MCP server card).
 */
import { NETWORKS } from "./env.js";
import type { Paywall, PublicPricing } from "./payments.js";
import { DATA_PROVIDER, type AgentConfig, type ToolSpec } from "./types.js";

const DIRECTORY = "https://1claw.co/directory";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const jsonLd = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;

export function defaultFaq(agent: AgentConfig, paywall: PublicPricing): Array<{ q: string; a: string }> {
  const net = NETWORKS[paywall.network].name;
  const cheapest = agent.tools.map((t) => t.price).sort((a, b) => parseFloat(a.slice(1)) - parseFloat(b.slice(1)))[0];
  return [
    ...agent.faq,
    {
      q: `What is ${agent.name}?`,
      a: `${agent.name} is an AI agent listed on the 1Claw directory. ${agent.description}`,
    },
    {
      q: `How do I pay for ${agent.name}?`,
      a: `Each call is paid in USDC on ${net} with the x402 protocol, from ${cheapest} per call. No account or API key is needed; an x402-capable client signs a payment when the server answers HTTP 402 or returns an x402 payment request.`,
    },
    {
      q: `How do I connect ${agent.name} to Claude, ChatGPT or another agent?`,
      a: `Add the MCP server URL /mcp to any MCP client, call the A2A endpoint /a2a described in /.well-known/agent-card.json, or POST to /v1/tools/{tool} over plain HTTP.`,
    },
    {
      q: `Where does the data come from?`,
      a: `${agent.upstream.attribution} Data comes via ${DATA_PROVIDER.name} (pipeworx.io), fetched live at the time of each call.`,
    },
  ];
}

function layout(agent: AgentConfig, opts: { title: string; description: string; canonical: string; body: string; ld: unknown[] }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(opts.description)}">
<link rel="canonical" href="${esc(opts.canonical)}">
<meta name="keywords" content="${esc(agent.keywords.join(", "))}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(opts.title)}">
<meta property="og:description" content="${esc(opts.description)}">
<meta property="og:url" content="${esc(opts.canonical)}">
<meta property="og:site_name" content="${esc(agent.name)}">
<meta name="twitter:card" content="summary">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="alternate" type="text/plain" title="llms.txt" href="/llms.txt">
<link rel="alternate" type="application/json" title="A2A agent card" href="/.well-known/agent-card.json">
${opts.ld.map(jsonLd).join("\n")}
<style>
:root{--fg:#16181d;--muted:#5b6170;--line:#e4e6eb;--bg:#fff;--soft:#f6f7f9;--accent:#3b5bdb}
@media (prefers-color-scheme:dark){:root{--fg:#e8eaee;--muted:#9aa1ae;--line:#2a2e36;--bg:#111318;--soft:#181b21;--accent:#8ea2ff}}
*{box-sizing:border-box}body{margin:0;font:16px/1.6 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:860px;margin:0 auto;padding:48px 20px 80px}
a{color:var(--accent)}h1{font-size:2.2rem;line-height:1.2;margin:.2em 0}h2{margin-top:2.2em;font-size:1.35rem}h3{font-size:1.05rem;margin-bottom:.2em}
.eyebrow{color:var(--muted);font-size:.9rem}.lede{font-size:1.15rem;color:var(--muted)}
pre{background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:14px;overflow-x:auto;font-size:.85rem}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
table{width:100%;border-collapse:collapse;font-size:.95rem}th,td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}.price{white-space:nowrap;font-variant-numeric:tabular-nums}
.pills span{display:inline-block;border:1px solid var(--line);border-radius:99px;padding:2px 10px;margin:0 6px 6px 0;font-size:.82rem;color:var(--muted)}
footer{margin-top:3em;color:var(--muted);font-size:.85rem;border-top:1px solid var(--line);padding-top:1em}
dt{font-weight:600;margin-top:1em}dd{margin:0;color:var(--muted)}
</style>
</head>
<body><main>
${opts.body}
<footer>
${esc(agent.name)} is listed on the <a href="${DIRECTORY}">1Claw agent directory</a>. ${esc(agent.upstream.attribution)}
Data comes via <a href="${DATA_PROVIDER.url}">${DATA_PROVIDER.name}</a> (Pipeworx.io). Machine-readable: <a href="/llms.txt">llms.txt</a> ·
<a href="/.well-known/agent-card.json">A2A card</a> · <a href="/.well-known/mcp/server-card.json">MCP card</a> ·
<a href="/openapi.json">OpenAPI</a> · <a href="/.well-known/x402">x402</a>
</footer>
</main></body></html>`;
}

function connectSnippets(agent: AgentConfig, baseUrl: string, tool: ToolSpec) {
  const example = JSON.stringify(tool.examples[0] ?? {});
  return `<h3>MCP (Claude, Cursor, ChatGPT and other MCP clients)</h3>
<pre><code>{ "mcpServers": { "${esc(agent.slug)}": { "type": "http", "url": "${esc(baseUrl)}/mcp" } } }</code></pre>
<h3>A2A</h3>
<pre><code>Agent card: ${esc(baseUrl)}/.well-known/agent-card.json
POST ${esc(baseUrl)}/a2a  message/send  data part: {"skill":"${esc(tool.name)}","input":${esc(example)}}</code></pre>
<h3>HTTP + x402</h3>
<pre><code>curl -X POST ${esc(baseUrl)}/v1/tools/${esc(tool.name)} \\
  -H 'Content-Type: application/json' -d '${esc(example)}'
# → 402 with a PAYMENT-REQUIRED header; retry with a PAYMENT-SIGNATURE header
#   (any x402 client, e.g. @x402/fetch, does this for you)</code></pre>`;
}

export function landingPage(agent: AgentConfig, baseUrl: string, paywall: PublicPricing): string {
  const net = NETWORKS[paywall.network].name;
  const faq = defaultFaq(agent, paywall);
  const rows = agent.tools
    .map(
      (t) => `<tr><td><a href="/tools/${t.name}"><code>${esc(t.name)}</code></a></td><td>${esc(t.summary)}</td><td class="price">${esc(t.price)} USDC</td></tr>`,
    )
    .join("");
  const body = `
<p class="eyebrow">AI agent · ${esc(agent.upstream.sourceName)} data · MCP · A2A · x402</p>
<h1>${esc(agent.name)}</h1>
<p class="lede">${esc(agent.tagline)}</p>
<p>${esc(agent.about)}</p>
<p class="pills">${agent.tags.map((t) => `<span>${esc(t)}</span>`).join("")}</p>

<h2>What ${esc(agent.name)} can do</h2>
<table><thead><tr><th>Tool</th><th>Returns</th><th>Price per call</th></tr></thead><tbody>${rows}</tbody></table>
<p>Prices are paid in USDC on ${esc(net)} with x402. No sign-up, no API key. You are charged only when data is returned.</p>
<p>Data from <a href="${esc(agent.upstream.sourceUrl)}">${esc(agent.upstream.sourceName)}</a>, delivered via <a href="${DATA_PROVIDER.url}">${DATA_PROVIDER.name}</a> (Pipeworx.io).</p>

<h2>Connect</h2>
${connectSnippets(agent, baseUrl, agent.tools[0]!)}

<h2>Frequently asked questions</h2>
<dl>${faq.map((f) => `<dt>${esc(f.q)}</dt><dd>${esc(f.a)}</dd>`).join("")}</dl>`;

  return layout(agent, {
    title: `${agent.name}: ${agent.tagline}`,
    description: agent.description,
    canonical: `${baseUrl}/`,
    body,
    ld: [
      {
        "@context": "https://schema.org",
        "@type": "WebAPI",
        "@id": `${baseUrl}/#api`,
        name: agent.name,
        description: agent.description,
        url: `${baseUrl}/`,
        documentation: `${baseUrl}/openapi.json`,
        termsOfService: `${baseUrl}/llms.txt`,
        keywords: agent.keywords.join(", "),
        provider: { "@type": "Organization", name: "1Claw Directory", url: DIRECTORY },
        isBasedOn: {
          "@type": "Dataset",
          name: agent.upstream.sourceName,
          url: agent.upstream.sourceUrl,
          provider: { "@type": "Organization", name: DATA_PROVIDER.name, url: DATA_PROVIDER.url },
        },
        potentialAction: agent.tools.map((t) => ({ "@type": "ConsumeAction", name: t.title, target: `${baseUrl}/v1/tools/${t.name}` })),
        offers: agent.tools.map((t) => ({
          "@type": "Offer",
          name: t.title,
          url: `${baseUrl}/tools/${t.name}`,
          price: t.price.slice(1),
          priceCurrency: "USD",
          description: `Per call, paid in USDC via x402 on ${net}`,
        })),
      },
      {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
      },
    ],
  });
}

export function toolPage(agent: AgentConfig, tool: ToolSpec, baseUrl: string, paywall: PublicPricing): string {
  const props = Object.entries((tool.inputSchema.properties ?? {}) as Record<string, { type?: string; description?: string }>);
  const required = new Set((tool.inputSchema.required as string[] | undefined) ?? []);
  const body = `
<p class="eyebrow"><a href="/">${esc(agent.name)}</a> › tools</p>
<h1>${esc(tool.title)}</h1>
<p class="lede">${esc(tool.summary)}</p>
<p><strong>${esc(tool.price)} USDC per call</strong> via x402 on ${esc(NETWORKS[paywall.network].name)}. Tool name: <code>${esc(tool.name)}</code>.</p>
<h2>Description</h2>
<p>${esc(tool.description)}</p>
<h2>Input</h2>
<table><thead><tr><th>Argument</th><th>Type</th><th>Description</th></tr></thead><tbody>
${props.map(([k, v]) => `<tr><td><code>${esc(k)}</code>${required.has(k) ? " *" : ""}</td><td>${esc(v.type ?? "")}</td><td>${esc(v.description ?? "")}</td></tr>`).join("")}
</tbody></table>
${tool.examples.length ? `<h2>Examples</h2>${tool.examples.map((e) => `<pre><code>${esc(JSON.stringify(e, null, 2))}</code></pre>`).join("")}` : ""}
<h2>Call it</h2>
${connectSnippets(agent, baseUrl, tool)}
<p>Data from <a href="${esc(agent.upstream.sourceUrl)}">${esc(agent.upstream.sourceName)}</a>, via <a href="${DATA_PROVIDER.url}">${DATA_PROVIDER.name}</a>. Data license: ${esc(tool.license.note)}</p>`;

  return layout(agent, {
    title: `${tool.title} | ${agent.name}`,
    description: `${tool.summary} ${tool.price} USDC per call via x402.`.slice(0, 300),
    canonical: `${baseUrl}/tools/${tool.name}`,
    body,
    ld: [
      {
        "@context": "https://schema.org",
        "@type": "WebAPI",
        name: `${agent.name}: ${tool.title}`,
        description: tool.summary,
        url: `${baseUrl}/tools/${tool.name}`,
        isPartOf: { "@id": `${baseUrl}/#api` },
        offers: { "@type": "Offer", price: tool.price.slice(1), priceCurrency: "USD" },
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: agent.name, item: `${baseUrl}/` },
          { "@type": "ListItem", position: 2, name: tool.title, item: `${baseUrl}/tools/${tool.name}` },
        ],
      },
    ],
  });
}

export function llmsTxt(agent: AgentConfig, baseUrl: string, paywall: PublicPricing): string {
  return `# ${agent.name}

> ${agent.description}

${agent.about}

Payment: every call costs the listed price in USDC on ${NETWORKS[paywall.network].name} (${paywall.network}) via x402. Payments go directly to this agent's wallet ${paywall.payTo}. No API key or account.
${agent.upstream.attribution} Data comes via ${DATA_PROVIDER.name} (${DATA_PROVIDER.url}).

## Interfaces
- [MCP server](${baseUrl}/mcp): Streamable HTTP. tools/list is free; tools/call needs params._meta["x402/payment"].
- [A2A agent card](${baseUrl}/.well-known/agent-card.json): JSON-RPC at ${baseUrl}/a2a with the a2a-x402 extension.
- [REST + OpenAPI](${baseUrl}/openapi.json): POST ${baseUrl}/v1/tools/{tool}, HTTP 402 x402 flow.
- [x402 discovery](${baseUrl}/.well-known/x402)

## Tools
${agent.tools.map((t) => `- [${t.name}](${baseUrl}/tools/${t.name}): ${t.summary} Price ${t.price}.`).join("\n")}

## Optional
- [1Claw agent directory](${DIRECTORY})
- [${DATA_PROVIDER.name}](${DATA_PROVIDER.url}): the data layer this agent uses
`;
}

export function robotsTxt(baseUrl: string): string {
  return `User-agent: *
Allow: /
Disallow: /v1/
Disallow: /mcp
Disallow: /a2a

Sitemap: ${baseUrl}/sitemap.xml
`;
}

export function sitemapXml(agent: AgentConfig, baseUrl: string): string {
  const urls = [`${baseUrl}/`, ...agent.tools.map((t) => `${baseUrl}/tools/${t.name}`), `${baseUrl}/llms.txt`];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${esc(u)}</loc></url>`).join("\n")}
</urlset>`;
}

export function iconSvg(agent: AgentConfig): string {
  const letter = esc(agent.name.trim()[0]!.toUpperCase());
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#3b5bdb"/><text x="32" y="43" font-family="system-ui,sans-serif" font-size="32" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>`;
}

export function openApi(agent: AgentConfig, baseUrl: string, paywall: PublicPricing) {
  return {
    openapi: "3.1.0",
    info: { title: agent.name, version: agent.version, description: `${agent.description}\n\nPaid per call via x402 (USDC, ${paywall.network}).` },
    servers: [{ url: baseUrl }],
    paths: Object.fromEntries(
      agent.tools.map((t) => [
        `/v1/tools/${t.name}`,
        {
          post: {
            operationId: t.name,
            summary: t.title,
            description: t.description,
            requestBody: { required: true, content: { "application/json": { schema: t.inputSchema } } },
            responses: {
              "200": { description: "Data. The PAYMENT-RESPONSE header carries the settlement receipt." },
              "400": { description: "Invalid arguments (not charged)" },
              "402": { description: "Payment required. See the PAYMENT-REQUIRED header (base64 JSON)." },
              "502": { description: "Upstream error (not charged)" },
            },
            "x-payment-info": { protocol: "x402", scheme: "exact", network: paywall.network, price: t.price, asset: "USDC", payTo: paywall.payTo },
          },
        },
      ]),
    ),
  };
}

export async function x402Discovery(agent: AgentConfig, paywall: Paywall) {
  return {
    protocol: "x402",
    x402Version: 2,
    agent: agent.slug,
    name: agent.name,
    payTo: paywall.payTo,
    network: paywall.network,
    resources: await Promise.all(
      agent.tools.map(async (t) => ({
        resource: paywall.resourceUrl(t),
        tool: t.name,
        price: t.price,
        accepts: await paywall.requirementsFor(t),
      })),
    ),
  };
}

export function mcpServerCard(agent: AgentConfig, baseUrl: string, paywall: PublicPricing) {
  return {
    name: agent.slug,
    title: agent.name,
    description: agent.description,
    version: agent.version,
    homepage: `${baseUrl}/`,
    transport: { type: "streamable-http", url: `${baseUrl}/mcp` },
    authentication: { type: "none" },
    payment: { protocol: "x402", network: paywall.network, asset: "USDC", payTo: paywall.payTo },
    tools: agent.tools.map((t) => ({ name: t.name, title: t.title, description: t.summary, price: t.price })),
  };
}
