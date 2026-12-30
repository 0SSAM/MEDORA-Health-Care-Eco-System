/**
 * Country packs for Egypt / Saudi Arabia / Oman (shared client+server).
 *
 * HONESTY BOUNDARY: every value here is a configurable DEFAULT that must
 * be verified with a local accountant / the competent authority before
 * production use (rates and rules change). Nothing in this module talks
 * to ETA, ZATCA, OTA, UHIA, CHI/NPHIES or any external system: e-invoice
 * payloads are local drafts, submission/acceptance are recorded manually
 * by staff, and the credential gate stays NOT_CONFIGURED.
 *
 * Pure functions only — no I/O, no secrets, raw identity numbers are
 * validated and masked, never logged or returned in full by callers.
 */

import { normalizeDigits, normalizeEgyptianMobile, nationalIdBirthDate } from "./patient-registration";

export type FocusCountryCode = "EG" | "SA" | "OM";

export interface CountryPackProfile {
  countryCode: FocusCountryCode;
  countryNameAr: string;
  countryNameEn: string;
  currencyCode: string;
  /** Minor-unit decimal places: EGP/SAR 2, OMR 3 (baisa). */
  currencyDecimals: number;
  timezone: string;
  phoneCallingCode: string;
  defaultLocale: string;
  /** ISO weekday numbers (1=Mon..7=Sun) treated as weekend by default. */
  weekendDays: readonly number[];
  /** Default VAT rate percent — verify locally before production use. */
  defaultVatRatePercent: number;
  eInvoiceAuthority: string;
  eInvoiceProfile: "eta" | "zatca" | "ota";
  dataProtectionLaw: string;
  defaultsRequireLocalVerification: true;
}

export const COUNTRY_PACK_PROFILES: Record<FocusCountryCode, CountryPackProfile> = {
  EG: {
    countryCode: "EG",
    countryNameAr: "مصر",
    countryNameEn: "Egypt",
    currencyCode: "EGP",
    currencyDecimals: 2,
    timezone: "Africa/Cairo",
    phoneCallingCode: "+20",
    defaultLocale: "ar-EG",
    weekendDays: [5, 6],
    defaultVatRatePercent: 14,
    eInvoiceAuthority: "ETA (Egyptian Tax Authority)",
    eInvoiceProfile: "eta",
    dataProtectionLaw: "Egypt PDPL Law 151/2020",
    defaultsRequireLocalVerification: true,
  },
  SA: {
    countryCode: "SA",
    countryNameAr: "السعودية",
    countryNameEn: "Saudi Arabia",
    currencyCode: "SAR",
    currencyDecimals: 2,
    timezone: "Asia/Riyadh",
    phoneCallingCode: "+966",
    defaultLocale: "ar-SA",
    weekendDays: [5, 6],
    defaultVatRatePercent: 15,
    eInvoiceAuthority: "ZATCA (Fatoora)",
    eInvoiceProfile: "zatca",
    dataProtectionLaw: "Saudi PDPL",
    defaultsRequireLocalVerification: true,
  },
  OM: {
    countryCode: "OM",
    countryNameAr: "عُمان",
    countryNameEn: "Oman",
    currencyCode: "OMR",
    currencyDecimals: 3,
    timezone: "Asia/Muscat",
    phoneCallingCode: "+968",
    defaultLocale: "ar-OM",
    weekendDays: [5, 6],
    defaultVatRatePercent: 5,
    eInvoiceAuthority: "OTA (Oman Tax Authority)",
    eInvoiceProfile: "ota",
    dataProtectionLaw: "Oman PDPL (Royal Decree 6/2022)",
    defaultsRequireLocalVerification: true,
  },
};

export function isFocusCountryCode(value: string): value is FocusCountryCode {
  return value === "EG" || value === "SA" || value === "OM";
}

export function countryPackProfile(countryCode: string): CountryPackProfile {
  const normalized = countryCode.trim().toUpperCase();
  if (!isFocusCountryCode(normalized)) throw new Error(`Unsupported focus country: ${countryCode}`);
  return COUNTRY_PACK_PROFILES[normalized];
}

/* ---------------- identity & mobile validation ---------------- */

export type IdentityKind = "national_id" | "iqama" | "civil_number" | "resident_card" | "unknown";

