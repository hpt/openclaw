import { describe, expect, it } from "vitest";
import {
  isBrowserProfileResetRequest,
  isPersistentBrowserProfileMutation,
} from "./request-policy.js";

describe("isPersistentBrowserProfileMutation", () => {
  it.each([
    ["POST", "/profiles/create"],
    ["POST", "profiles/create"],
    ["POST", "/reset-profile"],
    ["POST", "reset-profile"],
    ["POST", "/reset-profile/"],
    ["DELETE", "/profiles/poc"],
  ])("treats %s %s as a persistent profile mutation", (method, path) => {
    expect(isPersistentBrowserProfileMutation(method, path)).toBe(true);
  });

  it.each([
    ["GET", "/profiles"],
    ["GET", "/profiles/poc"],
    ["GET", "/status"],
    ["POST", "/stop"],
    ["DELETE", "/profiles"],
    ["DELETE", "/profiles/poc/tabs"],
    ["GET", "/reset-profile"],
  ])("allows non-mutating browser routes for %s %s", (method, path) => {
    expect(isPersistentBrowserProfileMutation(method, path)).toBe(false);
  });
});

describe("isBrowserProfileResetRequest", () => {
  it("recognizes a reset route with or without a leading slash", () => {
    expect(isBrowserProfileResetRequest("POST", "/reset-profile")).toBe(true);
    expect(isBrowserProfileResetRequest("POST", "reset-profile")).toBe(true);
    expect(isBrowserProfileResetRequest("POST", "/profiles/create")).toBe(false);
    expect(isBrowserProfileResetRequest("DELETE", "/reset-profile")).toBe(false);
  });
});
