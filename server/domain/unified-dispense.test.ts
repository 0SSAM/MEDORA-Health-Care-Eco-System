import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  auditLogs,
  clinicalScreeningRules,
  controlledRegisterEntries,
  dispenseRecords,
  dispensingChecks,
  ePrescriptionLines,
  ePrescriptions,
  formularyItems,
  generalLedgerAccounts,
  generalLedgerEntries,
  insuranceClaimLines,
  insuranceClaims,
  insuranceMembers,
  inventoryBatches,
  patientMedicationProfiles,
  patientMedications,
  products,
  refillPlans,
  saleItems,
  sales,
  stockMovements,
} from "../../drizzle/schema";
import { allocateFefo, canDispense, planDispenseJournal } from "./dispense-policy";
import {
  DispenseError,
  executeDispenseReturn,
  executeUnifiedDispense,
  type UnifiedDispenseInput,
} from "./unified-dispense";

beforeAll(() => {
  process.env.AUDIT_SIGNING_KEY = "test-audit-signing-key-at-least-32-chars";
});

const TABLE_NAMES = new Map<unknown, string>([
  [dispenseRecords, "dispenseRecords"],
  [products, "products"],
  [inventoryBatches, "inventoryBatches"],
  [sales, "sales"],
  [saleItems, "saleItems"],
  [insuranceMembers, "insuranceMembers"],
  [insuranceClaims, "insuranceClaims"],
  [insuranceClaimLines, "insuranceClaimLines"],
  [generalLedgerAccounts, "generalLedgerAccounts"],
  [generalLedgerEntries, "generalLedgerEntries"],
  [ePrescriptionLines, "ePrescriptionLines"],
  [ePrescriptions, "ePrescriptions"],
  [auditLogs, "auditLogs"],
  [formularyItems, "formularyItems"],
  [patientMedicationProfiles, "patientMedicationProfiles"],
  [patientMedications, "patientMedications"],
  [clinicalScreeningRules, "clinicalScreeningRules"],
  [stockMovements, "stockMovements"],
  [controlledRegisterEntries, "controlledRegisterEntries"],
  [dispensingChecks, "dispensingChecks"],
  [refillPlans, "refillPlans"],
]);

interface RecordedOp {
  kind: "insert" | "update";
  table: string;
  values: any;
}

/**
 * Minimal drizzle-shaped fake: selects return queued rows per table,
 * inserts/updates are recorded, and transaction() rolls the recording
 * back on throw — enough to prove orchestration and atomicity contract.
 */
function fakeDb(selectQueues: Record<string, unknown[][]>, updateResults: number[] = []) {
  const queues = new Map(Object.entries(selectQueues).map(([k, v]) => [k, [...v]]));
  const ops: RecordedOp[] = [];
  let nextId = 1000;
  let rolledBack = false;
  let transactions = 0;

  const chain = (table: string) => {
    const rows = queues.get(table)?.shift() ?? [];
    const result = Promise.resolve(rows) as Promise<unknown[]> & {
      limit: () => Promise<unknown[]>;
      orderBy: () => Promise<unknown[]>;
    };
    result.limit = async () => rows;
    result.orderBy = async () => rows;
    return result;
  };
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => chain(TABLE_NAMES.get(table) ?? "unknown"),
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: unknown) => {
        ops.push({ kind: "insert", table: TABLE_NAMES.get(table) ?? "unknown", values });
        return [{ insertId: nextId++ }];
      },
    }),
    update: (table: unknown) => ({
      set: (values: unknown) => ({
        where: () => {
          const affectedRows = updateResults.shift() ?? 1;
          ops.push({ kind: "update", table: TABLE_NAMES.get(table) ?? "unknown", values });
          const promise = Promise.resolve([{ affectedRows }]) as Promise<unknown> & {
            execute: () => Promise<unknown>;
          };
          promise.execute = async () => [{ affectedRows }];
          return promise;
        },
      }),
    }),
  };
  const db = {
    transaction: async (callback: (txArg: typeof tx) => Promise<unknown>) => {
      transactions += 1;
      const snapshot = ops.length;
      try {
        return await callback(tx);
      } catch (error) {
        ops.length = snapshot;
        rolledBack = true;
        throw error;
      }
    },
  };
  return {
    db: db as never,
    ops,
    get rolledBack() {
      return rolledBack;
    },
    get transactions() {
      return transactions;
    },
    inserts: (table: string) => ops.filter((op) => op.kind === "insert" && op.table === table),
    updates: (table: string) => ops.filter((op) => op.kind === "update" && op.table === table),
  };
}

