// Bundle the server into one self-contained file (dist/server.mjs) so a 1Claw runtime
// starts with `node dist/server.mjs`: no npm install, no build, listening in about a second.
// Commit the output: runtimes clone the repo and run it as-is. CI checks it is current.
import { build } from "esbuild";
await build({
  entryPoints: ["src/server.ts"],
  outfile: "dist/server.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  minify: false,
  sourcemap: false,
  legalComments: "none",
  // Some dependencies are CommonJS and call require(); give ESM output a require.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
console.log("wrote dist/server.mjs");
