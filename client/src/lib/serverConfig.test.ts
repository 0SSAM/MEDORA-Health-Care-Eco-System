import { describe, expect, it } from "vitest";
import { DEFAULT_PACKAGED_SERVER_URL, resolveServerBaseUrl } from "./serverConfig";

describe("server base URL resolution", () => {
  it("defaults packaged clients to the live Render server", () => {
    expect(DEFAULT_PACKAGED_SERVER_URL).toBe("https://medora-health-care-eco-system.onrender.com");
    expect(resolveServerBaseUrl(null, undefined, true)).toBe(DEFAULT_PACKAGED_SERVER_URL);
  });

  it("keeps the web build same-origin", () => {
    expect(resolveServerBaseUrl(null, undefined, false)).toBe("");
  });

  it("lets the user override the default from the login screen", () => {
    expect(resolveServerBaseUrl("https://clinic.example.com/", undefined, true)).toBe("https://clinic.example.com");
    expect(resolveServerBaseUrl(null, "https://build.example.com", true)).toBe("https://build.example.com");
  });
});

import { isLoopbackOrigin, versionHandshake } from "./serverConfig";
describe("standalone client handshake", () => {
  it("detects loopback desktop origin (API stays same-origin local)", () => {
    expect(isLoopbackOrigin("http://127.0.0.1:3000")).toBe(true);
    expect(isLoopbackOrigin("https://medora-health-care-eco-system.onrender.com")).toBe(false);
  });
  it("version handshake requires same major.minor", () => {
    expect(versionHandshake("1.6.0", "1.6.3").compatible).toBe(true);
    expect(versionHandshake("1.6.0", "1.5.0").compatible).toBe(false);
    expect(versionHandshake("1.6.0", null).compatible).toBe(false);
  });
});
