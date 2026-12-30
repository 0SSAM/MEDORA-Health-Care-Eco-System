/**
 * Workspace URL routing (P1): every Home module has a stable deep link so
 * /pos, /operations, /finance and /workspace/<module> land on that module
 * (not Overview), in-app navigation pushes the URL, and browser
 * back/forward (popstate) restores the module. Role/org gating still
 * happens in Home's allowedModules and on the server; a deep link to a
 * module the user cannot access falls back to Overview.
 */

export const WORKSPACE_MODULE_IDS = [
  "overview",
  "pos",
  "inventory",
  "supplyChain",
  "prescriptions",
  "insurance",
  "egyptHealthcare",
  "compliance",
  "compounding",
  "emergencyTriage",
  "clinicalCare",
  "facilityOps",
  "countryPacks",
  "pharmacyOps",
  "finance",
  "promotions",
  "people",
  "secondaryModules",
  "customerCare",
  "operations",
  "callCentre",
  "whatsapp",
  "catalog",
  "icd10",
  "hardware",
  "security",
  "connectors",
  "aiGovernance",
  "aiInsights",
  "antiFraud",
  "assistant",
  "backup",
  "policyKnowledge",
] as const;

export type WorkspaceModuleId = (typeof WORKSPACE_MODULE_IDS)[number];

/** Legacy top-level paths that must keep working as deep links. */
const LEGACY_PATH_MODULES: Record<string, WorkspaceModuleId> = {
  "/workspace": "overview",
  "/sales": "pos",
  "/pos": "pos",
  "/operations": "operations",
  "/finance": "finance",
};

/** Canonical path for a module (legacy paths stay canonical where they exist). */
export function modulePath(moduleId: string): string {
  if (moduleId === "overview") return "/workspace";
  if (moduleId === "pos") return "/pos";
  if (moduleId === "operations") return "/operations";
  if (moduleId === "finance") return "/finance";
  return `/workspace/${moduleId}`;
}

/** Module for a pathname, or null when the path is not a workspace route. */
export function moduleFromPath(pathname: string): WorkspaceModuleId | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const legacy = LEGACY_PATH_MODULES[path];
  if (legacy) return legacy;
  const match = /^\/workspace\/([A-Za-z][A-Za-z0-9]*)$/.exec(path);
  if (match && (WORKSPACE_MODULE_IDS as readonly string[]).includes(match[1])) {
    return match[1] as WorkspaceModuleId;
  }
  return null;
}

export interface StandalonePageLink {
  path: string;
  labelAr: string;
  labelEn: string;
  /** Platform roles that may see the link; the page/server still enforce. */
  roles: readonly string[];
}

/**
 * Standalone pages (own routes in App.tsx) that previously had no in-app
 * links. Linked from the workspace sidebar, role-filtered honestly:
 * finance/KPI/GP-MAX are management surfaces, /admin is platform-admin only.
 */
export const STANDALONE_PAGE_LINKS: readonly StandalonePageLink[] = [
  { path: "/delivery", labelAr: "خدمة التوصيل", labelEn: "Delivery", roles: ["admin", "manager", "pharmacist", "cashier"] },
  { path: "/attendance", labelAr: "الحضور والانصراف", labelEn: "Attendance", roles: ["admin", "manager", "pharmacist", "cashier", "user"] },
  { path: "/kpi", labelAr: "مؤشرات الأداء KPI", labelEn: "KPI dashboard", roles: ["admin", "manager"] },
  { path: "/finance-hub", labelAr: "المركز المالي", labelEn: "Finance hub", roles: ["admin", "manager"] },
  { path: "/supply", labelAr: "سلسلة الإمداد والمشتريات", labelEn: "Supply hub", roles: ["admin", "manager", "pharmacist"] },
  { path: "/quality", labelAr: "مركز إدارة الجودة", labelEn: "Quality center", roles: ["admin", "manager", "pharmacist"] },
  { path: "/compliance", labelAr: "مركز الجاهزية والامتثال", labelEn: "Compliance center", roles: ["admin", "manager", "pharmacist"] },
  { path: "/icd11", labelAr: "التصنيف الدولي ICD-11", labelEn: "ICD-11 reference", roles: ["admin", "manager", "pharmacist"] },
  { path: "/gp-max", labelAr: "تدقيق النمو GP MAX", labelEn: "GP MAX growth audit", roles: ["admin", "manager"] },
  { path: "/whatsapp", labelAr: "تواصل واتساب (صفحة كاملة)", labelEn: "WhatsApp center (full page)", roles: ["admin", "manager", "pharmacist", "cashier"] },
  { path: "/admin", labelAr: "لوحة الإدارة", labelEn: "Admin console", roles: ["admin"] },
];

export function standaloneLinksForRole(role: string | undefined): StandalonePageLink[] {
  if (!role) return [];
  return STANDALONE_PAGE_LINKS.filter(link => link.roles.includes(role));
}
