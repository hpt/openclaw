import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import {
  getPairedDevice,
  removePairedDevice,
  revokeDeviceToken,
  rotateDeviceToken,
} from "../../infra/device-pairing.js";
import { deviceHandlers } from "./devices.js";

vi.mock("../../infra/device-pairing.js", async () => {
  const actual = await vi.importActual<typeof import("../../infra/device-pairing.js")>(
    "../../infra/device-pairing.js",
  );
  return {
    ...actual,
    getPairedDevice: vi.fn(),
    rotateDeviceToken: vi.fn(),
    revokeDeviceToken: vi.fn(),
    removePairedDevice: vi.fn(),
  };
});

const getPairedDeviceMock = getPairedDevice as unknown as Mock;
const rotateDeviceTokenMock = rotateDeviceToken as unknown as Mock;
const revokeDeviceTokenMock = revokeDeviceToken as unknown as Mock;
const removePairedDeviceMock = removePairedDevice as unknown as Mock;

function createClient(scopes: string[], deviceId?: string) {
  return {
    connect: {
      scopes,
      ...(deviceId ? { device: { id: deviceId } } : {}),
    },
  };
}

async function invoke(method: string, params: Record<string, unknown>, client: unknown) {
  const respond = vi.fn();
  await deviceHandlers[method]({
    req: {} as never,
    params,
    client: client as never,
    isWebchatConnect: () => false,
    respond,
    context: { logGateway: { warn: vi.fn(), info: vi.fn() } } as never,
  });
  return { respond };
}

describe("deviceHandlers ownership", () => {
  beforeEach(() => {
    getPairedDeviceMock.mockReset();
    rotateDeviceTokenMock.mockReset();
    revokeDeviceTokenMock.mockReset();
    removePairedDeviceMock.mockReset();
  });

  it("rejects a pairing device rotating another device token", async () => {
    const { respond } = await invoke(
      "device.token.rotate",
      {
        deviceId: "device-2",
        role: "operator",
        scopes: ["operator.pairing"],
      },
      createClient(["operator.pairing"], "device-1"),
    );

    expect(getPairedDeviceMock).not.toHaveBeenCalled();
    expect(rotateDeviceTokenMock).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ message: "device token rotation denied" }),
    );
  });

  it("rejects a pairing device revoking another device token", async () => {
    const { respond } = await invoke(
      "device.token.revoke",
      { deviceId: "device-2", role: "operator" },
      createClient(["operator.pairing"], "device-1"),
    );

    expect(revokeDeviceTokenMock).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ message: "device token revocation denied" }),
    );
  });

  it("rejects a pairing device removing another paired device", async () => {
    const { respond } = await invoke(
      "device.pair.remove",
      { deviceId: "device-2" },
      createClient(["operator.pairing"], "device-1"),
    );

    expect(removePairedDeviceMock).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ message: "device pairing removal denied" }),
    );
  });

  it("treats a trimmed device id as the caller's own device", async () => {
    getPairedDeviceMock.mockResolvedValue({
      deviceId: "device-1",
      role: "operator",
      scopes: ["operator.pairing"],
      tokens: {
        operator: {
          token: "old-token",
          role: "operator",
          scopes: ["operator.pairing"],
          createdAtMs: 123,
        },
      },
    });
    rotateDeviceTokenMock.mockResolvedValue({
      ok: true,
      entry: {
        token: "new-token",
        role: "operator",
        scopes: ["operator.pairing"],
        createdAtMs: 456,
        rotatedAtMs: 789,
      },
    });

    const { respond } = await invoke(
      "device.token.rotate",
      {
        deviceId: " device-1 ",
        role: "operator",
        scopes: ["operator.pairing"],
      },
      createClient(["operator.pairing"], "device-1"),
    );

    expect(rotateDeviceTokenMock).toHaveBeenCalledWith({
      deviceId: " device-1 ",
      role: "operator",
      scopes: ["operator.pairing"],
    });
    expect(respond).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ token: "new-token", role: "operator" }),
      undefined,
    );
  });

  it("allows an admin device session to rotate another device token", async () => {
    getPairedDeviceMock.mockResolvedValue({
      deviceId: "device-2",
      role: "operator",
      scopes: ["operator.admin"],
      tokens: {
        operator: {
          token: "old-admin-token",
          role: "operator",
          scopes: ["operator.admin"],
          createdAtMs: 123,
        },
      },
    });
    rotateDeviceTokenMock.mockResolvedValue({
      ok: true,
      entry: {
        token: "rotated-admin-token",
        role: "operator",
        scopes: ["operator.admin"],
        createdAtMs: 456,
        rotatedAtMs: 789,
      },
    });

    const { respond } = await invoke(
      "device.token.rotate",
      { deviceId: "device-2", role: "operator" },
      createClient(["operator.admin", "operator.pairing"], "device-1"),
    );

    expect(rotateDeviceTokenMock).toHaveBeenCalledWith({
      deviceId: "device-2",
      role: "operator",
      scopes: undefined,
    });
    expect(respond).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ deviceId: "device-2", token: "rotated-admin-token" }),
      undefined,
    );
  });

  it("allows a shared-secret session with no device id to rotate another device", async () => {
    getPairedDeviceMock.mockResolvedValue({
      deviceId: "device-2",
      role: "operator",
      scopes: ["operator.pairing"],
      tokens: {
        operator: {
          token: "old-token",
          role: "operator",
          scopes: ["operator.pairing"],
          createdAtMs: 123,
        },
      },
    });
    rotateDeviceTokenMock.mockResolvedValue({
      ok: true,
      entry: {
        token: "shared-rotated-token",
        role: "operator",
        scopes: ["operator.pairing"],
        createdAtMs: 456,
        rotatedAtMs: 789,
      },
    });

    const { respond } = await invoke(
      "device.token.rotate",
      {
        deviceId: "device-2",
        role: "operator",
        scopes: ["operator.pairing"],
      },
      createClient(["operator.pairing"]),
    );

    expect(rotateDeviceTokenMock).toHaveBeenCalledOnce();
    expect(respond).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ token: "shared-rotated-token" }),
      undefined,
    );
  });
});
