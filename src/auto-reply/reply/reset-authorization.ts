import type { OpenClawConfig } from "../../config/config.js";
import { isInternalMessageChannel } from "../../utils/message-channel.js";
import { resolveCommandAuthorization } from "../command-auth.js";
import type { MsgContext } from "../templating.js";

/**
 * Internal gateway callers that present operator scopes must hold
 * `operator.admin` before `/new` or `/reset` can rotate a session.
 * External channels, and callers that do not carry scope metadata, keep the
 * existing sender authorization result.
 */
export function isGatewayClientMissingResetAdminScope(ctx: MsgContext): boolean {
  const provider = ctx.Provider;
  const internalGatewayCaller = provider
    ? isInternalMessageChannel(provider)
    : isInternalMessageChannel(ctx.Surface);
  if (!internalGatewayCaller) {
    return false;
  }
  const scopes = ctx.GatewayClientScopes;
  if (!Array.isArray(scopes) || scopes.length === 0) {
    return false;
  }
  return !scopes.includes("operator.admin");
}

export function isResetAuthorizedForContext(params: {
  ctx: MsgContext;
  cfg: OpenClawConfig;
  commandAuthorized: boolean;
}): boolean {
  const auth = resolveCommandAuthorization(params);
  if (!auth.isAuthorizedSender) {
    return false;
  }
  return !isGatewayClientMissingResetAdminScope(params.ctx);
}
