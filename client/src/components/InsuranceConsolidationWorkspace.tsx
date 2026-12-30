import { useState } from "react";
import { skipToken } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";
import { useLocalization } from "@/contexts/LocalizationContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

/**
 * Insurance consolidation (P1). System of record for claims is
 * egyptHealthcare `insurance_claims` + `insurance_claim_lines` — the same
 * tables POS/unified dispensing writes draft claims into. The requests
 * card above stays the eligibility/pre-authorization draft surface, and
 * insuranceExecution only reports payer-connector readiness. External
 * submission is NOT_CONFIGURED: no payer is contacted from here.
 */

type Scope = {
  organizationId: number | null;
  jurisdictionId: number | null;
  branchId: number | null;
};

export function InsuranceConsolidationWorkspace({ organizationId, jurisdictionId, branchId }: Scope) {
  const { language, direction } = useLocalization();
  const t = (ar: string, en: string) => (language === "ar" ? ar : en);
  const [status, setStatus] = useState("");
  const [selectedClaimId, setSelectedClaimId] = useState<number | null>(null);
  const [preauth, setPreauth] = useState({ patientId: "", payerCode: "", requestNumber: "", requestedAmount: "" });
  const [remittance, setRemittance] = useState({ payerCode: "", remittanceReference: "", amount: "" });

  const enabled = Boolean(organizationId && jurisdictionId && branchId);
  const scope = enabled
    ? { organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId! }
    : skipToken;
  const orgScope = organizationId && jurisdictionId
    ? { organizationId, jurisdictionId }
    : skipToken;

  const claims = trpc.egyptHealthcare.claims.useQuery(scope, { retry: false });
  const claimLines = trpc.egyptHealthcare.claimLines.useQuery(
    enabled && selectedClaimId ? { ...scope as { organizationId: number; jurisdictionId: number; branchId: number }, claimId: selectedClaimId } : skipToken,
    { retry: false },
  );
  const members = trpc.egyptHealthcare.members.useQuery(orgScope, { retry: false });
  const preauthorizations = trpc.egyptHealthcare.preauthorizations.useQuery(scope, { retry: false });
  const remittances = trpc.egyptHealthcare.remittances.useQuery(scope, { retry: false });
  const payerContracts = trpc.egyptHealthcare.payerContracts.useQuery(orgScope, { retry: false });
  const connectors = trpc.insuranceExecution.payerConnectors.useQuery(orgScope, { retry: false });

  const transitionClaim = trpc.egyptHealthcare.transitionClaim.useMutation({
    onSuccess: async result => {
      setStatus(t(`تم تحديث المطالبة إلى «${result.status}». الإرسال الخارجي ما زال NOT_CONFIGURED.`,
        `Claim moved to "${result.status}". External submission remains NOT_CONFIGURED.`));
      await claims.refetch();
    },
    onError: error => setStatus(error.message || t("تعذر تحديث المطالبة.", "The claim could not be updated.")),
  });
  const createPreauthorization = trpc.egyptHealthcare.createPreauthorization.useMutation({
    onSuccess: async () => {
      setStatus(t("تم حفظ مسودة الموافقة المسبقة محلياً؛ لم تُرسل إلى الجهة الدافعة.", "Pre-authorization draft saved locally; nothing was sent to the payer."));
      setPreauth({ patientId: "", payerCode: "", requestNumber: "", requestedAmount: "" });
      await preauthorizations.refetch();
    },
    onError: error => setStatus(error.message || t("تعذر حفظ الموافقة المسبقة.", "The pre-authorization could not be saved.")),
  });
  const createRemittance = trpc.egyptHealthcare.createRemittance.useMutation({
    onSuccess: async () => {
      setStatus(t("تم تسجيل التحويلة كمسودة محلية للمطابقة.", "Remittance recorded as a local draft for reconciliation."));
      setRemittance({ payerCode: "", remittanceReference: "", amount: "" });
      await remittances.refetch();
    },
    onError: error => setStatus(error.message || t("تعذر تسجيل التحويلة.", "The remittance could not be recorded.")),
  });

  const sectionError = (label: string) => (
    <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
      {t(`تعذر تحميل ${label} ضمن النطاق الحالي (قد يتطلب اختصاصاً مصرياً مؤكداً).`,
         `Could not load ${label} in the current scope (a confirmed Egypt jurisdiction may be required).`)}
    </p>
  );
  const empty = (label: string) => (
    <p className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-sm text-slate-500">{label}</p>
  );
  const connectorRows = (connectors.data ?? []) as Array<Record<string, unknown>>;

  return (
    <div dir={direction} className="space-y-5">
      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader>
          <CardTitle>{t("مطالبات التأمين (سجل النظام)", "Insurance claims (system of record)")}</CardTitle>
          <p className="text-sm text-slate-500">
            {t("مطالبات نقطة البيع المسودة وبنودها تظهر هنا. الإرسال إلى شركة التأمين NOT_CONFIGURED حتى اعتماد موصل رسمي وبيانات إنتاج؛ الحالات الخارجية مقفلة من الخادم.",
               "POS draft claims and their lines appear here. Submission to an insurer is NOT_CONFIGURED until an accredited connector and production credentials exist; external states are server-locked.")}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {status && <Badge variant="outline">{status}</Badge>}
          {!enabled && empty(t("اختر مؤسسة وفرعاً باختصاص مؤكد لعرض المطالبات.", "Select an organization and branch with a confirmed jurisdiction to view claims."))}
          {enabled && claims.isError && sectionError(t("المطالبات", "claims"))}
          {enabled && !claims.isError && (claims.data?.length ? claims.data.map(claim => (
            <div key={claim.id} className="rounded-xl border border-slate-200 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{claim.claimNumber} · {claim.payerCode}</p>
                  <p className="text-xs text-slate-500">
                    {t("مريض", "Patient")} #{claim.patientId} · {t("الإجمالي", "Total")} {claim.totalAmount} · {claim.credentialGate}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{claim.status}</Badge>
                  <Button type="button" size="sm" variant="outline"
                    onClick={() => setSelectedClaimId(selectedClaimId === claim.id ? null : claim.id)}>
                    {t("البنود", "Lines")}
                  </Button>
                  {claim.status === "draft" && (
                    <Button type="button" size="sm" disabled={transitionClaim.isPending}
                      onClick={() => transitionClaim.mutate({ claimId: claim.id, toStatus: "ready" })}>
                      {t("جاهز", "Mark ready")}
                    </Button>
                  )}
                  {claim.status === "ready" && (
                    <>
                      <Button type="button" size="sm" variant="outline" disabled={transitionClaim.isPending}
                        onClick={() => transitionClaim.mutate({ claimId: claim.id, toStatus: "draft" })}>
                        {t("عودة لمسودة", "Back to draft")}
                      </Button>
                      <Button type="button" size="sm" disabled title="NOT_CONFIGURED">
                        {t("إرسال للجهة الدافعة (NOT_CONFIGURED)", "Submit to payer (NOT_CONFIGURED)")}
                      </Button>
                    </>
                  )}
                  {(claim.status === "draft" || claim.status === "ready") && (
                    <Button type="button" size="sm" variant="outline" className="border-rose-200 text-rose-700 hover:bg-rose-50"
                      disabled={transitionClaim.isPending}
                      onClick={() => transitionClaim.mutate({ claimId: claim.id, toStatus: "cancelled" })}>
                      {t("إلغاء", "Cancel")}
                    </Button>
                  )}
                </div>
              </div>
              {selectedClaimId === claim.id && (
                <div className="mt-3 space-y-1 border-t border-slate-100 pt-3">
                  {claimLines.isError ? sectionError(t("بنود المطالبة", "claim lines"))
                    : claimLines.data?.length ? claimLines.data.map(line => (
                      <div key={line.id} className="flex flex-wrap justify-between gap-2 text-xs text-slate-600">
                        <span>{line.serviceCode} · {line.description} × {line.quantity}</span>
                        <span>{line.requestedAmount} · {line.adjudicationStatus}</span>
                      </div>
                    )) : empty(t("لا توجد بنود مسجلة لهذه المطالبة.", "No lines are recorded for this claim."))}
                </div>
              )}
            </div>
          )) : empty(t("لا توجد مطالبات في هذا الفرع بعد. مطالبات البيع بالتأمين تظهر هنا كمسودات.", "No claims in this branch yet. Insurance POS sales appear here as drafts.")))}
        </CardContent>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("أعضاء التأمين", "Insurance members")}</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {members.isError ? sectionError(t("الأعضاء", "members"))
              : members.data?.length ? members.data.map(member => (
                <div key={member.id} className="flex flex-wrap justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
                  <span>{member.payerCode} · {t("مريض", "Patient")} #{member.patientId}</span>
                  <Badge variant="secondary">{member.eligibilityStatus}</Badge>
                </div>
              )) : empty(t("لا يوجد أعضاء تأمين مسجلون.", "No insurance members recorded."))}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("عقود الجهات الدافعة والموصلات", "Payer contracts & connectors")}</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {payerContracts.isError ? sectionError(t("العقود", "contracts"))
              : payerContracts.data?.length ? payerContracts.data.map(contract => (
                <div key={contract.id} className="flex flex-wrap justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
                  <span>{contract.payerCode} · {contract.contractReference}</span>
                  <Badge variant="secondary">{contract.status} · {contract.credentialGate}</Badge>
                </div>
              )) : empty(t("لا توجد عقود جهات دافعة مسجلة.", "No payer contracts recorded."))}
            {connectors.isError ? sectionError(t("الموصلات", "connectors"))
              : connectorRows.length ? connectorRows.map((connector, index) => (
                <div key={String(connector.id ?? index)} className="flex flex-wrap justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
                  <span>{String(connector.payerCode ?? "")} · {String(connector.connectorType ?? "")}</span>
                  <Badge variant="outline">{String(connector.status ?? "draft")}</Badge>
                </div>
              )) : empty(t("لا توجد موصلات جهات دافعة مسجلة؛ الإرسال الخارجي NOT_CONFIGURED.", "No payer connectors registered; external submission is NOT_CONFIGURED."))}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("الموافقات المسبقة", "Pre-authorizations")}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-2">
              <Input value={preauth.patientId} inputMode="numeric" placeholder={t("رقم المريض", "Patient ID")} aria-label={t("رقم المريض", "Patient ID")}
                onChange={event => setPreauth({ ...preauth, patientId: event.target.value })} />
              <Input value={preauth.payerCode} placeholder={t("رمز الجهة الدافعة", "Payer code")} aria-label={t("رمز الجهة الدافعة", "Payer code")}
                onChange={event => setPreauth({ ...preauth, payerCode: event.target.value })} />
              <Input value={preauth.requestNumber} placeholder={t("رقم الطلب", "Request number")} aria-label={t("رقم الطلب", "Request number")}
                onChange={event => setPreauth({ ...preauth, requestNumber: event.target.value })} />
              <Input value={preauth.requestedAmount} inputMode="decimal" placeholder={t("المبلغ المطلوب", "Requested amount")} aria-label={t("المبلغ المطلوب", "Requested amount")}
                onChange={event => setPreauth({ ...preauth, requestedAmount: event.target.value })} />
            </div>
            <Button disabled={!enabled || createPreauthorization.isPending} className="bg-[#0d1b2a]"
              onClick={() => enabled && createPreauthorization.mutate({
                organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!,
                patientId: Number(preauth.patientId), payerCode: preauth.payerCode.trim().toUpperCase(),
                requestNumber: preauth.requestNumber.trim(),
                idempotencyKey: `medora-preauth-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
                requestedAmount: preauth.requestedAmount.trim(),
              })}>
              {t("حفظ مسودة موافقة مسبقة", "Save pre-authorization draft")}
            </Button>
            {preauthorizations.isError ? sectionError(t("الموافقات المسبقة", "pre-authorizations"))
              : preauthorizations.data?.length ? preauthorizations.data.map(item => (
                <div key={item.id} className="flex flex-wrap justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
                  <span>{item.requestNumber} · {item.payerCode} · {item.requestedAmount}</span>
                  <Badge variant="secondary">{item.status} · {item.credentialGate}</Badge>
                </div>
              )) : empty(t("لا توجد موافقات مسبقة مسجلة.", "No pre-authorizations recorded."))}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("تحويلات الجهات الدافعة (Remittance)", "Payer remittances")}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-3">
              <Input value={remittance.payerCode} placeholder={t("رمز الجهة الدافعة", "Payer code")} aria-label={t("رمز الجهة الدافعة", "Payer code")}
                onChange={event => setRemittance({ ...remittance, payerCode: event.target.value })} />
              <Input value={remittance.remittanceReference} placeholder={t("مرجع التحويلة", "Remittance reference")} aria-label={t("مرجع التحويلة", "Remittance reference")}
                onChange={event => setRemittance({ ...remittance, remittanceReference: event.target.value })} />
              <Input value={remittance.amount} inputMode="decimal" placeholder={t("المبلغ", "Amount")} aria-label={t("المبلغ", "Amount")}
                onChange={event => setRemittance({ ...remittance, amount: event.target.value })} />
            </div>
            <Button disabled={!enabled || createRemittance.isPending} className="bg-[#0d1b2a]"
              onClick={() => enabled && createRemittance.mutate({
                organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!,
                payerCode: remittance.payerCode.trim().toUpperCase(),
                remittanceReference: remittance.remittanceReference.trim(),
                amount: remittance.amount.trim(),
              })}>
              {t("تسجيل تحويلة كمسودة", "Record remittance draft")}
            </Button>
            {remittances.isError ? sectionError(t("التحويلات", "remittances"))
              : remittances.data?.length ? remittances.data.map(item => (
                <div key={item.id} className="flex flex-wrap justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
                  <span>{item.remittanceReference} · {item.payerCode} · {item.amount}</span>
                  <Badge variant="secondary">{item.status} · {item.credentialGate}</Badge>
                </div>
              )) : empty(t("لا توجد تحويلات مسجلة.", "No remittances recorded."))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
