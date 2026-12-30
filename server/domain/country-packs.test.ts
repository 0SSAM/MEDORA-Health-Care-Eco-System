import { describe, expect, it } from "vitest";
import {
  buildEInvoiceDraft, calculateTax, canTransitionEInvoiceDraft, countryPackProfile,
  normalizeMobile, regulationChecklist, roundMoney, saudiQrTlvPayload,
  validateIdentity, validateMemberId, validateTaxNumber, PAYER_TEMPLATES,
} from "../../shared/country-packs";

describe("country pack profiles (defaults requiring local verification)", () => {
  it("carries currency/timezone/phone/locale/weekend defaults for EG/SA/OM", () => {
    expect(countryPackProfile("EG")).toMatchObject({
      currencyCode: "EGP", currencyDecimals: 2, timezone: "Africa/Cairo",
      phoneCallingCode: "+20", defaultLocale: "ar-EG", defaultVatRatePercent: 14,
      defaultsRequireLocalVerification: true,
    });
    expect(countryPackProfile("SA")).toMatchObject({
      currencyCode: "SAR", currencyDecimals: 2, timezone: "Asia/Riyadh",
      phoneCallingCode: "+966", defaultLocale: "ar-SA", defaultVatRatePercent: 15,
    });
    expect(countryPackProfile("OM")).toMatchObject({
      currencyCode: "OMR", currencyDecimals: 3, timezone: "Asia/Muscat",
      phoneCallingCode: "+968", defaultLocale: "ar-OM", defaultVatRatePercent: 5,
    });
    for (const code of ["EG", "SA", "OM"] as const) {
      expect(countryPackProfile(code).weekendDays).toEqual([5, 6]);
    }
    expect(() => countryPackProfile("AE")).toThrow();
  });
});

describe("identity validators", () => {
  it("validates Egyptian national ID incl. embedded birthdate and governorate", () => {
    const ok = validateIdentity("EG", "29001011234567");
    expect(ok).toMatchObject({ ok: true, kind: "national_id", birthDate: "1990-01-01", masked: "***4567" });
    expect(validateIdentity("EG", "2900101123456").ok).toBe(false); // 13 digits
    expect(validateIdentity("EG", "49001011234567").ok).toBe(false); // century digit
    expect(validateIdentity("EG", "29013011234567").ok).toBe(false); // month 13
    expect(validateIdentity("EG", "29001019934567").errorCode).toBe("egypt_national_id_governorate_invalid");
    // Arabic-Indic digits are normalized.
    expect(validateIdentity("EG", "٢٩٠٠١٠١١٢٣٤٥٦٧").ok).toBe(true);
  });

  it("validates Saudi national ID (starts 1) vs Iqama (starts 2)", () => {
    expect(validateIdentity("SA", "1123456789")).toMatchObject({ ok: true, kind: "national_id", masked: "***6789" });
    expect(validateIdentity("SA", "2123456789")).toMatchObject({ ok: true, kind: "iqama" });
    expect(validateIdentity("SA", "3123456789").ok).toBe(false);
    expect(validateIdentity("SA", "112345678").ok).toBe(false);
  });

  it("validates Oman civil number conservatively and surfaces uncertainty", () => {
    const ok = validateIdentity("OM", "12345678");
    expect(ok.ok).toBe(true);
    expect(ok.note).toBe("oman_identity_format_conservative_verify_locally");
    expect(validateIdentity("OM", "123456789").ok).toBe(true);
    expect(validateIdentity("OM", "1234567").ok).toBe(false);
    expect(validateIdentity("OM", "1234567890").ok).toBe(false);
  });

  it("never returns the raw identity number", () => {
    for (const [code, value] of [["EG", "29001011234567"], ["SA", "1123456789"], ["OM", "12345678"]] as const) {
      expect(JSON.stringify(validateIdentity(code, value))).not.toContain(value);
    }
  });
});

describe("mobile normalization per country", () => {
  it("Egypt, Saudi and Oman formats incl. international prefixes", () => {
    expect(normalizeMobile("EG", "+20 101 234 5678")).toBe("01012345678");
    expect(normalizeMobile("EG", "01312345678")).toBeNull();
    expect(normalizeMobile("SA", "+966512345678")).toBe("0512345678");
    expect(normalizeMobile("SA", "0512345678")).toBe("0512345678");
    expect(normalizeMobile("SA", "0412345678")).toBeNull();
    expect(normalizeMobile("OM", "+96891234567")).toBe("91234567");
    expect(normalizeMobile("OM", "71234567")).toBe("71234567");
    expect(normalizeMobile("OM", "24123456")).toBeNull(); // landline, not mobile
  });
});

