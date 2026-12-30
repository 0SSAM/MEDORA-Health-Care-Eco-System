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
  const [memberForm, setMemberForm] = useState({ patientId: "", payerCode: "", memberReference: "", eligibilityStatus: "unknown" });
  const [appealForm, setAppealForm] = useState({ claimId: "", reason: "" });
  const [coveragePayer, setCoveragePayer] = useState("");
  const [coverageForm, setCoverageForm] = useState({ planCode: "", serviceCode: "", benefitType: "covered", coveragePercent: "", copayAmount: "" });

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
  const appeals = trpc.egyptHealthcare.appeals.useQuery(scope, { retry: false });
  const coverageRules = trpc.insuranceExecution.coverageRules.useQuery(
    organizationId && jurisdictionId && coveragePayer.trim().length >= 2
      ? { organizationId, jurisdictionId, payerCode: coveragePayer.trim().toUpperCase() } : skipToken,
    { retry: false },
  );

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


  const createMember = trpc.egyptHealthcare.createMember.useMutation({
    onSuccess: async () => { setStatus(t("تم حفظ عضو التأمين (مرجع العضو يُحفظ كـ hash فقط؛ الأهلية الخارجية NOT_CONFIGURED).", "Insurance member saved (reference stored only as a hash; external eligibility NOT_CONFIGURED).")); setMemberForm({ patientId: "", payerCode: "", memberReference: "", eligibilityStatus: "unknown" }); await members.refetch(); },
    onError: error => setStatus(error.message || t("تعذر حفظ العضو.", "The member could not be saved.")),
  });
  const updateMember = trpc.egyptHealthcare.updateMember.useMutation({
    onSuccess: async () => { setStatus(t("تم تحديث حالة أهلية العضو.", "Member eligibility updated.")); await members.refetch(); },
    onError: error => setStatus(error.message || t("تعذر تحديث العضو.", "The member could not be updated.")),
  });
  const deactivateMember = trpc.egyptHealthcare.deactivateMember.useMutation({
    onSuccess: async () => { setStatus(t("تم إيقاف العضو (يُحتفظ بالسجل للمطالبات).", "Member deactivated (record kept for claims).")); await members.refetch(); },
    onError: error => setStatus(error.message || t("تعذر إيقاف العضو.", "The member could not be deactivated.")),
  });
  const createAppeal = trpc.egyptHealthcare.createAppeal.useMutation({
    onSuccess: async () => { setStatus(t("تم إنشاء الاستئناف وأصبحت المطالبة «appealed». الإرسال الخارجي NOT_CONFIGURED.", "Appeal created; claim is now \"appealed\". External submission NOT_CONFIGURED.")); setAppealForm({ claimId: "", reason: "" }); await Promise.all([appeals.refetch(), claims.refetch()]); },
    onError: error => setStatus(error.message || t("تعذر إنشاء الاستئناف.", "The appeal could not be created.")),
  });
  const transitionAppeal = trpc.egyptHealthcare.transitionAppeal.useMutation({
    onSuccess: async result => { setStatus(t(`أصبح الاستئناف «${result.status}» (داخلي فقط).`, `Appeal moved to "${result.status}" (internal only).`)); await Promise.all([appeals.refetch(), claims.refetch()]); },
    onError: error => setStatus(error.message || t("تعذر تحديث الاستئناف.", "The appeal could not be updated.")),
  });
  const upsertCoverageRule = trpc.insuranceExecution.upsertCoverageRule.useMutation({
    onSuccess: async () => { setStatus(t("تم حفظ قاعدة التغطية الداخلية.", "Internal coverage rule saved.")); await coverageRules.refetch(); },
    onError: error => setStatus(error.message || t("تعذر حفظ قاعدة التغطية.", "The coverage rule could not be saved.")),
  });
  const deactivateCoverageRule = trpc.insuranceExecution.deactivateCoverageRule.useMutation({
    onSuccess: async () => { setStatus(t("تم إيقاف قاعدة التغطية.", "Coverage rule deactivated.")); await coverageRules.refetch(); },
    onError: error => setStatus(error.message || t("تعذر إيقاف القاعدة.", "The rule could not be deactivated.")),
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
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-2">
              <Input value={memberForm.patientId} inputMode="numeric" placeholder={t("رقم المريض", "Patient ID")} aria-label={t("رقم المريض", "Patient ID")} onChange={e => setMemberForm({ ...memberForm, patientId: e.target.value })} />
              <Input value={memberForm.payerCode} placeholder={t("رمز الجهة الدافعة", "Payer code")} aria-label={t("رمز الجهة الدافعة", "Payer code")} onChange={e => setMemberForm({ ...memberForm, payerCode: e.target.value })} />
              <Input value={memberForm.memberReference} placeholder={t("مرجع/رقم العضوية (يُحفظ hash فقط)", "Member reference (stored as hash only)")} aria-label={t("مرجع العضوية", "Member reference")} onChange={e => setMemberForm({ ...memberForm, memberReference: e.target.value })} />
              <select value={memberForm.eligibilityStatus} aria-label={t("حالة الأهلية", "Eligibility status")} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" onChange={e => setMemberForm({ ...memberForm, eligibilityStatus: e.target.value })}>
                {["unknown", "pending", "active", "inactive", "expired", "blocked"].map(v => <option key={v} value={v}>{v}</option>)}
              </select>
            </div>
            <Button disabled={!enabled || createMember.isPending} className="bg-[#0d1b2a]"
              onClick={() => enabled && createMember.mutate({
                organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!,
                patientId: Number(memberForm.patientId), payerCode: memberForm.payerCode.trim().toUpperCase(),
                memberReference: memberForm.memberReference.trim(),
                eligibilityStatus: memberForm.eligibilityStatus as "unknown" | "pending" | "active" | "inactive" | "expired" | "blocked",
              })}>
              {t("إضافة عضو تأمين", "Add insurance member")}
            </Button>
            {members.isError ? sectionError(t("الأعضاء", "members"))
              : members.data?.length ? members.data.map(member => (
                <div key={member.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
                  <span>{member.payerCode} · {t("مريض", "Patient")} #{member.patientId}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">{member.eligibilityStatus}</Badge>
                    {enabled && member.eligibilityStatus !== "active" && (
                      <Button type="button" size="sm" variant="outline" disabled={updateMember.isPending}
                        onClick={() => updateMember.mutate({ organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!, memberId: member.id, eligibilityStatus: "active" })}>
                        {t("تفعيل", "Activate")}
                      </Button>
                    )}
                    {enabled && member.eligibilityStatus !== "blocked" && (
                      <Button type="button" size="sm" variant="outline" className="border-rose-200 text-rose-700" disabled={deactivateMember.isPending}
                        onClick={() => deactivateMember.mutate({ organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!, memberId: member.id })}>
                        {t("إيقاف", "Deactivate")}
                      </Button>
                    )}
                  </span>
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

        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader>
            <CardTitle>{t("استئنافات المطالبات", "Claim appeals")}</CardTitle>
            <p className="text-sm text-slate-500">{t("استئناف داخلي للمطالبات المرفوضة/المعتمدة جزئياً؛ قبول الاستئناف يعيد المطالبة للمراجعة. لا يُرسل شيء للجهة الدافعة (NOT_CONFIGURED).", "Internal appeal for rejected/partially approved claims; accepting returns the claim to review. Nothing is sent to the payer (NOT_CONFIGURED).")}</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-2">
              <Input value={appealForm.claimId} inputMode="numeric" placeholder={t("رقم المطالبة", "Claim ID")} aria-label={t("رقم المطالبة", "Claim ID")} onChange={e => setAppealForm({ ...appealForm, claimId: e.target.value })} />
              <Input value={appealForm.reason} placeholder={t("سبب الاستئناف", "Appeal reason")} aria-label={t("سبب الاستئناف", "Appeal reason")} onChange={e => setAppealForm({ ...appealForm, reason: e.target.value })} />
            </div>
            <Button disabled={!enabled || createAppeal.isPending} className="bg-[#0d1b2a]"
              onClick={() => enabled && createAppeal.mutate({ organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!, claimId: Number(appealForm.claimId), reason: appealForm.reason.trim() })}>
              {t("إنشاء استئناف", "Create appeal")}
            </Button>
            {appeals.isError ? sectionError(t("الاستئنافات", "appeals"))
              : appeals.data?.length ? appeals.data.map(appeal => (
                <div key={appeal.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
                  <span>{t("استئناف", "Appeal")} #{appeal.id} · {t("مطالبة", "claim")} #{appeal.claimId}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">{appeal.status} · {appeal.credentialGate}</Badge>
                    {enabled && appeal.status === "draft" && <Button type="button" size="sm" variant="outline" disabled={transitionAppeal.isPending} onClick={() => transitionAppeal.mutate({ organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!, appealId: appeal.id, toStatus: "submitted" })}>{t("تقديم داخلي", "Submit internally")}</Button>}
                    {enabled && appeal.status === "submitted" && <Button type="button" size="sm" variant="outline" disabled={transitionAppeal.isPending} onClick={() => transitionAppeal.mutate({ organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!, appealId: appeal.id, toStatus: "under_review" })}>{t("بدء المراجعة", "Start review")}</Button>}
                    {enabled && appeal.status === "under_review" && (<>
                      <Button type="button" size="sm" disabled={transitionAppeal.isPending} onClick={() => transitionAppeal.mutate({ organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!, appealId: appeal.id, toStatus: "accepted" })}>{t("قبول", "Accept")}</Button>
                      <Button type="button" size="sm" variant="outline" className="border-rose-200 text-rose-700" disabled={transitionAppeal.isPending} onClick={() => transitionAppeal.mutate({ organizationId: organizationId!, jurisdictionId: jurisdictionId!, branchId: branchId!, appealId: appeal.id, toStatus: "rejected" })}>{t("رفض", "Reject")}</Button>
                    </>)}
                  </span>
                </div>
              )) : empty(t("لا توجد استئنافات مسجلة.", "No appeals recorded."))}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader>
            <CardTitle>{t("قواعد التغطية", "Coverage rules")}</CardTitle>
            <p className="text-sm text-slate-500">{t("قواعد داخلية (نسبة تغطية/تحمل/حدود) لكل جهة دافعة وخطة وخدمة؛ لا توجد تسوية آلية لدى الجهة الدافعة.", "Internal rules (coverage %/copay/limits) per payer, plan and service; no live payer adjudication.")}</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <Input value={coveragePayer} placeholder={t("رمز الجهة الدافعة لعرض القواعد", "Payer code to view rules")} aria-label={t("رمز الجهة الدافعة", "Payer code")} onChange={e => setCoveragePayer(e.target.value)} />
            <div className="grid gap-2 md:grid-cols-2">
              <Input value={coverageForm.planCode} placeholder={t("رمز الخطة", "Plan code")} aria-label={t("رمز الخطة", "Plan code")} onChange={e => setCoverageForm({ ...coverageForm, planCode: e.target.value })} />
              <Input value={coverageForm.serviceCode} placeholder={t("رمز الخدمة", "Service code")} aria-label={t("رمز الخدمة", "Service code")} onChange={e => setCoverageForm({ ...coverageForm, serviceCode: e.target.value })} />
              <select value={coverageForm.benefitType} aria-label={t("نوع المنفعة", "Benefit type")} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" onChange={e => setCoverageForm({ ...coverageForm, benefitType: e.target.value })}>
                {["covered", "excluded", "conditional"].map(v => <option key={v} value={v}>{v}</option>)}
              </select>
              <Input value={coverageForm.coveragePercent} type="number" min="0" max="100" placeholder={t("نسبة التغطية %", "Coverage %")} aria-label={t("نسبة التغطية", "Coverage percent")} onChange={e => setCoverageForm({ ...coverageForm, coveragePercent: e.target.value })} />
              <Input value={coverageForm.copayAmount} type="number" min="0" placeholder={t("مبلغ التحمل", "Copay amount")} aria-label={t("مبلغ التحمل", "Copay amount")} onChange={e => setCoverageForm({ ...coverageForm, copayAmount: e.target.value })} />
            </div>
            <Button disabled={!organizationId || !jurisdictionId || coveragePayer.trim().length < 2 || upsertCoverageRule.isPending} className="bg-[#0d1b2a]"
              onClick={() => organizationId && jurisdictionId && upsertCoverageRule.mutate({
                organizationId, jurisdictionId, payerCode: coveragePayer.trim().toUpperCase(),
                planCode: coverageForm.planCode.trim(), serviceCode: coverageForm.serviceCode.trim(),
                benefitType: coverageForm.benefitType as "covered" | "excluded" | "conditional",
                coveragePercent: coverageForm.coveragePercent ? Number(coverageForm.coveragePercent) : undefined,
                copayAmount: coverageForm.copayAmount ? Number(coverageForm.copayAmount) : undefined,
                requiresPreauthorization: false, requiresReferral: false, exclusions: [],
                effectiveFrom: new Date(),
              })}>
              {t("حفظ قاعدة تغطية", "Save coverage rule")}
            </Button>
            {coveragePayer.trim().length < 2 ? empty(t("اكتب رمز الجهة الدافعة لعرض قواعدها.", "Enter a payer code to view its rules."))
              : coverageRules.isError ? sectionError(t("قواعد التغطية", "coverage rules"))
              : (coverageRules.data as unknown as Array<Record<string, unknown>> | undefined)?.length ? (coverageRules.data as unknown as Array<Record<string, unknown>>).map(rule => (
                <div key={String(rule.id)} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-3 text-sm">
                  <span>{String(rule.planCode)} · {String(rule.serviceCode)} · {String(rule.benefitType)}{rule.coveragePercent != null ? ` · ${String(rule.coveragePercent)}%` : ""}</span>
                  {organizationId && jurisdictionId && (
                    <Button type="button" size="sm" variant="outline" className="border-rose-200 text-rose-700" disabled={deactivateCoverageRule.isPending}
                      onClick={() => deactivateCoverageRule.mutate({ organizationId, jurisdictionId, ruleId: Number(rule.id) })}>
                      {t("إيقاف", "Deactivate")}
                    </Button>
                  )}
                </div>
              )) : empty(t("لا توجد قواعد تغطية لهذه الجهة الدافعة.", "No coverage rules for this payer."))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
