import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SlackMonitorContext } from "./context.js";

const readStoreAllowFromForDmPolicyMock = vi.hoisted(() => vi.fn());
let clearSlackAllowFromCacheForTest: typeof import("./auth.js").clearSlackAllowFromCacheForTest;
let resolveSlackEffectiveAllowFrom: typeof import("./auth.js").resolveSlackEffectiveAllowFrom;
let authorizeSlackSystemEventSender: typeof import("./auth.js").authorizeSlackSystemEventSender;
let isSlackGroupDmSenderAllowed: typeof import("./auth.js").isSlackGroupDmSenderAllowed;

vi.mock("openclaw/plugin-sdk/security-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("openclaw/plugin-sdk/security-runtime")>();
  return {
    ...actual,
    readStoreAllowFromForDmPolicy: (...args: unknown[]) =>
      readStoreAllowFromForDmPolicyMock(...args),
  };
});

function makeSlackCtx(allowFrom: string[]): SlackMonitorContext {
  return {
    allowFrom,
    accountId: "main",
    dmPolicy: "pairing",
  } as unknown as SlackMonitorContext;
}

beforeAll(async () => {
  ({
    clearSlackAllowFromCacheForTest,
    resolveSlackEffectiveAllowFrom,
    authorizeSlackSystemEventSender,
    isSlackGroupDmSenderAllowed,
  } = await import("./auth.js"));
});

describe("resolveSlackEffectiveAllowFrom", () => {
  const prevTtl = process.env.OPENCLAW_SLACK_PAIRING_ALLOWFROM_CACHE_TTL_MS;

  beforeEach(() => {
    readStoreAllowFromForDmPolicyMock.mockReset();
    clearSlackAllowFromCacheForTest();
    if (prevTtl === undefined) {
      delete process.env.OPENCLAW_SLACK_PAIRING_ALLOWFROM_CACHE_TTL_MS;
    } else {
      process.env.OPENCLAW_SLACK_PAIRING_ALLOWFROM_CACHE_TTL_MS = prevTtl;
    }
  });

  it("falls back to channel config allowFrom when pairing store throws", async () => {
    readStoreAllowFromForDmPolicyMock.mockRejectedValueOnce(new Error("boom"));

    const effective = await resolveSlackEffectiveAllowFrom(makeSlackCtx(["u1"]));

    expect(effective.allowFrom).toEqual(["u1"]);
    expect(effective.allowFromLower).toEqual(["u1"]);
  });

  it("treats malformed non-array pairing-store responses as empty", async () => {
    readStoreAllowFromForDmPolicyMock.mockReturnValueOnce(undefined);

    const effective = await resolveSlackEffectiveAllowFrom(makeSlackCtx(["u1"]));

    expect(effective.allowFrom).toEqual(["u1"]);
    expect(effective.allowFromLower).toEqual(["u1"]);
  });

  it("memoizes pairing-store allowFrom reads within TTL", async () => {
    readStoreAllowFromForDmPolicyMock.mockResolvedValue(["u2"]);
    const ctx = makeSlackCtx(["u1"]);

    const first = await resolveSlackEffectiveAllowFrom(ctx, { includePairingStore: true });
    const second = await resolveSlackEffectiveAllowFrom(ctx, { includePairingStore: true });

    expect(first.allowFrom).toEqual(["u1", "u2"]);
    expect(second.allowFrom).toEqual(["u1", "u2"]);
    expect(readStoreAllowFromForDmPolicyMock).toHaveBeenCalledTimes(1);
  });

  it("refreshes pairing-store allowFrom when cache TTL is zero", async () => {
    process.env.OPENCLAW_SLACK_PAIRING_ALLOWFROM_CACHE_TTL_MS = "0";
    readStoreAllowFromForDmPolicyMock.mockResolvedValue(["u2"]);
    const ctx = makeSlackCtx(["u1"]);

    await resolveSlackEffectiveAllowFrom(ctx, { includePairingStore: true });
    await resolveSlackEffectiveAllowFrom(ctx, { includePairingStore: true });

    expect(readStoreAllowFromForDmPolicyMock).toHaveBeenCalledTimes(2);
  });
});

describe("isSlackGroupDmSenderAllowed", () => {
  it("allows only explicit Slack user IDs from allowFrom", () => {
    expect(
      isSlackGroupDmSenderAllowed({
        allowFrom: ["UALLOWED", "slack:U2", "*"],
        senderId: "UALLOWED",
      }),
    ).toBe(true);
    expect(
      isSlackGroupDmSenderAllowed({
        allowFrom: ["UALLOWED", "*"],
        senderId: "UATTACKER",
      }),
    ).toBe(false);
    expect(
      isSlackGroupDmSenderAllowed({
        allowFrom: ["*"],
        senderId: "UANYONE",
      }),
    ).toBe(false);
  });
});

describe("authorizeSlackSystemEventSender group DMs", () => {
  function makeAuthorizeCtx(params?: { allowFrom?: string[]; dmPolicy?: "pairing" | "open" }) {
    return {
      allowFrom: params?.allowFrom ?? [],
      accountId: "main",
      dmPolicy: params?.dmPolicy ?? "pairing",
      dmEnabled: true,
      allowNameMatching: true,
      channelsConfig: {},
      channelsConfigKeys: [],
      defaultRequireMention: true,
      isChannelAllowed: () => true,
      resolveChannelName: async () => ({ name: "group-dm", type: "mpim" as const }),
      resolveUserName: async () => ({ name: "Mallory" }),
    } as unknown as SlackMonitorContext;
  }

  beforeEach(() => {
    clearSlackAllowFromCacheForTest();
    readStoreAllowFromForDmPolicyMock.mockReset();
  });

  it("allows MPDM system events for senders in explicit allowFrom", async () => {
    const result = await authorizeSlackSystemEventSender({
      ctx: makeAuthorizeCtx({ allowFrom: ["UALLOWED"] }),
      senderId: "UALLOWED",
      channelId: "G1",
    });

    expect(result).toEqual({
      allowed: true,
      channelType: "mpim",
      channelName: "group-dm",
    });
  });

  it("blocks MPDM system events for senders outside explicit allowFrom", async () => {
    const result = await authorizeSlackSystemEventSender({
      ctx: makeAuthorizeCtx({ allowFrom: ["UALLOWED"] }),
      senderId: "UATTACKER",
      channelId: "G1",
    });

    expect(result).toEqual({
      allowed: false,
      reason: "sender-not-allowlisted",
      channelType: "mpim",
      channelName: "group-dm",
    });
  });

  it("does not use pairing-store allowFrom for MPDM system events", async () => {
    readStoreAllowFromForDmPolicyMock.mockResolvedValue(["UALLOWED"]);

    const result = await authorizeSlackSystemEventSender({
      ctx: makeAuthorizeCtx({ dmPolicy: "pairing" }),
      senderId: "UALLOWED",
      channelId: "G1",
    });

    expect(result).toEqual({
      allowed: false,
      reason: "sender-not-allowlisted",
      channelType: "mpim",
      channelName: "group-dm",
    });
    expect(readStoreAllowFromForDmPolicyMock).not.toHaveBeenCalled();
  });
});