describe("tax engine with currency minor units", () => {
  it("EGP exclusive pricing at the 14% default with exempt medicines", () => {
    const result = calculateTax({
      countryCode: "EG",
      lines: [
        { description: "Service", quantity: 2, unitPrice: 100 },
        { description: "Medicine (exempt category)", quantity: 1, unitPrice: 50, treatment: "exempt" },
      ],
    });
    expect(result.subtotalNet).toBe(250);
    expect(result.totalTax).toBe(28);
    expect(result.totalGross).toBe(278);
    expect(result.exemptNet).toBe(50);
    expect(result.currencyDecimals).toBe(2);
  });

  it("SAR inclusive pricing extracts 15% VAT", () => {
    const result = calculateTax({
      countryCode: "SA", pricesIncludeTax: true,
      lines: [{ description: "Consultation", quantity: 1, unitPrice: 115 }],
    });
    expect(result.subtotalNet).toBe(100);
    expect(result.totalTax).toBe(15);
    expect(result.totalGross).toBe(115);
  });

  it("OMR rounds to 3 decimal places (baisa), inclusive and exclusive", () => {
    const exclusive = calculateTax({
      countryCode: "OM",
      lines: [{ description: "Item", quantity: 3, unitPrice: 0.333 }],
    });
    expect(exclusive.subtotalNet).toBe(0.999);
    expect(exclusive.totalTax).toBe(0.05);
    expect(exclusive.totalGross).toBe(1.049);
    expect(exclusive.currencyDecimals).toBe(3);

    const inclusive = calculateTax({
      countryCode: "OM", pricesIncludeTax: true,
      lines: [{ description: "Item", quantity: 1, unitPrice: 10.5 }],
    });
    expect(inclusive.subtotalNet).toBe(10);
    expect(inclusive.totalTax).toBe(0.5);
    expect(roundMoney(1.2345, 3)).toBe(1.235);
    expect(roundMoney(1.005, 2)).toBe(1.01);
  });

  it("branch-configured rate overrides the default; invalid input rejected", () => {
    const result = calculateTax({
      countryCode: "EG", vatRatePercent: 0,
      lines: [{ description: "Zero-rated by configuration", quantity: 1, unitPrice: 100 }],
    });
    expect(result.totalTax).toBe(0);
    expect(() => calculateTax({ countryCode: "EG", lines: [] })).toThrow();
    expect(() => calculateTax({ countryCode: "EG", vatRatePercent: 101, lines: [{ description: "x", quantity: 1, unitPrice: 1 }] })).toThrow();
    expect(() => calculateTax({ countryCode: "SA", lines: [{ description: "x", quantity: 0, unitPrice: 1 }] })).toThrow();
  });
});