export interface IdentityValidation {
  ok: boolean;
  countryCode: FocusCountryCode;
  kind: IdentityKind;
  /** Masked form safe for display/storage (last 4 digits only). */
  masked: string | null;
  /** Embedded birthdate for Egyptian IDs when valid, else null. */
  birthDate: string | null;
  errorCode: string | null;
  /** Conservative-format caveat (Oman), else null. */
  note: string | null;
}

export function maskIdentityNumber(value: string): string {
  const digits = normalizeDigits(value).replace(/[\s-]/g, "");
  return digits.length <= 4 ? "***" : `***${digits.slice(-4)}`;
}

/**
 * Egypt: 14 digits, century digit 2/3, real embedded birthdate, and a
 * governorate-code sanity check (digits 8-9 in the known 01-35 / 88
 * ranges used on national ID cards). This is format validation only —
 * it does not verify the card with any authority.
 */
const EGYPT_GOVERNORATE_CODES = new Set([
  "01", "02", "03", "04", "11", "12", "13", "14", "15", "16", "17", "18", "19",
  "21", "22", "23", "24", "25", "26", "27", "28", "29", "31", "32", "33", "34", "35", "88",
]);

export function validateEgyptianNationalId(value: string): IdentityValidation {
  const digits = normalizeDigits(value).replace(/[\s-]/g, "");
  const base = { countryCode: "EG" as const, kind: "national_id" as const, note: null };
  if (!/^[23]\d{13}$/.test(digits)) {
    return { ...base, ok: false, masked: null, birthDate: null, errorCode: "egypt_national_id_invalid" };
  }
  const birthDate = nationalIdBirthDate(digits);
  if (!birthDate) {
    return { ...base, ok: false, masked: null, birthDate: null, errorCode: "egypt_national_id_birthdate_invalid" };
  }
  if (!EGYPT_GOVERNORATE_CODES.has(digits.slice(7, 9))) {
    return { ...base, ok: false, masked: null, birthDate, errorCode: "egypt_national_id_governorate_invalid" };
  }
  return { ...base, ok: true, masked: maskIdentityNumber(digits), birthDate, errorCode: null };
}

/**
 * Saudi: national ID (citizens) and Iqama (residents) are 10 digits;
 * national IDs start with 1, Iqama numbers start with 2. Format only.
 */
export function validateSaudiIdentity(value: string): IdentityValidation {
  const digits = normalizeDigits(value).replace(/[\s-]/g, "");
  if (!/^[12]\d{9}$/.test(digits)) {
    return {
      countryCode: "SA", kind: "unknown", ok: false, masked: null, birthDate: null,
      errorCode: "saudi_identity_invalid", note: null,
    };
  }
  return {
    countryCode: "SA",
    kind: digits.startsWith("1") ? "national_id" : "iqama",
    ok: true, masked: maskIdentityNumber(digits), birthDate: null, errorCode: null, note: null,
  };
}

/**
 * Oman: civil / resident numbers are commonly 8-9 digits. The exact
 * issuing format is not publicly specified in a way we can verify here,
 * so validation is deliberately conservative (digits + length only) and
 * the uncertainty is surfaced to the caller instead of invented rules.
 */
export function validateOmanIdentity(value: string): IdentityValidation {
  const digits = normalizeDigits(value).replace(/[\s-]/g, "");
  const note = "oman_identity_format_conservative_verify_locally";
  if (!/^\d{8,9}$/.test(digits)) {
    return {
      countryCode: "OM", kind: "unknown", ok: false, masked: null, birthDate: null,
      errorCode: "oman_identity_invalid", note,
    };
  }
  return {
    countryCode: "OM", kind: "civil_number", ok: true,
    masked: maskIdentityNumber(digits), birthDate: null, errorCode: null, note,
  };
}

export function validateIdentity(countryCode: FocusCountryCode, value: string): IdentityValidation {
  if (countryCode === "EG") return validateEgyptianNationalId(value);
  if (countryCode === "SA") return validateSaudiIdentity(value);
  return validateOmanIdentity(value);
}

