import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { appRouter } from "./routers";
import { BACKUP_CORE_TABLES } from "./backup/encrypted-backup";

const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

describe("hospital operations contract (0068)", () => {
  it("exposes triage, vitals/MAR and facility procedures", () => {
    for (const name of [
      "hospitalOps.summary", "hospitalOps.triageQueue", "hospitalOps.registerTriage",
      "hospitalOps.transitionTriage", "hospitalOps.recordVitals", "hospitalOps.vitalsTrend",
      "hospitalOps.scheduleMarDose", "hospitalOps.marList", "hospitalOps.resolveMarDose",
      "hospitalOps.assets", "hospitalOps.createAsset", "hospitalOps.transitionAsset",
      "hospitalOps.maintenanceTickets", "hospitalOps.createMaintenanceTicket",
      "hospitalOps.transitionMaintenanceTicket", "hospitalOps.coldChainUnits",
      "hospitalOps.createColdChainUnit", "hospitalOps.recordTemperature",
      "hospitalOps.coldChainLogs", "hospitalOps.acknowledgeExcursion",
      "hospitalOps.wasteLogs", "hospitalOps.createWasteLog", "hospitalOps.transitionWasteLog",
      "hospitalOps.credentials", "hospitalOps.createCredential", "hospitalOps.deactivateCredential",
    ]) {
      expect(appRouter._def.procedures, name).toHaveProperty(name);
    }
  });

  it("migration 0068 creates the nine hospital tables, TiDB-safe", async () => {
    const sql = await read("../drizzle/0068_hospital_operations.sql");
    for (const table of [
      "emergency_triage_cases", "clinical_vital_observations",
      "medication_administration_records", "facility_assets",
      "facility_maintenance_tickets", "cold_chain_units",
      "cold_chain_temperature_logs", "medical_waste_logs", "staff_credentials",
    ]) {
      expect(sql, table).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(sql).not.toMatch(/CREATE TRIGGER/i);
    const journal = JSON.parse(await read("../drizzle/meta/_journal.json")) as {
      entries: Array<{ tag: string }>;
    };
    expect(journal.entries.map(entry => entry.tag)).toContain("0068_hospital_operations");
  });

  it("router enforces role+org+branch scope, encryption, audit, idempotency, concurrency", async () => {
    const source = await read("./routers/hospital-operations.ts");
    expect(source).toContain("canUseHospitalOps");
    expect(source).toContain("HOSPITAL_CLINICAL_WRITER_ORG_ROLES");
    expect(source).toContain("Branch access denied");
    expect(source).toContain("encryptClinical(input.chiefComplaint)");
    expect(source).toContain("chiefComplaintEncrypted");
    expect(source).toContain("five_rights_confirmation_required");
    expect(source).toContain("abnormalVitalFlags");
    expect(source).toContain("isColdChainExcursion");
    expect(source).toContain("credentialNumberMasked");
    // Audit rows never carry PHI: only action + entity id are written.
    expect(source).not.toContain("chiefComplaint: input.chiefComplaint,");
    expect(source).toContain("changed concurrently");
    expect(source).toContain("Idempotency key already used in another scope");
  });
});

describe("country packs EG/SA/OM contract (0069)", () => {
  it("exposes country-pack procedures", () => {
    for (const name of [
      "countryPacks.profiles", "countryPacks.validateIdentity",
      "countryPacks.regulationChecklist", "countryPacks.branchCountry",
      "countryPacks.saveTaxSettings", "countryPacks.upsertProductTaxTreatment",
      "countryPacks.productTaxTreatments", "countryPacks.calculateTax",
      "countryPacks.createEInvoiceDraft", "countryPacks.eInvoiceDrafts",
      "countryPacks.transitionEInvoiceDraft", "countryPacks.taxSummary",
      "countryPacks.payerProfiles", "countryPacks.upsertPayerProfile",
      "countryPacks.seedCountryPack",
    ]) {
      expect(appRouter._def.procedures, name).toHaveProperty(name);
    }
  });

  it("migration 0069 creates the four country tables with 3dp money", async () => {
    const sql = await read("../drizzle/0069_country_packs_eg_sa_om.sql");
    for (const table of [
      "country_tax_settings", "product_tax_treatments",
      "e_invoice_drafts", "country_payer_profiles",
    ]) {
      expect(sql, table).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(sql).toContain("DECIMAL(14,3)");
    expect(sql).toContain("'not_configured'");
    expect(sql).not.toMatch(/CREATE TRIGGER/i);
    const journal = JSON.parse(await read("../drizzle/meta/_journal.json")) as {
      entries: Array<{ tag: string }>;
    };
    expect(journal.entries.map(entry => entry.tag)).toContain("0069_country_packs_eg_sa_om");
  });

  it("keeps every external gate NOT_CONFIGURED and never calls an authority", async () => {
    const routerSource = await read("./routers/country-packs.ts");
    const sharedSource = await read("../shared/country-packs.ts");
    expect(routerSource).toContain('credentialGate: "NOT_CONFIGURED"');
    expect(routerSource).toContain('externalSubmission: "NOT_CONFIGURED"');
    expect(routerSource).toContain("manual_external_reference_required");
    expect(routerSource).toContain("verifiedLocally: false");
    expect(sharedSource).toContain("defaultsRequireLocalVerification: true");
    for (const source of [routerSource, sharedSource]) {
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    }
    // Draft compliance pack seeding never approves or verifies.
    expect(routerSource).toContain('status: "draft"');
    expect(routerSource).not.toContain('status: "approved"');
  });

  it("backup covers all thirteen new tables (165 total)", () => {
    const names = BACKUP_CORE_TABLES.map(spec => spec.name);
    expect(names).toHaveLength(165);
    for (const name of [
      "emergencyTriageCases", "clinicalVitalObservations", "medicationAdministrationRecords",
      "facilityAssets", "facilityMaintenanceTickets", "coldChainUnits",
      "coldChainTemperatureLogs", "medicalWasteLogs", "staffCredentials",
      "countryTaxSettings", "productTaxTreatments", "eInvoiceDrafts", "countryPayerProfiles",
    ]) {
      expect(names, name).toContain(name);
    }
  });
});

describe("hospital + country UI contract", () => {
  it("registers modules in Home nav/search/groups/roles and routing/i18n", async () => {
    const home = await read("../client/src/pages/Home.tsx");
    for (const id of ["emergencyTriage", "clinicalCare", "facilityOps", "countryPacks"]) {
      expect(home, id).toContain(`id: "${id}"`);
      expect(home, id).toContain(`${id}: ["admin", "manager", "pharmacist"]`);
    }
    expect(home).toContain("HospitalOperationsWorkspace");
    expect(home).toContain("CountryPacksWorkspace");
    expect(home).toContain("طوارئ فرز");
    expect(home).toContain("zatca");
    const routing = await read("../client/src/lib/workspaceRouting.ts");
    for (const id of ["emergencyTriage", "clinicalCare", "facilityOps", "countryPacks"]) {
      expect(routing, id).toContain(`"${id}"`);
    }
    const i18n = await read("../client/src/contexts/LocalizationContext.tsx");
    expect(i18n).toContain('"home.module.emergencyTriage": "الطوارئ والفرز"');
    expect(i18n).toContain('"home.module.countryPacks": "Egypt, Saudi & Oman"');
  });

  it("workspaces carry the honesty boundaries in Arabic and English", async () => {
    const hospital = await read("../client/src/components/HospitalOperationsWorkspace.tsx");
    expect(hospital).toContain("لا يشخص ولا يصف علاجاً");
    expect(hospital).toContain("five-rights");
    expect(hospital).toContain("hospitalOps.registerTriage");
    expect(hospital).toContain("hospitalOps.recordTemperature");
    const country = await read("../client/src/components/CountryPacksWorkspace.tsx");
    expect(country).toContain("لا يوجد أي إرسال آلي");
    expect(country).toContain("NOT_CONFIGURED");
    expect(country).toContain("countryPacks.createEInvoiceDraft");
    expect(country).toContain("countryPacks.seedCountryPack");
  });
});
