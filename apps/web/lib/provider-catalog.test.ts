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
const newProviders = providerCatalog.filter((provider) => provider.serviceKind !== undefined);

describe("provider catalog", () => {
  it("lists every provider key once and keeps the shared provider lists in step", () => {
    expect(providerCatalog.map((provider) => provider.key).sort()).toEqual([...PROVIDER_KEYS].sort());
    expect([...CREDENTIAL_PROVIDERS].sort()).toEqual([...PROVIDER_KEYS].sort());
    expect(Object.keys(PROVIDER_ENV_KEYS).sort()).toEqual([...PROVIDER_KEYS].sort());
  });

  it("presents only the AI services that have a connector as connectable", () => {
    expect(creativeProviders.map((provider) => provider.key)).toEqual([
      "suno", "midjourney", "meshy", "tripo", "elevenlabs", "runway", "luma", "kling", "fal",
      "higgsfield", "heygen", "pixverse", "vidu", "hedra", "stability", "bfl", "recraft", "hyper3d",
    ]);

    expect(newProviders.filter((provider) => provider.category === "AI").map((provider) => provider.key)).toEqual([
      "openrouter", "deepseek", "xai", "cursor",
    ]);

    for (const provider of newProviders) {
      const hasConnector = ["higgsfield", "openrouter", "xai"].includes(provider.key);

      expect(provider.status === "available").toBe(hasConnector);
      expect(isConnectableProviderKey(provider.key)).toBe(hasConnector);
      expect(provider.setupLinks.every((link) => link.href.startsWith("https://"))).toBe(true);
      expect(provider.requiredEnvKeys).toEqual(PROVIDER_ENV_KEYS[provider.key]);
    }
  });

  it.each([["수노", "suno"], ["메시", "meshy"], ["트라이포", "tripo"], ["ELEVEN", "elevenlabs"], ["힉스필드", "higgsfield"], ["커서", "cursor"]])(
    "finds a service by %s",
    (query, key) => {
      expect(providerCatalog.filter((provider) => matchesProviderSearch(provider, query)).map((item) => item.key))
        .toEqual([key]);
    },
  );
});