/**
 * Mobile normalization per country. Returns the national format or null.
 * EG: 01[0125] + 8 digits. SA: 05 + 8 digits. OM: 7/9 + 7 digits
 * (mobile ranges; landlines starting 2 are not mobiles).
 */
export function normalizeMobile(countryCode: FocusCountryCode, value: string): string | null {
  if (countryCode === "EG") return normalizeEgyptianMobile(value);
  const profile = COUNTRY_PACK_PROFILES[countryCode];
  let digits = normalizeDigits(value).replace(/[\s()-]/g, "");
  const calling = profile.phoneCallingCode.slice(1);
  if (digits.startsWith(`+${calling}`)) digits = `0${digits.slice(calling.length + 1)}`;
  else if (digits.startsWith(`00${calling}`)) digits = `0${digits.slice(calling.length + 2)}`;
  else if (digits.startsWith(calling) && digits.length === calling.length + 9 && countryCode === "SA") {
    digits = `0${digits.slice(calling.length)}`;
  } else if (digits.startsWith(calling) && digits.length === calling.length + 8 && countryCode === "OM") {
    digits = digits.slice(calling.length);
  }
  if (countryCode === "SA") return /^05\d{8}$/.test(digits) ? digits : null;
  // Oman mobiles are 8 digits without a leading 0.
  const local = digits.startsWith("0") ? digits.slice(1) : digits;
  return /^[79]\d{7}$/.test(local) ? local : null;
}

/** Seller/buyer tax number format sanity (digits; length per country). */
export function validateTaxNumber(countryCode: FocusCountryCode, value: string): boolean {
  const digits = normalizeDigits(value).replace(/[\s-]/g, "");
  if (countryCode === "EG") return /^\d{9}$/.test(digits);
  if (countryCode === "SA") return /^3\d{14}$/.test(digits);
  // Oman VATIN format is not asserted beyond a conservative digit check.
  return /^\d{8,15}$/.test(digits);
}

/* ---------------- tax engine (minor-unit exact) ---------------- */

export type TaxTreatment = "standard" | "exempt" | "zero_rated" | "out_of_scope";

export interface TaxLineInput {
  description: string;
  quantity: number;
  /** Unit price; tax-inclusive or exclusive per the calculation mode. */
  unitPrice: number;
  treatment?: TaxTreatment;
  /** Overrides the country default rate for this line (percent). */
  vatRatePercent?: number;
}

export interface TaxLineResult {
  description: string;
  quantity: number;
  unitPrice: number;
  treatment: TaxTreatment;
  vatRatePercent: number;
  netAmount: number;
  taxAmount: number;
  grossAmount: number;
}

export interface TaxCalculation {
  countryCode: FocusCountryCode;
  currencyCode: string;
  currencyDecimals: number;
  pricesIncludeTax: boolean;
  lines: TaxLineResult[];
  subtotalNet: number;
  totalTax: number;
  totalGross: number;
  exemptNet: number;
  zeroRatedNet: number;
  defaultsRequireLocalVerification: true;
}

