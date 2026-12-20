import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { RequestListener } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { issueToken } from "../src/auth.ts";
import { type DeskConfig, parseConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";
import { TicketStore } from "../src/store.ts";

export const NOW = new Date("2026-03-10T12:00:00.000Z");

export function hoursBefore(hours: number): Date {
  return new Date(NOW.getTime() - hours * 3_600_000);
}

/** Serves a request listener on a free local port until the test ends, and returns its base URL. */
export async function serve(t: TestContext, listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

export async function startDesk(t: TestContext, overrides: Partial<DeskConfig> = {}) {
  const secret = randomBytes(32).toString("hex");
  const store = new TicketStore();
  const config = { ...parseConfig("name: Test Desk\nminClientVersion: 1.2.0"), ...overrides };
  const base = await serve(t, createApp({ store, config, secret, now: () => NOW }));
  const staff = { authorization: `Bearer ${issueToken({ name: "Robin" }, secret)}` };

  const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { store, staff, get, post };
}
