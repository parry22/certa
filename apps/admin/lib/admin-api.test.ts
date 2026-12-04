import { afterEach, describe, expect, it, vi } from "vitest";
import { apiUrlProblem, listUnreviewedRuns } from "./admin-api";

describe("apiUrlProblem", () => {
  it("allows https anywhere and plain http to this machine", () => {
    for (const url of [
      "https://api.example.com",
      "http://localhost:4000",
      "http://api.localhost:4000",
      "http://127.0.0.1:4000",
      "http://[::1]:4000",
    ]) {
      expect(apiUrlProblem(url), url).toBeNull();
    }
  });

  it("refuses plain http to another machine unless allowed", () => {
    expect(apiUrlProblem("http://sandbox.example.com")).toMatch(/unencrypted/);
    expect(apiUrlProblem("http://10.0.0.5:4000")).toMatch(/unencrypted/);
    expect(apiUrlProblem("http://localhost.evil.com")).toMatch(/unencrypted/);
    expect(apiUrlProblem("http://10.0.0.5:4000", true)).toBeNull();
  });

  it("refuses other schemes, credentials in the URL and non-URLs", () => {
    expect(apiUrlProblem("ftp://api.example.com")).toMatch(/http or https/);
    expect(apiUrlProblem("https://user:pw@api.example.com")).toMatch(/user name or password/);
    expect(apiUrlProblem("api.example.com")).toMatch(/not a URL/);
  });
});

describe("admin API calls", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("never sends the token to a refused CERTA_API_URL", async () => {
    vi.stubEnv("CERTA_API_URL", "http://sandbox.example.com");
    vi.stubEnv("CERTA_ADMIN_ALLOW_HTTP", "");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const res = await listUnreviewedRuns("secret-token");
    expect(fetch).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toMatch(/unencrypted/);
  });

  it("calls an https API with the bearer token", async () => {
    vi.stubEnv("CERTA_API_URL", "https://api.example.com/");
    const fetch = vi.fn(async () => Response.json({ runs: [] }));
    vi.stubGlobal("fetch", fetch);
    const res = await listUnreviewedRuns("secret-token");
    expect(res).toEqual({ ok: true, data: [] });
    expect(fetch).toHaveBeenCalledWith(
      "https://api.example.com/admin/reconciliation/unreviewed",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer secret-token" }),
      }),
    );
  });
});