/** Round half-up to the currency's minor units (OMR = 3dp baisa). */
export function roundMoney(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function calculateTax(input: {
  countryCode: FocusCountryCode;
  lines: TaxLineInput[];
  pricesIncludeTax?: boolean;
  /** Branch-configured rate; defaults to the country default. */
  vatRatePercent?: number;
}): TaxCalculation {
  const profile = countryPackProfile(input.countryCode);
  const decimals = profile.currencyDecimals;
  const defaultRate = input.vatRatePercent ?? profile.defaultVatRatePercent;
  if (!Number.isFinite(defaultRate) || defaultRate < 0 || defaultRate > 100) {
    throw new Error("vat_rate_out_of_range");
  }
  if (!input.lines.length) throw new Error("tax_lines_required");
  const pricesIncludeTax = input.pricesIncludeTax ?? false;

  const lines: TaxLineResult[] = input.lines.map(line => {
    if (!line.description.trim()) throw new Error("tax_line_description_required");
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) throw new Error("tax_line_quantity_invalid");
    if (!Number.isFinite(line.unitPrice) || line.unitPrice < 0) throw new Error("tax_line_price_invalid");
    const treatment = line.treatment ?? "standard";
    const rate = treatment === "standard" ? (line.vatRatePercent ?? defaultRate) : 0;
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error("vat_rate_out_of_range");
    const extended = line.quantity * line.unitPrice;
    let net: number;
    let tax: number;
    if (pricesIncludeTax && rate > 0) {
      const gross = roundMoney(extended, decimals);
      net = roundMoney(gross / (1 + rate / 100), decimals);
      tax = roundMoney(gross - net, decimals);
      return {
        description: line.description, quantity: line.quantity, unitPrice: line.unitPrice,
        treatment, vatRatePercent: rate, netAmount: net, taxAmount: tax, grossAmount: gross,
      };
    }
    net = roundMoney(extended, decimals);
    tax = roundMoney(net * rate / 100, decimals);
    return {
      description: line.description, quantity: line.quantity, unitPrice: line.unitPrice,
      treatment, vatRatePercent: rate, netAmount: net, taxAmount: tax,
      grossAmount: roundMoney(net + tax, decimals),
    };
  });

  const sum = (pick: (line: TaxLineResult) => number) =>
    roundMoney(lines.reduce((total, line) => total + pick(line), 0), decimals);
  return {
    countryCode: input.countryCode,
    currencyCode: profile.currencyCode,
    currencyDecimals: decimals,
    pricesIncludeTax,
    lines,
    subtotalNet: sum(line => line.netAmount),
    totalTax: sum(line => line.taxAmount),
    totalGross: sum(line => line.grossAmount),
    exemptNet: sum(line => (line.treatment === "exempt" ? line.netAmount : 0)),
    zeroRatedNet: sum(line => (line.treatment === "zero_rated" ? line.netAmount : 0)),
    defaultsRequireLocalVerification: true,
  };
}

/* ---------------- e-invoice draft payloads (no submission) ---------------- */

export interface EInvoiceDraftInput {
  countryCode: FocusCountryCode;
  invoiceNumber: string;
  issuedAt: Date;
  sellerName: string;
  sellerTaxNumber: string;
  buyerName?: string;
  /** Raw buyer identity/tax number; validated + masked, never embedded raw in QR. */
  buyerId?: string;
  lines: TaxLineInput[];
  pricesIncludeTax?: boolean;
  vatRatePercent?: number;
}

export interface EInvoiceDraft {
  profile: "eta" | "zatca" | "ota";
  authority: string;
  countryCode: FocusCountryCode;
  credentialGate: "NOT_CONFIGURED";
  externalSubmission: "NOT_CONFIGURED";
  invoiceNumber: string;
  issuedAtIso: string;
  currencyCode: string;
  seller: { name: string; taxNumber: string };
  buyer: { name: string | null; idMasked: string | null };
  calculation: TaxCalculation;
  /** Authority-shaped JSON draft (local only, never submitted by Medora). */
  payload: Record<string, unknown>;
  /** ZATCA-style UBL 2.1 XML draft for SA; null for EG/OM. */
  payloadXml: string | null;
  /** Saudi simplified-invoice QR payload (TLV, base64) for SA; else null. */
  qrPayload: string | null;
}

function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/g, ch =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[ch] as string));
}

/** Base64 of raw bytes without Node Buffer (shared client/server). */
export function base64EncodeBytes(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += alphabet[a >> 2];
    out += alphabet[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)] : "=";
    out += i + 2 < bytes.length ? alphabet[c & 63] : "=";
  }
  return out;
}

/**
 * Saudi simplified tax invoice QR payload: TLV tags 1-5 (seller name,
 * VAT number, timestamp, total incl. VAT, VAT amount), base64-encoded.
 * This is the documented Phase-1 shape; generating it locally does not
 * register or submit anything with ZATCA.
 */
export function saudiQrTlvPayload(input: {
  sellerName: string;
  sellerTaxNumber: string;
  issuedAtIso: string;
  totalGross: string;
  totalTax: string;
}): string {
  const encoder = new TextEncoder();
  const fields = [input.sellerName, input.sellerTaxNumber, input.issuedAtIso, input.totalGross, input.totalTax];
  const bytes: number[] = [];
  fields.forEach((value, index) => {
    const encoded = encoder.encode(value);
    if (encoded.length > 255) throw new Error("qr_tlv_field_too_long");
    bytes.push(index + 1, encoded.length, ...encoded);
  });
  return base64EncodeBytes(new Uint8Array(bytes));
}

