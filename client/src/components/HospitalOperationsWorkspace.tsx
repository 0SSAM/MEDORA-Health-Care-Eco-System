import { useState } from "react";
import { skipToken } from "@tanstack/react-query";
import { Activity, Building2, Siren } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useLocalization } from "@/contexts/LocalizationContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

/**
 * Hospital operations workspace (migration 0068): emergency triage
 * queue, vital-sign flowsheet + medication administration record, and
 * facility operations (assets, maintenance, cold chain, medical waste,
 * staff credential expiry). The system records and flags for clinician
 * review; it never diagnoses, prescribes, or reorders care.
 */

export type HospitalTab = "triage" | "clinical" | "facility";

const key = (prefix: string) =>
  `medora-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export function HospitalOperationsWorkspace({
  organizationId, branchId, initialTab = "triage",
}: {
  organizationId: number | null;
  branchId: number | null;
  initialTab?: HospitalTab;
}) {
  const { language, direction } = useLocalization();
  const t = (ar: string, en: string) => (language === "ar" ? ar : en);
  const [tab, setTab] = useState<HospitalTab>(initialTab);
  const [status, setStatus] = useState("");
  const scope = organizationId && branchId ? { organizationId, branchId } : null;
  const onError = (error: { message?: string }) =>
    setStatus(error.message || t("تعذر تنفيذ العملية.", "The operation could not be completed."));

  const summary = trpc.hospitalOps.summary.useQuery(scope ?? skipToken, { retry: false });
  const queue = trpc.hospitalOps.triageQueue.useQuery(
    scope ? { ...scope, includeClosed: false } : skipToken, { retry: false });
  const mar = trpc.hospitalOps.marList.useQuery(
    scope ? { ...scope, onlyScheduled: true } : skipToken, { retry: false });
  const assets = trpc.hospitalOps.assets.useQuery(scope ?? skipToken, { retry: false });
  const tickets = trpc.hospitalOps.maintenanceTickets.useQuery(scope ?? skipToken, { retry: false });
  const coldUnits = trpc.hospitalOps.coldChainUnits.useQuery(scope ?? skipToken, { retry: false });
  const coldLogs = trpc.hospitalOps.coldChainLogs.useQuery(
    scope ? { ...scope, onlyUnacknowledgedExcursions: false } : skipToken, { retry: false });
  const waste = trpc.hospitalOps.wasteLogs.useQuery(scope ?? skipToken, { retry: false });
  const credentials = trpc.hospitalOps.credentials.useQuery(scope ?? skipToken, { retry: false });

  const refreshAll = async () => {
    await Promise.all([
      summary.refetch(), queue.refetch(), mar.refetch(), assets.refetch(), tickets.refetch(),
      coldUnits.refetch(), coldLogs.refetch(), waste.refetch(), credentials.refetch(),
    ]);
  };
  const done = (message: string) => async () => { setStatus(message); await refreshAll(); };

  const registerTriage = trpc.hospitalOps.registerTriage.useMutation({
    onSuccess: done(t("سُجلت حالة الفرز في قائمة الانتظار.", "Triage case registered in the queue.")), onError });
  const transitionTriage = trpc.hospitalOps.transitionTriage.useMutation({
    onSuccess: done(t("حُدثت حالة الفرز.", "Triage case updated.")), onError });
  const recordVitals = trpc.hospitalOps.recordVitals.useMutation({
    onSuccess: async result => {
      setStatus(result.abnormalFlags.length
        ? t(`سُجلت العلامات الحيوية — تنبيهات للمراجعة السريرية: ${result.abnormalFlags.join(", ")}`,
            `Vitals recorded — flags for clinician review: ${result.abnormalFlags.join(", ")}`)
        : t("سُجلت العلامات الحيوية دون تنبيهات.", "Vitals recorded with no flags."));
      await refreshAll();
    }, onError });
  const scheduleMar = trpc.hospitalOps.scheduleMarDose.useMutation({
    onSuccess: done(t("جُدولت الجرعة في سجل إعطاء الأدوية.", "Dose scheduled in the MAR.")), onError });
  const resolveMar = trpc.hospitalOps.resolveMarDose.useMutation({
    onSuccess: done(t("حُدثت حالة الجرعة.", "Dose status updated.")), onError });
  const createAsset = trpc.hospitalOps.createAsset.useMutation({
    onSuccess: done(t("سُجل الأصل في سجل المنشأة.", "Asset registered.")), onError });
  const transitionAsset = trpc.hospitalOps.transitionAsset.useMutation({
    onSuccess: done(t("حُدثت حالة الأصل.", "Asset updated.")), onError });
  const createTicket = trpc.hospitalOps.createMaintenanceTicket.useMutation({
    onSuccess: done(t("فُتح بلاغ الصيانة.", "Maintenance ticket opened.")), onError });
  const transitionTicket = trpc.hospitalOps.transitionMaintenanceTicket.useMutation({
    onSuccess: done(t("حُدث بلاغ الصيانة.", "Maintenance ticket updated.")), onError });
  const createColdUnit = trpc.hospitalOps.createColdChainUnit.useMutation({
    onSuccess: done(t("سُجلت وحدة سلسلة التبريد.", "Cold-chain unit registered.")), onError });
  const recordTemp = trpc.hospitalOps.recordTemperature.useMutation({
    onSuccess: async result => {
      setStatus(result.excursion
        ? t("سُجلت الحرارة — خارج النطاق! يلزم إقرار وإجراء تصحيحي.", "Temperature recorded — EXCURSION! Acknowledgement and corrective action required.")
        : t("سُجلت الحرارة داخل النطاق.", "Temperature recorded within range."));
      await refreshAll();
    }, onError });
  const ackExcursion = trpc.hospitalOps.acknowledgeExcursion.useMutation({
    onSuccess: done(t("أُقر الانحراف الحراري وسُجل الإجراء التصحيحي.", "Excursion acknowledged with corrective action.")), onError });
  const createWaste = trpc.hospitalOps.createWasteLog.useMutation({
    onSuccess: done(t("سُجلت النفايات الطبية.", "Medical waste logged.")), onError });
  const transitionWaste = trpc.hospitalOps.transitionWasteLog.useMutation({
    onSuccess: done(t("حُدثت حالة النفايات.", "Waste log updated.")), onError });
  const createCredential = trpc.hospitalOps.createCredential.useMutation({
    onSuccess: done(t("سُجل الاعتماد/التدريب (الرقم مخفي).", "Credential/training recorded (number masked).")), onError });
  const deactivateCredential = trpc.hospitalOps.deactivateCredential.useMutation({
    onSuccess: done(t("عُطل سجل الاعتماد.", "Credential deactivated.")), onError });

  const [triageForm, setTriageForm] = useState({ patientId: "", priority: "3", chiefComplaint: "", arrivalMode: "walk_in" as const });
  const [vitalsForm, setVitalsForm] = useState({ patientId: "", systolicBp: "", diastolicBp: "", heartRate: "", respiratoryRate: "", spo2Percent: "", temperatureC: "", glucoseMgDl: "", painScore: "" });
  const [trendPatientId, setTrendPatientId] = useState("");
  const trend = trpc.hospitalOps.vitalsTrend.useQuery(
    scope && trendPatientId ? { ...scope, patientId: Number(trendPatientId), limit: 50 } : skipToken,
    { retry: false });
  const [marForm, setMarForm] = useState({ patientId: "", medicationName: "", dose: "", route: "oral" as const, scheduledAt: "" });
  const [fiveRights, setFiveRights] = useState(false);
  const [assetForm, setAssetForm] = useState({ assetTag: "", nameAr: "", location: "", calibrationDueAt: "", maintenanceDueAt: "" });
  const [ticketForm, setTicketForm] = useState({ assetId: "", title: "", priority: "normal" as const });
  const [coldForm, setColdForm] = useState({ nameAr: "", location: "", minTemperatureC: "2", maxTemperatureC: "8" });
  const [tempForm, setTempForm] = useState({ unitId: "", temperatureC: "" });
  const [wasteForm, setWasteForm] = useState({ category: "infectious" as const, weightKg: "", sourceDepartment: "", contractorName: "" });
  const [credForm, setCredForm] = useState({ staffName: "", credentialType: "professional_license" as const, credentialNumber: "", expiresAt: "" });

  const num = (value: string) => (value.trim() ? Number(value) : undefined);
  const triageStatusAr: Record<string, string> = {
    waiting: "في الانتظار", in_treatment: "قيد العلاج", admitted: "أُدخل",
    discharged: "خرج", transferred: "حُوّل", left_without_being_seen: "غادر دون كشف",
  };

  if (!scope) {
    return (
      <Card className="border-0 bg-white shadow-sm"><CardContent className="p-5 text-sm text-amber-800">
        {t("اختر مؤسسة وفرعاً مصرحاً بهما لاستخدام وحدات المستشفى.", "Select an authorized organization and branch to use the hospital modules.")}
      </CardContent></Card>
    );
  }

  return (
    <div dir={direction} className="space-y-5">
      <Card className="overflow-hidden border-0 bg-white shadow-sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {tab === "triage" ? <Siren className="h-5 w-5 text-rose-700" />
              : tab === "clinical" ? <Activity className="h-5 w-5 text-cyan-700" />
              : <Building2 className="h-5 w-5 text-emerald-700" />}
            {t("تشغيل المؤسسات الصحية: طوارئ ورعاية سريرية ومنشأة", "Healthcare institution operations: emergency, clinical care & facility")}
          </CardTitle>
          <p className="text-sm text-slate-500">
            {t("فرز طوارئ بأولوية ١–٥ يدخلها طبيب الفرز، علامات حيوية بتنبيهات مراجعة، سجل إعطاء أدوية بالحقوق الخمسة، أصول وصيانة وسلسلة تبريد ونفايات طبية واعتمادات موظفين. النظام يسجل وينبه فقط — لا يشخص ولا يصف علاجاً ولا يعيد ترتيب الرعاية.",
               "Emergency triage with clinician-entered priority 1-5, vitals with review flags, MAR with five-rights confirmation, assets/maintenance, cold chain, medical waste and staff credentials. The system records and flags only — it never diagnoses, prescribes, or reorders care.")}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {([["triage", t("طوارئ وفرز", "Emergency triage")],
               ["clinical", t("علامات حيوية وMAR", "Vitals & MAR")],
               ["facility", t("تشغيل المنشأة", "Facility operations")]] as Array<[HospitalTab, string]>).map(([id, label]) => (
              <Button key={id} size="sm" variant={tab === id ? "default" : "outline"} onClick={() => setTab(id)}>{label}</Button>
            ))}
          </div>
          {status && <Badge variant="outline">{status}</Badge>}
          {summary.data && (
            <div className="grid grid-cols-2 gap-2 text-center text-sm md:grid-cols-4">
              <div className="rounded-xl bg-rose-50 p-3"><div className="text-slate-500">{t("انتظار طوارئ / تجاوز وقت", "Triage waiting / breached")}</div><b className="mt-1 block">{summary.data.triageWaiting} / {summary.data.triageWaitBreached}</b></div>
              <div className="rounded-xl bg-cyan-50 p-3"><div className="text-slate-500">{t("جرعات مجدولة / متأخرة", "MAR scheduled / overdue")}</div><b className="mt-1 block">{summary.data.marScheduled} / {summary.data.marOverdue}</b></div>
              <div className="rounded-xl bg-amber-50 p-3"><div className="text-slate-500">{t("انحرافات تبريد غير مقرة / صيانة مفتوحة", "Unacknowledged excursions / open tickets")}</div><b className="mt-1 block">{summary.data.coldChainExcursionsUnacknowledged} / {summary.data.maintenanceTicketsOpen}</b></div>
              <div className="rounded-xl bg-emerald-50 p-3"><div className="text-slate-500">{t("أصول متأخرة / اعتمادات تنتهي", "Assets overdue / credentials expiring")}</div><b className="mt-1 block">{summary.data.assetsDueOrOverdue} / {summary.data.credentialsExpiredOrExpiring}</b></div>
            </div>
          )}
        </CardContent>
      </Card>

      {tab === "triage" && (
        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("تسجيل وصول وفرز طوارئ", "Register emergency arrival & triage")}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-4">
              <Input value={triageForm.patientId} inputMode="numeric" placeholder={t("رقم المريض (اختياري)", "Patient ID (optional)")} aria-label={t("رقم المريض", "Patient ID")} onChange={e => setTriageForm({ ...triageForm, patientId: e.target.value })} />
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("الأولوية ١ (الأعجل) – ٥", "Priority 1 (most urgent) - 5")}
                <select className="h-10 rounded-md border border-slate-300 px-2" value={triageForm.priority} onChange={e => setTriageForm({ ...triageForm, priority: e.target.value })}>
                  {[1, 2, 3, 4, 5].map(p => <option key={p} value={p}>{p}</option>)}
                </select></label>
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("طريقة الوصول", "Arrival mode")}
                <select className="h-10 rounded-md border border-slate-300 px-2" value={triageForm.arrivalMode} onChange={e => setTriageForm({ ...triageForm, arrivalMode: e.target.value as typeof triageForm.arrivalMode })}>
                  <option value="walk_in">{t("حضور مباشر", "Walk-in")}</option>
                  <option value="ambulance">{t("إسعاف", "Ambulance")}</option>
                  <option value="referral">{t("إحالة", "Referral")}</option>
                  <option value="transfer">{t("تحويل", "Transfer")}</option>
                  <option value="other">{t("أخرى", "Other")}</option>
                </select></label>
              <Input value={triageForm.chiefComplaint} placeholder={t("الشكوى الرئيسية (مشفرة)", "Chief complaint (encrypted)")} aria-label={t("الشكوى الرئيسية", "Chief complaint")} onChange={e => setTriageForm({ ...triageForm, chiefComplaint: e.target.value })} />
            </div>
            <Button disabled={registerTriage.isPending} className="bg-[#0d1b2a]"
              onClick={() => registerTriage.mutate({
                ...scope, patientId: num(triageForm.patientId),
                priority: Number(triageForm.priority), chiefComplaint: triageForm.chiefComplaint.trim(),
                arrivalMode: triageForm.arrivalMode, idempotencyKey: key("triage"),
              })}>
              {t("تسجيل في قائمة الفرز", "Register in triage queue")}
            </Button>
            {queue.isError ? <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{t("تعذر تحميل قائمة الفرز.", "Triage queue could not be loaded.")}</p>
              : queue.data?.length ? queue.data.map(row => (
                <div key={row.id} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm ${row.waitBreached ? "border-rose-300 bg-rose-50" : "border-slate-200"}`}>
                  <div>
                    <p className="font-medium">{t("أولوية", "Priority")} {row.priority} · #{row.id}{row.patientId ? ` · ${t("مريض", "patient")} #${row.patientId}` : ""} · {row.chiefComplaint ?? "—"}</p>
                    <p className="text-xs text-slate-500">
                      {language === "ar" ? triageStatusAr[row.status] ?? row.status : row.status} · {t("انتظار", "wait")} {row.waitMinutes} {t("دقيقة", "min")}
                      {row.waitBreached ? ` · ${t("تجاوز وقت الانتظار المستهدف — مراجعة سريرية", "wait target breached — clinician review")}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {row.status === "waiting" && (
                      <Button size="sm" disabled={transitionTriage.isPending} onClick={() => transitionTriage.mutate({ ...scope, triageCaseId: row.id, toStatus: "in_treatment" })}>{t("بدء العلاج", "Start treatment")}</Button>
                    )}
                    {row.status === "in_treatment" && (<>
                      <Button size="sm" disabled={transitionTriage.isPending} onClick={() => transitionTriage.mutate({ ...scope, triageCaseId: row.id, toStatus: "admitted" })}>{t("إدخال", "Admit")}</Button>
                      <Button size="sm" variant="outline" disabled={transitionTriage.isPending} onClick={() => transitionTriage.mutate({ ...scope, triageCaseId: row.id, toStatus: "discharged" })}>{t("خروج", "Discharge")}</Button>
                      <Button size="sm" variant="outline" disabled={transitionTriage.isPending} onClick={() => transitionTriage.mutate({ ...scope, triageCaseId: row.id, toStatus: "transferred" })}>{t("تحويل", "Transfer")}</Button>
                    </>)}
                    {(row.status === "waiting" || row.status === "in_treatment") && (
                      <Button size="sm" variant="ghost" className="text-rose-700" disabled={transitionTriage.isPending} onClick={() => transitionTriage.mutate({ ...scope, triageCaseId: row.id, toStatus: "left_without_being_seen" })}>{t("غادر دون كشف", "Left without being seen")}</Button>
                    )}
                  </div>
                </div>
              )) : <p className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-sm text-slate-500">{queue.isLoading ? t("جارٍ التحميل…", "Loading…") : t("قائمة الفرز فارغة.", "Triage queue is empty.")}</p>}
          </CardContent>
        </Card>
      )}

      {tab === "clinical" && (<>
        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("العلامات الحيوية (Flowsheet)", "Vital-sign flowsheet")}</CardTitle>
            <p className="text-sm text-slate-500">{t("تنبيهات حدود بسيطة موثقة للمراجعة السريرية فقط — ليست درجة سريرية ولا قرار علاج.", "Simple documented threshold flags for clinician review only — not a clinical score or treatment decision.")}</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-3">
              <Input value={vitalsForm.patientId} inputMode="numeric" placeholder={t("رقم المريض", "Patient ID")} aria-label={t("رقم المريض", "Patient ID")} onChange={e => setVitalsForm({ ...vitalsForm, patientId: e.target.value })} />
              <Input value={vitalsForm.systolicBp} inputMode="numeric" placeholder="BP systolic" aria-label="Systolic BP" onChange={e => setVitalsForm({ ...vitalsForm, systolicBp: e.target.value })} />
              <Input value={vitalsForm.diastolicBp} inputMode="numeric" placeholder="BP diastolic" aria-label="Diastolic BP" onChange={e => setVitalsForm({ ...vitalsForm, diastolicBp: e.target.value })} />
              <Input value={vitalsForm.heartRate} inputMode="numeric" placeholder={t("النبض HR", "Heart rate")} aria-label={t("النبض", "Heart rate")} onChange={e => setVitalsForm({ ...vitalsForm, heartRate: e.target.value })} />
              <Input value={vitalsForm.respiratoryRate} inputMode="numeric" placeholder={t("التنفس RR", "Respiratory rate")} aria-label={t("معدل التنفس", "Respiratory rate")} onChange={e => setVitalsForm({ ...vitalsForm, respiratoryRate: e.target.value })} />
              <Input value={vitalsForm.spo2Percent} inputMode="decimal" placeholder="SpO2 %" aria-label="SpO2" onChange={e => setVitalsForm({ ...vitalsForm, spo2Percent: e.target.value })} />
              <Input value={vitalsForm.temperatureC} inputMode="decimal" placeholder={t("الحرارة °C", "Temperature °C")} aria-label={t("الحرارة", "Temperature")} onChange={e => setVitalsForm({ ...vitalsForm, temperatureC: e.target.value })} />
              <Input value={vitalsForm.glucoseMgDl} inputMode="numeric" placeholder={t("سكر الدم mg/dL", "Glucose mg/dL")} aria-label={t("سكر الدم", "Glucose")} onChange={e => setVitalsForm({ ...vitalsForm, glucoseMgDl: e.target.value })} />
              <Input value={vitalsForm.painScore} inputMode="numeric" placeholder={t("الألم ٠–١٠", "Pain 0-10")} aria-label={t("درجة الألم", "Pain score")} onChange={e => setVitalsForm({ ...vitalsForm, painScore: e.target.value })} />
            </div>
            <Button disabled={recordVitals.isPending} className="bg-[#0d1b2a]"
              onClick={() => recordVitals.mutate({
                ...scope, patientId: Number(vitalsForm.patientId),
                systolicBp: num(vitalsForm.systolicBp), diastolicBp: num(vitalsForm.diastolicBp),
                heartRate: num(vitalsForm.heartRate), respiratoryRate: num(vitalsForm.respiratoryRate),
                spo2Percent: num(vitalsForm.spo2Percent), temperatureC: num(vitalsForm.temperatureC),
                glucoseMgDl: num(vitalsForm.glucoseMgDl), painScore: num(vitalsForm.painScore),
                idempotencyKey: key("vitals"),
              })}>
              {t("تسجيل العلامات الحيوية", "Record vitals")}
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <Input className="max-w-56" value={trendPatientId} inputMode="numeric" placeholder={t("رقم مريض لعرض الاتجاه", "Patient ID for trend")} aria-label={t("رقم مريض الاتجاه", "Trend patient ID")} onChange={e => setTrendPatientId(e.target.value)} />
              <span className="text-xs text-slate-500">{t("أحدث القياسات أولاً", "Most recent first")}</span>
            </div>
            {trend.data?.length ? trend.data.map(row => (
              <div key={row.id} className="rounded-xl border border-slate-200 p-3 text-sm">
                <p className="font-medium">{new Date(row.observedAt).toLocaleString()}</p>
                <p className="text-xs text-slate-600">
                  BP {row.systolicBp ?? "—"}/{row.diastolicBp ?? "—"} · HR {row.heartRate ?? "—"} · RR {row.respiratoryRate ?? "—"} ·
                  SpO2 {row.spo2Percent ?? "—"}% · T {row.temperatureC ?? "—"}°C · Glucose {row.glucoseMgDl ?? "—"} · Pain {row.painScore ?? "—"}
                  {row.abnormalFlags.length ? ` · ⚠ ${row.abnormalFlags.join(", ")}` : ""}
                </p>
              </div>
            )) : trendPatientId ? <p className="text-sm text-slate-500">{t("لا قياسات لهذا المريض بعد.", "No observations for this patient yet.")}</p> : null}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("سجل إعطاء الأدوية MAR", "Medication administration record (MAR)")}</CardTitle>
            <p className="text-sm text-slate-500">{t("تسجيل «أُعطيت» يتطلب تأكيد الحقوق الخمسة: المريض والدواء والجرعة والطريق والوقت.", "Recording 'given' requires five-rights confirmation: patient, medication, dose, route, time.")}</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-5">
              <Input value={marForm.patientId} inputMode="numeric" placeholder={t("رقم المريض", "Patient ID")} aria-label={t("رقم المريض", "Patient ID")} onChange={e => setMarForm({ ...marForm, patientId: e.target.value })} />
              <Input value={marForm.medicationName} placeholder={t("اسم الدواء", "Medication name")} aria-label={t("اسم الدواء", "Medication name")} onChange={e => setMarForm({ ...marForm, medicationName: e.target.value })} />
              <Input value={marForm.dose} placeholder={t("الجرعة", "Dose")} aria-label={t("الجرعة", "Dose")} onChange={e => setMarForm({ ...marForm, dose: e.target.value })} />
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("الطريق", "Route")}
                <select className="h-10 rounded-md border border-slate-300 px-2" value={marForm.route} onChange={e => setMarForm({ ...marForm, route: e.target.value as typeof marForm.route })}>
                  {["oral", "iv", "im", "sc", "inhaled", "topical", "rectal", "other"].map(route => <option key={route} value={route}>{route}</option>)}
                </select></label>
              <Input type="datetime-local" value={marForm.scheduledAt} aria-label={t("وقت الجرعة", "Scheduled time")} onChange={e => setMarForm({ ...marForm, scheduledAt: e.target.value })} />
            </div>
            <Button disabled={scheduleMar.isPending} className="bg-[#0d1b2a]"
              onClick={() => scheduleMar.mutate({
                ...scope, patientId: Number(marForm.patientId),
                medicationName: marForm.medicationName.trim(), dose: marForm.dose.trim(),
                route: marForm.route, scheduledAt: new Date(marForm.scheduledAt),
                idempotencyKey: key("mar"),
              })}>
              {t("جدولة جرعة", "Schedule dose")}
            </Button>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={fiveRights} onChange={e => setFiveRights(e.target.checked)} />
              {t("أؤكد الحقوق الخمسة قبل تسجيل أي جرعة «أُعطيت»", "I confirm the five rights before recording any dose as given")}
            </label>
            {mar.data?.length ? mar.data.map(row => (
              <div key={row.id} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm ${row.overdue ? "border-rose-300 bg-rose-50" : "border-slate-200"}`}>
                <div>
                  <p className="font-medium">{row.medicationName} · {row.dose} · {row.route} · {t("مريض", "patient")} #{row.patientId}</p>
                  <p className="text-xs text-slate-500">{new Date(row.scheduledAt).toLocaleString()}{row.overdue ? ` · ${t("متأخرة", "OVERDUE")}` : ""}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={resolveMar.isPending || !fiveRights}
                    onClick={() => resolveMar.mutate({ ...scope, marRecordId: row.id, toStatus: "given", fiveRights: { rightPatient: true, rightMedication: true, rightDose: true, rightRoute: true, rightTime: true } })}>
                    {t("أُعطيت", "Given")}</Button>
                  {(["held", "refused", "missed"] as const).map(outcome => (
                    <Button key={outcome} size="sm" variant="outline" disabled={resolveMar.isPending}
                      onClick={() => {
                        const note = window.prompt(t("سبب/ملاحظة النتيجة (إلزامي، مشفر)", "Outcome note (required, encrypted)")) ?? "";
                        if (note.trim().length >= 2) resolveMar.mutate({ ...scope, marRecordId: row.id, toStatus: outcome, outcomeNote: note.trim() });
                      }}>
                      {outcome === "held" ? t("موقوفة", "Held") : outcome === "refused" ? t("رفضها المريض", "Refused") : t("فاتت", "Missed")}
                    </Button>
                  ))}
                </div>
              </div>
            )) : <p className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-sm text-slate-500">{t("لا جرعات مجدولة.", "No scheduled doses.")}</p>}
          </CardContent>
        </Card>
      </>)}

      {tab === "facility" && (<>
        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("الأصول الطبية والثابتة والصيانة", "Biomedical / fixed assets & maintenance")}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-5">
              <Input value={assetForm.assetTag} placeholder={t("كود الأصل", "Asset tag")} aria-label={t("كود الأصل", "Asset tag")} onChange={e => setAssetForm({ ...assetForm, assetTag: e.target.value })} />
              <Input value={assetForm.nameAr} placeholder={t("اسم الأصل", "Asset name")} aria-label={t("اسم الأصل", "Asset name")} onChange={e => setAssetForm({ ...assetForm, nameAr: e.target.value })} />
              <Input value={assetForm.location} placeholder={t("الموقع", "Location")} aria-label={t("الموقع", "Location")} onChange={e => setAssetForm({ ...assetForm, location: e.target.value })} />
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("استحقاق المعايرة", "Calibration due")}
                <Input type="date" value={assetForm.calibrationDueAt} onChange={e => setAssetForm({ ...assetForm, calibrationDueAt: e.target.value })} /></label>
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("استحقاق الصيانة", "Maintenance due")}
                <Input type="date" value={assetForm.maintenanceDueAt} onChange={e => setAssetForm({ ...assetForm, maintenanceDueAt: e.target.value })} /></label>
            </div>
            <Button disabled={createAsset.isPending} className="bg-[#0d1b2a]"
              onClick={() => createAsset.mutate({
                ...scope, assetTag: assetForm.assetTag.trim(), nameAr: assetForm.nameAr.trim(),
                location: assetForm.location.trim() || undefined,
                calibrationDueAt: assetForm.calibrationDueAt ? new Date(assetForm.calibrationDueAt) : undefined,
                maintenanceDueAt: assetForm.maintenanceDueAt ? new Date(assetForm.maintenanceDueAt) : undefined,
              })}>
              {t("تسجيل أصل", "Register asset")}
            </Button>
            {assets.data?.length ? assets.data.map(asset => (
              <div key={asset.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
                <div>
                  <p className="font-medium">{asset.assetTag} · {asset.nameAr}{asset.location ? ` · ${asset.location}` : ""}</p>
                  <p className="text-xs text-slate-500">
                    {asset.status} · {t("معايرة", "calibration")}: {asset.calibrationState} · {t("صيانة", "maintenance")}: {asset.maintenanceState}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {asset.status === "in_service" && <Button size="sm" variant="outline" disabled={transitionAsset.isPending} onClick={() => transitionAsset.mutate({ ...scope, assetId: asset.id, toStatus: "under_maintenance" })}>{t("للصيانة", "To maintenance")}</Button>}
                  {asset.status !== "in_service" && asset.status !== "retired" && <Button size="sm" disabled={transitionAsset.isPending} onClick={() => transitionAsset.mutate({ ...scope, assetId: asset.id, toStatus: "in_service" })}>{t("إعادة للخدمة", "Return to service")}</Button>}
                  {asset.status !== "retired" && <Button size="sm" variant="ghost" className="text-rose-700" disabled={transitionAsset.isPending} onClick={() => transitionAsset.mutate({ ...scope, assetId: asset.id, toStatus: "retired" })}>{t("إخراج من الخدمة نهائياً", "Retire")}</Button>}
                </div>
              </div>
            )) : <p className="text-sm text-slate-500">{t("لا أصول مسجلة.", "No assets registered.")}</p>}

            <div className="grid gap-2 md:grid-cols-3">
              <Input value={ticketForm.assetId} inputMode="numeric" placeholder={t("رقم الأصل (اختياري)", "Asset ID (optional)")} aria-label={t("رقم الأصل", "Asset ID")} onChange={e => setTicketForm({ ...ticketForm, assetId: e.target.value })} />
              <Input value={ticketForm.title} placeholder={t("عنوان بلاغ الصيانة", "Maintenance ticket title")} aria-label={t("عنوان البلاغ", "Ticket title")} onChange={e => setTicketForm({ ...ticketForm, title: e.target.value })} />
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("الأولوية", "Priority")}
                <select className="h-10 rounded-md border border-slate-300 px-2" value={ticketForm.priority} onChange={e => setTicketForm({ ...ticketForm, priority: e.target.value as typeof ticketForm.priority })}>
                  {["low", "normal", "high", "critical"].map(p => <option key={p} value={p}>{p}</option>)}
                </select></label>
            </div>
            <Button size="sm" disabled={createTicket.isPending}
              onClick={() => createTicket.mutate({ ...scope, assetId: num(ticketForm.assetId), title: ticketForm.title.trim(), priority: ticketForm.priority, idempotencyKey: key("ticket") })}>
              {t("فتح بلاغ صيانة", "Open maintenance ticket")}
            </Button>
            {tickets.data?.length ? tickets.data.map(ticket => (
              <div key={ticket.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
                <div><p className="font-medium">#{ticket.id} · {ticket.title}</p>
                  <p className="text-xs text-slate-500">{ticket.status} · {ticket.priority}{ticket.assetId ? ` · asset #${ticket.assetId}` : ""}</p></div>
                <div className="flex flex-wrap gap-2">
                  {ticket.status === "open" && <Button size="sm" disabled={transitionTicket.isPending} onClick={() => transitionTicket.mutate({ ...scope, ticketId: ticket.id, toStatus: "in_progress" })}>{t("بدء العمل", "Start")}</Button>}
                  {ticket.status === "in_progress" && <Button size="sm" disabled={transitionTicket.isPending}
                    onClick={() => {
                      const note = window.prompt(t("ملاحظة الحل (إلزامية)", "Resolution note (required)")) ?? "";
                      if (note.trim().length >= 2) transitionTicket.mutate({ ...scope, ticketId: ticket.id, toStatus: "resolved", resolutionNote: note.trim() });
                    }}>{t("تم الحل", "Resolve")}</Button>}
                  {ticket.status === "resolved" && <Button size="sm" variant="outline" disabled={transitionTicket.isPending} onClick={() => transitionTicket.mutate({ ...scope, ticketId: ticket.id, toStatus: "closed" })}>{t("إغلاق", "Close")}</Button>}
                </div>
              </div>
            )) : null}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("سلسلة التبريد", "Cold chain")}</CardTitle>
            <p className="text-sm text-slate-500">{t("أي قراءة خارج نطاق الوحدة تُعلَّم انحرافاً تلقائياً وتحتاج إقراراً وإجراءً تصحيحياً.", "Any reading outside the unit range is auto-flagged as an excursion requiring acknowledgement and corrective action.")}</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-4">
              <Input value={coldForm.nameAr} placeholder={t("اسم الثلاجة/الوحدة", "Fridge/unit name")} aria-label={t("اسم الوحدة", "Unit name")} onChange={e => setColdForm({ ...coldForm, nameAr: e.target.value })} />
              <Input value={coldForm.location} placeholder={t("الموقع", "Location")} aria-label={t("الموقع", "Location")} onChange={e => setColdForm({ ...coldForm, location: e.target.value })} />
              <Input value={coldForm.minTemperatureC} inputMode="decimal" placeholder={t("الحد الأدنى °C", "Min °C")} aria-label={t("الحد الأدنى", "Min temperature")} onChange={e => setColdForm({ ...coldForm, minTemperatureC: e.target.value })} />
              <Input value={coldForm.maxTemperatureC} inputMode="decimal" placeholder={t("الحد الأقصى °C", "Max °C")} aria-label={t("الحد الأقصى", "Max temperature")} onChange={e => setColdForm({ ...coldForm, maxTemperatureC: e.target.value })} />
            </div>
            <Button size="sm" disabled={createColdUnit.isPending}
              onClick={() => createColdUnit.mutate({ ...scope, nameAr: coldForm.nameAr.trim(), location: coldForm.location.trim() || undefined, minTemperatureC: Number(coldForm.minTemperatureC), maxTemperatureC: Number(coldForm.maxTemperatureC) })}>
              {t("تسجيل وحدة تبريد", "Register cold-chain unit")}
            </Button>
            {coldUnits.data?.length ? coldUnits.data.map(unit => (
              <p key={unit.id} className="text-sm">#{unit.id} · {unit.nameAr} · {unit.minTemperatureC}°C – {unit.maxTemperatureC}°C{unit.location ? ` · ${unit.location}` : ""}</p>
            )) : <p className="text-sm text-slate-500">{t("لا وحدات تبريد مسجلة.", "No cold-chain units registered.")}</p>}
            <div className="grid gap-2 md:grid-cols-2">
              <Input value={tempForm.unitId} inputMode="numeric" placeholder={t("رقم الوحدة", "Unit ID")} aria-label={t("رقم الوحدة", "Unit ID")} onChange={e => setTempForm({ ...tempForm, unitId: e.target.value })} />
              <Input value={tempForm.temperatureC} inputMode="decimal" placeholder={t("الحرارة المقاسة °C", "Measured temperature °C")} aria-label={t("الحرارة المقاسة", "Measured temperature")} onChange={e => setTempForm({ ...tempForm, temperatureC: e.target.value })} />
            </div>
            <Button size="sm" disabled={recordTemp.isPending}
              onClick={() => recordTemp.mutate({ ...scope, unitId: Number(tempForm.unitId), temperatureC: Number(tempForm.temperatureC), idempotencyKey: key("cold") })}>
              {t("تسجيل قراءة حرارة", "Record temperature")}
            </Button>
            {coldLogs.data?.length ? coldLogs.data.slice(0, 30).map(log => (
              <div key={log.id} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm ${log.excursion && !log.acknowledgedAt ? "border-rose-300 bg-rose-50" : "border-slate-200"}`}>
                <p>#{log.id} · {t("وحدة", "unit")} #{log.unitId} · {log.temperatureC}°C · {new Date(log.recordedAt).toLocaleString()}
                  {log.excursion ? ` · ${t("انحراف", "EXCURSION")}${log.acknowledgedAt ? ` (${t("أُقر", "acknowledged")})` : ""}` : ""}</p>
                {log.excursion === 1 && !log.acknowledgedAt && (
                  <Button size="sm" disabled={ackExcursion.isPending}
                    onClick={() => {
                      const action = window.prompt(t("الإجراء التصحيحي (إلزامي)", "Corrective action (required)")) ?? "";
                      if (action.trim().length >= 3) ackExcursion.mutate({ ...scope, logId: log.id, correctiveAction: action.trim() });
                    }}>{t("إقرار وإجراء تصحيحي", "Acknowledge + corrective action")}</Button>
                )}
              </div>
            )) : null}
          </CardContent>
        </Card>

        <Card className="overflow-hidden border-0 bg-white shadow-sm">
          <CardHeader><CardTitle>{t("النفايات الطبية واعتمادات الموظفين", "Medical waste & staff credentials")}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 md:grid-cols-4">
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("فئة النفايات", "Waste category")}
                <select className="h-10 rounded-md border border-slate-300 px-2" value={wasteForm.category} onChange={e => setWasteForm({ ...wasteForm, category: e.target.value as typeof wasteForm.category })}>
                  {["infectious", "sharps", "pharmaceutical", "chemical", "pathological", "general"].map(c => <option key={c} value={c}>{c}</option>)}
                </select></label>
              <Input value={wasteForm.weightKg} inputMode="decimal" placeholder={t("الوزن كجم", "Weight kg")} aria-label={t("الوزن", "Weight")} onChange={e => setWasteForm({ ...wasteForm, weightKg: e.target.value })} />
              <Input value={wasteForm.sourceDepartment} placeholder={t("القسم المصدر", "Source department")} aria-label={t("القسم المصدر", "Source department")} onChange={e => setWasteForm({ ...wasteForm, sourceDepartment: e.target.value })} />
              <Input value={wasteForm.contractorName} placeholder={t("شركة الجمع/المقاول", "Collection contractor")} aria-label={t("المقاول", "Contractor")} onChange={e => setWasteForm({ ...wasteForm, contractorName: e.target.value })} />
            </div>
            <Button size="sm" disabled={createWaste.isPending}
              onClick={() => createWaste.mutate({ ...scope, category: wasteForm.category, weightKg: Number(wasteForm.weightKg), sourceDepartment: wasteForm.sourceDepartment.trim() || undefined, contractorName: wasteForm.contractorName.trim() || undefined, idempotencyKey: key("waste") })}>
              {t("تسجيل نفايات", "Log waste")}
            </Button>
            {waste.data?.length ? waste.data.map(row => (
              <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
                <p>#{row.id} · {row.category} · {row.weightKg} kg · {row.status}{row.contractorName ? ` · ${row.contractorName}` : ""}</p>
                <div className="flex flex-wrap gap-2">
                  {row.status === "stored" && <Button size="sm" variant="outline" disabled={transitionWaste.isPending} onClick={() => transitionWaste.mutate({ ...scope, wasteLogId: row.id, toStatus: "ready_for_pickup" })}>{t("جاهزة للجمع", "Ready for pickup")}</Button>}
                  {(row.status === "stored" || row.status === "ready_for_pickup") && <Button size="sm" disabled={transitionWaste.isPending} onClick={() => transitionWaste.mutate({ ...scope, wasteLogId: row.id, toStatus: "collected", contractorName: wasteForm.contractorName.trim() || undefined })}>{t("تم الجمع", "Collected")}</Button>}
                  {row.status === "collected" && <Button size="sm" variant="outline" disabled={transitionWaste.isPending} onClick={() => transitionWaste.mutate({ ...scope, wasteLogId: row.id, toStatus: "disposed" })}>{t("تم التخلص", "Disposed")}</Button>}
                </div>
              </div>
            )) : null}

            <div className="grid gap-2 md:grid-cols-4">
              <Input value={credForm.staffName} placeholder={t("اسم الموظف", "Staff name")} aria-label={t("اسم الموظف", "Staff name")} onChange={e => setCredForm({ ...credForm, staffName: e.target.value })} />
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("نوع الاعتماد/التدريب", "Credential/training type")}
                <select className="h-10 rounded-md border border-slate-300 px-2" value={credForm.credentialType} onChange={e => setCredForm({ ...credForm, credentialType: e.target.value as typeof credForm.credentialType })}>
                  {["professional_license", "board_certification", "bls", "acls", "infection_control_training", "fire_safety_training", "other_training", "other"].map(c => <option key={c} value={c}>{c}</option>)}
                </select></label>
              <Input value={credForm.credentialNumber} placeholder={t("رقم الاعتماد (يُحفظ مخفياً)", "Credential number (stored masked)")} aria-label={t("رقم الاعتماد", "Credential number")} onChange={e => setCredForm({ ...credForm, credentialNumber: e.target.value })} />
              <label className="grid gap-1 text-xs font-semibold text-slate-700">{t("تاريخ الانتهاء", "Expiry date")}
                <Input type="date" value={credForm.expiresAt} onChange={e => setCredForm({ ...credForm, expiresAt: e.target.value })} /></label>
            </div>
            <Button size="sm" disabled={createCredential.isPending}
              onClick={() => createCredential.mutate({
                ...scope, staffName: credForm.staffName.trim(), credentialType: credForm.credentialType,
                credentialNumber: credForm.credentialNumber.trim() || undefined,
                expiresAt: credForm.expiresAt ? new Date(credForm.expiresAt) : undefined,
              })}>
              {t("تسجيل اعتماد/تدريب", "Record credential/training")}
            </Button>
            {credentials.data?.length ? credentials.data.map(row => (
              <div key={row.id} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm ${row.expiryState === "overdue" ? "border-rose-300 bg-rose-50" : row.expiryState === "due_soon" ? "border-amber-300 bg-amber-50" : "border-slate-200"}`}>
                <p>{row.staffName} · {row.credentialType}{row.credentialNumberMasked ? ` · ${row.credentialNumberMasked}` : ""}
                  {row.expiresAt ? ` · ${t("ينتهي", "expires")} ${new Date(row.expiresAt).toLocaleDateString()} (${row.expiryState})` : ""}</p>
                <Button size="sm" variant="ghost" className="text-rose-700" disabled={deactivateCredential.isPending}
                  onClick={() => deactivateCredential.mutate({ ...scope, credentialId: row.id })}>{t("تعطيل", "Deactivate")}</Button>
              </div>
            )) : <p className="text-sm text-slate-500">{t("لا اعتمادات مسجلة.", "No credentials recorded.")}</p>}
          </CardContent>
        </Card>
      </>)}
    </div>
  );
}