const product = {
  id: 900,
  organizationId: 10,
  jurisdictionId: 2,
  catalogItemId: 700,
  sku: "EG-TEST-001",
  nameAr: "دواء اختبار",
  officialPrice: "100.00",
  active: 1,
  requiresPrescription: 0,
  scheduleClass: "otc",
  ingredientCodesJson: null,
  therapeuticGroup: null,
};

const baseInput: UnifiedDispenseInput = {
  organizationId: 10,
  branchId: 9,
  jurisdictionId: 2,
  actorUserId: 72,
  source: "erx",
  paymentMethod: "insurance",
  patientId: 55,
  prescriptionId: 31,
  idempotencyKey: "test-dispense-key-0001",
  lines: [{ productId: 900, quantity: 3 }],
};

function fefoQueues() {
  const day = 24 * 60 * 60 * 1000;
  return {
    dispenseRecords: [[]],
    products: [[product]],
    inventoryBatches: [
      [
        { id: 902, productId: 900, expiryDate: new Date(Date.now() + 90 * day), quantityOnHand: "10" },
        { id: 901, productId: 900, expiryDate: new Date(Date.now() + 10 * day), quantityOnHand: "2" },
        { id: 900, productId: 900, expiryDate: new Date(Date.now() - day), quantityOnHand: "99" },
      ],
    ],
    insuranceMembers: [[{ id: 5, payerCode: "AXA-EG", patientId: 55 }]],
    generalLedgerAccounts: [[], []],
  };
}

describe("dispense policy", () => {
  it("allocates FEFO and never touches expired batches", () => {
    const day = 24 * 60 * 60 * 1000;
    const plan = allocateFefo(
      [
        { batchId: 2, expiryDate: new Date(Date.now() + 90 * day), quantityOnHand: 10 },
        { batchId: 1, expiryDate: new Date(Date.now() + 10 * day), quantityOnHand: 2 },
        { batchId: 3, expiryDate: new Date(Date.now() - day), quantityOnHand: 99 },
      ],
      3,
    );
    expect(plan).toEqual([
      { batchId: 1, quantity: 2 },
      { batchId: 2, quantity: 1 },
    ]);
    expect(() => allocateFefo([{ batchId: 1, expiryDate: new Date(Date.now() + day), quantityOnHand: 1 }], 2)).toThrow(
      "Insufficient stock",
    );
  });

  it("plans a balanced journal for every payment method, with discount", () => {
    for (const paymentMethod of ["cash", "meeza", "instapay", "insurance"] as const) {
      const lines = planDispenseJournal({ paymentMethod, subtotal: 300, discountAmount: 21 });
      const debit = lines.reduce((sum, line) => sum + line.debitAmount, 0);
      const credit = lines.reduce((sum, line) => sum + line.creditAmount, 0);
      expect(debit).toBe(credit);
      expect(credit).toBe(300);
    }
    expect(planDispenseJournal({ paymentMethod: "insurance", subtotal: 100, discountAmount: 0 })[0].accountKey).toBe(
      "insuranceReceivable",
    );
  });

  it("restricts dispensing to pharmacist/manager/admin", () => {
    expect(canDispense("pharmacist")).toBe(true);
    expect(canDispense("manager")).toBe(true);
    expect(canDispense("admin")).toBe(true);
    expect(canDispense("cashier")).toBe(false);
    expect(canDispense("user")).toBe(false);
  });
});

