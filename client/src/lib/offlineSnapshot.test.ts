import { describe, expect, it } from "vitest";
import {
  loadBasketSnapshot, loadCatalogSnapshot, loadSessionSnapshot,
  offlineCheckoutDecision, saveBasketSnapshot, saveCatalogSnapshot, saveSessionSnapshot,
} from "./offlineSnapshot";

function mem() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), map };
}

describe("offline snapshots (restricted mode)", () => {
  it("session snapshot stores no token/password and expires", () => {
    const s = mem();
    saveSessionSnapshot({ userId: 1, username: "admin", role: "admin", organizationId: 1, branchId: 2, ...({ token: "x", password: "y" } as object) } as never, s, 1000);
    const raw = [...s.map.values()][0];
    expect(raw).not.toContain("token");
    expect(loadSessionSnapshot(s, 2000)?.restricted).toBe(true);
    expect(loadSessionSnapshot(s, 1000 + 13 * 60 * 60 * 1000)).toBeNull();
  });
  it("catalog + basket snapshots round-trip per branch", () => {
    const s = mem();
    const item = { productId: 1, batchId: 2, sku: "A", barcode: null, nameAr: "x", nameEn: null, unitPrice: 10, quantityOnHand: 5, batchNumber: "B1", expiryDate: "2027-01-01", unit: "box" };
    saveCatalogSnapshot(3, [item], s, 1000);
    expect(loadCatalogSnapshot(3, s, 2000)?.items[0].unitPrice).toBe(10);
    expect(loadCatalogSnapshot(4, s, 2000)).toBeNull();
    saveBasketSnapshot({ branchId: 3, invoiceNumber: "INV-1", paymentMethod: "cash", lines: [{ ...item, quantity: 2 }] }, s, 1000);
    expect(loadBasketSnapshot(3, s, 2000)?.lines[0].quantity).toBe(2);
    saveBasketSnapshot({ branchId: 3, invoiceNumber: "INV-1", paymentMethod: "cash", lines: [] }, s, 3000);
    expect(loadBasketSnapshot(3, s, 4000)).toBeNull();
  });
  it("offline checkout stays blocked pending legal decision, regulated named", () => {
    expect(offlineCheckoutDecision({ paymentMethod: "cash", lines: [{}] }).allowed).toBe(false);
    expect(offlineCheckoutDecision({ paymentMethod: "cash", lines: [{ controlled: true }] }).reason)
      .toContain("regulated");
    expect(offlineCheckoutDecision({ paymentMethod: "insurance", lines: [{}] }).reason)
      .toContain("insurance");
  });
});