export function buildEInvoiceDraft(input: EInvoiceDraftInput): EInvoiceDraft {
  const profile = countryPackProfile(input.countryCode);
  if (!input.invoiceNumber.trim()) throw new Error("invoice_number_required");
  if (!input.sellerName.trim()) throw new Error("seller_name_required");
  if (!validateTaxNumber(input.countryCode, input.sellerTaxNumber)) {
    throw new Error("seller_tax_number_invalid_for_country");
  }
  const calculation = calculateTax({
    countryCode: input.countryCode, lines: input.lines,
    pricesIncludeTax: input.pricesIncludeTax, vatRatePercent: input.vatRatePercent,
  });
  const decimals = profile.currencyDecimals;
  const issuedAtIso = input.issuedAt.toISOString();
  const buyerIdMasked = input.buyerId ? maskIdentityNumber(input.buyerId) : null;
  const fmt = (value: number) => value.toFixed(decimals);

  let payload: Record<string, unknown>;
  let payloadXml: string | null = null;
  let qrPayload: string | null = null;

  if (input.countryCode === "EG") {
    // ETA-shaped document draft (issuer/receiver/invoiceLines). Local only.
    payload = {
      documentType: "I",
      documentTypeVersion: "1.0",
      dateTimeIssued: issuedAtIso,
      internalID: input.invoiceNumber,
      issuer: { type: "B", id: input.sellerTaxNumber, name: input.sellerName },
      receiver: { type: input.buyerId ? "B" : "P", id: buyerIdMasked, name: input.buyerName ?? null },
      invoiceLines: calculation.lines.map(line => ({
        description: line.description,
        quantity: line.quantity,
        unitValue: { currencySold: profile.currencyCode, amountEGP: fmt(line.unitPrice) },
        salesTotal: fmt(line.netAmount),
        total: fmt(line.grossAmount),
        taxableItems: [{
          taxType: "T1", amount: fmt(line.taxAmount), subType: "V009", rate: line.vatRatePercent,
        }],
      })),
      totalSalesAmount: fmt(calculation.subtotalNet),
      totalAmount: fmt(calculation.totalGross),
      _medora: { credentialGate: "NOT_CONFIGURED", externalSubmission: "NOT_CONFIGURED", draftOnly: true },
    };
  } else if (input.countryCode === "SA") {
    payload = {
      profile: "zatca-fatoora-draft",
      invoiceNumber: input.invoiceNumber,
      issueDateTime: issuedAtIso,
      invoiceTypeCode: "388",
      documentCurrencyCode: profile.currencyCode,
      seller: { name: input.sellerName, vatNumber: input.sellerTaxNumber },
      buyer: { name: input.buyerName ?? null, idMasked: buyerIdMasked },
      lines: calculation.lines.map((line, index) => ({
        id: index + 1, name: line.description, quantity: line.quantity,
        unitPrice: fmt(line.unitPrice), netAmount: fmt(line.netAmount),
        vatRatePercent: line.vatRatePercent, vatAmount: fmt(line.taxAmount),
        grossAmount: fmt(line.grossAmount),
      })),
      taxExclusiveAmount: fmt(calculation.subtotalNet),
      taxAmount: fmt(calculation.totalTax),
      taxInclusiveAmount: fmt(calculation.totalGross),
      _medora: { credentialGate: "NOT_CONFIGURED", externalSubmission: "NOT_CONFIGURED", draftOnly: true },
    };
    const lineXml = calculation.lines.map((line, index) => [
      "  <cac:InvoiceLine>",
      `    <cbc:ID>${index + 1}</cbc:ID>`,
      `    <cbc:InvoicedQuantity unitCode="PCE">${line.quantity}</cbc:InvoicedQuantity>`,
      `    <cbc:LineExtensionAmount currencyID="${profile.currencyCode}">${fmt(line.netAmount)}</cbc:LineExtensionAmount>`,
      "    <cac:TaxTotal>",
      `      <cbc:TaxAmount currencyID="${profile.currencyCode}">${fmt(line.taxAmount)}</cbc:TaxAmount>`,
      "    </cac:TaxTotal>",
      `    <cac:Item><cbc:Name>${escapeXml(line.description)}</cbc:Name></cac:Item>`,
      `    <cac:Price><cbc:PriceAmount currencyID="${profile.currencyCode}">${fmt(line.unitPrice)}</cbc:PriceAmount></cac:Price>`,
      "  </cac:InvoiceLine>",
    ].join("\n")).join("\n");
    payloadXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!-- Medora local draft only: NOT submitted to ZATCA. Credential gate NOT_CONFIGURED. -->',
      '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"',
      '  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"',
      '  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">',
      `  <cbc:ID>${escapeXml(input.invoiceNumber)}</cbc:ID>`,
      `  <cbc:IssueDate>${issuedAtIso.slice(0, 10)}</cbc:IssueDate>`,
      `  <cbc:IssueTime>${issuedAtIso.slice(11, 19)}</cbc:IssueTime>`,
      '  <cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>',
      `  <cbc:DocumentCurrencyCode>${profile.currencyCode}</cbc:DocumentCurrencyCode>`,
      "  <cac:AccountingSupplierParty><cac:Party>",
      `    <cac:PartyTaxScheme><cbc:CompanyID>${escapeXml(input.sellerTaxNumber)}</cbc:CompanyID>`,
      "      <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>",
      `    <cac:PartyLegalEntity><cbc:RegistrationName>${escapeXml(input.sellerName)}</cbc:RegistrationName></cac:PartyLegalEntity>`,
      "  </cac:Party></cac:AccountingSupplierParty>",
      "  <cac:TaxTotal>",
      `    <cbc:TaxAmount currencyID="${profile.currencyCode}">${fmt(calculation.totalTax)}</cbc:TaxAmount>`,
      "  </cac:TaxTotal>",
      "  <cac:LegalMonetaryTotal>",
      `    <cbc:TaxExclusiveAmount currencyID="${profile.currencyCode}">${fmt(calculation.subtotalNet)}</cbc:TaxExclusiveAmount>`,
      `    <cbc:TaxInclusiveAmount currencyID="${profile.currencyCode}">${fmt(calculation.totalGross)}</cbc:TaxInclusiveAmount>`,
      `    <cbc:PayableAmount currencyID="${profile.currencyCode}">${fmt(calculation.totalGross)}</cbc:PayableAmount>`,
      "  </cac:LegalMonetaryTotal>",
      lineXml,
      "</Invoice>",
    ].join("\n");
    qrPayload = saudiQrTlvPayload({
      sellerName: input.sellerName,
      sellerTaxNumber: input.sellerTaxNumber,
      issuedAtIso,
      totalGross: fmt(calculation.totalGross),
      totalTax: fmt(calculation.totalTax),
    });
  } else {
    payload = {
      profile: "ota-draft",
      invoiceNumber: input.invoiceNumber,
      issueDateTime: issuedAtIso,
      currencyCode: profile.currencyCode,
      seller: { name: input.sellerName, vatNumber: input.sellerTaxNumber },
      buyer: { name: input.buyerName ?? null, idMasked: buyerIdMasked },
      lines: calculation.lines.map(line => ({
        description: line.description, quantity: line.quantity,
        unitPrice: fmt(line.unitPrice), netAmount: fmt(line.netAmount),
        vatRatePercent: line.vatRatePercent, vatAmount: fmt(line.taxAmount),
        grossAmount: fmt(line.grossAmount),
      })),
      subtotalNet: fmt(calculation.subtotalNet),
      vatAmount: fmt(calculation.totalTax),
      totalGross: fmt(calculation.totalGross),
      _medora: { credentialGate: "NOT_CONFIGURED", externalSubmission: "NOT_CONFIGURED", draftOnly: true },
    };
  }

  return {
    profile: profile.eInvoiceProfile,
    authority: profile.eInvoiceAuthority,
    countryCode: input.countryCode,
    credentialGate: "NOT_CONFIGURED",
    externalSubmission: "NOT_CONFIGURED",
    invoiceNumber: input.invoiceNumber,
    issuedAtIso,
    currencyCode: profile.currencyCode,
    seller: { name: input.sellerName, taxNumber: input.sellerTaxNumber },
    buyer: { name: input.buyerName ?? null, idMasked: buyerIdMasked },
    calculation,
    payload,
    payloadXml,
    qrPayload,
  };
}

