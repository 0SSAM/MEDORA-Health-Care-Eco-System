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
 * Pharmaceutical compounding (P1): replaces the placeholder card with the
 * real surfaces that exist today — compounding BOMs from the enterprise
 * ERP (`erp_boms`, draft -> approved -> obsolete via the controlled
 * transition endpoint) and a cost calculator using the same formula as
 * server/domain/erp.ts calculateCompoundingCost. Stock deduction of BOM
 * components and sterile-preparation tracking have no backend yet and are
 * labelled as such instead of being faked.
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

export function CompoundingWorkspace({ organizationId }: { organizationId: number | null }) {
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
              "تركيبات حقيقية من نظام ERP (مسودة ← معتمدة ← ملغاة) مع حاسبة تكلفة. خصم مكونات BOM من المخزون وتتبع التحضير المعقم غير مفعّلين بعد في الخادم ولا يتم تمثيلهما هنا.",
              "Live BOMs from the ERP (draft → approved → obsolete) with a cost calculator. BOM stock deduction and sterile-preparation tracking have no backend yet and are not simulated here.",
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
