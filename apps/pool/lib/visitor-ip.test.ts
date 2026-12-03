import { describe, expect, it } from "vitest";
import { visitorIp } from "./visitor-ip";

const h = (o: Record<string, string>) => new Headers(o);

describe("visitorIp", () => {
  it("takes x-forwarded-for's first hop only", () => {
    expect(visitorIp(h({ "x-forwarded-for": "203.0.113.7, 10.0.0.2, 10.0.0.1" }))).toBe(
      "203.0.113.7",
    );
    expect(visitorIp(h({ "x-forwarded-for": " 2001:db8::1 " }))).toBe("2001:db8::1");
  });

  it("falls back to x-real-ip", () => {
    expect(visitorIp(h({ "x-real-ip": "198.51.100.4" }))).toBe("198.51.100.4");
    expect(visitorIp(h({ "x-forwarded-for": "not-an-ip", "x-real-ip": "198.51.100.4" }))).toBe(
      "198.51.100.4",
    );
  });

  it("ignores malformed values", () => {
    for (const bad of ["", " , 1.2.3.4", "1.2.3.4:8080", "999.1.1.1", "unknown", "<script>"]) {
      expect(visitorIp(h({ "x-forwarded-for": bad })), bad).toBeNull();
      expect(visitorIp(h({ "x-real-ip": bad })), bad).toBeNull();
    }
    expect(visitorIp(h({}))).toBeNull();
  });

  it("never returns more than one address", () => {
    expect(visitorIp(h({ "x-real-ip": "1.2.3.4, 5.6.7.8" }))).toBeNull();
    expect(visitorIp(h({ "x-forwarded-for": "1.2.3.4,5.6.7.8" }))).toBe("1.2.3.4");
  });
});
