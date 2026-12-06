import { describe, expect, it } from "vitest";
import type { MsgContext } from "../templating.js";
import { isGatewayClientMissingResetAdminScope } from "./reset-authorization.js";

function ctx(overrides: Partial<MsgContext>): MsgContext {
  return overrides as MsgContext;
}

describe("isGatewayClientMissingResetAdminScope", () => {
  it("blocks internal gateway callers that only have operator.write", () => {
    expect(
      isGatewayClientMissingResetAdminScope(
        ctx({
          Provider: "webchat",
          Surface: "telegram",
          GatewayClientScopes: ["operator.write"],
        }),
      ),
    ).toBe(true);
  });

  it("allows internal gateway callers with operator.admin", () => {
    expect(
      isGatewayClientMissingResetAdminScope(
        ctx({
          Provider: "webchat",
          Surface: "telegram",
          GatewayClientScopes: ["operator.write", "operator.admin"],
        }),
      ),
    ).toBe(false);
  });

  it("leaves callers without scope metadata on the existing authorization path", () => {
    expect(
      isGatewayClientMissingResetAdminScope(
        ctx({
          Provider: "webchat",
          GatewayClientScopes: [],
        }),
      ),
    ).toBe(false);
    expect(
      isGatewayClientMissingResetAdminScope(
        ctx({
          Provider: "webchat",
        }),
      ),
    ).toBe(false);
  });

  it("does not apply the gateway scope gate to external providers", () => {
    expect(
      isGatewayClientMissingResetAdminScope(
        ctx({
          Provider: "telegram",
          Surface: "webchat",
          GatewayClientScopes: ["operator.write"],
        }),
      ),
    ).toBe(false);
  });
});
