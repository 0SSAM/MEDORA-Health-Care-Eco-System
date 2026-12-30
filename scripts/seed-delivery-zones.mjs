#!/usr/bin/env node
/**
 * seed-delivery-zones.mjs — بذرة مناطق التوصيل المصرية (بدون أي سائق تجريبي)
 * حزمة MEDORA 2026-08-28 — idempotent.
 * الاستخدام: DATABASE_URL="mysql://..." node scripts/seed-delivery-zones.mjs
 */
import mysql from "mysql2/promise";

// DATABASE_URL is required: deliberately no hardcoded fallback
// credential/URL, so this script can never silently seed the wrong database.
if (!process.env.DATABASE_URL) {
  console.error("SEED_ERROR: DATABASE_URL is required (no hardcoded fallback)");
  process.exit(1);
}
const db = await mysql.createConnection(process.env.DATABASE_URL);

const ZONES = [
  { ar: "القاهرة", en: "Cairo", fee: 45, min: 150, minutes: 45 },
  { ar: "الجيزة", en: "Giza", fee: 55, min: 200, minutes: 50 },
  { ar: "الإسكندرية", en: "Alexandria", fee: 60, min: 200, minutes: 60 },
  { ar: "المنصورة", en: "Mansoura", fee: 40, min: 100, minutes: 40 },
  { ar: "طنطا", en: "Tanta", fee: 40, min: 100, minutes: 40 },
  { ar: "أسيوط", en: "Assiut", fee: 35, min: 100, minutes: 45 },
  { ar: "الأقصر", en: "Luxor", fee: 35, min: 100, minutes: 45 },
  { ar: "الغردقة", en: "Hurghada", fee: 60, min: 250, minutes: 60 },
];

const [orgs] = await db.query("SELECT id FROM organizations");
if (!orgs.length) {
  console.log("[zones] لا منشآت — تخطّي");
  await db.end();
  process.exit(0);
}
let z = 0;
for (const o of orgs) {
  for (const zone of ZONES) {
    const [exist] = await db.query("SELECT id FROM delivery_zones WHERE organization_id=? AND name_ar=?", [o.id, zone.ar]);
    if (!exist.length) {
      await db.query(
        "INSERT INTO delivery_zones (organization_id,name_ar,name_en,fee_egp,min_order_egp,delivery_time_min,active) VALUES (?,?,?,?,?,?,1)",
        [o.id, zone.ar, zone.en, zone.fee, zone.min, zone.minutes]
      );
      z++;
    }
  }
}
// No demo driver is seeded. Deactivate the exact demo driver older seeds
// created (exact name + phone) so it can never be assigned a real order;
// a real driver with a different name is untouched. Idempotent.
const [deactivated] = await db.query(
  "UPDATE delivery_drivers SET active=0, status='offline' WHERE phone='01000000000' AND name_ar='سائق التوصيل التجريبي' AND active=1"
);
console.log(`[done] مناطق جديدة: ${z} — لكل منشأة ${ZONES.length} منطقة، سائق تجريبي مُعطَّل: ${deactivated.affectedRows ?? 0}`);
await db.end();
