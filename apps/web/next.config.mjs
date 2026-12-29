import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** @type {import("next").NextConfig} */
const nextConfig = {
  output: "standalone",
  experimental: {
    // The macOS app runs this server from its signed bundle. Runtime cache files
    // written there would invalidate the signature, so keep the cache in memory.
    isrFlushToDisk: false,
  },
  serverExternalPackages: ["@napi-rs/keyring"],
  turbopack: {
    root: repoRoot,
  },
  webpack(config, { isServer }) {
    if (isServer) {
      config.externals = [
        ...(Array.isArray(config.externals) ? config.externals : [config.externals].filter(Boolean)),
        {
          "@napi-rs/keyring": "commonjs @napi-rs/keyring",
        },
      ];
    }

    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
      ".cjs": [".cts", ".cjs"],
    };

    return config;
  },
};

export default nextConfig;
