import { useMemo, useState } from "react";
import { skipToken } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useLocalization } from "@/contexts/LocalizationContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

/**
 * Pharmaceutical compounding (full): BOM creation into the enterprise
 * ERP (`erp_boms`/`erp_bom_lines`, draft -> approved -> obsolete),
 * preparation batches with FEFO stock deduction on start, and sterile
 * tracking (batch/lot, preparer/checker four-eyes release, beyond-use
 * date, status workflow) via the compounding router. Cost calculator
 * uses the same formula as server/domain/erp.ts calculateCompoundingCost.
 */

type BomRow = {
  id: number;
  product_id?: number;
  revision?: string;
  status?: string;
  yield_quantity?: string | number;
  effective_from?: string;
};

type CostLine = { name: string; quantity: string; unitCost: string };

export function compoundingCost(lines: CostLine[], laborCost: number, marginPercent: number) {
  const material = lines.reduce((sum, line) => {
    const quantity = Number(line.quantity) || 0;
    const unitCost = Number(line.unitCost) || 0;
    return sum + Math.max(0, quantity) * Math.max(0, unitCost);
  }, 0);
  const subtotal = material + Math.max(0, laborCost || 0);
  const margin = subtotal * (Math.max(0, marginPercent || 0) / 100);
  return { material, labor: Math.max(0, laborCost || 0), subtotal, margin, total: subtotal + margin };
}

