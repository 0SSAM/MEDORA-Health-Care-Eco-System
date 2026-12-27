// Regenerates every raster MEDORA brand asset from the canonical SVG mark
// (client/public/logo/medora-logo.svg) using the repo's Playwright Chromium.
// Run: node scripts/generate-brand-assets.mjs
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const markSvg = readFileSync(resolve(root, "client/public/logo/medora-logo.svg"), "utf8");

// Inner artwork of the canonical mark, reused for maskable / adaptive variants.
const inner = `
  <defs>
    <linearGradient id="bg" x1="16" y1="8" x2="176" y2="184" gradientUnits="userSpaceOnUse">
      <stop stop-color="#0D1B2A"/><stop offset="1" stop-color="#114B5F"/>
    </linearGradient>
    <linearGradient id="aqua" x1="52" y1="36" x2="140" y2="156" gradientUnits="userSpaceOnUse">
      <stop stop-color="#7FE7DC"/><stop offset="1" stop-color="#19C5D1"/>
    </linearGradient>
  </defs>`;
const glyph = `
  <path d="M96 32c-28 0-49 22-49 49 0 33 28 53 49 79 21-26 49-46 49-79 0-27-21-49-49-49Z" fill="none" stroke="url(#aqua)" stroke-width="10"/>
  <path d="M71 112V69l25 27 25-27v43" fill="none" stroke="#F4FFFC" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>`;

// Full-bleed square with the glyph inside the maskable safe zone (~72%).
const maskableSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192">${inner}<rect width="192" height="192" fill="url(#bg)"/><g transform="translate(27 27) scale(0.72)">${glyph}</g></svg>`;
// Transparent glyph-only foreground for Android adaptive icons (safe zone ~66%).
const foregroundSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192">${inner}<g transform="translate(33 33) scale(0.66)">${glyph}</g></svg>`;
// Circular launcher variant.
const roundSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192">${inner}<clipPath id="c"><circle cx="96" cy="96" r="96"/></clipPath><g clip-path="url(#c)"><rect width="192" height="192" fill="url(#bg)"/><g transform="translate(14 14) scale(0.855)">${glyph}</g></g></svg>`;

writeFileSync(resolve(root, "client/public/logo/medora-logo-maskable.svg"), maskableSvg + "\n");

const jobs = [];
const add = (svg, size, out, height = size) => jobs.push({ svg, size, height, out });
// PWA / web
add(markSvg, 192, "client/public/icons/medora-192.png");
add(markSvg, 512, "client/public/icons/medora-512.png");
add(maskableSvg, 512, "client/public/icons/medora-maskable-512.png");
add(maskableSvg, 180, "client/public/icons/apple-touch-icon.png");
add(markSvg, 32, "client/public/icons/favicon-32.png");
add(markSvg, 16, "client/public/icons/favicon-16.png");
// Electron / desktop (electron-builder build resources)
add(markSvg, 512, "build/icon.png");
add(markSvg, 256, "build/icon-256.png");
// Android launcher densities: legacy 48dp, adaptive foreground 108dp
const densities = [["mdpi", 1], ["hdpi", 1.5], ["xhdpi", 2], ["xxhdpi", 3], ["xxxhdpi", 4]];
for (const [name, scale] of densities) {
  add(markSvg, Math.round(48 * scale), `android/app/src/main/res/mipmap-${name}/ic_launcher.png`);
  add(roundSvg, Math.round(48 * scale), `android/app/src/main/res/mipmap-${name}/ic_launcher_round.png`);
  add(foregroundSvg, Math.round(108 * scale), `android/app/src/main/res/mipmap-${name}/ic_launcher_foreground.png`);
}

const ogHtml = `<!doctype html><html><body style="margin:0;width:1200px;height:630px;background:linear-gradient(135deg,#0D1B2A,#114B5F);display:flex;align-items:center;gap:56px;padding:0 90px;box-sizing:border-box;font-family:'Noto Sans',sans-serif;color:#F4FFFC">
<div style="width:300px;height:300px;flex:none">${markSvg.replace('viewBox="0 0 192 192"', 'viewBox="0 0 192 192" width="300" height="300"')}</div>
<div><div style="font-size:96px;font-weight:800;letter-spacing:6px">MEDORA</div>
<div style="font-size:40px;color:#7FE7DC;margin-top:10px">Health Care Eco System</div>
<div style="font-size:34px;color:#C7D8E2;margin-top:14px" dir="rtl" lang="ar">منظومة الرعاية الصحية المتكاملة</div></div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage();
for (const job of jobs) {
  const out = resolve(root, job.out);
  mkdirSync(dirname(out), { recursive: true });
  const sized = job.svg.replace("<svg ", `<svg width="${job.size}" height="${job.height}" `);
  await page.setViewportSize({ width: job.size, height: job.height });
  await page.setContent(`<body style="margin:0;background:transparent">${sized}</body>`);
  await page.screenshot({ path: out, omitBackground: true });
  console.log(job.out, `${job.size}x${job.height}`);
}
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(ogHtml);
await page.screenshot({ path: resolve(root, "client/public/logo/og-image.png") });
console.log("client/public/logo/og-image.png 1200x630");
await browser.close();
