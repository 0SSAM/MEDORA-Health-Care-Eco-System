import { useState } from "react";
import { skipToken } from "@tanstack/react-query";
import { Pill } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useLocalization } from "@/contexts/LocalizationContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

/**
 * Pharmacy operations workspace (migration 0070): every pharmacy type
 * (independent, chain, hospital inpatient/outpatient, specialty, online,
 * mail-order, compounding, central-fill, long-term-care, distributor,
 * veterinary) for Egypt, Saudi Arabia and Oman. External authority/payer
 * actions are manual records only — externalGate stays NOT_CONFIGURED and
 * clinical screening uses only locally verified rules.
 */

const key = (prefix: string) =>
  `medora-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

type Tab = "overview" | "stock" | "clinical" | "queue" | "controlled" | "ward" | "supplier" | "reports";
const PHARMACY_TYPES = [
  "independent", "chain_branch", "hospital_inpatient", "hospital_outpatient",
  "specialty", "online", "mail_order", "compounding", "central_fill",
  "long_term_care", "distributor", "veterinary", "other",
] as const;

export function PharmacyOperationsWorkspace({
  organizationId, branchId,
}: {
  organizationId: number | null;
  branchId: number | null;
}) {
  const { language, direction } = useLocalization();
  const t = (ar: string, en: string) => (language === "ar" ? ar : en);
  const [tab, setTab] = useState<Tab>("overview");
  const [status, setStatus] = useState("");
  const scope = organizationId && branchId ? { organizationId, branchId } : null;
  const onError = (error: { message?: string }) =>
    setStatus(error.message || t("تعذر تنفيذ العملية.", "The operation could not be completed."));

  const summary = trpc.pharmacyOps.summary.useQuery(scope ?? skipToken, { retry: false });
  const profile = trpc.pharmacyOps.branchProfile.useQuery(scope ?? skipToken, { retry: false });
  const products = trpc.pharmacyOps.products.useQuery(
    scope ? { ...scope, limit: 100 } : skipToken, { retry: false });
  const batches = trpc.pharmacyOps.batches.useQuery(
    scope ? { ...scope, limit: 200 } : skipToken, { retry: false });
  const movements = trpc.pharmacyOps.stockMovements.useQuery(
    scope ? { ...scope, limit: 100 } : skipToken, { retry: false });
  const stocktakes = trpc.pharmacyOps.stocktakes.useQuery(scope ?? skipToken, { retry: false });
  const queue = trpc.pharmacyOps.dispensingQueue.useQuery(scope ?? skipToken, { retry: false });
  const refills = trpc.pharmacyOps.refillPlans.useQuery(scope ?? skipToken, { retry: false });
  const controlled = trpc.pharmacyOps.controlledRegister.useQuery(scope ?? skipToken, { retry: false });
  const recalls = trpc.pharmacyOps.recalls.useQuery(scope ?? skipToken, { retry: false });
  const adverse = trpc.pharmacyOps.adverseEvents.useQuery(scope ?? skipToken, { retry: false });
  const services = trpc.pharmacyOps.serviceBookings.useQuery(scope ?? skipToken, { retry: false });
  const formulary = trpc.pharmacyOps.formulary.useQuery(scope ?? skipToken, { retry: false });
  const ward = trpc.pharmacyOps.wardRequests.useQuery(scope ?? skipToken, { retry: false });
  const invoices = trpc.pharmacyOps.supplierInvoices.useQuery(scope ?? skipToken, { retry: false });
  const prices = trpc.pharmacyOps.priceHistory.useQuery(scope ?? skipToken, { retry: false });
  const substitutions = trpc.pharmacyOps.substitutionRecords.useQuery(scope ?? skipToken, { retry: false });
  const reports = trpc.pharmacyOps.reports.useQuery(scope ?? skipToken, { retry: false });
  const rules = trpc.pharmacyOps.screeningRules.useQuery(scope ?? skipToken, { retry: false });
  const interventions = trpc.pharmacyOps.interventions.useQuery(scope ?? skipToken, { retry: false });

  const [patientId, setPatientId] = useState("");
  const patientProfile = trpc.pharmacyOps.patientMedicationProfile.useQuery(
    scope && patientId ? { ...scope, patientId: Number(patientId) } : skipToken, { retry: false });
  const timeline = trpc.pharmacyOps.patientTimeline.useQuery(
    scope && patientId ? { ...scope, patientId: Number(patientId) } : skipToken, { retry: false });

  const refreshAll = async () => {
    await Promise.all([
      summary.refetch(), profile.refetch(), products.refetch(), batches.refetch(),
      movements.refetch(), stocktakes.refetch(), queue.refetch(), refills.refetch(),
      controlled.refetch(), recalls.refetch(), adverse.refetch(), services.refetch(),
      formulary.refetch(), ward.refetch(), invoices.refetch(), prices.refetch(),
      substitutions.refetch(), reports.refetch(), rules.refetch(), interventions.refetch(),
      patientProfile.refetch(), timeline.refetch(),
    ]);
  };
  const done = (message: string) => async () => { setStatus(message); await refreshAll(); };

  const upsertProfile = trpc.pharmacyOps.upsertBranchProfile.useMutation({
    onSuccess: done(t("حُفظ ملف الصيدلية.", "Pharmacy profile saved.")), onError });
  const upsertProduct = trpc.pharmacyOps.upsertProductProfile.useMutation({
    onSuccess: done(t("حُدث ملف الصنف.", "Product profile updated.")), onError });
  const setBatchHold = trpc.pharmacyOps.setBatchHold.useMutation({
    onSuccess: done(t("حُدثت حالة التشغيلة.", "Batch status updated.")), onError });
  const createStocktake = trpc.pharmacyOps.createStocktake.useMutation({
    onSuccess: done(t("بدأ الجرد.", "Stocktake started.")), onError });
  const transitionStocktake = trpc.pharmacyOps.transitionStocktake.useMutation({
    onSuccess: done(t("حُدث الجرد.", "Stocktake updated.")), onError });
  const upsertMedProfile = trpc.pharmacyOps.upsertPatientMedicationProfile.useMutation({
    onSuccess: done(t("حُفظ الملف الدوائي.", "Medication profile saved.")), onError });
  const upsertMedication = trpc.pharmacyOps.upsertPatientMedication.useMutation({
    onSuccess: done(t("سُجل الدواء الحالي.", "Medication recorded.")), onError });
  const upsertRule = trpc.pharmacyOps.upsertScreeningRule.useMutation({
    onSuccess: done(t("حُفظت قاعدة الفحص.", "Screening rule saved.")), onError });
  const createIntervention = trpc.pharmacyOps.createIntervention.useMutation({
    onSuccess: done(t("سُجل التدخل الصيدلي.", "Intervention recorded.")), onError });
  const transitionCheck = trpc.pharmacyOps.transitionDispensingCheck.useMutation({
    onSuccess: done(t("حُدثت قائمة الصرف.", "Dispensing queue updated.")), onError });
  const createRefill = trpc.pharmacyOps.createRefillPlan.useMutation({
    onSuccess: done(t("أُنشئت خطة إعادة الصرف.", "Refill plan created.")), onError });
  const transitionRefill = trpc.pharmacyOps.transitionRefillPlan.useMutation({
    onSuccess: done(t("حُدثت خطة إعادة الصرف.", "Refill plan updated.")), onError });
  const recordControlled = trpc.pharmacyOps.recordControlledEntry.useMutation({
    onSuccess: done(t("سُجل في سجل المخدرات/المراقبة.", "Controlled register entry recorded.")), onError });
  const createRecall = trpc.pharmacyOps.createRecall.useMutation({
    onSuccess: done(t("أُنشئ الاستدعاء وحُجرت التشغيلات.", "Recall created and batches quarantined.")), onError });
  const transitionRecall = trpc.pharmacyOps.transitionRecall.useMutation({
    onSuccess: done(t("حُدث الاستدعاء.", "Recall updated.")), onError });
  const createAdverse = trpc.pharmacyOps.createAdverseEvent.useMutation({
    onSuccess: done(t("سُجل البلاغ داخلياً — الإرسال الخارجي يدوي NOT_CONFIGURED.", "Report recorded internally — external submission is manual, NOT_CONFIGURED.")), onError });
  const createService = trpc.pharmacyOps.createServiceBooking.useMutation({
    onSuccess: done(t("حُجزت الخدمة الصيدلية.", "Pharmacy service booked.")), onError });
  const transitionService = trpc.pharmacyOps.transitionServiceBooking.useMutation({
    onSuccess: done(t("حُدثت الخدمة.", "Service updated.")), onError });
  const upsertFormulary = trpc.pharmacyOps.upsertFormularyItem.useMutation({
    onSuccess: done(t("حُدث الدليل العلاجي.", "Formulary updated.")), onError });
  const createWard = trpc.pharmacyOps.createWardRequest.useMutation({
    onSuccess: done(t("أُنشئ طلب القسم/الجرعة.", "Ward/unit-dose request created.")), onError });
  const transitionWard = trpc.pharmacyOps.transitionWardRequest.useMutation({
    onSuccess: done(t("حُدث طلب القسم.", "Ward request updated.")), onError });
  const createInvoice = trpc.pharmacyOps.createSupplierInvoice.useMutation({
    onSuccess: async result => {
      setStatus(t(`فاتورة المورد: ${result.status} — ${result.reason}`, `Supplier invoice: ${result.status} — ${result.reason}`));
      await refreshAll();
    }, onError });
  const transitionInvoice = trpc.pharmacyOps.transitionSupplierInvoice.useMutation({
    onSuccess: done(t("حُدثت فاتورة المورد.", "Supplier invoice updated.")), onError });
  const recordPrice = trpc.pharmacyOps.recordPriceChange.useMutation({
    onSuccess: done(t("سُجل تغيير السعر.", "Price change recorded.")), onError });
  const recordSubstitution = trpc.pharmacyOps.recordSubstitution.useMutation({
    onSuccess: done(t("سُجل الاستبدال.", "Substitution recorded.")), onError });
  const recordScan = trpc.pharmacyOps.recordDataMatrixScan.useMutation({
    onSuccess: async result => {
      setStatus(result.parsed.valid
        ? t(`DataMatrix صالح: GTIN ${result.parsed.gtin} تشغيلة ${result.parsed.batch}`, `DataMatrix valid: GTIN ${result.parsed.gtin} batch ${result.parsed.batch}`)
        : t(`DataMatrix غير مكتمل: ${result.parsed.errors.join(", ")}`, `DataMatrix incomplete: ${result.parsed.errors.join(", ")}`));
      await refreshAll();
    }, onError });
  const executeTransfer = trpc.pharmacyOps.executeInterBranchTransfer.useMutation({
    onSuccess: done(t("نُفذ التحويل بين الفروع فعلياً.", "Inter-branch transfer executed.")), onError });

  const [profileForm, setProfileForm] = useState({
    pharmacyType: "independent" as (typeof PHARMACY_TYPES)[number],
    countryCode: "EG" as "EG" | "SA" | "OM",
    licenseAuthority: "", licenseReference: "",
  });
  const [productForm, setProductForm] = useState({
    productId: "", genericName: "", strength: "", dosageForm: "",
    scheduleClass: "otc" as "otc" | "rx" | "controlled" | "narcotic" | "restricted",
    storageCondition: "room_temperature" as "room_temperature" | "refrigerated" | "frozen" | "controlled_room" | "protect_from_light" | "other",
    substitutionGroup: "", therapeuticGroup: "", ingredientCodes: "",
    minStock: "", costPrice: "", sellingPrice: "", priceChangeReason: "",
    requiresPrescription: false,
  });
  const [batchForm, setBatchForm] = useState({ batchId: "", status: "quarantined" as "available" | "quarantined" | "recalled" | "expired" | "damaged" | "returned_to_supplier" | "disposed", reason: "", witnessUserId: "" });
  const [stocktakeTitle, setStocktakeTitle] = useState("");
  const [medForm, setMedForm] = useState({ allergies: "", allergyCodes: "", conditions: "", conditionCodes: "", medicationName: "", ingredientCodes: "", dose: "", frequency: "" });
  const [ruleForm, setRuleForm] = useState({
    ruleType: "interaction" as "allergy" | "interaction" | "duplicate_therapy" | "contraindication" | "pregnancy" | "renal" | "hepatic",
    leftCode: "", rightCode: "", severity: "warning" as "info" | "warning" | "major" | "contraindicated",
    messageAr: "", sourceReference: "", verified: false, active: false,
  });
  const [interventionForm, setInterventionForm] = useState({ detail: "", action: "" });
  const [refillForm, setRefillForm] = useState({ productId: "", daysSupply: "30", refillsAuthorized: "0", reminderConsent: false, blisterPackaging: false });
  const [controlledForm, setControlledForm] = useState({
    productId: "", entryType: "receipt" as "receipt" | "adjustment" | "count" | "destruction" | "supplier_return" | "transfer_in" | "transfer_out" | "opening_balance",
    quantityDelta: "", reason: "", witnessUserId: "",
  });
  const [recallForm, setRecallForm] = useState({ productId: "", batchNumber: "", reason: "", externalReference: "" });
  const [adverseForm, setAdverseForm] = useState({
    productId: "", reportType: "adverse_event" as "adverse_event" | "medication_error" | "near_miss" | "product_quality" | "other",
    severity: "medium" as "low" | "medium" | "high" | "critical", event: "", action: "",
  });
  const [serviceForm, setServiceForm] = useState({
    serviceType: "medication_review" as "mtm" | "medication_review" | "vaccination" | "blood_pressure" | "glucose" | "cholesterol" | "weight" | "smoking_cessation" | "inhaler_technique" | "adherence_support" | "screening" | "home_visit" | "telepharmacy" | "other",
    scheduledAt: "", consentStatus: "pending" as "pending" | "granted" | "withdrawn", feeAmount: "",
  });
  const [formularyForm, setFormularyForm] = useState({
    productId: "", status: "approved" as "preferred" | "approved" | "restricted" | "non_formulary" | "removed",
    restrictionNote: "", priorAuthorizationRequired: false,
  });
  const [wardForm, setWardForm] = useState({
    requestType: "ward_stock" as "ward_stock" | "unit_dose" | "patient_specific" | "emergency" | "satellite" | "central_fill",
    wardName: "", productId: "", quantity: "1",
    priority: "normal" as "low" | "normal" | "high" | "urgent",
  });
  const [invoiceForm, setInvoiceForm] = useState({
    supplierId: "", purchaseOrderId: "", goodsReceiptId: "", invoiceNumber: "",
    subtotal: "", taxAmount: "0", totalAmount: "", dueDate: "",
  });
  const [priceForm, setPriceForm] = useState({ productId: "", newPrice: "", reason: "" });
  const [subForm, setSubForm] = useState({ originalProductId: "", substituteProductId: "", quantity: "1", reason: "", patientConsent: false, prescriberConsent: false });
  const [scanCode, setScanCode] = useState("");
  const [transferId, setTransferId] = useState("");

  const num = (value: string) => (value.trim() ? Number(value) : undefined);
  const codes = (value: string) => value.split(",").map(item => item.trim()).filter(Boolean);
  const list = (rows: Array<Record<string, unknown>> | undefined, render: (row: any) => string) => (
    <ul className="space-y-1 text-sm">
      {(rows ?? []).slice(0, 30).map((row: any) => (
        <li key={row.id} className="rounded-lg bg-slate-50 px-3 py-2">{render(row)}</li>
      ))}
      {!(rows ?? []).length && <li className="text-slate-500">{t("لا سجلات بعد.", "No records yet.")}</li>}
    </ul>
  );
  const selectClass = "h-10 rounded-md border border-slate-300 bg-white px-2 text-sm";

  if (!scope) {
    return (
      <Card className="border-0 bg-white shadow-sm"><CardContent className="p-5 text-sm text-amber-800">
        {t("اختر مؤسسة وفرعاً مصرحاً بهما لاستخدام عمليات الصيدلية.", "Select an authorized organization and branch to use pharmacy operations.")}
      </CardContent></Card>
    );
  }

  const tabs: Array<{ id: Tab; ar: string; en: string }> = [
    { id: "overview", ar: "نظرة عامة والملف", en: "Overview & profile" },
    { id: "stock", ar: "المخزون والجرد", en: "Stock & stocktake" },
    { id: "clinical", ar: "الملف الدوائي والفحص", en: "Medication profile & screening" },
    { id: "queue", ar: "قائمة الصرف وإعادة الصرف والخدمات", en: "Dispensing queue, refills & services" },
    { id: "controlled", ar: "المراقبة والاستدعاء واليقظة", en: "Controlled, recalls & vigilance" },
    { id: "ward", ar: "الأقسام والدليل العلاجي", en: "Ward & formulary" },
    { id: "supplier", ar: "الموردون والأسعار والاستبدال", en: "Suppliers, prices & substitution" },
    { id: "reports", ar: "التقارير", en: "Reports" },
  ];

  return (
    <div dir={direction} className="space-y-5">
      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Pill className="h-5 w-5 text-emerald-700" />
            {t("عمليات الصيدلية — كل الأنواع (مصر/السعودية/عُمان)", "Pharmacy operations — all types (Egypt/Saudi/Oman)")}
          </CardTitle>
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {t("تنبيه أمانة: لا يوجد إرسال آلي لأي جهة حكومية أو تأمينية (NOT_CONFIGURED) — الاستدعاءات والبلاغات والتراخيص تسجيل يدوي. الفحص السريري يعمل فقط بقواعد محلية موثقة يدخلها الصيدلي بمصدرها؛ النظام لا يخترع معرفة دوائية أو جداول مراقبة أو أسعاراً لدولة أخرى.",
               "Honesty notice: nothing is submitted automatically to any authority or payer (NOT_CONFIGURED) — recalls, vigilance reports and licences are manual records. Clinical screening uses only locally verified rules entered with their source; the system invents no drug knowledge, schedules, or foreign prices.")}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {tabs.map(item => (
              <Button key={item.id} size="sm" variant={tab === item.id ? "default" : "outline"} onClick={() => setTab(item.id)}>
                {t(item.ar, item.en)}
              </Button>
            ))}
          </div>
          {status && <Badge variant="outline">{status}</Badge>}
          {summary.data && (
            <div className="grid grid-cols-2 gap-2 text-center text-sm md:grid-cols-4">
              {[
                [t("قيمة المخزون بالتكلفة", "Stock value at cost"), summary.data.stockValueAtCost],
                [t("تشغيلات منتهية / تنتهي ٣٠ يوم", "Expired / expiring 30d"), `${summary.data.expiredBatches} / ${summary.data.expiringWithin30Days}`],
                [t("محجورة/مستدعاة", "Quarantined/recalled"), summary.data.quarantinedBatches],
                [t("إعادة صرف مستحقة", "Refills due"), summary.data.refillsDue],
                [t("قائمة الصرف / فحص أخير", "Queue / final check"), `${summary.data.dispensingQueue} / ${summary.data.pendingFinalChecks}`],
                [t("استدعاءات مفتوحة", "Open recalls"), summary.data.openRecalls],
                [t("تدخلات/بلاغات مفتوحة", "Open interventions/reports"), `${summary.data.openInterventions} / ${summary.data.openAdverseEvents}`],
                [t("طلبات أقسام/فواتير تحتاج متابعة", "Ward requests/invoices"), `${summary.data.openWardRequests} / ${summary.data.supplierInvoicesNeedingAttention}`],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">{label}</div><b className="mt-1 block">{value}</b>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {tab === "overview" && (
        <Card className="border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("ملف نوع الصيدلية والدولة", "Pharmacy type & country profile")}</CardTitle>
            <p className="text-sm text-slate-500">
              {profile.data
                ? `${profile.data.pharmacyType} · ${profile.data.countryCode} · ${profile.data.currencyCode} · ${profile.data.externalGate}`
                : t("لا ملف محفوظ بعد — اختر النوع والدولة.", "No profile saved yet — pick type and country.")}
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-4">
              <select className={selectClass} value={profileForm.pharmacyType} aria-label={t("نوع الصيدلية", "Pharmacy type")}
                onChange={e => setProfileForm({ ...profileForm, pharmacyType: e.target.value as typeof profileForm.pharmacyType })}>
                {PHARMACY_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
              </select>
              <select className={selectClass} value={profileForm.countryCode} aria-label={t("الدولة", "Country")}
                onChange={e => setProfileForm({ ...profileForm, countryCode: e.target.value as typeof profileForm.countryCode })}>
                <option value="EG">EG · EGP</option><option value="SA">SA · SAR</option><option value="OM">OM · OMR (3dp)</option>
              </select>
              <Input value={profileForm.licenseAuthority} placeholder={t("جهة الترخيص", "Licensing authority")} onChange={e => setProfileForm({ ...profileForm, licenseAuthority: e.target.value })} />
              <Input value={profileForm.licenseReference} placeholder={t("رقم الترخيص (يُحفظ مخفياً)", "Licence reference (stored masked)")} onChange={e => setProfileForm({ ...profileForm, licenseReference: e.target.value })} />
            </div>
            <Button size="sm" disabled={upsertProfile.isPending} onClick={() => upsertProfile.mutate({
              ...scope, pharmacyType: profileForm.pharmacyType, countryCode: profileForm.countryCode,
              licenseAuthority: profileForm.licenseAuthority.trim() || undefined,
              licenseReference: profileForm.licenseReference.trim() || undefined,
            })}>{t("حفظ الملف", "Save profile")}</Button>
            <div className="grid gap-2 md:grid-cols-3">
              <Input value={scanCode} placeholder={t("كود GS1 DataMatrix للمسح والتسجيل", "GS1 DataMatrix code to scan & log")} onChange={e => setScanCode(e.target.value)} />
              <Button size="sm" variant="outline" disabled={!scanCode.trim() || recordScan.isPending}
                onClick={() => recordScan.mutate({ ...scope, rawCode: scanCode.trim() })}>
                {t("مسح وتسجيل DataMatrix", "Scan & log DataMatrix")}
              </Button>
              <div className="flex gap-2">
                <Input value={transferId} inputMode="numeric" placeholder={t("رقم تحويل معتمد بين الفروع", "Approved inter-branch transfer ID")} onChange={e => setTransferId(e.target.value)} />
                <Button size="sm" variant="outline" disabled={!transferId || executeTransfer.isPending}
                  onClick={() => executeTransfer.mutate({ ...scope, transferId: Number(transferId) })}>
                  {t("تنفيذ التحويل", "Execute transfer")}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {tab === "stock" && (
        <>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("ملف الصنف الدوائي", "Product pharmacy profile")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {list(products.data as any, row => `#${row.id} ${row.nameAr} · ${row.scheduleClass} · ${row.storageCondition} · ${row.officialPrice}`)}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={productForm.productId} inputMode="numeric" placeholder={t("رقم الصنف", "Product ID")} onChange={e => setProductForm({ ...productForm, productId: e.target.value })} />
                <Input value={productForm.genericName} placeholder={t("الاسم العلمي", "Generic name")} onChange={e => setProductForm({ ...productForm, genericName: e.target.value })} />
                <Input value={productForm.strength} placeholder={t("التركيز", "Strength")} onChange={e => setProductForm({ ...productForm, strength: e.target.value })} />
                <Input value={productForm.dosageForm} placeholder={t("الشكل الدوائي", "Dosage form")} onChange={e => setProductForm({ ...productForm, dosageForm: e.target.value })} />
                <select className={selectClass} value={productForm.scheduleClass} aria-label={t("التصنيف", "Schedule class")}
                  onChange={e => setProductForm({ ...productForm, scheduleClass: e.target.value as typeof productForm.scheduleClass })}>
                  {["otc", "rx", "controlled", "narcotic", "restricted"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <select className={selectClass} value={productForm.storageCondition} aria-label={t("التخزين", "Storage")}
                  onChange={e => setProductForm({ ...productForm, storageCondition: e.target.value as typeof productForm.storageCondition })}>
                  {["room_temperature", "refrigerated", "frozen", "controlled_room", "protect_from_light", "other"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={productForm.substitutionGroup} placeholder={t("مجموعة الاستبدال", "Substitution group")} onChange={e => setProductForm({ ...productForm, substitutionGroup: e.target.value })} />
                <Input value={productForm.therapeuticGroup} placeholder={t("المجموعة العلاجية", "Therapeutic group")} onChange={e => setProductForm({ ...productForm, therapeuticGroup: e.target.value })} />
                <Input value={productForm.ingredientCodes} placeholder={t("أكواد المواد الفعالة (فاصلة)", "Ingredient codes (comma)")} onChange={e => setProductForm({ ...productForm, ingredientCodes: e.target.value })} />
                <Input value={productForm.minStock} inputMode="decimal" placeholder={t("حد أدنى للمخزون", "Min stock")} onChange={e => setProductForm({ ...productForm, minStock: e.target.value })} />
                <Input value={productForm.costPrice} inputMode="decimal" placeholder={t("سعر التكلفة", "Cost price")} onChange={e => setProductForm({ ...productForm, costPrice: e.target.value })} />
                <Input value={productForm.sellingPrice} inputMode="decimal" placeholder={t("سعر البيع/الرسمي", "Selling/official price")} onChange={e => setProductForm({ ...productForm, sellingPrice: e.target.value })} />
                <Input value={productForm.priceChangeReason} placeholder={t("سبب تغيير السعر", "Price change reason")} onChange={e => setProductForm({ ...productForm, priceChangeReason: e.target.value })} />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={productForm.requiresPrescription}
                    onChange={e => setProductForm({ ...productForm, requiresPrescription: e.target.checked })} />
                  {t("يحتاج وصفة", "Requires prescription")}
                </label>
              </div>
              <Button size="sm" disabled={!productForm.productId || upsertProduct.isPending} onClick={() => upsertProduct.mutate({
                ...scope, productId: Number(productForm.productId),
                genericName: productForm.genericName.trim() || undefined,
                strength: productForm.strength.trim() || undefined,
                dosageForm: productForm.dosageForm.trim() || undefined,
                scheduleClass: productForm.scheduleClass, storageCondition: productForm.storageCondition,
                substitutionGroup: productForm.substitutionGroup.trim() || undefined,
                therapeuticGroup: productForm.therapeuticGroup.trim() || undefined,
                ingredientCodes: productForm.ingredientCodes ? codes(productForm.ingredientCodes) : undefined,
                minStock: num(productForm.minStock), costPrice: num(productForm.costPrice),
                sellingPrice: num(productForm.sellingPrice),
                requiresPrescription: productForm.requiresPrescription,
                priceChangeReason: productForm.priceChangeReason.trim() || undefined,
              })}>{t("حفظ ملف الصنف", "Save product profile")}</Button>
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("التشغيلات والحجر وحركة المخزون", "Batches, holds & stock movements")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {list(batches.data as any, row => `#${row.id} صنف ${row.productId} · ${row.batchNumber} · ${row.quantityOnHand} · ${row.status} · ${row.expiryBucket}`)}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={batchForm.batchId} inputMode="numeric" placeholder={t("رقم التشغيلة", "Batch ID")} onChange={e => setBatchForm({ ...batchForm, batchId: e.target.value })} />
                <select className={selectClass} value={batchForm.status} aria-label={t("حالة التشغيلة", "Batch status")}
                  onChange={e => setBatchForm({ ...batchForm, status: e.target.value as typeof batchForm.status })}>
                  {["available", "quarantined", "recalled", "expired", "damaged", "returned_to_supplier", "disposed"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={batchForm.reason} placeholder={t("السبب", "Reason")} onChange={e => setBatchForm({ ...batchForm, reason: e.target.value })} />
                <Input value={batchForm.witnessUserId} inputMode="numeric" placeholder={t("شاهد (للمخدرات عند الإتلاف/الإرجاع)", "Witness (controlled disposal/return)")} onChange={e => setBatchForm({ ...batchForm, witnessUserId: e.target.value })} />
              </div>
              <Button size="sm" disabled={!batchForm.batchId || !batchForm.reason.trim() || setBatchHold.isPending}
                onClick={() => setBatchHold.mutate({
                  ...scope, batchId: Number(batchForm.batchId), status: batchForm.status,
                  reason: batchForm.reason.trim(), witnessUserId: num(batchForm.witnessUserId),
                })}>{t("تحديث حالة التشغيلة", "Update batch status")}</Button>
              {list(movements.data as any, row => `#${row.id} ${row.movementType} صنف ${row.productId} Δ${row.quantityDelta} · ${row.sourceType}:${row.sourceId}`)}
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("الجرد", "Stocktake")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Input className="max-w-72" value={stocktakeTitle} placeholder={t("عنوان الجرد", "Stocktake title")} onChange={e => setStocktakeTitle(e.target.value)} />
                <Button size="sm" disabled={stocktakeTitle.trim().length < 3 || createStocktake.isPending}
                  onClick={() => createStocktake.mutate({ ...scope, title: stocktakeTitle.trim(), blindCount: true, idempotencyKey: key("stocktake") })}>
                  {t("بدء جرد أعمى", "Start blind stocktake")}
                </Button>
              </div>
              {(stocktakes.data ?? []).slice(0, 20).map(row => (
                <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span>#{row.id} {row.title} · {row.status}</span>
                  {row.status === "counting" && <Button size="sm" variant="outline" onClick={() => transitionStocktake.mutate({ ...scope, sessionId: row.id, to: "pending_review" })}>{t("للمراجعة", "To review")}</Button>}
                  {row.status === "pending_review" && <Button size="sm" variant="outline" onClick={() => transitionStocktake.mutate({ ...scope, sessionId: row.id, to: "approved" })}>{t("اعتماد", "Approve")}</Button>}
                  {row.status === "approved" && <Button size="sm" variant="outline" onClick={() => transitionStocktake.mutate({ ...scope, sessionId: row.id, to: "posted" })}>{t("ترحيل الفروق", "Post variances")}</Button>}
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}

      {tab === "clinical" && (
        <>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("الملف الدوائي للمريض", "Patient medication profile")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <Input className="max-w-56" value={patientId} inputMode="numeric" placeholder={t("رقم المريض", "Patient ID")} onChange={e => setPatientId(e.target.value)} />
              {patientProfile.data?.profile && (
                <p className="rounded-xl bg-slate-50 p-3 text-sm">
                  {t("حساسية", "Allergies")}: {patientProfile.data.profile.allergies ?? "—"} ·
                  {" "}{t("حالات", "Conditions")}: {patientProfile.data.profile.conditions ?? "—"} ·
                  {" "}{patientProfile.data.profile.pregnancyStatus}
                </p>
              )}
              {list(patientProfile.data?.medications as any, row => `${row.medicationName ?? "—"} · ${row.status} · ${row.dose ?? ""} ${row.frequency ?? ""}`)}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={medForm.allergies} placeholder={t("الحساسية (مشفرة)", "Allergies (encrypted)")} onChange={e => setMedForm({ ...medForm, allergies: e.target.value })} />
                <Input value={medForm.allergyCodes} placeholder={t("أكواد الحساسية", "Allergy codes")} onChange={e => setMedForm({ ...medForm, allergyCodes: e.target.value })} />
                <Input value={medForm.conditions} placeholder={t("الحالات (مشفرة)", "Conditions (encrypted)")} onChange={e => setMedForm({ ...medForm, conditions: e.target.value })} />
                <Input value={medForm.conditionCodes} placeholder={t("أكواد الحالات", "Condition codes")} onChange={e => setMedForm({ ...medForm, conditionCodes: e.target.value })} />
              </div>
              <Button size="sm" disabled={!patientId || upsertMedProfile.isPending} onClick={() => upsertMedProfile.mutate({
                ...scope, patientId: Number(patientId),
                allergies: medForm.allergies.trim() || undefined, allergyCodes: codes(medForm.allergyCodes),
                conditions: medForm.conditions.trim() || undefined, conditionCodes: codes(medForm.conditionCodes),
                pregnancyStatus: "unknown", renalImpairment: false, hepaticImpairment: false,
                consentStatus: "granted", preferredLanguage: language,
              })}>{t("حفظ الملف الدوائي", "Save medication profile")}</Button>
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={medForm.medicationName} placeholder={t("اسم الدواء الحالي", "Current medication")} onChange={e => setMedForm({ ...medForm, medicationName: e.target.value })} />
                <Input value={medForm.ingredientCodes} placeholder={t("أكواد المواد الفعالة", "Ingredient codes")} onChange={e => setMedForm({ ...medForm, ingredientCodes: e.target.value })} />
                <Input value={medForm.dose} placeholder={t("الجرعة", "Dose")} onChange={e => setMedForm({ ...medForm, dose: e.target.value })} />
                <Input value={medForm.frequency} placeholder={t("التكرار", "Frequency")} onChange={e => setMedForm({ ...medForm, frequency: e.target.value })} />
              </div>
              <Button size="sm" variant="outline" disabled={!patientId || medForm.medicationName.trim().length < 2 || upsertMedication.isPending}
                onClick={() => upsertMedication.mutate({
                  ...scope, patientId: Number(patientId), medicationName: medForm.medicationName.trim(),
                  ingredientCodes: codes(medForm.ingredientCodes),
                  dose: medForm.dose.trim() || undefined, frequency: medForm.frequency.trim() || undefined,
                  source: "patient_reported", status: "current", idempotencyKey: key("med"),
                })}>{t("تسجيل دواء حالي", "Record current medication")}</Button>
              {timeline.data && (
                <p className="text-sm text-slate-600">
                  {t("الخط الزمني", "Timeline")}: {t("صرف", "dispenses")} {timeline.data.dispenses.length} ·
                  {" "}{t("أدوية", "meds")} {timeline.data.medications.length} ·
                  {" "}{t("إعادة صرف", "refills")} {timeline.data.refills.length} ·
                  {" "}{t("خدمات", "services")} {timeline.data.services.length}
                </p>
              )}
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("قواعد الفحص الموثقة محلياً والتدخلات", "Locally verified screening rules & interventions")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {list(rules.data as any, row => `#${row.id} ${row.ruleType} ${row.leftCode}${row.rightCode ? ` × ${row.rightCode}` : ""} · ${row.severity} · ${row.active ? "active" : "inactive"} · ${row.sourceReference}`)}
              <div className="grid gap-2 md:grid-cols-4">
                <select className={selectClass} value={ruleForm.ruleType} aria-label={t("نوع القاعدة", "Rule type")}
                  onChange={e => setRuleForm({ ...ruleForm, ruleType: e.target.value as typeof ruleForm.ruleType })}>
                  {["allergy", "interaction", "duplicate_therapy", "contraindication", "pregnancy", "renal", "hepatic"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={ruleForm.leftCode} placeholder={t("الكود الأول", "Left code")} onChange={e => setRuleForm({ ...ruleForm, leftCode: e.target.value })} />
                <Input value={ruleForm.rightCode} placeholder={t("الكود الثاني", "Right code")} onChange={e => setRuleForm({ ...ruleForm, rightCode: e.target.value })} />
                <select className={selectClass} value={ruleForm.severity} aria-label={t("الخطورة", "Severity")}
                  onChange={e => setRuleForm({ ...ruleForm, severity: e.target.value as typeof ruleForm.severity })}>
                  {["info", "warning", "major", "contraindicated"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={ruleForm.messageAr} placeholder={t("رسالة التحذير", "Warning message")} onChange={e => setRuleForm({ ...ruleForm, messageAr: e.target.value })} />
                <Input value={ruleForm.sourceReference} placeholder={t("المصدر الموثق", "Verified source reference")} onChange={e => setRuleForm({ ...ruleForm, sourceReference: e.target.value })} />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ruleForm.verified} onChange={e => setRuleForm({ ...ruleForm, verified: e.target.checked })} />{t("موثقة", "Verified")}</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ruleForm.active} onChange={e => setRuleForm({ ...ruleForm, active: e.target.checked })} />{t("مفعلة", "Active")}</label>
              </div>
              <Button size="sm" disabled={!ruleForm.leftCode.trim() || ruleForm.messageAr.trim().length < 3 || ruleForm.sourceReference.trim().length < 3 || upsertRule.isPending}
                onClick={() => upsertRule.mutate({
                  ...scope, ruleType: ruleForm.ruleType, leftCode: ruleForm.leftCode.trim(),
                  rightCode: ruleForm.rightCode.trim() || undefined, severity: ruleForm.severity,
                  messageAr: ruleForm.messageAr.trim(), sourceReference: ruleForm.sourceReference.trim(),
                  verified: ruleForm.verified, active: ruleForm.active,
                })}>{t("حفظ القاعدة", "Save rule")}</Button>
              {list(interventions.data as any, row => `#${row.id} ${row.interventionType} · ${row.severity} · ${row.status} · ${row.detail ?? ""}`)}
              <div className="grid gap-2 md:grid-cols-2">
                <Input value={interventionForm.detail} placeholder={t("تفاصيل التدخل/الاستفسار", "Intervention/query detail")} onChange={e => setInterventionForm({ ...interventionForm, detail: e.target.value })} />
                <Input value={interventionForm.action} placeholder={t("الإجراء", "Action")} onChange={e => setInterventionForm({ ...interventionForm, action: e.target.value })} />
              </div>
              <Button size="sm" variant="outline" disabled={interventionForm.detail.trim().length < 3 || createIntervention.isPending}
                onClick={() => createIntervention.mutate({
                  ...scope, patientId: num(patientId), interventionType: "clinical_check", severity: "warning",
                  detail: interventionForm.detail.trim(), action: interventionForm.action.trim() || undefined,
                  prescriberContacted: false, idempotencyKey: key("intervention"),
                })}>{t("تسجيل تدخل صيدلي", "Record intervention")}</Button>
            </CardContent>
          </Card>
        </>
      )}

      {tab === "queue" && (
        <>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("قائمة الصرف والفحص الأخير والمشورة", "Dispensing queue, final check & counselling")}</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {(queue.data ?? []).slice(0, 30).map(row => (
                <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span>#{row.id} · {row.queueStatus} · {t("مريض", "patient")} {row.patientId ?? "—"}</span>
                  {row.queueStatus === "pending_final_check" && (
                    <Button size="sm" variant="outline" onClick={() => transitionCheck.mutate({
                      ...scope, checkId: row.id, to: "ready", counsellingCompleted: true,
                      counsellingLanguage: language, teachBackConfirmed: true, leafletProvided: true,
                    })}>{t("فحص أخير + مشورة → جاهز", "Final check + counselling → ready")}</Button>
                  )}
                  {row.queueStatus === "ready" && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => transitionCheck.mutate({ ...scope, checkId: row.id, to: "will_call" })}>{t("انتظار استلام", "Will-call")}</Button>
                      <Button size="sm" variant="outline" onClick={() => transitionCheck.mutate({ ...scope, checkId: row.id, to: "picked_up" })}>{t("استُلم", "Picked up")}</Button>
                      <Button size="sm" variant="outline" onClick={() => transitionCheck.mutate({ ...scope, checkId: row.id, to: "out_for_delivery" })}>{t("خرج للتوصيل", "Out for delivery")}</Button>
                    </>
                  )}
                  {row.queueStatus === "out_for_delivery" && (
                    <Button size="sm" variant="outline" onClick={() => transitionCheck.mutate({ ...scope, checkId: row.id, to: "delivered" })}>{t("سُلّم", "Delivered")}</Button>
                  )}
                </div>
              ))}
              {!(queue.data ?? []).length && <p className="text-sm text-slate-500">{t("لا عناصر في القائمة.", "Queue is empty.")}</p>}
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("إعادة الصرف والالتزام", "Refills & adherence")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <Input className="max-w-56" value={patientId} inputMode="numeric" placeholder={t("رقم المريض", "Patient ID")} onChange={e => setPatientId(e.target.value)} />
              {(refills.data ?? []).slice(0, 30).map(row => (
                <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span>#{row.id} صنف {row.productId} · {row.state} · {new Date(row.nextDueAt).toLocaleDateString()} · {row.refillsUsed}/{row.refillsAuthorized}</span>
                  {row.status === "active" && (
                    <Button size="sm" variant="outline" onClick={() => transitionRefill.mutate({ ...scope, refillPlanId: row.id, to: "dispensed" })}>
                      {t("سجل إعادة صرف", "Mark dispensed")}
                    </Button>
                  )}
                </div>
              ))}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={refillForm.productId} inputMode="numeric" placeholder={t("رقم الصنف", "Product ID")} onChange={e => setRefillForm({ ...refillForm, productId: e.target.value })} />
                <Input value={refillForm.daysSupply} inputMode="numeric" placeholder={t("أيام الإمداد", "Days supply")} onChange={e => setRefillForm({ ...refillForm, daysSupply: e.target.value })} />
                <Input value={refillForm.refillsAuthorized} inputMode="numeric" placeholder={t("إعادات مصرح بها", "Refills authorized")} onChange={e => setRefillForm({ ...refillForm, refillsAuthorized: e.target.value })} />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={refillForm.reminderConsent} onChange={e => setRefillForm({ ...refillForm, reminderConsent: e.target.checked })} />{t("موافقة تذكير واتساب", "WhatsApp reminder consent")}</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={refillForm.blisterPackaging} onChange={e => setRefillForm({ ...refillForm, blisterPackaging: e.target.checked })} />{t("تغليف جرعات", "Blister packaging")}</label>
              </div>
              <Button size="sm" disabled={!patientId || !refillForm.productId || createRefill.isPending}
                onClick={() => createRefill.mutate({
                  ...scope, patientId: Number(patientId), productId: Number(refillForm.productId),
                  daysSupply: Number(refillForm.daysSupply), refillsAuthorized: Number(refillForm.refillsAuthorized),
                  reminderChannel: refillForm.reminderConsent ? "whatsapp" : "none",
                  reminderConsent: refillForm.reminderConsent, blisterPackaging: refillForm.blisterPackaging,
                  idempotencyKey: key("refill"),
                })}>{t("إنشاء خطة إعادة صرف", "Create refill plan")}</Button>
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("الخدمات الصيدلية (مراجعة/تطعيم/قياسات)", "Pharmacy services (review/vaccination/screening)")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {(services.data ?? []).slice(0, 30).map(row => (
                <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span>#{row.id} {row.serviceType} · {row.status} · {new Date(row.scheduledAt).toLocaleString()}</span>
                  {row.status === "scheduled" && <Button size="sm" variant="outline" onClick={() => transitionService.mutate({ ...scope, bookingId: row.id, to: "checked_in" })}>{t("حضور", "Check in")}</Button>}
                  {row.status === "checked_in" && <Button size="sm" variant="outline" onClick={() => transitionService.mutate({ ...scope, bookingId: row.id, to: "completed", consentStatus: "granted" })}>{t("إكمال بموافقة", "Complete with consent")}</Button>}
                </div>
              ))}
              <div className="grid gap-2 md:grid-cols-4">
                <select className={selectClass} value={serviceForm.serviceType} aria-label={t("نوع الخدمة", "Service type")}
                  onChange={e => setServiceForm({ ...serviceForm, serviceType: e.target.value as typeof serviceForm.serviceType })}>
                  {["medication_review", "mtm", "vaccination", "blood_pressure", "glucose", "cholesterol", "weight", "smoking_cessation", "inhaler_technique", "adherence_support", "screening", "home_visit", "telepharmacy", "other"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input type="datetime-local" value={serviceForm.scheduledAt} aria-label={t("الموعد", "Scheduled at")} onChange={e => setServiceForm({ ...serviceForm, scheduledAt: e.target.value })} />
                <select className={selectClass} value={serviceForm.consentStatus} aria-label={t("الموافقة", "Consent")}
                  onChange={e => setServiceForm({ ...serviceForm, consentStatus: e.target.value as typeof serviceForm.consentStatus })}>
                  {["pending", "granted", "withdrawn"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={serviceForm.feeAmount} inputMode="decimal" placeholder={t("الرسوم", "Fee")} onChange={e => setServiceForm({ ...serviceForm, feeAmount: e.target.value })} />
              </div>
              <Button size="sm" disabled={!patientId || !serviceForm.scheduledAt || createService.isPending}
                onClick={() => createService.mutate({
                  ...scope, patientId: Number(patientId), serviceType: serviceForm.serviceType,
                  scheduledAt: new Date(serviceForm.scheduledAt), consentStatus: serviceForm.consentStatus,
                  feeAmount: num(serviceForm.feeAmount),
                  currencyCode: profile.data?.currencyCode ?? "EGP", idempotencyKey: key("service"),
                })}>{t("حجز خدمة", "Book service")}</Button>
            </CardContent>
          </Card>
        </>
      )}

      {tab === "controlled" && (
        <>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("سجل الأدوية المراقبة/المخدرة", "Controlled/narcotics register")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {list(controlled.data as any, row => `#${row.id} صنف ${row.productId} · ${row.entryType} Δ${row.quantityDelta} · رصيد ${row.balanceAfter}`)}
              <div className="grid gap-2 md:grid-cols-5">
                <Input value={controlledForm.productId} inputMode="numeric" placeholder={t("رقم الصنف المراقب", "Controlled product ID")} onChange={e => setControlledForm({ ...controlledForm, productId: e.target.value })} />
                <select className={selectClass} value={controlledForm.entryType} aria-label={t("نوع القيد", "Entry type")}
                  onChange={e => setControlledForm({ ...controlledForm, entryType: e.target.value as typeof controlledForm.entryType })}>
                  {["receipt", "adjustment", "count", "destruction", "supplier_return", "transfer_in", "transfer_out", "opening_balance"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={controlledForm.quantityDelta} inputMode="decimal" placeholder={t("الكمية (+/-)", "Quantity delta (+/-)")} onChange={e => setControlledForm({ ...controlledForm, quantityDelta: e.target.value })} />
                <Input value={controlledForm.reason} placeholder={t("السبب", "Reason")} onChange={e => setControlledForm({ ...controlledForm, reason: e.target.value })} />
                <Input value={controlledForm.witnessUserId} inputMode="numeric" placeholder={t("رقم الشاهد", "Witness user ID")} onChange={e => setControlledForm({ ...controlledForm, witnessUserId: e.target.value })} />
              </div>
              <Button size="sm" disabled={!controlledForm.productId || !controlledForm.quantityDelta || controlledForm.reason.trim().length < 3 || !controlledForm.witnessUserId || recordControlled.isPending}
                onClick={() => recordControlled.mutate({
                  ...scope, productId: Number(controlledForm.productId), entryType: controlledForm.entryType,
                  quantityDelta: Number(controlledForm.quantityDelta), reason: controlledForm.reason.trim(),
                  witnessUserId: Number(controlledForm.witnessUserId), idempotencyKey: key("controlled"),
                })}>{t("تسجيل قيد بشاهد", "Record witnessed entry")}</Button>
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("الاستدعاءات", "Recalls")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {(recalls.data ?? []).slice(0, 20).map(row => (
                <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span>#{row.id} · {row.status} · {t("مرضى محددون", "patients identified")} {row.patientsIdentified} · {row.reason ?? ""}</span>
                  {row.status === "quarantined" && <Button size="sm" variant="outline" onClick={() => transitionRecall.mutate({ ...scope, recallId: row.id, to: "notifying" })}>{t("إخطار", "Notifying")}</Button>}
                  {row.status === "notifying" && <Button size="sm" variant="outline" onClick={() => transitionRecall.mutate({ ...scope, recallId: row.id, to: "disposition" })}>{t("تصرف", "Disposition")}</Button>}
                  {row.status === "disposition" && <Button size="sm" variant="outline" onClick={() => transitionRecall.mutate({ ...scope, recallId: row.id, to: "closed" })}>{t("إغلاق", "Close")}</Button>}
                </div>
              ))}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={recallForm.productId} inputMode="numeric" placeholder={t("رقم الصنف", "Product ID")} onChange={e => setRecallForm({ ...recallForm, productId: e.target.value })} />
                <Input value={recallForm.batchNumber} placeholder={t("رقم التشغيلة", "Batch number")} onChange={e => setRecallForm({ ...recallForm, batchNumber: e.target.value })} />
                <Input value={recallForm.reason} placeholder={t("سبب الاستدعاء", "Recall reason")} onChange={e => setRecallForm({ ...recallForm, reason: e.target.value })} />
                <Input value={recallForm.externalReference} placeholder={t("مرجع خارجي يدوي", "Manual external reference")} onChange={e => setRecallForm({ ...recallForm, externalReference: e.target.value })} />
              </div>
              <Button size="sm" disabled={recallForm.reason.trim().length < 3 || createRecall.isPending}
                onClick={() => createRecall.mutate({
                  ...scope, productId: num(recallForm.productId),
                  batchNumber: recallForm.batchNumber.trim() || undefined,
                  reason: recallForm.reason.trim(), source: "internal", severity: "high",
                  externalReference: recallForm.externalReference.trim() || undefined,
                  idempotencyKey: key("recall"),
                })}>{t("إنشاء استدعاء وحجر", "Create recall & quarantine")}</Button>
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("اليقظة الدوائية وأخطاء الأدوية", "Pharmacovigilance & medication errors")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {list(adverse.data as any, row => `#${row.id} ${row.reportType} · ${row.severity} · ${row.status} · ${row.event ?? ""}`)}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={adverseForm.productId} inputMode="numeric" placeholder={t("رقم الصنف", "Product ID")} onChange={e => setAdverseForm({ ...adverseForm, productId: e.target.value })} />
                <select className={selectClass} value={adverseForm.reportType} aria-label={t("نوع البلاغ", "Report type")}
                  onChange={e => setAdverseForm({ ...adverseForm, reportType: e.target.value as typeof adverseForm.reportType })}>
                  {["adverse_event", "medication_error", "near_miss", "product_quality", "other"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <select className={selectClass} value={adverseForm.severity} aria-label={t("الخطورة", "Severity")}
                  onChange={e => setAdverseForm({ ...adverseForm, severity: e.target.value as typeof adverseForm.severity })}>
                  {["low", "medium", "high", "critical"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={adverseForm.event} placeholder={t("وصف الحدث (مشفر)", "Event narrative (encrypted)")} onChange={e => setAdverseForm({ ...adverseForm, event: e.target.value })} />
                <Input value={adverseForm.action} placeholder={t("الإجراء/النتيجة", "Action/outcome")} onChange={e => setAdverseForm({ ...adverseForm, action: e.target.value })} />
              </div>
              <Button size="sm" disabled={adverseForm.event.trim().length < 3 || createAdverse.isPending}
                onClick={() => createAdverse.mutate({
                  ...scope, patientId: num(patientId), productId: num(adverseForm.productId),
                  reportType: adverseForm.reportType, severity: adverseForm.severity, serious: adverseForm.severity === "critical",
                  event: adverseForm.event.trim(), action: adverseForm.action.trim() || undefined,
                  idempotencyKey: key("adverse"),
                })}>{t("تسجيل بلاغ داخلي", "Record internal report")}</Button>
            </CardContent>
          </Card>
        </>
      )}

      {tab === "ward" && (
        <>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("طلبات الأقسام/الجرعة الواحدة/الصيدلية المركزية", "Ward / unit-dose / central-fill requests")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {(ward.data ?? []).slice(0, 30).map(row => (
                <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span>#{row.id} {row.requestType} · {row.wardName} · {row.priority} · {row.status}</span>
                  {row.status === "requested" && <Button size="sm" variant="outline" onClick={() => transitionWard.mutate({ ...scope, requestId: row.id, to: "approved" })}>{t("اعتماد", "Approve")}</Button>}
                  {(row.status === "approved" || row.status === "preparing") && <Button size="sm" variant="outline" onClick={() => transitionWard.mutate({ ...scope, requestId: row.id, to: "issued" })}>{t("صرف FEFO", "Issue FEFO")}</Button>}
                  {row.status === "issued" && <Button size="sm" variant="outline" onClick={() => transitionWard.mutate({ ...scope, requestId: row.id, to: "received" })}>{t("استلام القسم", "Ward received")}</Button>}
                </div>
              ))}
              <div className="grid gap-2 md:grid-cols-5">
                <select className={selectClass} value={wardForm.requestType} aria-label={t("نوع الطلب", "Request type")}
                  onChange={e => setWardForm({ ...wardForm, requestType: e.target.value as typeof wardForm.requestType })}>
                  {["ward_stock", "unit_dose", "patient_specific", "emergency", "satellite", "central_fill"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={wardForm.wardName} placeholder={t("القسم/الوجهة", "Ward/destination")} onChange={e => setWardForm({ ...wardForm, wardName: e.target.value })} />
                <Input value={wardForm.productId} inputMode="numeric" placeholder={t("رقم الصنف", "Product ID")} onChange={e => setWardForm({ ...wardForm, productId: e.target.value })} />
                <Input value={wardForm.quantity} inputMode="decimal" placeholder={t("الكمية", "Quantity")} onChange={e => setWardForm({ ...wardForm, quantity: e.target.value })} />
                <select className={selectClass} value={wardForm.priority} aria-label={t("الأولوية", "Priority")}
                  onChange={e => setWardForm({ ...wardForm, priority: e.target.value as typeof wardForm.priority })}>
                  {["low", "normal", "high", "urgent"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <Button size="sm" disabled={wardForm.wardName.trim().length < 2 || !wardForm.productId || createWard.isPending}
                onClick={() => createWard.mutate({
                  ...scope, requestType: wardForm.requestType, wardName: wardForm.wardName.trim(),
                  patientId: wardForm.requestType === "patient_specific" ? num(patientId) : undefined,
                  priority: wardForm.priority,
                  lines: [{ productId: Number(wardForm.productId), requestedQuantity: Number(wardForm.quantity) }],
                  idempotencyKey: key("ward"),
                })}>{t("إنشاء طلب", "Create request")}</Button>
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("الدليل العلاجي", "Formulary")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {list(formulary.data as any, row => `#${row.id} صنف ${row.productId} · ${row.status}${row.priorAuthorizationRequired ? " · PA" : ""} · ${row.restrictionNote ?? ""}`)}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={formularyForm.productId} inputMode="numeric" placeholder={t("رقم الصنف", "Product ID")} onChange={e => setFormularyForm({ ...formularyForm, productId: e.target.value })} />
                <select className={selectClass} value={formularyForm.status} aria-label={t("حالة الدليل", "Formulary status")}
                  onChange={e => setFormularyForm({ ...formularyForm, status: e.target.value as typeof formularyForm.status })}>
                  {["preferred", "approved", "restricted", "non_formulary", "removed"].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
                <Input value={formularyForm.restrictionNote} placeholder={t("ملاحظة القيد", "Restriction note")} onChange={e => setFormularyForm({ ...formularyForm, restrictionNote: e.target.value })} />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={formularyForm.priorAuthorizationRequired} onChange={e => setFormularyForm({ ...formularyForm, priorAuthorizationRequired: e.target.checked })} />{t("موافقة مسبقة", "Prior authorization")}</label>
              </div>
              <Button size="sm" disabled={!formularyForm.productId || upsertFormulary.isPending}
                onClick={() => upsertFormulary.mutate({
                  ...scope, productId: Number(formularyForm.productId), status: formularyForm.status,
                  restrictionNote: formularyForm.restrictionNote.trim() || undefined,
                  priorAuthorizationRequired: formularyForm.priorAuthorizationRequired, active: true,
                })}>{t("حفظ في الدليل", "Save formulary item")}</Button>
            </CardContent>
          </Card>
        </>
      )}

      {tab === "supplier" && (
        <>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("فواتير الموردين والمطابقة الثلاثية", "Supplier invoices & three-way match")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {(invoices.data ?? []).slice(0, 30).map(row => (
                <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span>#{row.id} {row.invoiceNumber} · {row.status} · {row.totalAmount} {row.currencyCode} · Δ{row.varianceAmount ?? "—"}</span>
                  {row.status === "matched" && <Button size="sm" variant="outline" onClick={() => transitionInvoice.mutate({ ...scope, invoiceId: row.id, to: "approved" })}>{t("اعتماد", "Approve")}</Button>}
                  {row.status === "approved" && <Button size="sm" variant="outline" onClick={() => transitionInvoice.mutate({ ...scope, invoiceId: row.id, to: "paid", paidAmount: Number(row.totalAmount) })}>{t("سداد كامل", "Pay in full")}</Button>}
                </div>
              ))}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={invoiceForm.supplierId} inputMode="numeric" placeholder={t("رقم المورد", "Supplier ID")} onChange={e => setInvoiceForm({ ...invoiceForm, supplierId: e.target.value })} />
                <Input value={invoiceForm.purchaseOrderId} inputMode="numeric" placeholder={t("رقم أمر الشراء", "PO ID")} onChange={e => setInvoiceForm({ ...invoiceForm, purchaseOrderId: e.target.value })} />
                <Input value={invoiceForm.goodsReceiptId} inputMode="numeric" placeholder={t("رقم إذن الاستلام", "Goods receipt ID")} onChange={e => setInvoiceForm({ ...invoiceForm, goodsReceiptId: e.target.value })} />
                <Input value={invoiceForm.invoiceNumber} placeholder={t("رقم الفاتورة", "Invoice number")} onChange={e => setInvoiceForm({ ...invoiceForm, invoiceNumber: e.target.value })} />
                <Input value={invoiceForm.subtotal} inputMode="decimal" placeholder={t("قبل الضريبة", "Subtotal")} onChange={e => setInvoiceForm({ ...invoiceForm, subtotal: e.target.value })} />
                <Input value={invoiceForm.taxAmount} inputMode="decimal" placeholder={t("الضريبة", "Tax")} onChange={e => setInvoiceForm({ ...invoiceForm, taxAmount: e.target.value })} />
                <Input value={invoiceForm.totalAmount} inputMode="decimal" placeholder={t("الإجمالي", "Total")} onChange={e => setInvoiceForm({ ...invoiceForm, totalAmount: e.target.value })} />
                <Input type="date" value={invoiceForm.dueDate} aria-label={t("الاستحقاق", "Due date")} onChange={e => setInvoiceForm({ ...invoiceForm, dueDate: e.target.value })} />
              </div>
              <Button size="sm" disabled={!invoiceForm.supplierId || !invoiceForm.invoiceNumber.trim() || !invoiceForm.totalAmount || createInvoice.isPending}
                onClick={() => createInvoice.mutate({
                  ...scope, supplierId: Number(invoiceForm.supplierId),
                  purchaseOrderId: num(invoiceForm.purchaseOrderId), goodsReceiptId: num(invoiceForm.goodsReceiptId),
                  invoiceNumber: invoiceForm.invoiceNumber.trim(), invoiceDate: new Date(),
                  dueDate: invoiceForm.dueDate ? new Date(invoiceForm.dueDate) : undefined,
                  subtotal: Number(invoiceForm.subtotal || invoiceForm.totalAmount),
                  taxAmount: Number(invoiceForm.taxAmount || 0), discountAmount: 0,
                  totalAmount: Number(invoiceForm.totalAmount),
                  currencyCode: profile.data?.currencyCode ?? "EGP", tolerance: 0.01,
                  idempotencyKey: key("supplier-invoice"),
                })}>{t("تسجيل ومطابقة ثلاثية", "Record & three-way match")}</Button>
            </CardContent>
          </Card>
          <Card className="border-0 bg-white shadow-sm">
            <CardHeader><CardTitle>{t("الأسعار والاستبدال", "Prices & substitution")}</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {list(prices.data as any, row => `#${row.id} صنف ${row.productId} · بيع ${row.oldSellingPrice ?? "—"}→${row.newSellingPrice ?? "—"} · تكلفة ${row.oldCostPrice ?? "—"}→${row.newCostPrice ?? "—"} · ${row.reason}`)}
              <div className="grid gap-2 md:grid-cols-3">
                <Input value={priceForm.productId} inputMode="numeric" placeholder={t("رقم الصنف", "Product ID")} onChange={e => setPriceForm({ ...priceForm, productId: e.target.value })} />
                <Input value={priceForm.newPrice} inputMode="decimal" placeholder={t("السعر الجديد", "New price")} onChange={e => setPriceForm({ ...priceForm, newPrice: e.target.value })} />
                <Input value={priceForm.reason} placeholder={t("السبب", "Reason")} onChange={e => setPriceForm({ ...priceForm, reason: e.target.value })} />
              </div>
              <Button size="sm" disabled={!priceForm.productId || !priceForm.newPrice || priceForm.reason.trim().length < 3 || recordPrice.isPending}
                onClick={() => recordPrice.mutate({
                  ...scope, productId: Number(priceForm.productId), priceType: "selling",
                  newPrice: Number(priceForm.newPrice), currencyCode: profile.data?.currencyCode ?? "EGP",
                  reason: priceForm.reason.trim(),
                })}>{t("تسجيل تغيير سعر", "Record price change")}</Button>
              {list(substitutions.data as any, row => `#${row.id} ${row.originalProductId ?? "—"}→${row.dispensedProductId} · Δ${row.priceDifference} · ${row.reason}`)}
              <div className="grid gap-2 md:grid-cols-4">
                <Input value={subForm.originalProductId} inputMode="numeric" placeholder={t("الصنف الأصلي", "Original product ID")} onChange={e => setSubForm({ ...subForm, originalProductId: e.target.value })} />
                <Input value={subForm.substituteProductId} inputMode="numeric" placeholder={t("البديل", "Substitute product ID")} onChange={e => setSubForm({ ...subForm, substituteProductId: e.target.value })} />
                <Input value={subForm.quantity} inputMode="decimal" placeholder={t("الكمية", "Quantity")} onChange={e => setSubForm({ ...subForm, quantity: e.target.value })} />
                <Input value={subForm.reason} placeholder={t("سبب الاستبدال", "Substitution reason")} onChange={e => setSubForm({ ...subForm, reason: e.target.value })} />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={subForm.patientConsent} onChange={e => setSubForm({ ...subForm, patientConsent: e.target.checked })} />{t("موافقة المريض", "Patient consent")}</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={subForm.prescriberConsent} onChange={e => setSubForm({ ...subForm, prescriberConsent: e.target.checked })} />{t("موافقة الواصف", "Prescriber consent")}</label>
              </div>
              <Button size="sm" variant="outline" disabled={!subForm.originalProductId || !subForm.substituteProductId || subForm.reason.trim().length < 3 || recordSubstitution.isPending}
                onClick={() => recordSubstitution.mutate({
                  ...scope, patientId: num(patientId),
                  originalProductId: Number(subForm.originalProductId),
                  substituteProductId: Number(subForm.substituteProductId),
                  quantity: Number(subForm.quantity), reason: subForm.reason.trim(),
                  patientConsent: subForm.patientConsent, prescriberConsent: subForm.prescriberConsent,
                  substitutionAllowedByPrescriber: true, idempotencyKey: key("substitution"),
                })}>{t("تسجيل استبدال مكافئ", "Record equivalent substitution")}</Button>
            </CardContent>
          </Card>
        </>
      )}

      {tab === "reports" && reports.data && (
        <Card className="border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("تقارير الصيدلية", "Pharmacy reports")}</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-2 text-center md:grid-cols-4">
              {[
                [t("منتهي", "Expired"), reports.data.expiry.expired],
                [t("ينتهي ٣٠ يوم", "Expiring 30d"), reports.data.expiry.within_30_days],
                [t("ينتهي ٩٠ يوم", "Expiring 90d"), reports.data.expiry.within_90_days],
                [t("قيمة بالتكلفة", "Value at cost"), reports.data.stockValueAtCost],
                [t("قيمة بسعر البيع", "Value at selling"), reports.data.stockValueAtSelling],
                [t("إعادة صرف مستحقة", "Refills due"), reports.data.refillDue],
                [t("فواتير مورد متأخرة", "Overdue supplier invoices"), reports.data.supplierInvoiceAging],
                [t("استدعاءات مفتوحة", "Open recalls"), reports.data.openRecalls],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">{label}</div><b className="mt-1 block">{value}</b>
                </div>
              ))}
            </div>
            <p>{t("أصناف تحت الحد الأدنى", "Low-stock products")}: {reports.data.lowStock.map(item => `${item.name} (${item.stock}/${item.minStock})`).join(" · ") || "—"}</p>
            <p>{t("أرصدة المراقبة", "Controlled balances")}: {reports.data.controlledBalances.map(item => `#${item.productId}=${item.balance}`).join(" · ") || "—"}</p>
            <p>{t("عمليات صرف مسجلة (آخر ١٠٠٠)", "Dispenses (latest 1000)")}: {reports.data.dispenses}</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
