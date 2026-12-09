import { describe, expect, it, vi } from "vitest";
import { disconnectClientsForDevice } from "./disconnect-device-clients.js";
import type { GatewayWsClient } from "./ws-types.js";

function fakeClient(params: { deviceId?: string; role?: string; close?: () => void }): {
  client: GatewayWsClient;
  close: ReturnType<typeof vi.fn>;
} {
  const close = vi.fn(params.close);
  const client = {
    socket: { close },
    connect: {
      role: params.role,
      device: params.deviceId ? { id: params.deviceId } : undefined,
    },
    connId: "conn",
  } as unknown as GatewayWsClient;
  return { client, close };
}

describe("disconnectClientsForDevice", () => {
  it("closes every live session for a removed device", () => {
    const operator = fakeClient({ deviceId: "device-1", role: "operator" });
    const node = fakeClient({ deviceId: "device-1", role: "node" });
    const other = fakeClient({ deviceId: "device-2", role: "operator" });
    const sharedSecret = fakeClient({ role: "operator" });

    disconnectClientsForDevice(
      [operator.client, node.client, other.client, sharedSecret.client],
      " device-1 ",
    );

    expect(operator.close).toHaveBeenCalledWith(4001, "device removed");
    expect(node.close).toHaveBeenCalledWith(4001, "device removed");
    expect(other.close).not.toHaveBeenCalled();
    expect(sharedSecret.close).not.toHaveBeenCalled();
  });

  it("closes only the revoked role", () => {
    const operator = fakeClient({ deviceId: "device-1", role: "operator" });
    const node = fakeClient({ deviceId: "device-1", role: "node" });

    disconnectClientsForDevice([operator.client, node.client], "device-1", { role: " operator " });

    expect(operator.close).toHaveBeenCalledWith(4001, "device removed");
    expect(node.close).not.toHaveBeenCalled();
  });

  it("keeps iterating when one socket close throws", () => {
    const failing = fakeClient({
      deviceId: "device-1",
      role: "operator",
      close: () => {
        throw new Error("already closed");
      },
    });
    const next = fakeClient({ deviceId: "device-1", role: "node" });

    disconnectClientsForDevice([failing.client, next.client], "device-1");

    expect(next.close).toHaveBeenCalledWith(4001, "device removed");
  });

  it("does nothing for a blank device id", () => {
    const operator = fakeClient({ deviceId: "device-1", role: "operator" });

    disconnectClientsForDevice([operator.client], "   ");

    expect(operator.close).not.toHaveBeenCalled();
  });
});
