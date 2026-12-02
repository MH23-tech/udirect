import test from "node:test";
import assert from "node:assert/strict";
import { AmoCRMClient, RateLimiter } from "../src/amocrm/client.js";

test("RateLimiter throttles burst calls to <= maxPerSecond", async () => {
  const limiter = new RateLimiter({ maxPerSecond: 10 }); // >= 100ms apart
  const stamps = [];
  await Promise.all(
    [1, 2, 3].map(() =>
      limiter.schedule(async () => {
        stamps.push(Date.now());
      })
    )
  );
  assert.equal(stamps.length, 3);
  assert.ok(stamps[2] - stamps[0] >= 180, `Expected >=180ms elapsed, got ${stamps[2] - stamps[0]}ms`);
});

test("AmoCRMClient retries HTTP 429 and succeeds", async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    if (calls === 1) {
      return {
        ok: false,
        status: 429,
        headers: new Map([["retry-after", "0"]]),
        text: async () => JSON.stringify({ detail: "Too Many Requests" }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Map(),
      text: async () => JSON.stringify({ id: 123, name: "UDirect" }),
    };
  };

  const client = new AmoCRMClient({
    subdomain: "udirect",
    accessToken: "test-token",
    maxRequestsPerSecond: 20,
    maxRetries: 2,
    fetchImpl: mockFetch,
  });

  const acc = await client.getAccount();
  assert.equal(calls, 2);
  assert.equal(acc.name, "UDirect");
});
