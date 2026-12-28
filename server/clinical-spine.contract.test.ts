import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { appRouter } from "./routers";

const routerSource = () => readFile(new URL("./routers/egypt-healthcare.ts", import.meta.url), "utf8");

describe("Phase 4 clinical spine contract", () => {
  it("exposes result-entry and referral procedures alongside orders", () => {
    expect(appRouter._def.procedures).toHaveProperty("egyptHealthcare.createClinicalOrder");
    expect(appRouter._def.procedures).toHaveProperty("egyptHealthcare.recordClinicalOrderResult");
    expect(appRouter._def.procedures).toHaveProperty("egyptHealthcare.createReferral");
    expect(appRouter._def.procedures).toHaveProperty("egyptHealthcare.referrals");
    expect(appRouter._def.procedures).toHaveProperty("egyptHealthcare.clinicalOrders");
    expect(appRouter._def.procedures).toHaveProperty("egyptHealthcare.clinicalOrderResult");
  });

  it("creates the visit/encounter atomically at check-in, linked to patient, branch, and provider", async () => {
    const source = await routerSource();
    const checkIn = source.slice(source.indexOf("checkInAppointment:"), source.indexOf("completeAppointment:"));
    expect(checkIn).toContain("await assertAppointmentWriter");
    expect(checkIn).toContain("db.transaction");
    expect(checkIn).toContain("tx.insert(healthcareEncounters)");
    expect(checkIn).toContain("patientId: appointment[0].patientId");
    expect(checkIn).toContain("appointmentId: input.appointmentId");
    expect(checkIn).toContain('status: "arrived"');
    expect(checkIn).toContain("attendingUserId");
    expect(checkIn).toContain("appointment[0].clinicianUserId");
    expect(checkIn).toContain('action: "healthcare_encounter_created"');
    expect(checkIn).toContain("encounterId: checkedIn.encounterId");
  });

  it("gates ordering, result entry, and referrals by clinical role and open encounter", async () => {
    const source = await routerSource();
    const order = source.slice(source.indexOf("createClinicalOrder:"), source.indexOf("recordClinicalOrderResult:"));
    expect(order).toContain("canPlaceClinicalOrder");
    expect(order).toContain("loadOpenEncounterInScope");
    expect(order).toContain("patientId: encounter.patientId");
    expect(order).toContain('action: "healthcare_clinical_order_created"');

    const result = source.slice(source.indexOf("recordClinicalOrderResult:"), source.indexOf("createReferral:"));
    expect(result).toContain("canRecordClinicalResult");
    expect(result).toContain("isResultableOrderType");
    expect(result).toContain("canRecordResultForOrderStatus");
    expect(result).toContain("encryptPatientValue(input.result)");
    expect(result).toContain('status: "resulted"');
    expect(result).toContain("resultedByUserId: ctx.user.id");
    expect(result).toContain('action: "healthcare_clinical_order_resulted"');

    const referral = source.slice(source.indexOf("createReferral:"), source.indexOf("createPayerContract:"));
    expect(referral).toContain("canCreateReferral");
    expect(referral).toContain("isValidReferralTargetBranch");
    expect(referral).toContain("loadOpenEncounterInScope");
    expect(referral).toContain("encryptPatientValue(input.reason)");
    expect(referral).toContain('action: "healthcare_referral_created"');
  });

  it("gates decrypted result viewing by role, audits every view, and keeps ciphertext out of the list", async () => {
    const source = await routerSource();
    const list = source.slice(source.indexOf("clinicalOrders:"), source.indexOf("clinicalOrderResult:"));
    expect(list).not.toContain("resultEncrypted");

    const view = source.slice(source.indexOf("clinicalOrderResult:"), source.indexOf("payerContracts:"));
    expect(view).toContain("canViewClinicalResult");
    expect(view).toContain('"Clinical result view permission denied"');
    expect(view).toContain("isResultableOrderType");
    expect(view).toContain("canViewResultForOrderStatus");
    expect(view).toContain("decryptPatientValue(order[0].resultEncrypted)");
    expect(view).toContain('action: "healthcare_clinical_order_result_viewed"');
    expect(view).toContain('entityType: "healthcare_clinical_order"');
  });

  it("ships a TiDB-safe single-statement migration registered in the journal", async () => {
    const sql = await readFile(new URL("../drizzle/0063_clinical_spine.sql", import.meta.url), "utf8");
    expect(sql).toContain("ALTER TABLE `healthcare_encounters` ADD `appointmentId` int");
    expect(sql).toContain("CREATE UNIQUE INDEX `healthcare_encounters_appointment_idx`");
    expect(sql).toContain("ALTER TABLE `healthcare_clinical_orders` ADD `resultedByUserId` int");
    expect(sql).toContain("ALTER TABLE `healthcare_clinical_orders` ADD `resultedAt` timestamp");
    const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(journal.entries).toContainEqual(expect.objectContaining({ idx: 63, tag: "0063_clinical_spine" }));
  });

  it("wires the bilingual clinical-spine UI to the new procedures", async () => {
    const ui = await readFile(new URL("../client/src/components/EgyptHealthcareWorkspace.tsx", import.meta.url), "utf8");
    expect(ui).toContain("trpc.egyptHealthcare.createClinicalOrder.useMutation");
    expect(ui).toContain("trpc.egyptHealthcare.recordClinicalOrderResult.useMutation");
    expect(ui).toContain("trpc.egyptHealthcare.createReferral.useMutation");
    expect(ui).toContain("trpc.egyptHealthcare.clinicalOrders.useQuery");
    expect(ui).toContain("trpc.egyptHealthcare.clinicalOrderResult");
    expect(ui).toContain("trpc.egyptHealthcare.referrals.useQuery");
    expect(ui).toContain("الزيارات وطلبات المختبر والأشعة والإحالات");
    expect(ui).toContain("Visits, lab/radiology orders, and referrals");
    expect(ui).toContain("openEncounters");
  });
});
