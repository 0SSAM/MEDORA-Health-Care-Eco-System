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
