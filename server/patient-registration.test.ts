import { describe, expect, it } from "vitest";
import {
  PATIENT_REGISTRATION_MESSAGES,
  foldPatientSearchText,
  matchesPatientSearch,
  nationalIdBirthDate,
  patientSearchTokens,
  normalizeEgyptianMobile,
  validatePatientRegistration,
} from "../shared/patient-registration";
import {
  decryptPatientValue,
  encryptPatientValue,
  isPatientRegistrarRole,
  legacyPatientLookupHash,
  patientLookupHash,
  patientLookupHashes,
  patientNameBlindIndexTokens,
  patientSearchTokenHashes,
} from "./domain/patient-registration";

process.env.JWT_SECRET ??= "phase3-patient-registration-test-secret";

const valid = {
  localMedicalRecordNumber: "mrn-1001",
  fullName: "  أحمد   محمد علي حسن ",
  dateOfBirth: "1990-05-17",
  sex: "male" as const,
  nationalId: "29005170101234",
  phone: "+20 101 234 5678",
  consentStatus: "granted" as const,
};

describe("patient registration validation (Arabic/English)", () => {
  it("accepts and normalizes an Arabic registration", () => {
    const result = validatePatientRegistration(valid, "2026-12-28");
    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({
      localMedicalRecordNumber: "MRN-1001",
      fullName: "أحمد محمد علي حسن",
      phone: "01012345678",
      consentStatus: "granted",
    });
  });

  it("accepts a Latin-name registration with Arabic-Indic digits", () => {
    const result = validatePatientRegistration(
      { ...valid, fullName: "Ahmed Mohamed Ali", nationalId: "٢٩٠٠٥١٧٠١٠١٢٣٤", phone: "٠١١١٢٣٤٥٦٧٨" },
      "2026-12-28",
    );
    expect(result.ok).toBe(true);
    expect(result.value.nationalId).toBe("29005170101234");
    expect(result.value.phone).toBe("01112345678");
  });

  it("rejects short names, bad MRN, future DOB, and bad phone with localized codes", () => {
    const result = validatePatientRegistration(
      { localMedicalRecordNumber: "x!", fullName: "أحمد", dateOfBirth: "2999-01-01", sex: "unknown", phone: "01312345678", consentStatus: "pending" },
      "2026-12-28",
    );
    expect(result.ok).toBe(false);
    expect(result.errors).toMatchObject({
      localMedicalRecordNumber: "mrn_invalid",
      fullName: "full_name_too_short",
      dateOfBirth: "date_of_birth_future",
      phone: "phone_invalid",
    });
    for (const code of Object.values(result.errors)) {
      expect(PATIENT_REGISTRATION_MESSAGES.ar[code!]).toBeTruthy();
      expect(PATIENT_REGISTRATION_MESSAGES.en[code!]).toBeTruthy();
    }
  });

  it("validates Egyptian national ID structure and DOB consistency", () => {
    expect(nationalIdBirthDate("29005170101234")).toBe("1990-05-17");
    expect(nationalIdBirthDate("39005170101234")).toBe("2090-05-17");
    expect(nationalIdBirthDate("19005170101234")).toBeNull();
    expect(nationalIdBirthDate("29002300101234")).toBeNull(); // Feb 30
    const mismatch = validatePatientRegistration({ ...valid, dateOfBirth: "1990-05-18" }, "2026-12-28");
    expect(mismatch.errors.nationalId).toBe("national_id_birthdate_mismatch");
  });

  it("normalizes Egyptian mobiles and rejects non-mobile prefixes", () => {
    expect(normalizeEgyptianMobile("00201512345678")).toBe("01512345678");
    expect(normalizeEgyptianMobile("201212345678")).toBe("01212345678");
    expect(normalizeEgyptianMobile("0223456789")).toBeNull();
    expect(normalizeEgyptianMobile("0101234567")).toBeNull();
  });

  it("folds Arabic name search (hamza, taa marbuta, diacritics)", () => {
    expect(foldPatientSearchText("أحمد مُحمد")).toBe(foldPatientSearchText("احمد محمد"));
    expect(foldPatientSearchText("فاطمة الزهراء")).toBe(foldPatientSearchText("فاطمه الزهراء"));
  });

  it("tokenizes patient search so word order and name/MRN mixes still match", () => {
    expect(patientSearchTokens("  أحمد   علي ")).toEqual(["احمد", "علي"]);
    expect(patientSearchTokens("   ")).toEqual([]);
    const name = "أحمد محمد علي حسن";
    expect(matchesPatientSearch(name, "MRN-1001", "حسن احمد")).toBe(true);
    expect(matchesPatientSearch(name, "MRN-1001", "احمد MRN-1001")).toBe(true);
    expect(matchesPatientSearch(name, "MRN-1001", "mrn-100")).toBe(true);
    expect(matchesPatientSearch(name, "MRN-1001", "احمد خالد")).toBe(false);
    expect(matchesPatientSearch(name, "MRN-1001", "")).toBe(true);
    expect(matchesPatientSearch(null, "MRN-1001", "MRN-1001")).toBe(true);
    expect(matchesPatientSearch(null, "MRN-1001", "احمد")).toBe(false);
    expect(matchesPatientSearch("Ahmed Mohamed Ali", "MRN-1002", "ali ahmed")).toBe(true);
  });
});

