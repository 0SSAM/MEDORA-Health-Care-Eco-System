<p align="center"><img src="client/public/logo/medora-logo.svg" alt="MEDORA logo" width="140" height="140" /></p>

# MEDORA Health Care Eco System

<h1 align="center">MEDORA — منظومة الرعاية الصحية المتكاملة</h1>
<p align="center"><b>MEDORA Health Care Eco System</b> · منصة تشغيل صحية ثنائية اللغة (عربي/إنجليزي) للصيدليات والعيادات</p>
<p align="center">
  <a href="https://medora-health-care-eco-system.onrender.com">🌐 Live / الموقع الحي</a> ·
  <a href="#downloads--التنزيلات">⬇️ Downloads / التنزيلات</a> ·
  <a href="docs/roadmap-integration-audit-2026-12-27.md">🗺️ Roadmap / خارطة الطريق</a> ·
  <a href="docs/whatsapp-setup-ar.md">💬 WhatsApp</a>
</p>
<p align="center">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-React%2019%20%2B%20Node-blue" />
  <img alt="Tests" src="https://img.shields.io/badge/tests-1069%20passing-brightgreen" />
  <img alt="License" src="https://img.shields.io/badge/license-see%20LICENSE-lightgrey" />
</p>

## نبذة / Summary

ميدورا منصة واحدة لتشغيل الصيدلية والعيادة: نقطة بيع، مخزون ودفعات وتواريخ صلاحية،
حجز مواعيد وخدمة عملاء وكول سنتر، روشتات وصرف، فوترة وحسابات، موارد بشرية وحضور،
جودة وامتثال، وتواصل مع المرضى عبر WhatsApp Business API (قيد التفعيل).
الواجهة عربية RTL وإنجليزية، وتعمل على الويب وويندوز وأندرويد، مع وضع أوفلاين
لخدمة العملاء والكول سنتر يزامن تلقائياً عند عودة الإنترنت.

MEDORA is a bilingual (Arabic RTL / English) healthcare operations platform:
pharmacy POS, inventory with batches/expiry, appointments, customer care &
call centre, prescriptions & dispensing, billing & finance, HR & attendance,
quality & compliance, and patient communication via the official WhatsApp
Business API (activation in progress). It runs on web, Windows and Android,
with offline-first customer-care/call-centre drafts that auto-sync on reconnect.

**Live:** https://medora-health-care-eco-system.onrender.com
(demo/pilot-grade free hosting — it sleeps when idle and wakes in ~1 minute;
real patient data needs a paid, compliant host. الاستضافة الحالية تجريبية.)

## Downloads — التنزيلات

> المستخدم والمسؤول لا يحتاجان أي معرفة بالسيرفر: التطبيق يفتح على صفحة
> الدخول ويتصل بالسيرفر المركزي تلقائياً. فقط سجّل دخولك بحساب فئتك.
> End users/admins need **zero server knowledge** — the app opens to login
> and connects to the central server automatically.

### 🪟 Windows / 🤖 Android / 📱 iPhone — v1.7.0
- **Windows:** single-file `MEDORA-Windows-1.7.0-Setup.exe` on the
  [v1.7.0 release](https://github.com/0SSAM/MEDORA-Health-Care-Eco-System/releases/tag/v1.7.0)
  — run it and follow the installer (unsigned build: "More info → Run anyway").
- **Android:** `MEDORA-Android-1.7.apk` (versionCode 8) on the same release;
  installs over older versions with the same signing key.
- **iPhone:** install the live PWA from Safari ("Add to Home Screen");
  `MEDORA-iOS-Source-1.7.zip` is source-only (needs Mac/Xcode + Apple signing).
- Hashes and details: [downloads/README.md](downloads/README.md).

Release binaries are distributed as GitHub Release assets / direct delivery,
never committed into git history.

## Screenshots / لقطات

| Welcome | Login | Workspace |
|---|---|---|
| ![Welcome](shots/visual/01-welcome.png) | ![Login](shots/visual/02-login.png) | ![Workspace](shots/visual/04-workspace-after-login.png) |

## Modules / الوحدات

- **Pharmacy & POS** — sales, returns, shifts, cashier workflows
- **Inventory & supply** — batches, expiry, purchase orders, stock counts
- **Clinic** — appointments, customer care, call centre (offline drafts + sync)
- **Prescriptions & dispensing**, delivery zones & orders
- **Finance** — billing, expenses, chart of accounts, KPIs
- **HR** — attendance (mobile, GPS), roles & RBAC permissions
- **Quality & compliance** — inspections, holds, audit trails
- **WhatsApp** — opt-in/consent, templates, reminders, wa.me fallback
  (see [docs/whatsapp-setup-ar.md](docs/whatsapp-setup-ar.md); sending activates
  once Meta WhatsApp Business credentials are configured on the server)

There is **no demo/test account and no demo entry button** anywhere.
Role accounts (superadmin, orgadmin, manager, accountant, pharmacist, cashier,
HR, doctor, nurse, compliance, auditor, admin) are provisioned privately by
the operator; passwords are never committed to this repository.

## Stack / التقنيات

React 19 + Vite + Tailwind · Node/Express + tRPC + Zod ·
Drizzle ORM on MySQL/MariaDB/TiDB · Capacitor (Android) · Electron (Windows) ·
Vitest + Playwright (1069 tests passing, 8 skipped) · Node ≥ 22 · pnpm 10.34.5

## Run / build

```bash
pnpm install
pnpm dev          # zero-setup: embedded MySQL, migrations, seeding
pnpm check        # typecheck
pnpm test         # full test suite
pnpm build        # production build
pnpm dist:win     # Windows package (portable + NSIS)
pnpm android:apk  # Android debug APK via Gradle
```

Production: Docker image on Render (Frankfurt) + TiDB Cloud Starter;
see [docs/deployment-render-tidb.md](docs/deployment-render-tidb.md).
Offline scope: [docs/offline-sync-design.md](docs/offline-sync-design.md).
Integration roadmap: [docs/roadmap-integration-audit-2026-12-27.md](docs/roadmap-integration-audit-2026-12-27.md).

## Safety boundaries

- Organization, branch, and jurisdiction are explicit parts of the access boundary.
- Jurisdiction ID `0` is a valid legal scope and must not be treated as missing data.
- The AI assistant is advisory-only and does not replace operator judgment, financial review, or clinical authority.
- browser code is never claimed to prevent OS-level or physical capture absolutely.
- No legal or regulatory certification is claimed unless independently verified outside this repository.

Organization/branch/jurisdiction scoping is fail-closed; regulated flows
(POS, prescriptions, billing, inventory mutation, clinical) require live
server validation. No legal/regulatory certification is claimed. WhatsApp
messages carry no clinical details by default and require patient opt-in.