/* ---------------- e-invoice draft lifecycle (manual recording) ---------------- */

export const E_INVOICE_DRAFT_STATUSES = [
  "draft", "ready", "submitted_externally", "accepted", "rejected", "cancelled",
] as const;
export type EInvoiceDraftStatus = (typeof E_INVOICE_DRAFT_STATUSES)[number];

const E_INVOICE_TRANSITIONS: Record<EInvoiceDraftStatus, readonly EInvoiceDraftStatus[]> = {
  draft: ["ready", "cancelled"],
  ready: ["submitted_externally", "cancelled"],
  // submitted/accepted/rejected are MANUAL records of what staff did on
  // the authority portal; Medora itself never submits anything.
  submitted_externally: ["accepted", "rejected"],
  accepted: [],
  rejected: ["draft"],
  cancelled: [],
};

export function canTransitionEInvoiceDraft(from: string, to: string): boolean {
  return (E_INVOICE_TRANSITIONS[from as EInvoiceDraftStatus] ?? []).includes(to as EInvoiceDraftStatus);
}

/* ---------------- insurance payer templates & member IDs ---------------- */

export interface PayerTemplate {
  payerCode: string;
  payerNameAr: string;
  payerNameEn: string;
  payerType: "government" | "private" | "tpa";
  schemeCode: string;
  memberIdHintAr: string;
}