describe("patient identity crypto (server-side only)", () => {
  it("round-trips the encrypted name and never stores plaintext", () => {
    const envelope = encryptPatientValue("أحمد محمد علي حسن");
    expect(envelope).not.toContain("أحمد");
    expect(decryptPatientValue(envelope)).toBe("أحمد محمد علي حسن");
  });

  it("fails closed (null) on tampered or malformed envelopes", () => {
    const envelope = JSON.parse(encryptPatientValue("Ahmed Mohamed"));
    envelope.ciphertext = Buffer.from("tampered-value!!").toString("base64");
    expect(decryptPatientValue(JSON.stringify(envelope))).toBeNull();
    expect(decryptPatientValue("not-json")).toBeNull();
    expect(decryptPatientValue(null)).toBeNull();
    expect(decryptPatientValue(JSON.stringify({ algorithm: "AES-256-GCM", keyVersion: "other", iv: "x", authTag: "y", ciphertext: "z" }))).toBeNull();
  });

  it("uses keyed HMAC lookup hashes, distinct from legacy bare SHA-256", () => {
    const hmac = patientLookupHash("nationalId", "29005170101234");
    expect(hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(hmac).not.toBe(legacyPatientLookupHash("29005170101234"));
    expect(patientLookupHash("phone", "29005170101234")).not.toBe(hmac);
    expect(patientLookupHashes("nationalId", "29005170101234")).toEqual([hmac, legacyPatientLookupHash("29005170101234")]);
  });

  it("restricts registrar roles (auditor/compliance excluded)", () => {
    for (const role of ["owner", "org_admin", "clinical_lead", "operations_manager", "staff"]) {
      expect(isPatientRegistrarRole(role)).toBe(true);
    }
    for (const role of ["auditor", "compliance_officer", "user", "", null, undefined]) {
      expect(isPatientRegistrarRole(role)).toBe(false);
    }
  });
});

describe("patient name blind index (P1)", () => {
  const candidate = (fullName: string, search: string) => {
    const index = new Set(patientNameBlindIndexTokens(fullName));
    return patientSearchTokens(search).every(token =>
      patientSearchTokenHashes(token).every(hash => index.has(hash)),
    );
  };

  it("finds Arabic names by folded substring tokens in any order", () => {
    expect(candidate("أحمد محمد علي حسن", "احمد حسن")).toBe(true);
    expect(candidate("أحمد محمد علي حسن", "حسن احمد")).toBe(true);
    expect(candidate("أحمد محمد علي حسن", "محم")).toBe(true); // substring, not just prefix
    expect(candidate("أحمد محمد علي حسن", "خالد")).toBe(false);
  });

  it("finds Latin names case-insensitively, including short tokens", () => {
    expect(candidate("Ahmed Mohamed Ali", "ALI ahmed")).toBe(true);
    expect(candidate("Ahmed Mohamed Ali", "al")).toBe(true);
    expect(candidate("Ahmed Mohamed Ali", "a")).toBe(true);
    expect(candidate("Ahmed Mohamed Ali", "omar")).toBe(false);
  });

  it("stores only keyed HMAC tokens, never plaintext fragments", () => {
    const tokens = patientNameBlindIndexTokens("أحمد محمد علي حسن");
    expect(tokens.length).toBeGreaterThan(10);
    for (const token of tokens) expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens.join(" ")).not.toContain("احمد");
    // Deterministic for the same key/name (indexable), distinct per name.
    expect(patientNameBlindIndexTokens("أحمد محمد علي حسن")).toEqual(tokens);
    expect(patientNameBlindIndexTokens("خالد محمد علي حسن")).not.toEqual(tokens);
  });
});
