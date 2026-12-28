import { describe, expect, it } from "vitest";
import { s3ClientConfig } from "./storage";

describe("s3ClientConfig", () => {
  it("only sends/validates checksums when required (Supabase S3 compatibility)", () => {
    const config = s3ClientConfig();
    expect(config.requestChecksumCalculation).toBe("WHEN_REQUIRED");
    expect(config.responseChecksumValidation).toBe("WHEN_REQUIRED");
    expect(config.forcePathStyle).toBe(true);
  });
});
