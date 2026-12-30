import { useMemo, useState } from "react";
import { skipToken } from "@tanstack/react-query";
import { Globe2 } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useLocalization } from "@/contexts/LocalizationContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { COUNTRY_PACK_PROFILES, type FocusCountryCode } from "@shared/country-packs";

/**
 * Country packs EG/SA/OM workspace: per-country defaults (currency,
 * timezone, phone, VAT), branch tax settings, standalone tax calculator,
 * e-invoice DRAFTS (ETA/ZATCA/OTA-shaped, manual submission recording
 * only), insurance payer records, identity validation and the draft
 * regulations checklist. Honesty banner is part of the contract: no
 * automatic submission to any authority or payer exists.
 */

const key = (prefix: string) =>
  `medora-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export function CountryPacksWorkspace({
  organizationId, branchId,
}: {
  organizationId: number | null;
  branchId: number | null;
}) {
  const { language, direction } = useLocalization();
  const t = (ar: string, en: string) => (language === "ar" ? ar : en);
  const [country, setCountry] = useState<FocusCountryCode>("EG");
  const [status, setStatus] = useState("");
  const scope = organizationId && branchId ? { organizationId, branchId } : null;
  const profile = COUNTRY_PACK_PROFILES[country];
  const onError = (error: { message?: string }) =>
    setStatus(error.message || t("تعذر تنفيذ العملية.", "The operation could not be completed."));

  const branchCountry = trpc.countryPacks.branchCountry.useQuery(scope ?? skipToken, { retry: false });
  const drafts = trpc.countryPacks.eInvoiceDrafts.useQuery(
    scope ? { ...scope, countryCode: country } : skipToken, { retry: false });
  const checklist = trpc.countryPacks.regulationChecklist.useQuery({ countryCode: country }, { retry: false });
  const [summaryRange, setSummaryRange] = useState({ from: "", to: "" });
  const taxSummary = trpc.countryPacks.taxSummary.useQuery(
    scope && summaryRange.from && summaryRange.to
      ? { ...scope, countryCode: country, from: new Date(summaryRange.from), to: new Date(summaryRange.to) }
      : skipToken,
    { retry: false });

  const refreshAll = async () => {
    await Promise.all([branchCountry.refetch(), drafts.refetch(), taxSummary.refetch()]);
  };
  const done = (message: string) => async () => { setStatus(message); await refreshAll(); };

  const seed = trpc.countryPacks.seedCountryPack.useMutation({
    onSuccess: async result => {
      setStatus(t(
        `بُذرت حزمة ${result.countryCode}: إعدادات ضريبة افتراضية غير مؤكدة محلياً، ${result.payerTemplatesCreated} قالب جهة تأمين، حزمة امتثال ${result.compliancePackStatus ?? "غير منشأة (لا ملف اختصاص)"}. لا شيء مؤكد أو معتمد تلقائياً.`,
        `${result.countryCode} pack seeded: unverified default tax settings, ${result.payerTemplatesCreated} payer templates, compliance pack ${result.compliancePackStatus ?? "not created (no jurisdiction profile)"}. Nothing is auto-verified or approved.`));
      await refreshAll();
    }, onError });
  const saveSettings = trpc.countryPacks.saveTaxSettings.useMutation({
    onSuccess: done(t("حُفظت إعدادات ضريبة الفرع.", "Branch tax settings saved.")), onError });
  const createDraft = trpc.countryPacks.createEInvoiceDraft.useMutation({
    onSuccess: async result => {
      setStatus(t(
        `أُنشئت مسودة فاتورة إلكترونية #${result.draftId} (${result.profile}) — بوابة الاعتماد NOT_CONFIGURED، لا إرسال آلي.`,
        `E-invoice draft #${result.draftId} created (${result.profile}) — credential gate NOT_CONFIGURED, no automatic submission.`));
      await refreshAll();
    }, onError });
  const transitionDraft = trpc.countryPacks.transitionEInvoiceDraft.useMutation({
    onSuccess: done(t("حُدثت حالة المسودة (تسجيل يدوي فقط).", "Draft status updated (manual recording only).")), onError });
  const validateIdentity = trpc.countryPacks.validateIdentity.useMutation({
    onSuccess: result => {
      setStatus(result.identity
        ? result.identity.ok
          ? t(`الهوية صحيحة الشكل (${result.identity.kind}) ${result.identity.masked} — تحقق شكلي فقط دون أي جهة.`,
              `Identity format valid (${result.identity.kind}) ${result.identity.masked} — format only, no authority check.`)
          : t(`الهوية غير صحيحة الشكل: ${result.identity.errorCode}`, `Identity format invalid: ${result.identity.errorCode}`)
        : t("أدخل رقم هوية للتحقق الشكلي.", "Enter an identity number for format validation."));
    }, onError });

  const [settingsForm, setSettingsForm] = useState({ vatRatePercent: "", sellerName: "", sellerTaxNumber: "", pricesIncludeTax: false, verifiedLocally: false });
  const [calcForm, setCalcForm] = useState({ description: "", quantity: "1", unitPrice: "", treatment: "standard" as const });
  const [calcResult, setCalcResult] = useState<string>("");
  const calculate = trpc.countryPacks.calculateTax.useMutation({
    onSuccess: result => setCalcResult(
      `${t("صافي", "Net")} ${result.subtotalNet.toFixed(result.currencyDecimals)} · ${t("ضريبة", "Tax")} ${result.totalTax.toFixed(result.currencyDecimals)} · ${t("إجمالي", "Gross")} ${result.totalGross.toFixed(result.currencyDecimals)} ${result.currencyCode} (${result.rateSource}${result.verifiedLocally ? "" : `, ${t("غير مؤكد محلياً", "not locally verified")}`})`),
    onError });
  const [draftForm, setDraftForm] = useState({ invoiceNumber: "", buyerName: "", buyerId: "", description: "", quantity: "1", unitPrice: "", taxInvoiceId: "", saleId: "" });
  const [identityForm, setIdentityForm] = useState({ identity: "", mobile: "" });
  const [selectedDraftId, setSelectedDraftId] = useState<number | null>(null);
  const selectedDraft = useMemo(
    () => drafts.data?.find(draft => draft.id === selectedDraftId) ?? null,
    [drafts.data, selectedDraftId]);

  const settingForCountry = branchCountry.data?.taxSettings.find(s => s.countryCode === country);
  const payersForCountry = branchCountry.data?.payerProfiles.filter(p => p.countryCode === country) ?? [];

  if (!scope) {
    return (
      <Card className="border-0 bg-white shadow-sm"><CardContent className="p-5 text-sm text-amber-800">
        {t("اختر مؤسسة وفرعاً مصرحاً بهما لاستخدام حزم الدول.", "Select an authorized organization and branch to use country packs.")}
      </CardContent></Card>
    );
  }

  return (
    <div dir={direction} className="space-y-5">
      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Globe2 className="h-5 w-5 text-cyan-700" />
            {t("حزم الدول: مصر والسعودية وعُمان", "Country packs: Egypt, Saudi Arabia & Oman")}
          </CardTitle>
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {t("تنبيه أمانة: القيم الافتراضية (ضريبة ١٤٪/١٥٪/٥٪، عملات، لوائح) تحتاج تأكيداً من محاسب/جهة محلية قبل الاستخدام الإنتاجي. الفواتير الإلكترونية هنا مسودات محلية فقط (ETA/ZATCA/OTA) — لا يوجد أي إرسال آلي لأي جهة حكومية أو تأمينية، وبوابة الاعتماد NOT_CONFIGURED دائماً. حالات «أُرسلت/قُبلت» تسجيل يدوي لما فعله الموظف على بوابة الجهة.",
               "Honesty notice: defaults (VAT 14%/15%/5%, currencies, regulations) require confirmation by a local accountant/authority before production use. E-invoices here are local drafts only (ETA/ZATCA/OTA) — nothing is submitted automatically to any government or insurance body, and the credential gate is always NOT_CONFIGURED. 'Submitted/accepted' are manual records of what staff did on the authority portal.")}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {(Object.keys(COUNTRY_PACK_PROFILES) as FocusCountryCode[]).map(code => (
              <Button key={code} size="sm" variant={country === code ? "default" : "outline"} onClick={() => setCountry(code)}>
                {language === "ar" ? COUNTRY_PACK_PROFILES[code].countryNameAr : COUNTRY_PACK_PROFILES[code].countryNameEn} ({code})
              </Button>
            ))}
          </div>
          {status && <Badge variant="outline">{status}</Badge>}
          <div className="grid grid-cols-2 gap-2 text-center text-sm md:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">{t("العملة", "Currency")}</div><b className="mt-1 block">{profile.currencyCode} · {profile.currencyDecimals}dp</b></div>
            <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">{t("المنطقة الزمنية / اللغة", "Timezone / locale")}</div><b className="mt-1 block">{profile.timezone} · {profile.defaultLocale}</b></div>
            <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">{t("كود الهاتف / عطلة نهاية الأسبوع", "Phone code / weekend")}</div><b className="mt-1 block">{profile.phoneCallingCode} · {t("الجمعة–السبت", "Fri-Sat")}</b></div>
            <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">{t("ضريبة افتراضية / فوترة", "Default VAT / e-invoice")}</div><b className="mt-1 block">{profile.defaultVatRatePercent}% · {profile.eInvoiceAuthority}</b></div>
          </div>
          <p className="text-xs text-slate-500">
            {t("اختصاص الفرع الحالي", "Current branch jurisdiction")}: {branchCountry.data?.jurisdiction
              ? `${branchCountry.data.jurisdiction.countryCode} · ${branchCountry.data.jurisdiction.currencyCode} · ${branchCountry.data.jurisdiction.active ? t("مفعل", "active") : t("بانتظار الاعتماد", "pending approval")}`
              : t("غير معين — عيّنه من إعدادات الامتثال الإقليمي (مسؤول فقط).", "Not assigned — assign it from Regional Compliance settings (admin only).")}
            {" · "}{t("حماية البيانات", "Data protection")}: {profile.dataProtectionLaw}
          </p>
          <Button size="sm" disabled={seed.isPending} onClick={() => seed.mutate({ ...scope, countryCode: country })}>
            {t(`بذر حزمة ${profile.countryNameAr} (مسودة، دون اعتماد تلقائي)`, `Seed ${profile.countryNameEn} pack (draft, no auto-approval)`)}
          </Button>
        </CardContent>
      </Card>

      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader><CardTitle>{t("إعدادات ضريبة الفرع وحاسبة الضريبة", "Branch tax settings & tax calculator")}</CardTitle>
          <p className="text-sm text-slate-500">
            {settingForCountry
              ? t(`الإعداد الحالي: ${settingForCountry.vatRatePercent}% · ${settingForCountry.pricesIncludeTax ? "الأسعار شاملة الضريبة" : "الأسعار غير شاملة"} · ${settingForCountry.verifiedLocally ? "مؤكد محلياً" : "غير مؤكد محلياً بعد"}`,
                  `Current setting: ${settingForCountry.vatRatePercent}% · ${settingForCountry.pricesIncludeTax ? "tax-inclusive prices" : "tax-exclusive prices"} · ${settingForCountry.verifiedLocally ? "verified locally" : "not yet verified locally"}`)
              : t("لا إعدادات محفوظة لهذه الدولة في الفرع — تُستخدم القيم الافتراضية غير المؤكدة.", "No saved settings for this country in the branch — unverified defaults apply.")}
            {" "}{t("الحاسبة مستقلة ولا تغيّر حسابات نقطة البيع.", "The calculator is standalone and does not change POS totals.")}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 md:grid-cols-3">
            <Input value={settingsForm.vatRatePercent} inputMode="decimal" placeholder={`${t("نسبة الضريبة %", "VAT rate %")} (${profile.defaultVatRatePercent})`} aria-label={t("نسبة الضريبة", "VAT rate")} onChange={e => setSettingsForm({ ...settingsForm, vatRatePercent: e.target.value })} />
            <Input value={settingsForm.sellerName} placeholder={t("اسم البائع/المنشأة", "Seller / facility name")} aria-label={t("اسم البائع", "Seller name")} onChange={e => setSettingsForm({ ...settingsForm, sellerName: e.target.value })} />
            <Input value={settingsForm.sellerTaxNumber} placeholder={t("الرقم الضريبي للبائع", "Seller tax number")} aria-label={t("الرقم الضريبي", "Seller tax number")} onChange={e => setSettingsForm({ ...settingsForm, sellerTaxNumber: e.target.value })} />
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={settingsForm.pricesIncludeTax} onChange={e => setSettingsForm({ ...settingsForm, pricesIncludeTax: e.target.checked })} />{t("الأسعار شاملة الضريبة", "Prices include tax")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={settingsForm.verifiedLocally} onChange={e => setSettingsForm({ ...settingsForm, verifiedLocally: e.target.checked })} />{t("أؤكد أن النسبة والبيانات مؤكدة محلياً", "I assert the rate/data were verified locally")}</label>
          </div>
          <Button size="sm" disabled={saveSettings.isPending}
            onClick={() => saveSettings.mutate({
              ...scope, countryCode: country,
              vatRatePercent: settingsForm.vatRatePercent ? Number(settingsForm.vatRatePercent) : profile.defaultVatRatePercent,
              pricesIncludeTax: settingsForm.pricesIncludeTax,
              sellerName: settingsForm.sellerName.trim() || undefined,
              sellerTaxNumber: settingsForm.sellerTaxNumber.trim() || undefined,
              verifiedLocally: settingsForm.verifiedLocally,
            })}>
            {t("حفظ إعدادات الضريبة", "Save tax settings")}
          </Button>
          <div className="grid gap-2 md:grid-cols-4">
            <Input value={calcForm.description} placeholder={t("وصف البند", "Line description")} aria-label={t("وصف البند", "Line description")} onChange={e => setCalcForm({ ...calcForm, description: e.target.value })} />
            <Input value={calcForm.quantity} inputMode="decimal" placeholder={t("الكمية", "Quantity")} aria-label={t("الكمية", "Quantity")} onChange={e => setCalcForm({ ...calcForm, quantity: e.target.value })} />
            <Input value={calcForm.unitPrice} inputMode="decimal" placeholder={t("سعر الوحدة", "Unit price")} aria-label={t("سعر الوحدة", "Unit price")} onChange={e => setCalcForm({ ...calcForm, unitPrice: e.target.value })} />
            <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("المعاملة الضريبية", "Tax treatment")}
              <select className="h-10 rounded-md border border-slate-300 px-2" value={calcForm.treatment} onChange={e => setCalcForm({ ...calcForm, treatment: e.target.value as typeof calcForm.treatment })}>
                <option value="standard">{t("خاضع", "Standard")}</option>
                <option value="exempt">{t("معفى (أدوية مثلاً)", "Exempt (e.g. medicines)")}</option>
                <option value="zero_rated">{t("صفري", "Zero-rated")}</option>
                <option value="out_of_scope">{t("خارج النطاق", "Out of scope")}</option>
              </select></label>
          </div>
          <Button size="sm" variant="outline" disabled={calculate.isPending}
            onClick={() => calculate.mutate({
              ...scope, countryCode: country,
              lines: [{ description: calcForm.description.trim() || "Line", quantity: Number(calcForm.quantity), unitPrice: Number(calcForm.unitPrice), treatment: calcForm.treatment }],
            })}>
            {t("احسب الضريبة", "Calculate tax")}
          </Button>
          {calcResult && <p className="rounded-xl bg-cyan-50 p-3 text-sm">{calcResult}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Input type="date" className="max-w-44" value={summaryRange.from} aria-label={t("من تاريخ", "From date")} onChange={e => setSummaryRange({ ...summaryRange, from: e.target.value })} />
            <Input type="date" className="max-w-44" value={summaryRange.to} aria-label={t("إلى تاريخ", "To date")} onChange={e => setSummaryRange({ ...summaryRange, to: e.target.value })} />
            <span className="text-xs text-slate-500">{t("ملخص ضريبي من المسودات المحلية (ليس إقراراً ضريبياً)", "Tax summary from local drafts (not a tax filing)")}</span>
          </div>
          {taxSummary.data && (
            <p className="rounded-xl bg-slate-50 p-3 text-sm">
              {t("مسودات", "Drafts")}: {taxSummary.data.draftCount} · {t("المقبولة يدوياً", "Manually accepted")}: {taxSummary.data.acceptedTotals.count} ·
              {" "}{t("ضريبة المقبولة", "Accepted tax")} {taxSummary.data.acceptedTotals.taxAmount.toFixed(taxSummary.data.currencyDecimals)} {taxSummary.data.currencyCode}
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader><CardTitle>{t("مسودات الفواتير الإلكترونية", "E-invoice drafts")}</CardTitle>
          <p className="text-sm text-slate-500">{t("من سطور يدوية أو رقم فاتورة ضريبية أو رقم عملية بيع. بيانات البائع من إعدادات الفرع. رقم المشتري يُحفظ مخفياً وبصمة فقط.", "From manual lines, a tax-invoice ID, or a sale ID. Seller data comes from branch settings. Buyer ID is stored masked + hashed only.")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 md:grid-cols-4">
            <Input value={draftForm.invoiceNumber} placeholder={t("رقم الفاتورة", "Invoice number")} aria-label={t("رقم الفاتورة", "Invoice number")} onChange={e => setDraftForm({ ...draftForm, invoiceNumber: e.target.value })} />
            <Input value={draftForm.buyerName} placeholder={t("اسم المشتري (اختياري)", "Buyer name (optional)")} aria-label={t("اسم المشتري", "Buyer name")} onChange={e => setDraftForm({ ...draftForm, buyerName: e.target.value })} />
            <Input value={draftForm.buyerId} placeholder={t("هوية/رقم المشتري (اختياري)", "Buyer ID (optional)")} aria-label={t("هوية المشتري", "Buyer ID")} onChange={e => setDraftForm({ ...draftForm, buyerId: e.target.value })} />
            <Input value={draftForm.description} placeholder={t("وصف البند اليدوي", "Manual line description")} aria-label={t("وصف البند", "Line description")} onChange={e => setDraftForm({ ...draftForm, description: e.target.value })} />
            <Input value={draftForm.quantity} inputMode="decimal" placeholder={t("الكمية", "Quantity")} aria-label={t("الكمية", "Quantity")} onChange={e => setDraftForm({ ...draftForm, quantity: e.target.value })} />
            <Input value={draftForm.unitPrice} inputMode="decimal" placeholder={t("سعر الوحدة", "Unit price")} aria-label={t("سعر الوحدة", "Unit price")} onChange={e => setDraftForm({ ...draftForm, unitPrice: e.target.value })} />
            <Input value={draftForm.taxInvoiceId} inputMode="numeric" placeholder={t("أو رقم فاتورة ضريبية", "Or tax invoice ID")} aria-label={t("رقم الفاتورة الضريبية", "Tax invoice ID")} onChange={e => setDraftForm({ ...draftForm, taxInvoiceId: e.target.value })} />
            <Input value={draftForm.saleId} inputMode="numeric" placeholder={t("أو رقم عملية بيع", "Or sale ID")} aria-label={t("رقم عملية البيع", "Sale ID")} onChange={e => setDraftForm({ ...draftForm, saleId: e.target.value })} />
          </div>
          <Button disabled={createDraft.isPending} className="bg-[#0d1b2a]"
            onClick={() => createDraft.mutate({
              ...scope, countryCode: country, invoiceNumber: draftForm.invoiceNumber.trim(),
              buyerName: draftForm.buyerName.trim() || undefined,
              buyerId: draftForm.buyerId.trim() || undefined,
              lines: draftForm.description.trim() && draftForm.unitPrice
                ? [{ description: draftForm.description.trim(), quantity: Number(draftForm.quantity) || 1, unitPrice: Number(draftForm.unitPrice) }]
                : undefined,
              taxInvoiceId: draftForm.taxInvoiceId ? Number(draftForm.taxInvoiceId) : undefined,
              saleId: draftForm.saleId ? Number(draftForm.saleId) : undefined,
              idempotencyKey: key("einvoice"),
            })}>
            {t("إنشاء مسودة فاتورة إلكترونية (دون إرسال)", "Create e-invoice draft (no submission)")}
          </Button>
          {drafts.data?.length ? drafts.data.map(draft => (
            <div key={draft.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
              <div>
                <p className="font-medium">#{draft.id} · {draft.invoiceNumber} · {draft.profile.toUpperCase()} · {draft.totalGross} {draft.currencyCode}</p>
                <p className="text-xs text-slate-500">
                  {draft.status} · credentialGate: NOT_CONFIGURED
                  {draft.buyerIdMasked ? ` · ${t("مشتري", "buyer")} ${draft.buyerIdMasked}` : ""}
                  {draft.manualExternalReference ? ` · ${t("مرجع يدوي", "manual ref")} ${draft.manualExternalReference}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setSelectedDraftId(selectedDraftId === draft.id ? null : draft.id)}>{t("عرض المسودة", "View draft")}</Button>
                {draft.status === "draft" && <Button size="sm" disabled={transitionDraft.isPending} onClick={() => transitionDraft.mutate({ ...scope, draftId: draft.id, toStatus: "ready" })}>{t("جاهزة للإرسال اليدوي", "Ready for manual submission")}</Button>}
                {draft.status === "ready" && <Button size="sm" disabled={transitionDraft.isPending}
                  onClick={() => {
                    const ref = window.prompt(t("مرجع الإرسال اليدوي على بوابة الجهة (إلزامي)", "Manual portal submission reference (required)")) ?? "";
                    if (ref.trim().length >= 2) transitionDraft.mutate({ ...scope, draftId: draft.id, toStatus: "submitted_externally", manualExternalReference: ref.trim() });
                  }}>{t("سجلت إرسالاً يدوياً", "Record manual submission")}</Button>}
                {draft.status === "submitted_externally" && (<>
                  <Button size="sm" disabled={transitionDraft.isPending}
                    onClick={() => {
                      const ref = window.prompt(t("مرجع قبول الجهة (إلزامي)", "Authority acceptance reference (required)")) ?? "";
                      if (ref.trim().length >= 2) transitionDraft.mutate({ ...scope, draftId: draft.id, toStatus: "accepted", manualExternalReference: ref.trim() });
                    }}>{t("قُبلت يدوياً", "Manually accepted")}</Button>
                  <Button size="sm" variant="outline" className="border-rose-200 text-rose-700" disabled={transitionDraft.isPending}
                    onClick={() => transitionDraft.mutate({ ...scope, draftId: draft.id, toStatus: "rejected" })}>{t("رُفضت", "Rejected")}</Button>
                </>)}
              </div>
            </div>
          )) : <p className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-sm text-slate-500">{t("لا مسودات فواتير لهذه الدولة بعد.", "No e-invoice drafts for this country yet.")}</p>}
          {selectedDraft && (
            <div className="space-y-2">
              <p className="text-sm font-semibold">{t("محتوى المسودة", "Draft payload")} #{selectedDraft.id} — NOT_CONFIGURED</p>
              <pre dir="ltr" className="max-h-80 overflow-auto rounded-xl bg-slate-950 p-3 text-left text-xs text-slate-100">
                {JSON.stringify(JSON.parse(selectedDraft.payloadJson), null, 2)}
              </pre>
              {selectedDraft.payloadXml && (
                <pre dir="ltr" className="max-h-80 overflow-auto rounded-xl bg-slate-100 p-3 text-left text-xs">{selectedDraft.payloadXml}</pre>
              )}
              {selectedDraft.qrPayload && (
                <p dir="ltr" className="break-all rounded-xl bg-emerald-50 p-3 text-left text-xs">
                  QR TLV (base64): {selectedDraft.qrPayload}
                </p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader><CardTitle>{t("التأمين والهويات وقائمة اللوائح", "Insurance, identities & regulations checklist")}</CardTitle>
          <p className="text-sm text-slate-500">{t("جهات التأمين سجلات قابلة للضبط فقط — لا أهلية ولا مطالبات خارجية. التحقق من الهوية شكلي فقط.", "Payer profiles are configurable records only — no external eligibility or claims. Identity validation is format-only.")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          {payersForCountry.length ? payersForCountry.map(payer => (
            <p key={payer.id} className="rounded-xl border border-slate-200 p-3 text-sm">
              <b>{payer.payerCode}</b> · {language === "ar" ? payer.payerNameAr : payer.payerNameEn ?? payer.payerNameAr} · {payer.schemeCode} · {payer.payerType}
              {" "}· externalGate: NOT_CONFIGURED
              {payer.memberIdHintAr ? <span className="block text-xs text-slate-500">{payer.memberIdHintAr}</span> : null}
            </p>
          )) : <p className="text-sm text-slate-500">{t("لا جهات تأمين مسجلة لهذه الدولة — ابذر الحزمة أعلاه.", "No payer records for this country — seed the pack above.")}</p>}
          <div className="grid gap-2 md:grid-cols-2">
            <Input value={identityForm.identity} placeholder={country === "EG" ? t("رقم قومي مصري ١٤ رقماً", "Egyptian national ID (14 digits)")
              : country === "SA" ? t("هوية وطنية/إقامة ١٠ أرقام", "Saudi national ID / Iqama (10 digits)")
              : t("رقم مدني عُماني ٨–٩ أرقام (تحقق محافظ)", "Oman civil number 8-9 digits (conservative)")}
              aria-label={t("رقم الهوية", "Identity number")} onChange={e => setIdentityForm({ ...identityForm, identity: e.target.value })} />
            <Input value={identityForm.mobile} placeholder={`${t("موبايل", "Mobile")} ${profile.phoneCallingCode}`} aria-label={t("رقم الموبايل", "Mobile number")} onChange={e => setIdentityForm({ ...identityForm, mobile: e.target.value })} />
          </div>
          <Button size="sm" variant="outline" disabled={validateIdentity.isPending}
            onClick={() => validateIdentity.mutate({
              countryCode: country,
              identity: identityForm.identity.trim() || undefined,
              mobile: identityForm.mobile.trim() || undefined,
            })}>
            {t("تحقق شكلي من الهوية/الموبايل (دون حفظ)", "Format-check identity/mobile (not stored)")}
          </Button>
          {checklist.data && (
            <div className="space-y-1">
              <p className="text-sm font-semibold">{t("قائمة اللوائح (قالب مسودة — تحتاج أدلة واعتماداً بشرياً)", "Regulations checklist (draft template — needs evidence + human approval)")}</p>
              {checklist.data.items.map(item => (
                <p key={item.ruleKey} className="text-sm text-slate-700">• {language === "ar" ? item.titleAr : item.titleEn} <span className="text-xs text-slate-400">({item.ruleKey})</span></p>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
