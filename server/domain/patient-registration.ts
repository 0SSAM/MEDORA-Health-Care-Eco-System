import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

/**
 * Server-only patient identity crypto (Phase 3).
 *
 * fullName / dateOfBirth are stored AES-256-GCM encrypted in
 * healthcare_patients.fullNameEncrypted / dateOfBirthEncrypted and are
 * decrypted ONLY here, on the server, after the router has authorized
 * the caller (organization role + branch membership + Egypt scope).
 * Ciphertext never leaves the server; the client receives the decrypted
 * display name or null when a row cannot be decrypted (fail-closed per
 * row so one corrupt record cannot blank the whole registry).
 *
 * Key material: derived from JWT_SECRET for backward compatibility with
 * rows written before Phase 3 (keyVersion "jwt-derived-v1"). Rotating to
 * a dedicated CLINICAL_ENCRYPTION_KEY is tracked as follow-up; it needs a
 * re-encryption migration, so it is deliberately not done silently here.
 */

export const PATIENT_REGISTRAR_ROLES = ["owner", "org_admin", "clinical_lead", "operations_manager", "staff"] as const;
export type PatientRegistrarRole = (typeof PATIENT_REGISTRAR_ROLES)[number];

export function isPatientRegistrarRole(role: string | null | undefined): role is PatientRegistrarRole {
  return !!role && (PATIENT_REGISTRAR_ROLES as readonly string[]).includes(role);
}

function clinicalKey(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("Clinical encryption key is not configured");
  return createHash("sha256").update(`MEDORA-EG-CLINICAL:${secret}`).digest();
}

export function encryptPatientValue(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", clinicalKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return JSON.stringify({
    algorithm: "AES-256-GCM",
    keyVersion: "jwt-derived-v1",
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
}

/** Returns null (never throws, never returns ciphertext) for malformed/tampered envelopes. */
export function decryptPatientValue(envelope: string | null | undefined): string | null {
  if (!envelope) return null;
  try {
    const parsed = JSON.parse(envelope) as Record<string, unknown>;
    if (parsed.algorithm !== "AES-256-GCM" || parsed.keyVersion !== "jwt-derived-v1") return null;
    if (typeof parsed.iv !== "string" || typeof parsed.authTag !== "string" || typeof parsed.ciphertext !== "string") return null;
    const decipher = createDecipheriv("aes-256-gcm", clinicalKey(), Buffer.from(parsed.iv, "base64"));
    decipher.setAuthTag(Buffer.from(parsed.authTag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(parsed.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Lookup hash for national ID / phone. Keyed HMAC (Phase 3) replaces the
 * pre-Phase-3 bare SHA-256, which was dictionary-attackable for 14-digit
 * IDs and 11-digit phones. Search must check both until legacy rows are
 * re-hashed; new registrations always write the HMAC form.
 */
export function patientLookupHash(kind: "nationalId" | "phone", normalizedValue: string): string {
  return createHmac("sha256", clinicalKey()).update(`MEDORA-PATIENT-${kind}:${normalizedValue}`).digest("hex");
}

export function legacyPatientLookupHash(normalizedValue: string): string {
  return createHash("sha256").update(normalizedValue).digest("hex");
}

export function patientLookupHashes(kind: "nationalId" | "phone", normalizedValue: string): string[] {
  return [patientLookupHash(kind, normalizedValue), legacyPatientLookupHash(normalizedValue)];
}
