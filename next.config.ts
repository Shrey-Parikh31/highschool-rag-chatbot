import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The app has no remote images, no rewrites and no custom webpack: the point
  // of the move was the framework and the types, not a pile of configuration.
  reactStrictMode: true,
  // Needed for the AWS target: a standalone build bundles the server and its
  // dependencies into .next/standalone, which is what runs in a container or on
  // Lambda. Vercel ignores it and builds its own way, so this is free there.
  output: "standalone",

  // The Google client id is not a secret: it ships in the page either way. This
  // mapping means one variable to set rather than a public copy of a private
  // one, and no silent drift between the id the browser uses and the audience
  // the server pins tokens to in lib/auth.ts.
  env: {
    NEXT_PUBLIC_GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID ?? "",
    NEXT_PUBLIC_MS_CLIENT_ID: process.env.MS_CLIENT_ID ?? "",
  },
};

export default nextConfig;
