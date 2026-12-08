import { serve } from "@hono/node-server";
import { loadAgent } from "./agents.js";
import { createAgentApp } from "./core/app.js";
import { loadDotEnv, loadEnv, publicUrl } from "./core/env.js";
import { facilitatorName, Paywall } from "./core/payments.js";
import { withVaultSecrets } from "./core/oneclaw.js";
import { pipeworx } from "./core/upstream.js";
import { resolvePayoutWallet } from "./core/wallet.js";

loadDotEnv();
const env = await withVaultSecrets(loadEnv());
const agent = loadAgent(env.AGENT);
const baseUrl = publicUrl(env, agent.slug);

// Fails closed: no verified wallet, no server.
const wallet = await resolvePayoutWallet(env);
const paywall = await Paywall.create(env, agent, wallet, baseUrl);
const app = createAgentApp({ agent, baseUrl, paywall, upstream: pipeworx(env), wallet });

serve({ fetch: app.fetch, port: env.PORT }, () => {
  console.log(
    JSON.stringify({
      event: "started",
      agent: agent.slug,
      url: baseUrl,
      port: env.PORT,
      network: env.X402_NETWORK,
      facilitator: facilitatorName(env),
      payTo: wallet.address,
      payToSource: wallet.source,
    }),
  );
});
