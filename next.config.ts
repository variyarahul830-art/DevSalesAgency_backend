import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // pdfkit uses font files it loads from disk at runtime, keep it out of the bundle.
  // pg is intentionally NOT external: with Turbopack + output "standalone", externalizing it
  // breaks module resolution specifically inside the instrumentation.ts hook (retention cleanup),
  // which imports it indirectly via db.ts.
  serverExternalPackages: ["pdfkit"],
  // Standalone output: a self-contained server.js + traced node_modules, so the Oracle VM
  // doesn't need npm or a full node_modules install to run the production build.
  output: "standalone",
};

export default nextConfig;
