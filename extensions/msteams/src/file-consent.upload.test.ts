import { describe, expect, it, vi } from "vitest";
import { uploadToConsentUrl } from "./file-consent.js";

const publicResolve = async () => [{ address: "13.107.136.10" }];

function requestUrl(input: unknown): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  if (typeof input === "object" && input && "url" in input && typeof input.url === "string") {
    return input.url;
  }
  return String(input);
}

function mockFetch(redirects: Record<string, string> = {}) {
  return vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = requestUrl(input);
    const target = redirects[url];
    if (target && init?.redirect === "manual") {
      return new Response(null, {
        status: 302,
        headers: { location: target },
      });
    }
    return new Response(null, { status: 201 });
  });
}

describe("uploadToConsentUrl", () => {
  it("puts the file to an allowlisted SharePoint host", async () => {
    const fetchFn = mockFetch();
    const body = Buffer.from("file-bytes");

    await uploadToConsentUrl({
      url: "https://contoso.sharepoint.com/personal/user/file.bin",
      buffer: body,
      contentType: "application/octet-stream",
      fetchFn: fetchFn as unknown as typeof fetch,
      resolveFn: publicResolve,
    });

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const init = fetchFn.mock.calls[0]?.[1];
    expect(init?.method).toBe("PUT");
    expect(init?.redirect).toBe("manual");
    const headers = new Headers(init?.headers);
    expect(headers.get("Content-Type")).toBe("application/octet-stream");
    expect(headers.get("Content-Range")).toBe("bytes 0-9/10");
  });

  it("does not send when the upload URL is not an allowlisted https host", async () => {
    const fetchFn = mockFetch();

    await expect(
      uploadToConsentUrl({
        url: "http://127.0.0.1:18789/hooks",
        buffer: Buffer.from("secret"),
        fetchFn: fetchFn as unknown as typeof fetch,
        resolveFn: publicResolve,
      }),
    ).rejects.toThrow(/blocked/i);

    await expect(
      uploadToConsentUrl({
        url: "https://169.254.169.254/latest/meta-data/",
        buffer: Buffer.from("secret"),
        fetchFn: fetchFn as unknown as typeof fetch,
        resolveFn: publicResolve,
      }),
    ).rejects.toThrow(/blocked/i);

    await expect(
      uploadToConsentUrl({
        url: "https://evil.example/put",
        buffer: Buffer.from("secret"),
        fetchFn: fetchFn as unknown as typeof fetch,
        resolveFn: publicResolve,
      }),
    ).rejects.toThrow(/blocked/i);

    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does not send when any resolved address is private", async () => {
    const fetchFn = mockFetch();

    await expect(
      uploadToConsentUrl({
        url: "https://contoso.sharepoint.com/file.bin",
        buffer: Buffer.from("secret"),
        fetchFn: fetchFn as unknown as typeof fetch,
        resolveFn: async () => [{ address: "13.107.136.10" }, { address: "10.0.0.5" }],
      }),
    ).rejects.toThrow(/blocked/i);

    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does not follow a redirect off the consent upload allowlist", async () => {
    const fetchFn = mockFetch({
      "https://contoso.sharepoint.com/file.bin": "http://127.0.0.1:18789/hooks",
    });

    await expect(
      uploadToConsentUrl({
        url: "https://contoso.sharepoint.com/file.bin",
        buffer: Buffer.from("secret"),
        fetchFn: fetchFn as unknown as typeof fetch,
        resolveFn: publicResolve,
      }),
    ).rejects.toThrow(/blocked/i);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(requestUrl(fetchFn.mock.calls[0]?.[0])).toBe("https://contoso.sharepoint.com/file.bin");
  });
});
