import http from "node:http";
import { describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { createGatewaySuiteHarness, installGatewayTestHooks } from "./test-helpers.server.js";

installGatewayTestHooks({ scope: "suite" });

function requestUpgrade(
  port: number,
): Promise<{ status: number; body: string } | { upgraded: true }> {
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

describe("gateway pre-auth upgrade cap", () => {
  it("rejects a second unauthenticated socket from the same client IP", async () => {
    const previous = process.env.OPENCLAW_TEST_MAX_PREAUTH_CONNECTIONS_PER_IP;
    process.env.OPENCLAW_TEST_MAX_PREAUTH_CONNECTIONS_PER_IP = "2";
    const harness = await createGatewaySuiteHarness();
    const open: WebSocket[] = [];
    try {
      open.push(await harness.openWs(), await harness.openWs());
      await expect(requestUpgrade(harness.port)).resolves.toEqual({
        status: 503,
        body: "Too many unauthenticated sockets",
      });

      const closing = open.shift();
      if (!closing) {
        throw new Error("missing held socket");
      }
      closing.close();
      await new Promise<void>((resolve) => closing.once("close", () => resolve()));

      open.push(await harness.openWs());
      await expect(requestUpgrade(harness.port)).resolves.toEqual({
        status: 503,
        body: "Too many unauthenticated sockets",
      });
    } finally {
      if (previous === undefined) {
        delete process.env.OPENCLAW_TEST_MAX_PREAUTH_CONNECTIONS_PER_IP;
      } else {
        process.env.OPENCLAW_TEST_MAX_PREAUTH_CONNECTIONS_PER_IP = previous;
      }
      for (const ws of open) {
        ws.terminate();
      }
      await harness.close();
    }
  });
});
