import { describe, expect, it } from "vitest";
import { PROVIDER_ENV_KEYS } from "../../../packages/config/src/schema";
import { CREDENTIAL_PROVIDERS } from "../../../packages/credentials/src/index";
import {
  isConnectableProviderKey,
  matchesProviderSearch,
  PROVIDER_KEYS,
  providerCatalog,
} from "./provider-catalog";

const creativeProviders = providerCatalog.filter((provider) => provider.category === "Creative AI");

describe("provider catalog", () => {
  it("lists every provider key once and keeps the shared provider lists in step", () => {
    expect(providerCatalog.map((provider) => provider.key).sort()).toEqual([...PROVIDER_KEYS].sort());
    expect([...CREDENTIAL_PROVIDERS].sort()).toEqual([...PROVIDER_KEYS].sort());
    expect(Object.keys(PROVIDER_ENV_KEYS).sort()).toEqual([...PROVIDER_KEYS].sort());
  });

  it("does not present creative services as connectable before a connector exists", () => {
    expect(creativeProviders.map((provider) => provider.key)).toEqual([
      "suno", "midjourney", "meshy", "tripo", "elevenlabs", "runway", "luma", "kling", "fal",
    ]);

    for (const provider of creativeProviders) {
      expect(provider.status).not.toBe("available");
      expect(isConnectableProviderKey(provider.key)).toBe(false);
      expect(provider.creativeKind).toBeDefined();
      expect(provider.setupLinks.every((link) => link.href.startsWith("https://"))).toBe(true);
      expect(provider.requiredEnvKeys).toEqual(PROVIDER_ENV_KEYS[provider.key]);
    }
  });

  it.each([["수노", "suno"], ["메시", "meshy"], ["트라이포", "tripo"], ["ELEVEN", "elevenlabs"]])(
    "finds a service by %s",
    (query, key) => {
      expect(providerCatalog.filter((provider) => matchesProviderSearch(provider, query)).map((item) => item.key))
        .toEqual([key]);
    },
  );
});