/**
 * Configurable payer-record templates only. Creating one does not
 * connect to UHIA, CHI/NPHIES or any payer; eligibility and claim
 * submission stay NOT_CONFIGURED.
 */
export const PAYER_TEMPLATES: Record<FocusCountryCode, readonly PayerTemplate[]> = {
  EG: [
    { payerCode: "EG-UHIA", payerNameAr: "الهيئة العامة للتأمين الصحي الشامل", payerNameEn: "Universal Health Insurance Authority", payerType: "government", schemeCode: "UHIA", memberIdHintAr: "رقم قومي أو رقم تأميني حسب بطاقة المستفيد" },
    { payerCode: "EG-PRIVATE", payerNameAr: "شركة تأمين طبي خاصة (قالب)", payerNameEn: "Private health insurer (template)", payerType: "private", schemeCode: "PRIVATE", memberIdHintAr: "رقم عضوية الشركة كما على الكارت" },
    { payerCode: "EG-TPA", payerNameAr: "شركة إدارة مطالبات TPA (قالب)", payerNameEn: "TPA (template)", payerType: "tpa", schemeCode: "TPA", memberIdHintAr: "رقم العضوية لدى شركة الإدارة" },
  ],
  SA: [
    { payerCode: "SA-CHI", payerNameAr: "مجلس الضمان الصحي", payerNameEn: "Council of Health Insurance", payerType: "government", schemeCode: "CHI", memberIdHintAr: "هوية وطنية أو إقامة (١٠ أرقام تبدأ ١ أو ٢)" },
    { payerCode: "SA-NPHIES", payerNameAr: "منصة نفيس للمطالبات (قالب سجل فقط)", payerNameEn: "NPHIES claims platform (record template only)", payerType: "government", schemeCode: "NPHIES", memberIdHintAr: "هوية وطنية أو إقامة ورقم بوليصة" },
    { payerCode: "SA-PRIVATE", payerNameAr: "شركة تأمين صحي خاصة (قالب)", payerNameEn: "Private health insurer (template)", payerType: "private", schemeCode: "PRIVATE", memberIdHintAr: "رقم العضوية كما على بطاقة التأمين" },
  ],
  OM: [
    { payerCode: "OM-GOV", payerNameAr: "جهة حكومية صحية (قالب)", payerNameEn: "Government health scheme (template)", payerType: "government", schemeCode: "GOV", memberIdHintAr: "الرقم المدني كما على البطاقة" },
    { payerCode: "OM-PRIVATE", payerNameAr: "شركة تأمين صحي خاصة (قالب)", payerNameEn: "Private health insurer (template)", payerType: "private", schemeCode: "PRIVATE", memberIdHintAr: "رقم العضوية كما على بطاقة التأمين" },
  ],
};

