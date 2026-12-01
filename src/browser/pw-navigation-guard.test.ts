import { afterEach, describe, expect, it, vi } from "vitest";
import type { LookupFn } from "../infra/net/ssrf.js";
import { SsrFBlockedError } from "../infra/net/ssrf.js";
import {
  assertPageNavigationCompletedSafely,
  clearBlockedBrowserTargets,
  gotoPageWithNavigationGuard,
  isBrowserTargetBlocked,
} from "./pw-navigation-guard.js";

const lookupFn = (async (hostname: string) => [
  { address: hostname, family: 4 },
]) as unknown as LookupFn;

const cdpUrl = "http://127.0.0.1:18792";

afterEach(() => {
  clearBlockedBrowserTargets();
});

function installPage(opts?: { finalUrl?: string }) {
  const mainFrame = { id: "main" };
  const continued: string[] = [];
  const aborted: string[] = [];
  let handler: ((route: unknown, request: unknown) => Promise<void>) | null = null;
  const close = vi.fn(async () => {});
  const page = {
    mainFrame: () => mainFrame,
    route: vi.fn(async (_pattern: string, next: typeof handler) => {
      handler = next;
    }),
    unroute: vi.fn(async () => {}),
    close,
    url: () => opts?.finalUrl ?? "about:blank",
    goto: vi.fn(async () => null),
  };
  return { page, mainFrame, continued, aborted, close, getHandler: () => handler };
}

function request(url: string, mainFrame: { id: string }, navigation: boolean) {
  return {
    url: () => url,
    isNavigationRequest: () => navigation,
    frame: () => mainFrame,
  };
}

function routeFor(url: string, continued: string[], aborted: string[]) {
  return {
    continue: vi.fn(async () => {
      continued.push(url);
    }),
    abort: vi.fn(async () => {
      aborted.push(url);
    }),
  };
}

describe("pw navigation guard", () => {
  it("aborts a top-level redirect to a link-local address before the request is sent", async () => {
    const { page, mainFrame, continued, aborted, close, getHandler } = installPage();
    page.goto.mockImplementation(async () => {
      const handler = getHandler();
      if (!handler) {
        throw new Error("route handler was not installed before goto");
      }
      const privateUrl = "http://169.254.169.254/latest/meta-data/";
      await handler(routeFor(privateUrl, continued, aborted), request(privateUrl, mainFrame, true));
      return null;
    });

    await expect(
      gotoPageWithNavigationGuard({
        cdpUrl,
        page: page as unknown as import("playwright-core").Page,
        url: "https://93.184.216.34/start",
        timeoutMs: 1_000,
        targetId: "TARGET_PRIVATE",
        lookupFn,
      }),
    ).rejects.toBeInstanceOf(SsrFBlockedError);

    expect(aborted).toEqual(["http://169.254.169.254/latest/meta-data/"]);
    expect(continued).toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(
      isBrowserTargetBlocked({
        cdpUrl,
        targetId: "TARGET_PRIVATE",
        page: page as unknown as object,
      }),
    ).toBe(true);
  });

  it("lets public document requests and subresources continue", async () => {
    const { page, mainFrame, continued, aborted, close, getHandler } = installPage({
      finalUrl: "https://93.184.216.34/ok",
    });
    page.goto.mockImplementation(async () => {
      const handler = getHandler();
      if (!handler) {
        throw new Error("route handler was not installed before goto");
      }
      const publicUrl = "https://93.184.216.34/ok";
      const imageUrl = "https://93.184.216.34/pixel.gif";
      await handler(routeFor(publicUrl, continued, aborted), request(publicUrl, mainFrame, true));
      await handler(
        routeFor(imageUrl, continued, aborted),
        request(imageUrl, { id: "child" }, false),
      );
      return null;
    });

    const response = await gotoPageWithNavigationGuard({
      cdpUrl,
      page: page as unknown as import("playwright-core").Page,
      url: "https://93.184.216.34/ok",
      timeoutMs: 1_000,
      targetId: "TARGET_PUBLIC",
      lookupFn,
    });

    expect(response).toBeNull();
    expect(continued).toEqual(["https://93.184.216.34/ok", "https://93.184.216.34/pixel.gif"]);
    expect(aborted).toEqual([]);
    expect(close).not.toHaveBeenCalled();
    expect(isBrowserTargetBlocked({ cdpUrl, targetId: "TARGET_PUBLIC" })).toBe(false);
  });

  it("closes a tab when the completed redirect chain contains a private hop", async () => {
    const { page, close } = installPage({
      finalUrl: "https://93.184.216.34/final",
    });
    const response = {
      request: () => ({
        url: () => "https://93.184.216.34/final",
        redirectedFrom: () => ({
          url: () => "http://127.0.0.1:18080/internal-hop",
          redirectedFrom: () => ({
            url: () => "https://93.184.216.34/start",
            redirectedFrom: () => null,
          }),
        }),
      }),
    };

    await expect(
      assertPageNavigationCompletedSafely({
        cdpUrl,
        page: page as unknown as import("playwright-core").Page,
        response: response as unknown as import("playwright-core").Response,
        targetId: "TARGET_CHAIN",
        lookupFn,
      }),
    ).rejects.toBeInstanceOf(SsrFBlockedError);

    expect(close).toHaveBeenCalledTimes(1);
    expect(isBrowserTargetBlocked({ cdpUrl, targetId: "TARGET_CHAIN" })).toBe(true);
  });
});
