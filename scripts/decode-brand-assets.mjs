/** Decode binary brand assets (icons, OG image, font) stored base64 in
 * assets/brand-assets.base64.json. The GitHub snapshot push used for this
 * repo is text-only, so binaries travel as base64 and are materialized
 * here before every build. Regenerate with scripts/generate-brand-assets.mjs
 * then re-encode. Idempotent; safe to run repeatedly. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const data = JSON.parse(readFileSync(join(root, "assets/brand-assets.base64.json"), "utf8"));
let count = 0;
for (const [rel, b64] of Object.entries(data)) {
  if (rel.includes("..")) throw new Error(`unsafe asset path: ${rel}`);
  const dest = join(root, rel);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, Buffer.from(b64, "base64"));
  count++;
}
console.log(`[brand-assets] decoded ${count} binary assets`);
