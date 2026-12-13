import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchWithRetry,
  fetchYahooApi,
  isRetryableYahooStatus,
  YahooUnavailableError,
} from "./client";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const noSleep = { sleep: async () => undefined };
const respond = (status: number, headers: Record<string, string> = {}) =>
  new Response(status === 200 ? "{}" : "nope", { status, headers });

describe("isRetryableYahooStatus", () => {
  it("retries throttling and server errors, not client errors", () => {
    for (const status of [429, 500, 502, 503, 999]) expect(isRetryableYahooStatus(status)).toBe(true);
    for (const status of [200, 400, 401, 403, 404]) expect(isRetryableYahooStatus(status)).toBe(false);
  });
});

describe("fetchWithRetry", () => {
  it("retries a 429 then returns the success, logging the retry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const send = vi.fn().mockResolvedValueOnce(respond(429)).mockResolvedValueOnce(respond(200));
    const response = await fetchWithRetry("t", send, noSleep);
    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("treats the RangeError a 999 produces as throttling and retries", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const send = vi
      .fn()
      .mockRejectedValueOnce(new RangeError("Failed to construct 'Response'"))
      .mockResolvedValueOnce(respond(200));
    expect((await fetchWithRetry("t", send, noSleep)).status).toBe(200);
  });

  it("honours Retry-After, capped", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const send = vi
      .fn()
      .mockResolvedValueOnce(respond(429, { "retry-after": "3" }))
      .mockResolvedValueOnce(respond(429, { "retry-after": "600" }))
      .mockResolvedValueOnce(respond(200));
    await fetchWithRetry("t", send, { sleep });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([3000, 15_000]);
  });

  it("backs off exponentially without Retry-After", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const send = vi
      .fn()
      .mockResolvedValueOnce(respond(503))
      .mockResolvedValueOnce(respond(503))
      .mockResolvedValueOnce(respond(200));
    await fetchWithRetry("t", send, { sleep });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it("returns the last response once attempts run out, and logs the failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const send = vi.fn(async () => respond(503));
    const response = await fetchWithRetry("t", send, { ...noSleep, maxAttempts: 3 });
    expect(response.status).toBe(503);
    expect(send).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("throws YahooUnavailableError when every attempt was a 999", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const send = vi.fn(async () => {
      throw new RangeError("Failed to construct 'Response'");
    });
    await expect(fetchWithRetry("t", send, { ...noSleep, maxAttempts: 2 })).rejects.toBeInstanceOf(
      YahooUnavailableError,
    );
  });

  it("does not retry a 4xx or an unrelated error", async () => {
    const send = vi.fn(async () => respond(404));
    expect((await fetchWithRetry("t", send, noSleep)).status).toBe(404);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(
      fetchWithRetry("t", async () => Promise.reject(new Error("boom")), noSleep),
    ).rejects.toThrow("boom");
  });
});

describe("fetchYahooApi", () => {
  it("keeps the 'Yahoo API request failed: <status>' message oauth.ts keys off", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(401)));
    await expect(fetchYahooApi("tok", "/league/x", noSleep)).rejects.toThrow(
      /^Yahoo API request failed: 401/,
    );
  });

  it("appends format=json and the bearer token", async () => {
    const fetchMock = vi.fn(async () => respond(200));
    vi.stubGlobal("fetch", fetchMock);
    await fetchYahooApi("tok", "/league/x/players;status=W;start=0;count=25", noSleep);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/league\/x\/players;status=W;start=0;count=25\?format=json$/);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });
});