describe("e-invoice drafts: shape, QR TLV, NOT_CONFIGURED gate", () => {
  const issuedAt = new Date("2026-12-31T10:00:00Z");

  it("builds an ETA-shaped EG draft with masked buyer and no submission", () => {
    const draft = buildEInvoiceDraft({
      countryCode: "EG", invoiceNumber: "INV-1", issuedAt,
      sellerName: "Medora Pharmacy", sellerTaxNumber: "123456789",
      buyerName: "Buyer", buyerId: "29001011234567",
      lines: [{ description: "Service", quantity: 1, unitPrice: 100 }],
    });
    expect(draft.profile).toBe("eta");
    expect(draft.credentialGate).toBe("NOT_CONFIGURED");
    expect(draft.externalSubmission).toBe("NOT_CONFIGURED");
    expect(draft.buyer.idMasked).toBe("***4567");
    expect(JSON.stringify(draft.payload)).not.toContain("29001011234567");
    expect(draft.qrPayload).toBeNull();
    expect(draft.payloadXml).toBeNull();
  });

  it("builds a ZATCA-style SA draft with UBL XML and TLV QR payload", () => {
    const draft = buildEInvoiceDraft({
      countryCode: "SA", invoiceNumber: "INV-2", issuedAt,
      sellerName: "Medora Clinic", sellerTaxNumber: "312345678901234",
      lines: [{ description: "Consultation", quantity: 1, unitPrice: 100 }],
    });
    expect(draft.profile).toBe("zatca");
    expect(draft.payloadXml).toContain("urn:oasis:names:specification:ubl:schema:xsd:Invoice-2");
    expect(draft.payloadXml).toContain("NOT submitted to ZATCA");
    expect(draft.payloadXml).toContain("<cbc:TaxInclusiveAmount currencyID=\"SAR\">115.00</cbc:TaxInclusiveAmount>");
    // Decode the TLV QR payload and verify tags 1-5.
    const bytes = Buffer.from(draft.qrPayload as string, "base64");
    const fields: string[] = [];
    let offset = 0;
    while (offset < bytes.length) {
      const tag = bytes[offset];
      const length = bytes[offset + 1];
      expect(tag).toBe(fields.length + 1);
      fields.push(bytes.subarray(offset + 2, offset + 2 + length).toString("utf8"));
      offset += 2 + length;
    }
    expect(fields).toEqual(["Medora Clinic", "312345678901234", "2026-12-31T10:00:00.000Z", "115.00", "15.00"]);
  });

  it("QR TLV encodes Arabic seller names as UTF-8 bytes", () => {
    const payload = saudiQrTlvPayload({
      sellerName: "صيدلية ميدورا", sellerTaxNumber: "312345678901234",
      issuedAtIso: "2026-12-31T10:00:00.000Z", totalGross: "115.00", totalTax: "15.00",
    });
    const bytes = Buffer.from(payload, "base64");
    expect(bytes[0]).toBe(1);
    expect(bytes.subarray(2, 2 + bytes[1]).toString("utf8")).toBe("صيدلية ميدورا");
  });

  it("builds an OTA-shaped OM draft with 3dp amounts", () => {
    const draft = buildEInvoiceDraft({
      countryCode: "OM", invoiceNumber: "INV-3", issuedAt,
      sellerName: "Medora Oman", sellerTaxNumber: "1234567890",
      lines: [{ description: "Item", quantity: 1, unitPrice: 10 }],
    });
    expect(draft.profile).toBe("ota");
    expect(draft.currencyCode).toBe("OMR");
    expect((draft.payload as { totalGross: string }).totalGross).toBe("10.500");
    expect(draft.credentialGate).toBe("NOT_CONFIGURED");
  });

  it("rejects seller tax numbers that do not fit the country format", () => {
    expect(validateTaxNumber("EG", "123456789")).toBe(true);
    expect(validateTaxNumber("EG", "12345")).toBe(false);
    expect(validateTaxNumber("SA", "312345678901234")).toBe(true);
    expect(validateTaxNumber("SA", "112345678901234")).toBe(false);
    expect(() => buildEInvoiceDraft({
      countryCode: "SA", invoiceNumber: "X", issuedAt, sellerName: "S",
      sellerTaxNumber: "123", lines: [{ description: "x", quantity: 1, unitPrice: 1 }],
    })).toThrow("seller_tax_number_invalid_for_country");
  });

  it("draft lifecycle is manual-recording only", () => {
    expect(canTransitionEInvoiceDraft("draft", "ready")).toBe(true);
    expect(canTransitionEInvoiceDraft("draft", "accepted")).toBe(false);
    expect(canTransitionEInvoiceDraft("ready", "submitted_externally")).toBe(true);
    expect(canTransitionEInvoiceDraft("submitted_externally", "accepted")).toBe(true);
    expect(canTransitionEInvoiceDraft("accepted", "draft")).toBe(false);
    expect(canTransitionEInvoiceDraft("rejected", "draft")).toBe(true);
  });
});

describe("insurance payer templates and member IDs", () => {
  it("templates exist per country without any external connection", () => {
    expect(PAYER_TEMPLATES.EG.map(p => p.schemeCode)).toContain("UHIA");
    expect(PAYER_TEMPLATES.SA.map(p => p.schemeCode)).toEqual(expect.arrayContaining(["CHI", "NPHIES"]));
    expect(PAYER_TEMPLATES.OM.length).toBeGreaterThanOrEqual(2);
  });

  it("member ID validation accepts identity or membership formats, masked", () => {
    expect(validateMemberId("SA", "2123456789")).toMatchObject({ ok: true, masked: "***6789" });
    expect(validateMemberId("EG", "MEMBER-12345").ok).toBe(true);
    expect(validateMemberId("OM", "12345678").ok).toBe(true);
    expect(validateMemberId("EG", "x").ok).toBe(false);
    expect(validateMemberId("SA", "").errorCode).toBe("member_id_required");
  });

  it("regulation checklist covers licensing, PDPL, e-invoice, insurance, controlled substances", () => {
    for (const code of ["EG", "SA", "OM"] as const) {
      const keys = regulationChecklist(code).map(item => item.ruleKey);
      expect(keys).toEqual(expect.arrayContaining([
        "facility_licensing", "data_protection", "e_invoicing",
        "insurance_claims", "controlled_substances", "staff_licensing", "vat_registration",
      ]));
    }
    expect(regulationChecklist("EG").find(i => i.ruleKey === "data_protection")?.titleEn).toContain("151/2020");
  });
});
