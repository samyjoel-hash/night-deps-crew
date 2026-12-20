import { setTimeout as sleep } from "node:timers/promises";

/** Something outside the crew is busy, down or over its limit. The task is fine: try it again later. */
export class RetryLater extends Error {
  readonly until: Date | undefined;

  constructor(message: string, until?: Date) {
    super(message);
    this.name = "RetryLater";
    this.until = until;
  }
}

/** The service understood the request and said no. Asking again will not help. */
export class Refused extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "Refused";
    this.status = status;
  }
}

export interface JsonRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  /** Tries in all. Give a request that must not be sent twice 1. */
  tries?: number;
  pauseMs?: number;
}

function resetTime(response: Response): Date | undefined {
  const after = Number(response.headers.get("retry-after"));
  if (after > 0) return new Date(Date.now() + after * 1_000);
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  return reset > 0 && response.headers.get("x-ratelimit-remaining") === "0" ? new Date(reset * 1_000) : undefined;
}

async function requestOnce(url: string, request: JsonRequest): Promise<unknown> {
  const { host, pathname } = new URL(url);
  const label = `${request.method ?? "GET"} ${host}${pathname}`;
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: request.method ?? "GET",
      headers: { accept: "application/json", ...(request.body === undefined ? {} : { "content-type": "application/json" }), ...request.headers },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(request.timeoutMs ?? 30_000),
    });
    text = await response.text();
  } catch (error) {
    throw new RetryLater(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const limited = response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
  if (limited || response.status >= 500 || response.status === 408) {
    throw new RetryLater(`${label}: status ${response.status}`, resetTime(response));
  }
  if (!response.ok) throw new Refused(`${label}: status ${response.status} ${text.slice(0, 300)}`, response.status);
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new RetryLater(`${label}: the answer was not JSON`);
  }
}

/** Sends a JSON request with a time limit. A busy or unreachable service gets a few tries, then RetryLater. */
export async function requestJson<T>(url: string, request: JsonRequest = {}): Promise<T> {
  const tries = request.tries ?? 3;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return (await requestOnce(url, request)) as T;
    } catch (error) {
      if (!(error instanceof RetryLater) || error.until || attempt >= tries) throw error;
      await sleep((request.pauseMs ?? 2_000) * 2 ** (attempt - 1));
    }
  }
}
