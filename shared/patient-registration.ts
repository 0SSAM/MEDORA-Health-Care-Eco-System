/**
 * Shared patient-registration validation (Phase 3).
 *
 * Used identically by the registration form (client) and the
 * egyptHealthcare.createPatient / patients procedures (server) so the
 * Arabic/English UI can never accept what the server would reject.
 * Validators return stable error *codes*; the UI localizes them and the
 * server rejects with the same code in the message. No I/O, no secrets.
 */

export type PatientSex = "female" | "male" | "intersex" | "unknown";
export type PatientConsentStatus = "pending" | "granted";

export interface PatientRegistrationInput {
  localMedicalRecordNumber: string;
  fullName: string;
  dateOfBirth?: string;
  sex: PatientSex;
  nationalId?: string;
  phone?: string;
  consentStatus: PatientConsentStatus;
}

export type PatientRegistrationErrorCode =
  | "mrn_required"
  | "mrn_invalid"
  | "full_name_required"
  | "full_name_too_short"
  | "full_name_invalid_characters"
  | "date_of_birth_invalid"
  | "date_of_birth_future"
  | "national_id_invalid"
  | "national_id_birthdate_mismatch"
  | "phone_invalid";

export interface PatientRegistrationValidation {
  ok: boolean;
  errors: Partial<Record<"localMedicalRecordNumber" | "fullName" | "dateOfBirth" | "nationalId" | "phone", PatientRegistrationErrorCode>>;
  /** Normalized values, present only for fields that validated. */
  value: PatientRegistrationInput;
}

/** Arabic-Indic (٠١٢٣) and Extended Arabic-Indic (۰۱۲۳) digits -> ASCII. */
export function normalizeDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

export function normalizePatientName(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Case/diacritic-insensitive fold for server-side name search matching. */
export function foldPatientSearchText(value: string): string {
  return normalizeDigits(value)
    .normalize("NFKD")
    .replace(/[ً-ٰٟ]/g, "") // Arabic harakat / tanwin
    .replace(/[إأآا]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[̀-ͯ]/g, "") // Latin combining marks
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Folded search tokens: "  أحمد   علي " -> ["احمد", "علي"]. */
export function patientSearchTokens(search: string): string[] {
  return foldPatientSearchText(search).split(/\s+/).filter(token => token.length > 0);
}

/**
 * Tokenized patient search: a patient matches when EVERY search token is
 * included in the folded full name or in the (uppercased) medical record
 * number, so "ahmed hassan", "hassan ahmed", and "ahmed MRN-1001" all match
 * the same record regardless of word order. An empty search matches everyone.
 */
export function matchesPatientSearch(
  fullName: string | null | undefined,
  localMedicalRecordNumber: string,
  search: string,
): boolean {
  const tokens = patientSearchTokens(search);
  if (tokens.length === 0) return true;
  const foldedName = fullName ? foldPatientSearchText(fullName) : "";
  const mrnUpper = localMedicalRecordNumber.toUpperCase();
  return tokens.every(token => foldedName.includes(token) || mrnUpper.includes(token.toUpperCase()));
}

const MRN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_-]{1,79}$/;
// Arabic or Latin letters, spaces, hyphen, apostrophe, period (initials).
const NAME_PATTERN = /^[\p{L}][\p{L}\s.'-]*$/u;

function isRealIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
}

/** Birthdate embedded in an Egyptian national ID (century digit 2=1900s, 3=2000s), or null. */
export function nationalIdBirthDate(nationalId: string): string | null {
  const digits = normalizeDigits(nationalId).replace(/[\s-]/g, "");
  if (!/^[23]\d{13}$/.test(digits)) return null;
  const century = digits[0] === "2" ? "19" : "20";
  const iso = `${century}${digits.slice(1, 3)}-${digits.slice(3, 5)}-${digits.slice(5, 7)}`;
  return isRealIsoDate(iso) ? iso : null;
}

export function normalizeEgyptianMobile(value: string): string | null {
  const digits = normalizeDigits(value).replace(/[\s()-]/g, "");
  const local = digits.startsWith("+20") ? `0${digits.slice(3)}`
    : digits.startsWith("0020") ? `0${digits.slice(4)}`
    : digits.startsWith("20") && digits.length === 12 ? `0${digits.slice(2)}`
    : digits;
  return /^01[0125]\d{8}$/.test(local) ? local : null;
}

export function validatePatientRegistration(
  raw: Partial<PatientRegistrationInput> & Record<string, unknown>,
  today: string = new Date().toISOString().slice(0, 10),
): PatientRegistrationValidation {
  const errors: PatientRegistrationValidation["errors"] = {};

  const localMedicalRecordNumber = typeof raw.localMedicalRecordNumber === "string"
    ? normalizeDigits(raw.localMedicalRecordNumber).trim().toUpperCase() : "";
  if (!localMedicalRecordNumber) errors.localMedicalRecordNumber = "mrn_required";
  else if (!MRN_PATTERN.test(localMedicalRecordNumber)) errors.localMedicalRecordNumber = "mrn_invalid";

  const fullName = typeof raw.fullName === "string" ? normalizePatientName(raw.fullName) : "";
  if (!fullName) errors.fullName = "full_name_required";
  else if (fullName.length > 200 || !NAME_PATTERN.test(fullName)) errors.fullName = "full_name_invalid_characters";
  else if (fullName.split(" ").filter(word => word.length >= 2).length < 2 || fullName.replace(/\s/g, "").length < 5) {
    errors.fullName = "full_name_too_short";
  }

  const dateOfBirthRaw = typeof raw.dateOfBirth === "string" ? normalizeDigits(raw.dateOfBirth).trim() : "";
  let dateOfBirth: string | undefined;
  if (dateOfBirthRaw) {
    if (!isRealIsoDate(dateOfBirthRaw) || dateOfBirthRaw < "1900-01-01") errors.dateOfBirth = "date_of_birth_invalid";
    else if (dateOfBirthRaw > today) errors.dateOfBirth = "date_of_birth_future";
    else dateOfBirth = dateOfBirthRaw;
  }

  const nationalIdRaw = typeof raw.nationalId === "string" ? normalizeDigits(raw.nationalId).replace(/[\s-]/g, "") : "";
  let nationalId: string | undefined;
  if (nationalIdRaw) {
    const embedded = nationalIdBirthDate(nationalIdRaw);
    if (!embedded) errors.nationalId = "national_id_invalid";
    else if (dateOfBirth && embedded !== dateOfBirth) errors.nationalId = "national_id_birthdate_mismatch";
    else nationalId = nationalIdRaw;
  }

  const phoneRaw = typeof raw.phone === "string" ? raw.phone.trim() : "";
  let phone: string | undefined;
  if (phoneRaw) {
    const normalized = normalizeEgyptianMobile(phoneRaw);
    if (!normalized) errors.phone = "phone_invalid";
    else phone = normalized;
  }

  const sex: PatientSex = raw.sex === "female" || raw.sex === "male" || raw.sex === "intersex" ? raw.sex : "unknown";
  const consentStatus: PatientConsentStatus = raw.consentStatus === "granted" ? "granted" : "pending";

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    value: { localMedicalRecordNumber, fullName, dateOfBirth, sex, nationalId, phone, consentStatus },
  };
}

