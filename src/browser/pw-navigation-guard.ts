import type { Page, Request, Response, Route } from "playwright-core";
import { SsrFBlockedError, type LookupFn, type SsrFPolicy } from "../infra/net/ssrf.js";
import {
  assertBrowserNavigationAllowed,
  assertBrowserNavigationRedirectChainAllowed,
  assertBrowserNavigationResultAllowed,
  InvalidBrowserNavigationUrlError,
  withBrowserNavigationPolicy,
} from "./navigation-guard.js";

const blockedTargetIds = new Set<string>();
const blockedPages = new WeakSet<object>();

function blockedTargetKey(cdpUrl: string, targetId: string): string {
  return `${cdpUrl}::${targetId}`;
}

export function isBrowserTargetBlocked(opts: {
  cdpUrl?: string;
  targetId?: string | null;
  page?: object | null;
}): boolean {
  if (opts.page && blockedPages.has(opts.page)) {
    return true;
  }
  const targetId = opts.targetId?.trim() ?? "";
  const cdpUrl = opts.cdpUrl?.trim() ?? "";
  if (!targetId || !cdpUrl) {
    return false;
  }
  return blockedTargetIds.has(blockedTargetKey(cdpUrl, targetId));
}

export function clearBlockedBrowserTargets(cdpUrl?: string): void {
  const normalized = cdpUrl?.trim() ?? "";
  if (!normalized) {
    blockedTargetIds.clear();
    return;
  }
  const prefix = `${normalized}::`;
  for (const key of blockedTargetIds) {
    if (key.startsWith(prefix)) {
      blockedTargetIds.delete(key);
    }
  }
}

function markBrowserTargetBlocked(opts: { cdpUrl?: string; page: Page; targetId?: string }): void {
  blockedPages.add(opts.page);
  const targetId = opts.targetId?.trim() ?? "";
  const cdpUrl = opts.cdpUrl?.trim() ?? "";
  if (targetId && cdpUrl) {
    blockedTargetIds.add(blockedTargetKey(cdpUrl, targetId));
  }
}

function isPolicyDenyNavigationError(err: unknown): boolean {
  return err instanceof SsrFBlockedError || err instanceof InvalidBrowserNavigationUrlError;
}

function isTopLevelNavigationRequest(page: Page, request: Request): boolean {
  if (!request.isNavigationRequest()) {
    return false;
  }
  try {
    return request.frame() === page.mainFrame();
  } catch {
    // Fail closed: an unreadable frame is treated as the document navigation.
    return true;
  }
}

async function closeBlockedNavigationTarget(opts: {
  cdpUrl?: string;
  page: Page;
  targetId?: string;
}): Promise<void> {
  markBrowserTargetBlocked(opts);
  try {
    await opts.page.close();
  } catch {
    // The page may already be gone; the blocked-target mark still refuses reuse.
  }
}

export async function assertPageNavigationCompletedSafely(opts: {
  cdpUrl?: string;
  page: Page;
  response: Response | null;
  ssrfPolicy?: SsrFPolicy;
  targetId?: string;
  lookupFn?: LookupFn;
}): Promise<void> {
  const navigationPolicy = withBrowserNavigationPolicy(opts.ssrfPolicy);
  try {
    await assertBrowserNavigationRedirectChainAllowed({
      request: opts.response?.request(),
      lookupFn: opts.lookupFn,
      ...navigationPolicy,
    });
    await assertBrowserNavigationResultAllowed({
      url: opts.page.url(),
      lookupFn: opts.lookupFn,
      ...navigationPolicy,
    });
  } catch (err) {
    if (isPolicyDenyNavigationError(err)) {
      await closeBlockedNavigationTarget({
        cdpUrl: opts.cdpUrl,
        page: opts.page,
        targetId: opts.targetId,
      });
    }
    throw err;
  }
}

/**
 * Navigate with a route handler installed first so a redirect to a blocked
 * address is aborted before the browser sends it. Post-navigation checks still
 * run, and a denied target is closed so a later snapshot cannot read it.
 */
export async function gotoPageWithNavigationGuard(opts: {
  cdpUrl?: string;
  page: Page;
  url: string;
  timeoutMs: number;
  ssrfPolicy?: SsrFPolicy;
  targetId?: string;
  lookupFn?: LookupFn;
}): Promise<Response | null> {
  const navigationPolicy = withBrowserNavigationPolicy(opts.ssrfPolicy);
  let blockedError: unknown = null;

  const handler = async (route: Route, request: Request) => {
    if (blockedError) {
      await route.abort().catch(() => {});
      return;
    }
    if (!isTopLevelNavigationRequest(opts.page, request)) {
      await route.continue().catch(() => {});
      return;
    }
    try {
      await assertBrowserNavigationAllowed({
        url: request.url(),
        lookupFn: opts.lookupFn,
        ...navigationPolicy,
      });
    } catch (err) {
      if (isPolicyDenyNavigationError(err)) {
        blockedError = err;
        await route.abort().catch(() => {});
        return;
      }
      throw err;
    }
    await route.continue().catch(() => {});
  };

  await opts.page.route("**", handler);
  try {
    const response = await opts.page.goto(opts.url, { timeout: opts.timeoutMs });
    if (blockedError) {
      throw blockedError;
    }
    return response;
  } catch (err) {
    if (blockedError) {
      throw blockedError;
    }
    throw err;
  } finally {
    await opts.page.unroute("**", handler).catch(() => {});
    if (blockedError) {
      await closeBlockedNavigationTarget({
        cdpUrl: opts.cdpUrl,
        page: opts.page,
        targetId: opts.targetId,
      });
    }
  }
}
