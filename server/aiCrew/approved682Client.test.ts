import { describe, expect, it, vi } from "vitest";
import { approved682Request } from "../../script/approved-682-owner.mjs";
const key = "fixture_".padEnd(50, "x"), env = { PRODUCT_CREW_KEY: key };
describe("closed 682 operator client", () => {
  it("has a fixed URL, no redirects/cookies and no credential in returned data", async () => {
    const fetcher = vi.fn(async () => new Response('{"revision":7}', { status: 200 }));
    expect(await approved682Request("GET", undefined, { env, fetcher })).toEqual({ revision: 7 });
    const [url, options] = fetcher.mock.calls[0] as any;
    expect(url).toBe("https://talkhint.app/api/product-crew/approved-682");
    expect(options.redirect).toBe("error"); expect(options.headers["X-API-Key"]).toBe(key);
    expect(options.credentials).toBeUndefined(); expect(options.body).toBeUndefined();
  });
  it("makes just one request on an unknown result and never leaks its raw failure", async () => {
    const fetcher = vi.fn(async () => { throw Error(`request with secret ${key}`); });
    await expect(approved682Request("POST", { requestId: "fixture" }, { env, fetcher }))
      .rejects.toThrow("READ_STATUS_NO_BLIND_RETRY");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 409, 503])("does not retry HTTP %s", async status => {
    const fetcher = vi.fn(async () => new Response(`private detail ${key}`, { status }));
    await expect(approved682Request("GET", undefined, { env, fetcher })).rejects.not.toThrow(key);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects an echoed key even in a successful response", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ secret: key }), { status: 200 }));
    await expect(approved682Request("GET", undefined, { env, fetcher })).rejects.toThrow("UNCONFIRMED");
  });
  it("fails before transport if the key is absent", async () => {
    const fetcher = vi.fn();
    await expect(approved682Request("GET", undefined, { env: {}, fetcher })).rejects.toThrow("NOT_CONFIGURED");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