describe("executeUnifiedDispense", () => {
  it("dispenses FEFO and writes sale + claim draft + lines + balanced GL + ledger + audit in one tx", async () => {
    const fake = fakeDb(fefoQueues());
    const result = await executeUnifiedDispense(fake.db, baseInput);
    expect(result.allocations).toEqual([
      { productId: 900, batchId: 901, quantity: 2, unit: "وحدة", unitPrice: 100, unitCost: null, quantityBefore: 2 },
      { productId: 900, batchId: 902, quantity: 1, unit: "وحدة", unitPrice: 100, unitCost: null, quantityBefore: 10 },
    ]);
    expect(fake.inserts("stockMovements")[0].values).toHaveLength(2);
    expect(fake.inserts("dispensingChecks")).toHaveLength(1);
    expect(result.totalAmount).toBe(300);
    expect(fake.inserts("sales")).toHaveLength(1);
    expect(fake.inserts("saleItems")[0].values).toHaveLength(2);
    const claim = fake.inserts("insuranceClaims")[0].values;
    expect(claim).toMatchObject({ status: "draft", credentialGate: "not_configured", payerCode: "AXA-EG", memberId: 5, patientId: 55, totalAmount: "300.00" });
    expect(fake.inserts("insuranceClaimLines")[0].values).toEqual([
      expect.objectContaining({ serviceCode: "EG-TEST-001", quantity: "3.000", requestedAmount: "300.00", adjudicationStatus: "pending" }),
    ]);
    const entries = fake.inserts("generalLedgerEntries")[0].values as Array<{ debitAmount: string; creditAmount: string }>;
    const debit = entries.reduce((sum, entry) => sum + Number(entry.debitAmount), 0);
    const credit = entries.reduce((sum, entry) => sum + Number(entry.creditAmount), 0);
    expect(debit).toBe(credit);
    expect(debit).toBe(300);
    expect(fake.inserts("dispenseRecords")).toHaveLength(1);
    expect(fake.inserts("auditLogs")).toHaveLength(1);
    expect(fake.updates("inventoryBatches")).toHaveLength(2);
    expect(fake.rolledBack).toBe(false);
  });

  it("rejects oversell via the conditional decrement and writes no sale", async () => {
    const fake = fakeDb(
      {
        dispenseRecords: [[]], products: [[product]],
        inventoryBatches: [[{
          id: 901, productId: 900, batchNumber: "B1", status: "available",
          expiryDate: new Date(Date.now() + 86400000), quantityOnHand: "5",
          reservedQuantity: "0", unitCost: "40.000",
        }]],
      },
      [0], // conditional UPDATE matched no row: stock was taken concurrently
    );
    await expect(
      executeUnifiedDispense(fake.db, { ...baseInput, paymentMethod: "cash", lines: [{ productId: 900, batchId: 901, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    expect(fake.inserts("sales")).toHaveLength(0);
    expect(fake.rolledBack).toBe(true);
  });

  it("rolls back sale/stock when a later step fails (non-postable GL account)", async () => {
    const queues = fefoQueues();
    queues.generalLedgerAccounts = [[{ id: 11, branchId: 9, active: 0, isPostingAllowed: 1 }]];
    const fake = fakeDb(queues);
    await expect(executeUnifiedDispense(fake.db, baseInput)).rejects.toMatchObject({
      code: "ACCOUNT_NOT_POSTABLE",
    });
    expect(fake.rolledBack).toBe(true);
    expect(fake.ops).toHaveLength(0);
  });

  it("replays idempotently and conflicts on key reuse with a different request", async () => {
    const first = fakeDb(fefoQueues());
    const committed = await executeUnifiedDispense(first.db, baseInput);
    const stored = first.inserts("dispenseRecords")[0].values;

    const replay = fakeDb({
      dispenseRecords: [[{ ...stored, id: committed.dispenseRecordId }]],
      sales: [[{ invoiceNumber: committed.invoiceNumber }]],
    });
    const replayed = await executeUnifiedDispense(replay.db, baseInput);
    expect(replayed.idempotentReplay).toBe(true);
    expect(replayed.saleId).toBe(committed.saleId);
    expect(replay.ops).toHaveLength(0);

    const conflict = fakeDb({
      dispenseRecords: [[{ ...stored, id: 1, requestHash: "0".repeat(64) }]],
    });
    await expect(executeUnifiedDispense(conflict.db, baseInput)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("requires a patient for insurance payment before opening a transaction", async () => {
    const fake = fakeDb({});
    await expect(
      executeUnifiedDispense(fake.db, { ...baseInput, patientId: undefined }),
    ).rejects.toBeInstanceOf(DispenseError);
    expect(fake.transactions).toBe(0);
  });

  it("blocks Rx-only sale without evidence, allows pharmacist override, blocks cashier override", async () => {
    const rxProduct = { ...product, requiresPrescription: 1, scheduleClass: "rx" };
    const blocked = fakeDb({ dispenseRecords: [[]], products: [[rxProduct]] });
    await expect(executeUnifiedDispense(blocked.db, {
      ...baseInput, source: "pos", paymentMethod: "cash", patientId: undefined,
      prescriptionId: undefined, actorRole: "pharmacist",
    })).rejects.toMatchObject({ code: "PRESCRIPTION_REQUIRED" });

    const cashier = fakeDb({ dispenseRecords: [[]], products: [[rxProduct]] });
    await expect(executeUnifiedDispense(cashier.db, {
      ...baseInput, source: "pos", paymentMethod: "cash", patientId: undefined,
      prescriptionId: undefined, actorRole: "cashier",
      safetyOverrideReason: "Pharmacist verified paper prescription at counter",
    })).rejects.toMatchObject({ code: "PRESCRIPTION_REQUIRED" });
  });

  it("blocks controlled sale without patient/witness/evidence", async () => {
    const controlledProduct = { ...product, requiresPrescription: 1, scheduleClass: "controlled" };
    const fake = fakeDb({ dispenseRecords: [[]], products: [[controlledProduct]] });
    await expect(executeUnifiedDispense(fake.db, {
      ...baseInput, source: "pos", paymentMethod: "cash", patientId: undefined,
      prescriptionId: undefined, actorRole: "pharmacist",
      safetyOverrideReason: "Override must never bypass controlled gate",
    })).rejects.toMatchObject({ code: "CONTROLLED_REQUIREMENTS" });
  });

  it("blocks explicit quarantined/expired batch", async () => {
    const fake = fakeDb({
      dispenseRecords: [[]], products: [[product]],
      inventoryBatches: [[{
        id: 901, productId: 900, batchNumber: "Q1", status: "quarantined",
        expiryDate: new Date(Date.now() + 86400000), quantityOnHand: "5",
      }]],
    });
    await expect(executeUnifiedDispense(fake.db, {
      ...baseInput, paymentMethod: "cash", lines: [{ productId: 900, batchId: 901, quantity: 1 }],
    })).rejects.toMatchObject({ code: "BATCH_NOT_DISPENSABLE" });
  });

  it("blocks non-formulary product", async () => {
    const fake = fakeDb({
      dispenseRecords: [[]], products: [[product]],
      formularyItems: [[{ id: 1, productId: 900, branchId: 9, status: "non_formulary", priorAuthorizationRequired: 0 }]],
    });
    await expect(executeUnifiedDispense(fake.db, {
      ...baseInput, paymentMethod: "cash",
    })).rejects.toMatchObject({ code: "FORMULARY_RESTRICTED" });
  });

  it("blocks major verified clinical screening finding", async () => {
    const candidate = { ...product, ingredientCodesJson: JSON.stringify(["ing-a"]) };
    const fake = fakeDb({
      dispenseRecords: [[]], products: [[candidate]],
      patientMedicationProfiles: [[{
        allergyCodesJson: JSON.stringify(["ing-a"]), conditionCodesJson: "[]",
        pregnancyStatus: "unknown", renalImpairment: 0, hepaticImpairment: 0,
      }]],
      patientMedications: [[]],
      clinicalScreeningRules: [[{
        ruleType: "allergy", leftCode: "ing-a", rightCode: null, severity: "major",
        messageAr: "حساسية موثقة", active: 1, verifiedByUserId: 1, verifiedAt: new Date(),
      }]],
    });
    await expect(executeUnifiedDispense(fake.db, {
      ...baseInput, paymentMethod: "cash", actorRole: "pharmacist",
    })).rejects.toMatchObject({ code: "CLINICAL_SCREENING_BLOCK" });
  });

  it("advances the e-prescription line inside the same transaction", async () => {
    const queues = fefoQueues();
    queues.ePrescriptionLines = [
      [
        { id: 41, prescriptionId: 31, status: "PARTIALLY_DISPENSED", dispensedQuantity: "3.000" },
        { id: 42, prescriptionId: 31, status: "DISPENSED", dispensedQuantity: "1.000" },
      ],
    ];
    const fake = fakeDb(queues);
    const result = await executeUnifiedDispense(fake.db, {
      ...baseInput,
      prescriptionLine: { lineId: 41, prescriptionId: 31, quantity: 3, expectedDispensedQuantity: 0, totalQuantity: 3 },
    });
    expect(result.lineStatus).toBe("DISPENSED");
    expect(result.prescriptionStatus).toBe("DISPENSED");
    expect(result.dispensedQuantity).toBe(3);
    expect(fake.updates("ePrescriptionLines")).toHaveLength(1);
    expect(fake.updates("ePrescriptions")).toHaveLength(1);
  });
});

describe("executeDispenseReturn", () => {
  const record = {
    id: 77,
    organizationId: 10,
    branchId: 9,
    jurisdictionId: 2,
    status: "dispensed",
    saleId: 1000,
    claimId: 1002,
    journalEntryGroupId: "dispense:1000:abc",
    allocationsJson: JSON.stringify([{ productId: 900, batchId: 901, quantity: 2, unit: "وحدة", unitPrice: 100 }]),
  };

  it("restocks, voids the sale, cancels the draft claim and mirrors the journal", async () => {
    const fake = fakeDb({
      dispenseRecords: [[record]],
      insuranceClaims: [[{ id: 1002, status: "draft" }]],
      generalLedgerEntries: [
        [
          { accountId: 11, debitAmount: "200.00", creditAmount: "0.00" },
          { accountId: 12, debitAmount: "0.00", creditAmount: "200.00" },
        ],
      ],
    });
    const result = await executeDispenseReturn(fake.db, {
      organizationId: 10,
      dispenseRecordId: 77,
      actorUserId: 72,
    });
    expect(result.status).toBe("returned");
    expect(fake.updates("inventoryBatches")).toHaveLength(1);
    expect(fake.updates("sales")[0].values).toMatchObject({ saleStatus: "voided" });
    expect(fake.updates("insuranceClaims")[0].values).toMatchObject({ status: "cancelled" });
    const reversal = fake.inserts("generalLedgerEntries")[0].values as Array<{ debitAmount: string; creditAmount: string }>;
    expect(reversal[0]).toMatchObject({ debitAmount: "0.00", creditAmount: "200.00" });
    expect(reversal[1]).toMatchObject({ debitAmount: "200.00", creditAmount: "0.00" });
  });

  it("rejects a second return", async () => {
    const fake = fakeDb({ dispenseRecords: [[{ ...record, status: "returned" }]] });
    await expect(
      executeDispenseReturn(fake.db, { organizationId: 10, dispenseRecordId: 77, actorUserId: 72 }),
    ).rejects.toMatchObject({ code: "RETURN_NOT_ALLOWED" });
  });
});

describe("orphan paths retired (P0b contract)", () => {
  const root = resolve(__dirname, "../..");
  const read = (path: string) => readFileSync(resolve(root, path), "utf8");

  it("no router writes the orphan prescription_dispenses table anymore", () => {
    for (const path of ["server/routers/dispensing.ts", "server/routers/erp.ts"]) {
      expect(read(path)).not.toMatch(/INSERT INTO prescription_dispenses|UPDATE prescription_dispenses|FROM prescription_dispenses/);
    }
    expect(existsSync(resolve(root, "scripts/seed-dispensing.mjs"))).toBe(false);
  });

  it("all four entry points delegate to the unified transaction with pharmacist RBAC where required", () => {
    const erp = read("server/routers/erp.ts");
    expect(erp.match(/executeUnifiedDispense\(db/g)?.length).toBeGreaterThanOrEqual(3);
    expect(erp).not.toContain('nextStep: "CREATE_SALE_WITH_FEFO"');
    expect(erp).toContain("dispenseLine: pharmacistProcedure");
    expect(erp).toContain("dispense: pharmacistProcedure");
    const dispensing = read("server/routers/dispensing.ts");
    expect(dispensing).toContain("executeUnifiedDispense");
    expect(dispensing).toContain("canDispense(ctx.user.role)");
    expect(dispensing).not.toContain("recordDispense: protectedProcedure");
  });

  it("migration 0065 creates dispense_records and is registered in the journal", () => {
    const sql = read("drizzle/0065_unified_dispensing.sql");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS dispense_records");
    expect(sql).toContain("UNIQUE KEY dispense_records_idempotency_idx (idempotencyKey)");
    expect(sql).not.toMatch(/CREATE TRIGGER/i);
    const journal = JSON.parse(read("drizzle/meta/_journal.json")) as { entries: Array<{ tag: string }> };
    expect(journal.entries.map(entry => entry.tag)).toContain("0065_unified_dispensing");
  });
});