export function CompoundingWorkspace({ organizationId, branchId }: { organizationId: number | null; branchId: number | null }) {
  const { language, direction } = useLocalization();
  const t = (ar: string, en: string) => (language === "ar" ? ar : en);
  const [status, setStatus] = useState("");
  const [lines, setLines] = useState<CostLine[]>([
    { name: "", quantity: "1", unitCost: "0" },
    { name: "", quantity: "1", unitCost: "0" },
  ]);
  const [laborCost, setLaborCost] = useState("0");
  const [marginPercent, setMarginPercent] = useState("0");
  const cost = useMemo(
    () => compoundingCost(lines, Number(laborCost), Number(marginPercent)),
    [lines, laborCost, marginPercent],
  );

  const boms = trpc.enterpriseErp.list.useQuery(
    organizationId ? { organizationId, domain: "boms" as const, limit: 100 } : skipToken,
    { retry: false },
  );
  const transition = trpc.enterpriseErp.transition.useMutation({
    onSuccess: async result => {
      setStatus(t(`تم تحديث تركيبة #${result.id} إلى «${result.status}».`, `BOM #${result.id} moved to "${result.status}".`));
      await boms.refetch();
    },
    onError: error => setStatus(error.message || t("تعذر تحديث التركيبة.", "The BOM could not be updated.")),
  });

  const rows = (boms.data ?? []) as BomRow[];
  const scope = organizationId && branchId ? { organizationId, branchId } : null;
  const [bomForm, setBomForm] = useState({ productId: "", revision: "1", yieldQuantity: "1" });
  const [bomLines, setBomLines] = useState([{ componentProductId: "", quantity: "1", scrapPercent: "0" }]);
  const [prepForm, setPrepForm] = useState({ bomId: "", batchLot: "", batchCount: "1", beyondUseDate: "", sterile: false });
  const preparations = trpc.compounding.preparations.useQuery(scope ?? skipToken, { retry: false });
  const createBom = trpc.compounding.createBom.useMutation({
    onSuccess: async result => { setStatus(t(`تم إنشاء تركيبة BOM #${result.bomId} كمسودة؛ اعتمدها قبل التحضير.`, `BOM #${result.bomId} created as draft; approve it before preparing.`)); await boms.refetch(); },
    onError: error => setStatus(error.message || t("تعذر إنشاء التركيبة.", "The BOM could not be created.")),
  });
  const createPreparation = trpc.compounding.createPreparation.useMutation({
    onSuccess: async result => { setStatus(t(`تم تخطيط دفعة التحضير #${result.preparationId}.`, `Preparation batch #${result.preparationId} planned.`)); await preparations.refetch(); },
    onError: error => setStatus(error.message || t("تعذر تخطيط الدفعة.", "The batch could not be planned.")),
  });
  const startPreparation = trpc.compounding.startPreparation.useMutation({
    onSuccess: async result => { setStatus(t(`بدأ التحضير وخُصمت المكونات من المخزون (${result.allocations} تخصيص FEFO).`, `Preparation started; components deducted from stock (${result.allocations} FEFO allocations).`)); await preparations.refetch(); },
    onError: error => setStatus(error.message || t("تعذر بدء التحضير (قد يكون المخزون غير كافٍ).", "Preparation could not start (stock may be insufficient).")),
  });
  const transitionPreparation = trpc.compounding.transitionPreparation.useMutation({
    onSuccess: async result => { setStatus(t(`أصبحت الدفعة «${result.status}».`, `Batch moved to "${result.status}".`)); await preparations.refetch(); },
    onError: error => setStatus(error.message || t("تعذر تحديث الدفعة.", "The batch could not be updated.")),
  });
  const money = (value: number) => value.toFixed(2);

  return (
    <div dir={direction} className="space-y-5">
      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FlaskConical className="h-5 w-5 text-cyan-700" />
            {t("التحضير الصيدلي وتركيبات BOM", "Pharmaceutical compounding & BOMs")}
          </CardTitle>
          <p className="text-sm text-slate-500">
            {t(
              "تركيبات BOM من نظام ERP (مسودة ← معتمدة ← ملغاة)، ودفعات تحضير تُخصم مكوناتها من المخزون FEFO عند البدء، مع تتبع معقم: رقم الدفعة/اللوت، المحضّر والفاحص (شخصان مختلفان)، وتاريخ انتهاء الاستخدام BUD.",
              "ERP BOMs (draft → approved → obsolete), preparation batches whose components are FEFO-deducted from stock on start, and sterile tracking: batch/lot, preparer and checker (must differ), and beyond-use date (BUD).",
            )}
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          {!organizationId && (
            <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              {t("اختر مؤسسة مصرحاً بها لعرض التركيبات.", "Select an authorized organization to view BOMs.")}
            </p>
          )}
          {status && <Badge variant="outline">{status}</Badge>}
          {organizationId && boms.isError ? (
            <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
              {t("تعذر تحميل التركيبات ضمن هذه المؤسسة.", "BOMs could not be loaded for this organization.")}
            </p>
          ) : organizationId && rows.length ? (
            <div className="space-y-2">
              {rows.map(row => (
                <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
                  <div>
                    <p className="font-medium">
                      {t("تركيبة", "BOM")} #{row.id}
                      {row.revision ? ` · ${t("إصدار", "rev")} ${row.revision}` : ""}
                      {row.product_id ? ` · ${t("منتج", "product")} ${row.product_id}` : ""}
                    </p>
                    <p className="text-xs text-slate-500">
                      {t("الكمية الناتجة", "Yield")}: {row.yield_quantity ?? "—"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary">{row.status ?? "draft"}</Badge>
                    {row.status === "draft" && (
                      <Button size="sm" disabled={transition.isPending || !organizationId}
                        onClick={() => organizationId && transition.mutate({ organizationId, domain: "boms", id: row.id, toStatus: "approved" })}>
                        {t("اعتماد", "Approve")}
                      </Button>
                    )}
                    {row.status !== "obsolete" && (
                      <Button size="sm" variant="outline" disabled={transition.isPending || !organizationId}
                        onClick={() => organizationId && transition.mutate({ organizationId, domain: "boms", id: row.id, toStatus: "obsolete" })}>
                        {t("إلغاء التركيبة", "Obsolete")}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : organizationId ? (
            <p className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-sm text-slate-500">
              {boms.isLoading
                ? t("جارٍ تحميل التركيبات…", "Loading BOMs…")
                : t("لا توجد تركيبات BOM مسجلة لهذه المؤسسة بعد.", "No compounding BOMs are recorded for this organization yet.")}
            </p>
          ) : null}
        </CardContent>
      </Card>


      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader>
          <CardTitle>{t("إنشاء تركيبة BOM جديدة", "Create a new BOM")}</CardTitle>
          <p className="text-sm text-slate-500">{t("تُحفظ كمسودة في ERP؛ اعتمادها من قائمة التركيبات أعلاه قبل أي تحضير. أرقام المنتجات من كتالوج المنتجات.", "Saved as an ERP draft; approve it in the BOM list above before preparing. Product IDs come from the product catalog.")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 md:grid-cols-3">
            <Input value={bomForm.productId} inputMode="numeric" placeholder={t("رقم المنتج النهائي", "Finished product ID")} aria-label={t("رقم المنتج النهائي", "Finished product ID")} onChange={e => setBomForm({ ...bomForm, productId: e.target.value })} />
            <Input value={bomForm.revision} placeholder={t("الإصدار", "Revision")} aria-label={t("الإصدار", "Revision")} onChange={e => setBomForm({ ...bomForm, revision: e.target.value })} />
            <Input value={bomForm.yieldQuantity} type="number" min="0" step="0.001" placeholder={t("الكمية الناتجة", "Yield quantity")} aria-label={t("الكمية الناتجة", "Yield quantity")} onChange={e => setBomForm({ ...bomForm, yieldQuantity: e.target.value })} />
          </div>
          {bomLines.map((line, index) => (
            <div key={index} className="grid gap-2 md:grid-cols-3">
              <Input value={line.componentProductId} inputMode="numeric" placeholder={t("رقم منتج المكوّن", "Component product ID")} aria-label={t("رقم منتج المكوّن", "Component product ID")} onChange={e => setBomLines(cur => cur.map((l, i) => i === index ? { ...l, componentProductId: e.target.value } : l))} />
              <Input value={line.quantity} type="number" min="0" step="0.001" placeholder={t("الكمية لكل دفعة", "Quantity per batch")} aria-label={t("الكمية لكل دفعة", "Quantity per batch")} onChange={e => setBomLines(cur => cur.map((l, i) => i === index ? { ...l, quantity: e.target.value } : l))} />
              <Input value={line.scrapPercent} type="number" min="0" max="100" step="0.1" placeholder={t("نسبة هالك %", "Scrap %")} aria-label={t("نسبة هالك %", "Scrap %")} onChange={e => setBomLines(cur => cur.map((l, i) => i === index ? { ...l, scrapPercent: e.target.value } : l))} />
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setBomLines(cur => [...cur, { componentProductId: "", quantity: "1", scrapPercent: "0" }])}>{t("إضافة مكوّن", "Add component")}</Button>
            <Button disabled={!scope || createBom.isPending} className="bg-[#0d1b2a]"
              onClick={() => scope && createBom.mutate({
                ...scope, productId: Number(bomForm.productId), revision: bomForm.revision.trim(),
                yieldQuantity: Number(bomForm.yieldQuantity),
                lines: bomLines.filter(l => l.componentProductId).map(l => ({ componentProductId: Number(l.componentProductId), quantity: Number(l.quantity), scrapPercent: Number(l.scrapPercent) || 0 })),
              })}>
              {t("حفظ التركيبة كمسودة", "Save BOM as draft")}
            </Button>
          </div>
          {!branchId && <p className="text-xs text-amber-700">{t("اختر فرعاً لاستخدام التحضير وخصم المخزون.", "Select a branch to use preparation and stock deduction.")}</p>}
        </CardContent>
      </Card>

      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader>
          <CardTitle>{t("دفعات التحضير والتحضير المعقم", "Preparation batches & sterile tracking")}</CardTitle>
          <p className="text-sm text-slate-500">{t("ابدأ الدفعة ليُخصم المخزون FEFO. الإفراج يتطلب فاحصاً مختلفاً عن المحضّر وقبل تاريخ BUD.", "Start a batch to FEFO-deduct stock. Release requires a checker different from the preparer, before the BUD.")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 md:grid-cols-4">
            <Input value={prepForm.bomId} inputMode="numeric" placeholder={t("رقم BOM المعتمدة", "Approved BOM ID")} aria-label={t("رقم BOM المعتمدة", "Approved BOM ID")} onChange={e => setPrepForm({ ...prepForm, bomId: e.target.value })} />
            <Input value={prepForm.batchLot} placeholder={t("رقم الدفعة / اللوت", "Batch / lot")} aria-label={t("رقم الدفعة / اللوت", "Batch / lot")} onChange={e => setPrepForm({ ...prepForm, batchLot: e.target.value })} />
            <Input value={prepForm.batchCount} type="number" min="0" step="0.001" placeholder={t("عدد الدفعات", "Batch count")} aria-label={t("عدد الدفعات", "Batch count")} onChange={e => setPrepForm({ ...prepForm, batchCount: e.target.value })} />
            <Input value={prepForm.beyondUseDate} type="datetime-local" aria-label={t("تاريخ انتهاء الاستخدام BUD", "Beyond-use date (BUD)")} onChange={e => setPrepForm({ ...prepForm, beyondUseDate: e.target.value })} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={prepForm.sterile} onChange={e => setPrepForm({ ...prepForm, sterile: e.target.checked })} />
            {t("تحضير معقم (Sterile)", "Sterile preparation")}
          </label>
          <Button disabled={!scope || createPreparation.isPending} className="bg-[#0d1b2a]"
            onClick={() => scope && createPreparation.mutate({
              ...scope, bomId: Number(prepForm.bomId), batchLot: prepForm.batchLot.trim(),
              sterile: prepForm.sterile, batchCount: Number(prepForm.batchCount) || 1,
              beyondUseDate: new Date(prepForm.beyondUseDate),
              idempotencyKey: `medora-prep-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
            })}>
            {t("تخطيط دفعة تحضير", "Plan preparation batch")}
          </Button>
          {preparations.isError ? (
            <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{t("تعذر تحميل دفعات التحضير ضمن هذا الفرع.", "Preparation batches could not be loaded for this branch.")}</p>
          ) : preparations.data?.length ? preparations.data.map(prep => (
            <div key={prep.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
              <div>
                <p className="font-medium">{prep.batchLot} · BOM #{prep.bomId}{prep.sterile ? ` · ${t("معقم", "sterile")}` : ""}</p>
                <p className="text-xs text-slate-500">
                  {t("الناتج", "Yield")}: {prep.yieldQuantity} · BUD: {new Date(prep.beyondUseDate).toLocaleString()}
                  {prep.pastBeyondUseDate ? ` · ${t("تجاوز BUD", "past BUD")}` : ""}
                  {prep.preparedByUserId ? ` · ${t("المحضّر", "preparer")} #${prep.preparedByUserId}` : ""}
                  {prep.checkedByUserId ? ` · ${t("الفاحص", "checker")} #${prep.checkedByUserId}` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">{prep.status}</Badge>
                {prep.status === "planned" && scope && (<>
                  <Button size="sm" disabled={startPreparation.isPending} onClick={() => startPreparation.mutate({ ...scope, preparationId: prep.id })}>{t("بدء وخصم المخزون", "Start & deduct stock")}</Button>
                  <Button size="sm" variant="outline" disabled={transitionPreparation.isPending} onClick={() => transitionPreparation.mutate({ ...scope, preparationId: prep.id, toStatus: "cancelled" })}>{t("إلغاء", "Cancel")}</Button>
                </>)}
                {prep.status === "in_preparation" && scope && (
                  <Button size="sm" disabled={transitionPreparation.isPending} onClick={() => transitionPreparation.mutate({ ...scope, preparationId: prep.id, toStatus: "pending_check" })}>{t("إرسال للفحص", "Send to check")}</Button>
                )}
                {prep.status === "pending_check" && scope && (<>
                  <Button size="sm" disabled={transitionPreparation.isPending} onClick={() => transitionPreparation.mutate({ ...scope, preparationId: prep.id, toStatus: "released" })}>{t("إفراج (فاحص مختلف)", "Release (different checker)")}</Button>
                  <Button size="sm" variant="outline" className="border-rose-200 text-rose-700" disabled={transitionPreparation.isPending} onClick={() => transitionPreparation.mutate({ ...scope, preparationId: prep.id, toStatus: "rejected" })}>{t("رفض", "Reject")}</Button>
                </>)}
                {prep.status === "released" && scope && (<>
                  <Button size="sm" disabled={transitionPreparation.isPending} onClick={() => transitionPreparation.mutate({ ...scope, preparationId: prep.id, toStatus: "dispensed" })}>{t("صرف", "Dispense")}</Button>
                  <Button size="sm" variant="outline" disabled={transitionPreparation.isPending} onClick={() => transitionPreparation.mutate({ ...scope, preparationId: prep.id, toStatus: "expired" })}>{t("منتهي BUD", "Expired (BUD)")}</Button>
                </>)}
              </div>
            </div>
          )) : (
            <p className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-sm text-slate-500">
              {preparations.isLoading ? t("جارٍ تحميل الدفعات…", "Loading batches…") : t("لا توجد دفعات تحضير في هذا الفرع بعد.", "No preparation batches in this branch yet.")}
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader>
          <CardTitle>{t("حاسبة تكلفة التحضير", "Compounding cost calculator")}</CardTitle>
          <p className="text-sm text-slate-500">
            {t("نفس معادلة الخادم: مكونات + عمالة + هامش. حساب توضيحي لا يرحّل قيوداً ولا يخصم مخزوناً.",
               "Same formula as the server: components + labor + margin. Illustrative only — it posts no journal and deducts no stock.")}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {lines.map((line, index) => (
            <div key={index} className="grid gap-2 md:grid-cols-4">
              <Input value={line.name} placeholder={t("اسم المكوّن", "Component name")} aria-label={t("اسم المكوّن", "Component name")}
                onChange={event => setLines(current => current.map((item, i) => i === index ? { ...item, name: event.target.value } : item))} />
              <Input type="number" min="0" step="0.001" value={line.quantity} aria-label={t("الكمية", "Quantity")}
                onChange={event => setLines(current => current.map((item, i) => i === index ? { ...item, quantity: event.target.value } : item))} />
              <Input type="number" min="0" step="0.01" value={line.unitCost} aria-label={t("تكلفة الوحدة", "Unit cost")}
                onChange={event => setLines(current => current.map((item, i) => i === index ? { ...item, unitCost: event.target.value } : item))} />
              <div className="flex items-center text-sm font-medium">{money((Number(line.quantity) || 0) * (Number(line.unitCost) || 0))}</div>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm"
              onClick={() => setLines(current => [...current, { name: "", quantity: "1", unitCost: "0" }])}>
              {t("إضافة مكوّن", "Add component")}
            </Button>
            {lines.length > 1 && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setLines(current => current.slice(0, -1))}>
                {t("حذف آخر مكوّن", "Remove last component")}
              </Button>
            )}
          </div>
          <div className="grid gap-2 md:grid-cols-2">
            <label className="grid gap-1 text-xs font-semibold text-slate-700">
              {t("تكلفة العمالة", "Labor cost")}
              <Input type="number" min="0" step="0.01" value={laborCost} onChange={event => setLaborCost(event.target.value)} />
            </label>
            <label className="grid gap-1 text-xs font-semibold text-slate-700">
              {t("هامش %", "Margin %")}
              <Input type="number" min="0" step="0.01" value={marginPercent} onChange={event => setMarginPercent(event.target.value)} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2 text-center text-sm md:grid-cols-4">
            <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">{t("مكونات", "Material")}</div><b className="mt-1 block">{money(cost.material)}</b></div>
            <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">{t("عمالة", "Labor")}</div><b className="mt-1 block">{money(cost.labor)}</b></div>
            <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">{t("هامش", "Margin")}</div><b className="mt-1 block">{money(cost.margin)}</b></div>
            <div className="rounded-xl bg-slate-950 p-3 text-white"><div className="text-slate-300">{t("الإجمالي", "Total")}</div><b className="mt-1 block">{money(cost.total)}</b></div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
