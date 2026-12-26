export interface AiCostRequest {
  method: "GET" | "POST";
  url: string;
  headers: Readonly<Record<string, string>>;
  body?: string;
  signal?: AbortSignal;
}

export interface AiCostTransport {
  requestJson(request: AiCostRequest): Promise<unknown>;
}

/** Carries only the HTTP status, so provider response text never reaches logs or the dashboard. */
export class AiCostRequestError extends Error {
  constructor(readonly status: number) {
    super(`Usage request failed with status ${status}.`);
    this.name = "AiCostRequestError";
  }
}

const REQUEST_TIMEOUT_MS = 30_000;

export const defaultAiCostTransport: AiCostTransport = {
  async requestJson(request) {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      // Never carry a key to another host.
      redirect: "error",
      signal: request.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ...(request.body === undefined ? {} : { body: request.body }),
    });

    if (!response.ok) {
      throw new AiCostRequestError(response.status);
    }

    return response.json();
  },
};

export function requireKeyPart(value: string, label: string): string {
  const trimmed = value.trim();

  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    throw new Error(`${label} must not be blank or contain spaces.`);
  }

  return trimmed;
}
