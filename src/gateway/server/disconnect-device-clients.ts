import type { GatewayWsClient } from "./ws-types.js";

const DEVICE_REMOVED_CLOSE_CODE = 4001;
const DEVICE_REMOVED_CLOSE_REASON = "device removed";

/**
 * Close live gateway sockets for a paired device.
 * Handshake auth is not rechecked on later frames, so revoke and remove
 * have to drop the connection or the session keeps its granted scopes.
 */
export function disconnectClientsForDevice(
  clients: Iterable<GatewayWsClient>,
  deviceId: string,
  opts?: { role?: string },
): void {
  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId) {
    return;
  }
  const role = opts?.role?.trim();
  for (const gatewayClient of clients) {
    if (gatewayClient.connect.device?.id !== normalizedDeviceId) {
      continue;
    }
    if (role && gatewayClient.connect.role !== role) {
      continue;
    }
    try {
      gatewayClient.socket.close(DEVICE_REMOVED_CLOSE_CODE, DEVICE_REMOVED_CLOSE_REASON);
    } catch {
      /* ignore */
    }
  }
}
