import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAiCostFirstSync, type AiCostFirstSyncResult } from "../../../../lib/ai-cost-first-sync";
import { clearLocalSecurityState, createLocalSession, localSessionCookie } from "../../../../lib/local-security";
import { POST } from "./route";

vi.mock("../../../../lib/ai-cost-first-sync", () => ({
  runAiCostFirstSync: vi.fn(),
}));

const runMock = vi.mocked(runAiCostFirstSync);
const SECRET = "fake-management-key";
const RESULT: AiCostFirstSyncResult = {
  providerKey: "xai",
  status: "ok",
  stage: "complete",
  credentialSaved: true,
  canonicalSynced: true,
  warnings: ["key_broad"],
  localOnly: true,
  secretsReturned: false,
};

beforeEach(() => {
  clearLocalSecurityState();
  runMock.mockReset();
  runMock.mockResolvedValue(RESULT);
});

describe("/api/local/ai-cost-first-sync", () => {
  it("requires a local session", async () => {
    const response = await POST(request({ provider: "xai", secret: SECRET, identifier: "fake-team" }, {}));

    expect(response.status).toBe(403);
    expect(runMock).not.toHaveBeenCalled();
  });

  it.each([
    { provider: "openai", secret: SECRET },
    { provider: "toString" },
    { provider: "xai", secret: SECRET },
    { provider: "xai", identifier: "fake-team" },
    { provider: "openrouter", secret: SECRET, identifier: "unused" },
    { provider: "openrouter", secret: "short" },
    { provider: "openrouter", secret: SECRET, url: "https://example.invalid" },
    { provider: "openrouter", secret: "x".repeat(4_097) },
    null,
  ])("rejects an invalid body (case %#)", async (body) => {
    const response = await POST(authenticated(body));

    expect(response.status).toBe(400);
    expect(runMock).not.toHaveBeenCalled();
    expect(JSON.stringify(await response.json())).not.toContain(SECRET);
  });

  it("passes on the key and returns warnings without it", async () => {
    const response = await POST(authenticated({ provider: "xai", secret: ` ${SECRET} `, identifier: "fake-team" }));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(runMock).toHaveBeenCalledWith({ provider: "xai", key: { secret: SECRET, identifier: "fake-team" } });
    await expect(response.json()).resolves.toEqual(RESULT);
  });

  it("retries the saved key when none is sent", async () => {
    await POST(authenticated({ provider: "xai" }));

    expect(runMock).toHaveBeenCalledWith({ provider: "xai" });
  });

  it("hides unexpected error text", async () => {
    runMock.mockRejectedValue(new Error(SECRET));
    const response = await POST(authenticated({ provider: "openrouter", secret: SECRET }));

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain(SECRET);
  });
});

function authenticated(body: unknown): Request {
  const session = createLocalSession();

  return request(body, { cookie: localSessionCookie(session).split(";", 1)[0] ?? "", "x-moneysiren-csrf": session.csrfToken });
}

function request(body: unknown, headers: Record<string, string>): Request {
  return new Request("http://127.0.0.1:3000/api/local/ai-cost-first-sync", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", ...headers },
    method: "POST",
  });
}
