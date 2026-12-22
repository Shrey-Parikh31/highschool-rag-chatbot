import type { NextConfig } from "next";
import { join } from "node:path";
import { readDotEnv } from "./scripts/dotenv.js";

// This project's .env beats anything already in the environment.
//
// Next, like Vite before it, leaves a variable alone if the shell already set
// one. A GEMINI_API_KEY saved in the Windows user environment for another
// project once shadowed .env, so the dev server used a different, later
// revoked key while .env held the right one, and the failure looked like a
// quota problem rather than a wrong key. The project's own file is the more
// specific setting, so it wins.
//
// Dev and build only: next.config is not evaluated per request, and a
// deployment has no .env file to read anyway.
if (process.env.NODE_ENV !== "production" || process.env.NEXT_PHASE) {
  // process.cwd(), not import.meta.url: Next transpiles this config, and a URL
  // pathname keeps its percent-encoding, so a folder named "CLAUDE CODE"
  // resolves to "CLAUDE%20CODE" and the file is silently not found.
  // Cast because dotenv.js is plain JS and tsconfig has allowJs off.
  const vals = readDotEnv(join(process.cwd(), ".env")) as Record<string, string>;
  for (const [k, v] of Object.entries(vals)) {
    process.env[k] = v;
  }
}

const nextConfig: NextConfig = {
  // The app has no remote images, no rewrites and no custom webpack: the point
  // of the move was the framework and the types, not a pile of configuration.
  reactStrictMode: true,
  // Needed for the AWS target: a standalone build bundles the server and its
  // dependencies into .next/standalone, which is what runs in a container or on
  // Lambda. Vercel ignores it and builds its own way, so this is free there.
  output: "standalone",

  // The Google client id is not a secret: it ships in the page either way. So
  // setting GOOGLE_CLIENT_ID alone is enough, and the browser copy is derived
  // from it, which keeps the id the button uses and the audience lib/auth.ts
  // pins tokens to from drifting apart.
  //
  // An explicitly set NEXT_PUBLIC_ value wins. Without that precedence this
  // block would overwrite one, so a deployment with only the public name set
  // would render no sign-in button while the dashboard showed the variable
  // present, which is a horrible thing to debug.
  env: {
    NEXT_PUBLIC_GOOGLE_CLIENT_ID:
      process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || "",
    NEXT_PUBLIC_MS_CLIENT_ID:
      process.env.NEXT_PUBLIC_MS_CLIENT_ID || process.env.MS_CLIENT_ID || "",
  },
};

export default nextConfig;
