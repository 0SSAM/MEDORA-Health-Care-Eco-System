import { describe, expect, it } from "vitest";
import { betterStackHeartbeatConfig } from "./betterstack";

describe("Better Stack heartbeat config", () => {
  it("is disabled when no heartbeat URL is configured", () => {
    expect(betterStackHeartbeatConfig({})).toBeNull();
    expect(betterStackHeartbeatConfig({ BETTERSTACK_HEARTBEAT_URL: "  " })).toBeNull();
  });

  it("rejects invalid or non-http URLs instead of breaking boot", () => {
    expect(betterStackHeartbeatConfig({ BETTERSTACK_HEARTBEAT_URL: "not a url" })).toBeNull();
    expect(
      betterStackHeartbeatConfig({ BETTERSTACK_HEARTBEAT_URL: "ftp://example.com/x" }),
    ).toBeNull();
  });

  it("accepts a dashboard heartbeat URL with the default interval", () => {
    const config = betterStackHeartbeatConfig({
      BETTERSTACK_HEARTBEAT_URL: "https://uptime.betterstack.com/api/v1/heartbeat/abc",
    });
    expect(config?.intervalMs).toBe(60_000);
    expect(config?.url).toContain("betterstack.com");
  });

  it("clamps too-small intervals to the default", () => {
    const config = betterStackHeartbeatConfig({
      BETTERSTACK_HEARTBEAT_URL: "https://example.com/heartbeat",
      BETTERSTACK_HEARTBEAT_INTERVAL_MS: "100",
    });
    expect(config?.intervalMs).toBe(60_000);
  });
});
