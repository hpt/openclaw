import http from "node:http";
import { describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { clearRuntimeConfigSnapshot } from "../config/config.js";
import type { ResolvedGatewayAuth } from "./auth.js";
import { attachGatewayUpgradeHandler, createGatewayHttpServer } from "./server-http.js";
import {
  createUpgradeConnectionBudget,
  getMaxUpgradeConnectionsPerIpFromEnv,
  type UpgradeBudgetSocketState,
  type UpgradeConnectionBudget,
} from "./server/upgrade-connection-budget.js";
import type { GatewayWsClient } from "./server/ws-types.js";
import { withTempConfig } from "./test-temp-config.js";

const resolvedAuth: ResolvedGatewayAuth = { mode: "none", allowTailscale: false };

describe("upgrade connection budget", () => {
  it("caps one client IP and shares one bucket for unresolved addresses", () => {
    const budget = createUpgradeConnectionBudget(1);
    expect(budget.acquire("203.0.113.10")).toBe(true);
    expect(budget.acquire("203.0.113.10")).toBe(false);
    expect(budget.acquire("203.0.113.11")).toBe(true);

    expect(budget.acquire(undefined)).toBe(true);
    expect(budget.acquire("   ")).toBe(false);
    expect(budget.acquire(undefined)).toBe(false);

    budget.release(undefined);
    expect(budget.acquire("")).toBe(true);
    budget.release("");
    budget.release(undefined);

    budget.release("203.0.113.10");
    expect(budget.acquire("203.0.113.10")).toBe(true);
  });

  it("falls back when the configured cap is missing or invalid", () => {
    expect(getMaxUpgradeConnectionsPerIpFromEnv({})).toBe(32);
    expect(
      getMaxUpgradeConnectionsPerIpFromEnv({
        OPENCLAW_MAX_PREAUTH_CONNECTIONS_PER_IP: "0",
      }),
    ).toBe(32);
    expect(
      getMaxUpgradeConnectionsPerIpFromEnv({
        OPENCLAW_MAX_PREAUTH_CONNECTIONS_PER_IP: "2.8",
      }),
    ).toBe(2);
    expect(
      getMaxUpgradeConnectionsPerIpFromEnv({
        VITEST: "true",
        OPENCLAW_TEST_MAX_PREAUTH_CONNECTIONS_PER_IP: "1",
      }),
    ).toBe(1);
    expect(
      getMaxUpgradeConnectionsPerIpFromEnv({
        OPENCLAW_TEST_MAX_PREAUTH_CONNECTIONS_PER_IP: "1",
      }),
    ).toBe(32);
  });
});

type UpgradeResult = { status: number; body: string } | { upgraded: true };

function requestUpgrade(port: number, headers?: Record<string, string>): Promise<UpgradeResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: "/",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": "dGVzdC1rZXktMDEyMzQ1Ng==",
        "Sec-WebSocket-Version": "13",
        ...headers,
      },
    });
    req.once("upgrade", (_res, socket) => {
      socket.destroy();
      resolve({ upgraded: true });
    });
    req.once("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      res.once("end", () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.once("error", reject);
    req.end();
  });
}

function openSocket(port: number, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, headers ? { headers } : undefined);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("timeout waiting for websocket open"));
    }, 5_000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

function trackBudget(budget: UpgradeConnectionBudget, ws: WebSocket): void {
  const budgetSocket = ws as WebSocket & UpgradeBudgetSocketState;
  const key = budgetSocket.__openclawPreauthBudgetKey;
  let held = Object.prototype.hasOwnProperty.call(budgetSocket, "__openclawPreauthBudgetKey");
  const release = () => {
    if (!held) {
      return;
    }
    held = false;
    budget.release(key);
  };
  ws.once("close", release);
  budgetSocket.__openclawPreauthBudgetClaimed = true;
}