export const PATIENT_REGISTRATION_MESSAGES: Record<"ar" | "en", Record<PatientRegistrationErrorCode, string>> = {
  ar: {
    mrn_required: "رقم الملف الطبي مطلوب.",
    mrn_invalid: "رقم الملف الطبي: حروف وأرقام و / _ - فقط، من حرفين إلى ٨٠.",
    full_name_required: "اسم المريض الكامل مطلوب.",
    full_name_too_short: "أدخل الاسم الكامل (اسمان على الأقل كما في بطاقة الرقم القومي).",
    full_name_invalid_characters: "الاسم يقبل حروفاً عربية أو إنجليزية ومسافات فقط.",
    date_of_birth_invalid: "تاريخ الميلاد غير صحيح.",
    date_of_birth_future: "تاريخ الميلاد لا يمكن أن يكون في المستقبل.",
    national_id_invalid: "الرقم القومي المصري ١٤ رقماً ويبدأ بـ ٢ أو ٣ مع تاريخ ميلاد صحيح.",
    national_id_birthdate_mismatch: "تاريخ الميلاد لا يطابق التاريخ داخل الرقم القومي.",
    phone_invalid: "رقم موبايل مصري صحيح يبدأ بـ ٠١٠ أو ٠١١ أو ٠١٢ أو ٠١٥.",
  },
  en: {
    mrn_required: "Medical record number is required.",
    mrn_invalid: "Medical record number: letters, digits, / _ - only, 2-80 characters.",
    full_name_required: "Patient full name is required.",
    full_name_too_short: "Enter the full name (at least two names, as on the national ID card).",
    full_name_invalid_characters: "Name may contain Arabic or Latin letters and spaces only.",
    date_of_birth_invalid: "Date of birth is not a valid date.",
    date_of_birth_future: "Date of birth cannot be in the future.",
    national_id_invalid: "Egyptian national ID is 14 digits starting with 2 or 3 with a valid embedded birthdate.",
    national_id_birthdate_mismatch: "Date of birth does not match the birthdate inside the national ID.",
    phone_invalid: "Enter a valid Egyptian mobile starting 010, 011, 012, or 015.",
  },
};