/**
 * Member-ID format validation per country. EG/SA accept the national
 * identity format or a payer membership number (6-20 alphanumerics);
 * OM accepts the conservative civil-number format or membership number.
 * Format only — no eligibility check exists or is implied.
 */
export function validateMemberId(countryCode: FocusCountryCode, value: string): { ok: boolean; masked: string | null; errorCode: string | null } {
  const trimmed = normalizeDigits(value).trim();
  if (!trimmed) return { ok: false, masked: null, errorCode: "member_id_required" };
  const identity = validateIdentity(countryCode, trimmed);
  if (identity.ok) return { ok: true, masked: identity.masked, errorCode: null };
  if (/^[A-Za-z0-9][A-Za-z0-9/_-]{5,19}$/.test(trimmed)) {
    return { ok: true, masked: maskIdentityNumber(trimmed.replace(/\D/g, "") || trimmed), errorCode: null };
  }
  return { ok: false, masked: null, errorCode: "member_id_format_invalid_for_country" };
}

/* ---------------- regulations checklist (draft pack templates) ---------------- */

export interface RegulationChecklistItem {
  ruleKey: string;
  titleAr: string;
  titleEn: string;
}

/**
 * Checklist seeded into a DRAFT compliance pack. Items start unverified;
 * the existing pack lifecycle (evidence + human approval) decides when
 * anything is approved. Medora never marks these verified automatically.
 */
export function regulationChecklist(countryCode: FocusCountryCode): RegulationChecklistItem[] {
  const profile = COUNTRY_PACK_PROFILES[countryCode];
  const common: RegulationChecklistItem[] = [
    { ruleKey: "facility_licensing", titleAr: "ترخيص المنشأة الصحية سارٍ وموثق", titleEn: "Valid documented facility licence" },
    { ruleKey: "data_protection", titleAr: `حماية البيانات: ${profile.dataProtectionLaw}`, titleEn: `Data protection: ${profile.dataProtectionLaw}` },
    { ruleKey: "e_invoicing", titleAr: `الفوترة الإلكترونية: ${profile.eInvoiceAuthority} (تسجيل يدوي، لا إرسال آلي)`, titleEn: `E-invoicing: ${profile.eInvoiceAuthority} (manual recording, no automatic submission)` },
    { ruleKey: "insurance_claims", titleAr: "قواعد التأمين والمطالبات المحلية موثقة", titleEn: "Local insurance and claims rules documented" },
    { ruleKey: "controlled_substances", titleAr: "الأدوية الخاضعة للرقابة: سجلات وتصاريح", titleEn: "Controlled substances: registers and permits" },
    { ruleKey: "staff_licensing", titleAr: "تراخيص مزاولة المهنة للعاملين سارية", titleEn: "Staff professional licences valid" },
    { ruleKey: "vat_registration", titleAr: "التسجيل الضريبي ونسبة الضريبة مؤكدة محلياً", titleEn: "Tax registration and VAT rate confirmed locally" },
  ];
  if (countryCode === "EG") {
    common.push(
      { ruleKey: "eg_eda_pharmacy", titleAr: "متطلبات هيئة الدواء المصرية للصيدليات", titleEn: "Egyptian Drug Authority pharmacy requirements" },
      { ruleKey: "eg_gahar", titleAr: "جاهزية اعتماد GAHAR إن انطبقت", titleEn: "GAHAR accreditation readiness if applicable" },
    );
  } else if (countryCode === "SA") {
    common.push(
      { ruleKey: "sa_sfda", titleAr: "متطلبات هيئة الغذاء والدواء SFDA", titleEn: "SFDA requirements" },
      { ruleKey: "sa_chi_accreditation", titleAr: "اعتماد مقدم الخدمة لدى الضمان الصحي", titleEn: "CHI provider accreditation" },
    );
  } else {
    common.push(
      { ruleKey: "om_moh", titleAr: "متطلبات وزارة الصحة العُمانية", titleEn: "Oman Ministry of Health requirements" },
      { ruleKey: "om_dhamani", titleAr: "متطلبات التأمين الصحي (ضماني) إن انطبقت", titleEn: "Dhamani health insurance requirements if applicable" },
    );
  }
  return common;
}