function createUpgradeServer(budget: UpgradeConnectionBudget, onConnection: boolean) {
  const clients = new Set<GatewayWsClient>();
  const httpServer = createGatewayHttpServer({
    canvasHost: null,
    clients,
    controlUiEnabled: false,
    controlUiBasePath: "/__control__",
    openAiChatCompletionsEnabled: false,
    openResponsesEnabled: false,
    handleHooksRequest: async () => false,
    resolvedAuth,
  });
  const wss = new WebSocketServer({ noServer: true });
  if (onConnection) {
    wss.on("connection", (ws) => {
      trackBudget(budget, ws);
    });
  }
  attachGatewayUpgradeHandler({
    httpServer,
    wss,
    canvasHost: null,
    clients,
    upgradeConnectionBudget: budget,
    resolvedAuth,
  });
  return { httpServer, wss };
}

async function closeUpgradeServer(httpServer: http.Server, wss: WebSocketServer): Promise<void> {
  wss.close();
  if (!httpServer.listening) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    httpServer.close((err) => (err ? reject(err) : resolve()));
  });
}

describe("gateway upgrade connection cap", () => {
  it("rejects upgrades before handlers attach without consuming the budget", async () => {
    const budget = createUpgradeConnectionBudget(1);
    const { httpServer, wss } = createUpgradeServer(budget, false);
    const port = await listen(httpServer);
    const open: WebSocket[] = [];
    try {
      await expect(requestUpgrade(port)).resolves.toEqual({
        status: 503,
        body: "Gateway websocket handlers unavailable",
      });
      await expect(requestUpgrade(port)).resolves.toEqual({
        status: 503,
        body: "Gateway websocket handlers unavailable",
      });

      wss.on("connection", (ws) => {
        trackBudget(budget, ws);
      });
      const first = await openSocket(port);
      open.push(first);
      first.close();
      await new Promise<void>((resolve) => first.once("close", () => resolve()));
      open.push(await openSocket(port));
    } finally {
      for (const ws of open) {
        ws.terminate();
      }
      await closeUpgradeServer(httpServer, wss);
    }
  });

  it("rejects another unauthenticated socket until a held socket closes", async () => {
    const budget = createUpgradeConnectionBudget(2);
    const { httpServer, wss } = createUpgradeServer(budget, true);
    const port = await listen(httpServer);
    const open: WebSocket[] = [];
    try {
      open.push(await openSocket(port), await openSocket(port));
      await expect(requestUpgrade(port)).resolves.toEqual({
        status: 503,
        body: "Too many unauthenticated sockets",
      });

      const closing = open.shift();
      if (!closing) {
        throw new Error("missing held socket");
      }
      closing.close();
      await new Promise<void>((resolve) => closing.once("close", () => resolve()));

      open.push(await openSocket(port));
      await expect(requestUpgrade(port)).resolves.toEqual({
        status: 503,
        body: "Too many unauthenticated sockets",
      });
    } finally {
      for (const ws of open) {
        ws.terminate();
      }
      await closeUpgradeServer(httpServer, wss);
    }
  });

  it("shares one budget when a trusted proxy does not provide a client IP", async () => {
    await withTempConfig({
      cfg: {
        gateway: {
          trustedProxies: ["127.0.0.1"],
        },
      },
      prefix: "openclaw-upgrade-budget-",
      run: async () => {
        clearRuntimeConfigSnapshot();
        const budget = createUpgradeConnectionBudget(1);
        const { httpServer, wss } = createUpgradeServer(budget, true);
        const port = await listen(httpServer);
        const open: WebSocket[] = [];
        try {
          open.push(await openSocket(port));
          await expect(requestUpgrade(port)).resolves.toEqual({
            status: 503,
            body: "Too many unauthenticated sockets",
          });

          open.push(
            await openSocket(port, {
              "x-forwarded-for": "203.0.113.50",
            }),
          );
          await expect(
            requestUpgrade(port, { "x-forwarded-for": "203.0.113.50" }),
          ).resolves.toEqual({
            status: 503,
            body: "Too many unauthenticated sockets",
          });
          await expect(
            requestUpgrade(port, { "x-forwarded-for": "203.0.113.51" }),
          ).resolves.toEqual({
            upgraded: true,
          });
        } finally {
          for (const ws of open) {
            ws.terminate();
          }
          await closeUpgradeServer(httpServer, wss);
        }
      },
    });
  });
});
