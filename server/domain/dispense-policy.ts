/**
 * Pure policy for the unified dispensing path (P0b).
 *
 * Every dispensing entry point (POS commitSale, eRx dispenseLine,
 * prescription-intake dispense, manual recordDispense) funnels into
 * server/domain/unified-dispense.ts, which uses these helpers so the
 * FEFO allocation, journal shape, and permission rule exist exactly once.
 */

export type DispensePaymentMethod = "cash" | "meeza" | "instapay" | "insurance" | "card" | "bank_transfer" | "wallet" | "cod" | "credit";
export type DispenseSource = "pos" | "erx" | "intake" | "manual";

/** Dispensing is a pharmacist act; POS cashiers keep their existing sale role. */
export const DISPENSE_ROLES = ["admin", "manager", "pharmacist"] as const;

export function canDispense(role: string): boolean {
  return (DISPENSE_ROLES as readonly string[]).includes(role);
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export interface FefoBatch {
  batchId: number;
  expiryDate: Date;
  quantityOnHand: number;
}

export interface FefoAllocation {
  batchId: number;
  quantity: number;
}

/**
 * Allocate `quantity` across batches earliest-expiry-first (FEFO).
 * Expired batches (expiry before `now`, day granularity handled by caller
 * passing start-of-day) are never allocated. Throws on insufficient stock
 * so the surrounding transaction rolls back instead of overselling.
 */
export function allocateFefo(
  batches: FefoBatch[],
  quantity: number,
  now: Date = new Date(),
): FefoAllocation[] {
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error("Dispensed quantity must be positive");
  }
  const eligible = batches
    .filter((batch) => batch.quantityOnHand > 0 && batch.expiryDate.getTime() >= now.getTime())
    .sort((a, b) => a.expiryDate.getTime() - b.expiryDate.getTime() || a.batchId - b.batchId);
  const available = eligible.reduce((sum, batch) => sum + batch.quantityOnHand, 0);
  if (available + 1e-9 < quantity) {
    throw new Error("Insufficient stock");
  }
  const allocations: FefoAllocation[] = [];
  let remaining = quantity;
  for (const batch of eligible) {
    if (remaining <= 1e-9) break;
    const taken = Math.min(batch.quantityOnHand, remaining);
    allocations.push({ batchId: batch.batchId, quantity: taken });
    remaining -= taken;
  }
  return allocations;
}

/**
 * Chart-of-accounts codes used by the unified path, in the ERP general
 * ledger (general_ledger_accounts / general_ledger_entries — the same GL
 * erp.accounting posts to; the finance router's chart_of_accounts/journal_*
 * tables are a separate reporting surface and are intentionally not used).
 * Accounts are find-or-created per organization+branch on first use.
 */
export const DISPENSE_GL_ACCOUNTS = {
  cash: { code: "1010", nameAr: "النقدية بالصيدلية", nameEn: "Pharmacy cash", accountType: "asset", normalBalance: "debit" },
  electronicPayments: { code: "1020", nameAr: "مدفوعات إلكترونية (ميزة/إنستاباي)", nameEn: "Electronic payments (Meeza/InstaPay)", accountType: "asset", normalBalance: "debit" },
  insuranceReceivable: { code: "1130", nameAr: "مستحقات شركات التأمين", nameEn: "Insurance receivables", accountType: "asset", normalBalance: "debit" },
  salesRevenue: { code: "4010", nameAr: "إيرادات مبيعات الأدوية", nameEn: "Medicine sales revenue", accountType: "revenue", normalBalance: "credit" },
  salesDiscounts: { code: "4020", nameAr: "خصومات المبيعات", nameEn: "Sales discounts", accountType: "revenue", normalBalance: "debit" },
  costOfGoodsSold: { code: "5010", nameAr: "تكلفة البضاعة المباعة", nameEn: "Cost of goods sold", accountType: "expense", normalBalance: "debit" },
  inventory: { code: "1210", nameAr: "مخزون الأدوية", nameEn: "Medicine inventory", accountType: "asset", normalBalance: "debit" },
  customerCredit: { code: "1140", nameAr: "مديونية العملاء", nameEn: "Customer credit receivables", accountType: "asset", normalBalance: "debit" },
} as const;

export type DispenseGlAccountKey = keyof typeof DISPENSE_GL_ACCOUNTS;

export interface JournalLinePlan {
  accountKey: DispenseGlAccountKey;
  debitAmount: number;
  creditAmount: number;
}

/**
 * Balanced journal for a dispense/sale:
 *   Dr cash | electronic payments | insurance receivable  (net total)
 *   Dr sales discounts                                    (if any)
 *     Cr sales revenue                                    (subtotal)
 * COGS/inventory lines are added only when every allocation carries a
 * known batch unit cost (0070); inventing a cost would corrupt the ledger.
 */
export function planDispenseJournal(input: {
  paymentMethod: DispensePaymentMethod;
  subtotal: number;
  discountAmount: number;
  costAmount?: number;
}): JournalLinePlan[] {
  const subtotal = roundMoney(input.subtotal);
  const discount = roundMoney(input.discountAmount);
  if (subtotal < 0 || discount < 0 || discount > subtotal) {
    throw new Error("Invalid dispense amounts for journal");
  }
  const total = roundMoney(subtotal - discount);
  const debitAccount: DispenseGlAccountKey =
    input.paymentMethod === "insurance"
      ? "insuranceReceivable"
      : input.paymentMethod === "credit"
        ? "customerCredit"
        : input.paymentMethod === "cash" || input.paymentMethod === "cod"
          ? "cash"
          : "electronicPayments";
  const lines: JournalLinePlan[] = [];
  if (total > 0) lines.push({ accountKey: debitAccount, debitAmount: total, creditAmount: 0 });
  if (discount > 0) lines.push({ accountKey: "salesDiscounts", debitAmount: discount, creditAmount: 0 });
  if (subtotal > 0) lines.push({ accountKey: "salesRevenue", debitAmount: 0, creditAmount: subtotal });
  const cost = roundMoney(input.costAmount ?? 0);
  if (cost > 0) {
    lines.push({ accountKey: "costOfGoodsSold", debitAmount: cost, creditAmount: 0 });
    lines.push({ accountKey: "inventory", debitAmount: 0, creditAmount: cost });
  }
  const debit = roundMoney(lines.reduce((sum, line) => sum + line.debitAmount, 0));
  const credit = roundMoney(lines.reduce((sum, line) => sum + line.creditAmount, 0));
  if (debit !== credit) throw new Error("Dispense journal is not balanced");
  return lines;
}

/** An insurance claim draft is created exactly for insurance-paid dispenses. */
export function shouldCreateClaimDraft(paymentMethod: DispensePaymentMethod): boolean {
  return paymentMethod === "insurance";
}
