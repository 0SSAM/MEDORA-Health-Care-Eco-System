/**
 * Offline snapshots for standalone/PWA use — restricted mode only.
 *
 * What is stored (localStorage, versioned, expiring):
 *  - Session snapshot: identity/scope display data ONLY (no token, no
 *    password). It lets the shell show "who/where" offline in restricted
 *    read-only mode; it never authorizes API calls — the server session
 *    is still required for every mutation.
 *  - Catalog/price/stock snapshot per branch (product id, sku/barcode,
 *    name, price, quantity on hand, batch, expiry) for offline lookup.
 *  - POS basket persistence per branch so a reload/crash mid-sale does
 *    not lose the basket.
 *
 * Regulated-sales policy: offline checkout of prescription/controlled/
 * insurance items is NOT enabled. Whether offline regulated dispensing
 * is legally permitted (Egyptian pharmacy law, e-invoicing, controlled
 * registers) is an open legal/operational decision for the owner; until
 * that decision exists, `offlineCheckoutDecision` blocks every offline
 * sale completion and the basket is only held for online completion.
 * No patient/clinical fields are ever written into these snapshots.
 */

export const OFFLINE_SNAPSHOT_VERSION = 1;
export const SESSION_SNAPSHOT_MAX_AGE_MS = 12 * 60 * 60 * 1000;
export const CATALOG_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const BASKET_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type SessionSnapshot = {
  version: number;
  userId: number;
  username: string;
  role: string;
  organizationId: number | null;
  branchId: number | null;
  savedAt: number;
  restricted: true;
};

export type CatalogSnapshotItem = {
  productId: number;
  batchId: number;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string | null;
  unitPrice: number;
  quantityOnHand: number;
  batchNumber: string;
  expiryDate: string;
  unit: string;
};

export type CatalogSnapshot = {
  version: number;
  branchId: number;
  savedAt: number;
  items: CatalogSnapshotItem[];
};

export type BasketSnapshot<Line = CatalogSnapshotItem & { quantity: number }> = {
  version: number;
  branchId: number;
  savedAt: number;
  invoiceNumber: string;
  paymentMethod: string;
  lines: Line[];
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function defaultStorage(): StorageLike | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

const FORBIDDEN_KEY = /(patient|prescription|diagnosis|national|insurance|claim|password|token|secret|otp|mrn|dob)/i;

export function sanitizeSnapshotValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => sanitizeSnapshotValue(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY.test(key)) continue;
      out[key] = sanitizeSnapshotValue(nested);
    }
    return out as T;
  }
  return value;
}

function save(key: string, value: unknown, storage: StorageLike | null) {
  try { storage?.setItem(key, JSON.stringify(sanitizeSnapshotValue(value))); } catch { /* quota/unavailable */ }
}
function load<T extends { version: number; savedAt: number }>(
  key: string, maxAgeMs: number, storage: StorageLike | null, now = Date.now(),
): T | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    if (parsed.version !== OFFLINE_SNAPSHOT_VERSION) return null;
    if (!Number.isFinite(parsed.savedAt) || now - parsed.savedAt > maxAgeMs || parsed.savedAt > now + 60_000) {
      storage?.removeItem(key);
      return null;
    }
    return parsed;
  } catch { return null; }
}

export function saveSessionSnapshot(
  input: Omit<SessionSnapshot, "version" | "savedAt" | "restricted">,
  storage: StorageLike | null = defaultStorage(), now = Date.now(),
): SessionSnapshot {
  const snapshot: SessionSnapshot = { ...input, version: OFFLINE_SNAPSHOT_VERSION, savedAt: now, restricted: true };
  save("medora.offline.session", snapshot, storage);
  return snapshot;
}
export function loadSessionSnapshot(storage: StorageLike | null = defaultStorage(), now = Date.now()) {
  return load<SessionSnapshot>("medora.offline.session", SESSION_SNAPSHOT_MAX_AGE_MS, storage, now);
}

export function saveCatalogSnapshot(branchId: number, items: CatalogSnapshotItem[],
  storage: StorageLike | null = defaultStorage(), now = Date.now()): CatalogSnapshot {
  const snapshot: CatalogSnapshot = {
    version: OFFLINE_SNAPSHOT_VERSION, branchId, savedAt: now,
    items: items.slice(0, 5000).map((item) => ({ ...item, expiryDate: String(item.expiryDate) })),
  };
  save(`medora.offline.catalog.${branchId}`, snapshot, storage);
  return snapshot;
}
export function loadCatalogSnapshot(branchId: number, storage: StorageLike | null = defaultStorage(), now = Date.now()) {
  return load<CatalogSnapshot>(`medora.offline.catalog.${branchId}`, CATALOG_SNAPSHOT_MAX_AGE_MS, storage, now);
}

export function saveBasketSnapshot<Line>(snapshot: Omit<BasketSnapshot<Line>, "version" | "savedAt">,
  storage: StorageLike | null = defaultStorage(), now = Date.now()) {
  const value: BasketSnapshot<Line> = { ...snapshot, version: OFFLINE_SNAPSHOT_VERSION, savedAt: now };
  if (!snapshot.lines.length) { try { storage?.removeItem(`medora.offline.basket.${snapshot.branchId}`); } catch { /* ignore */ } return value; }
  save(`medora.offline.basket.${snapshot.branchId}`, value, storage);
  return value;
}
export function loadBasketSnapshot<Line = CatalogSnapshotItem & { quantity: number }>(
  branchId: number, storage: StorageLike | null = defaultStorage(), now = Date.now(),
) {
  return load<BasketSnapshot<Line>>(`medora.offline.basket.${branchId}`, BASKET_MAX_AGE_MS, storage, now);
}

/**
 * Offline checkout gate. Deliberately closed for every payment method
 * until the owner makes the regulated offline-sales legal decision;
 * insurance/prescription/controlled lines are blocked by name so the UI
 * can explain why. Basket holding + catalog lookup remain available.
 */
export function offlineCheckoutDecision(input: {
  paymentMethod: string;
  lines: Array<Record<string, unknown>>;
}): { allowed: false; reason: string } {
  if (input.paymentMethod === "insurance") {
    return { allowed: false, reason: "offline-insurance-sale-blocked" };
  }
  const regulated = input.lines.some((line) =>
    line.prescriptionRequired === true || line.controlled === true || line.regulated === true);
  if (regulated) return { allowed: false, reason: "offline-regulated-sale-blocked-legal-decision-required" };
  return { allowed: false, reason: "offline-checkout-pending-legal-decision" };
}
