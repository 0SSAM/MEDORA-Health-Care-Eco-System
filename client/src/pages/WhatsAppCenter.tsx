import { useState } from "react";
import { NO_SCOPE, useConfirmedScope } from "@/lib/useConfirmedScope";
import { trpc } from "@/lib/trpc";

const statusLabel: Record<string, string> = {
  queued: "في الانتظار",
  sending: "جارٍ الإرسال",
  sent: "أُرسلت",
  delivered: "وصلت",
  read: "قُرئت",
  failed: "فشلت",
  received: "واردة",
  blocked: "محظورة",
  opted_in: "موافق",
  opted_out: "ألغى الاشتراك",
  pending: "قيد الانتظار",
};

/**
 * WhatsApp patient-communication center: configuration status (never secret
 * values), opt-in registry, message queue, test send, reminder run, and the
 * wa.me click-to-chat fallback that works with no provider configuration.
 * Provider is Meta Cloud API or the Vonage WhatsApp Sandbox (test-only:
 * joined recipients, 24-hour window, plain text instead of templates) —
 * the status section states which one is active and its limits honestly.
 * No clinical details are ever sent over WhatsApp.
 */
export default function WhatsAppCenterPage() {
  const scope = useConfirmedScope();
  const S = scope ?? NO_SCOPE;
  const enabled = Boolean(scope);
  const [flash, setFlash] = useState("");
  const [phone, setPhone] = useState("");
  const [patientId, setPatientId] = useState("");
  const [consent, setConsent] = useState(false);
  const [testPhone, setTestPhone] = useState("");
  const [chatPhone, setChatPhone] = useState("");

  const status = trpc.whatsapp.status.useQuery(S, { enabled, retry: false });
  const optIns = trpc.whatsapp.optIns.list.useQuery({ ...S, limit: 100 }, { enabled, retry: false });
  const messages = trpc.whatsapp.messages.list.useQuery({ ...S, limit: 100 }, { enabled, retry: false });

  const record = trpc.whatsapp.optIns.record.useMutation({
    onSuccess: () => { setFlash("تم تسجيل موافقة المريض على رسائل واتساب."); setPhone(""); setConsent(false); optIns.refetch(); },
    onError: (e) => setFlash(e.message),
  });
  const sendTest = trpc.whatsapp.messages.sendTest.useMutation({
    onSuccess: (d) => { setFlash(d.outbox.sent ? "تم إرسال رسالة الاختبار." : "تمت إضافة رسالة الاختبار إلى الطابور."); messages.refetch(); },
    onError: (e) => setFlash(e.message),
  });
  const runReminders = trpc.whatsapp.reminders.runNow.useMutation({
    onSuccess: (d) => {
      setFlash(`تذكيرات: فُحص ${d.reminders.scanned} موعدًا، أُضيف ${d.reminders.queued}، بلا موافقة ${d.reminders.skippedNoOptIn}. أُرسل الآن ${d.outbox.sent}.`);
      messages.refetch();
    },
    onError: (e) => setFlash(e.message),
  });

  const waMe = (() => {
    const digits = chatPhone.replace(/\D/g, "");
    const normalized = /^01[0125]\d{8}$/.test(digits) ? `20${digits.slice(1)}` : digits;
    return /^[1-9]\d{7,14}$/.test(normalized) ? `https://wa.me/${normalized}` : null;
  })();

  const configured = status.data?.configured;
  const sendingReady = status.data?.sendingReady;
  const sandbox = Boolean(status.data?.sandbox);
  const provider = status.data?.provider;

  return (
    <main dir="rtl" className="min-h-screen bg-slate-950 text-slate-100 px-4 py-6 md:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 to-slate-950 p-6 shadow-2xl">
          <div className="text-xs uppercase tracking-[0.22em] text-emerald-400">MEDORA / WhatsApp</div>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">تواصل المرضى عبر واتساب</h1>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-400">
            تأكيدات وتذكيرات المواعيد والإعلانات العامة فقط — ممنوع إرسال أي تفاصيل طبية عبر واتساب.
            لا تُرسل أي رسالة إلا لمريض سجّل موافقته، ويمكنه الإلغاء في أي وقت بإرسال «إلغاء».
          </p>
        </header>

        {flash && <div role="status" className="rounded-xl border border-cyan-900 bg-cyan-950/30 px-4 py-3 text-sm text-cyan-200">{flash}</div>}
        {!enabled && <div className="rounded-xl border border-amber-900 bg-amber-950/30 px-4 py-3 text-sm text-amber-200">جارٍ تأكيد نطاق المنظمة والفرع…</div>}

        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="text-lg font-semibold">حالة الإعداد</h2>
          {status.isLoading ? (
            <p className="mt-2 text-sm text-slate-400">جارٍ التحقق…</p>
          ) : configured && sandbox ? (
            <div className="mt-2 space-y-2 text-sm text-amber-200">
              <p>
                وضع الاختبار مفعّل: الإرسال عبر <span dir="ltr">{provider === "360dialog_sandbox" ? "360dialog WhatsApp Sandbox" : "Vonage WhatsApp Sandbox"}</span> من رقم تجريبي مشترك —
                ليس رقم المنشأة، وليس إرسالًا إنتاجيًا للمرضى. التذكيرات قبل الموعد بـ{status.data?.reminderOffsetsHours.join(" و")} ساعة.
              </p>
              <ul className="list-inside list-disc space-y-1 text-slate-300">
                <li>تصل الرسائل فقط لرقم الاختبار المرتبط بمفتاح الـSandbox وخلال 24 ساعة من آخر رسالة منها؛ غير ذلك تُرفض وتظهر كفشل في الطابور.</li>
                <li>لا توجد قوالب معتمدة في الـSandbox: تُرسل نصوص القوالب العربية كنص عادي.</li>
                <li>ردود واتساب (ومنها «إلغاء») لا تصل إلى النظام في هذا الوضع؛ إلغاء الاشتراك يتم من هذه الصفحة.</li>
                <li>موافقة المريض المسجلة هنا ما زالت شرطًا قبل أي إرسال، وممنوع أي تفاصيل طبية كالمعتاد.</li>
              </ul>
            </div>
          ) : configured ? (
            <p className="mt-2 text-sm text-emerald-300">واتساب مهيأ وجاهز للإرسال عبر Meta. التذكيرات قبل الموعد بـ{status.data?.reminderOffsetsHours.join(" و")} ساعة.</p>
          ) : (
            <div className="mt-2 space-y-2 text-sm text-amber-200">
              <p>
                {provider === "unknown"
                  ? "قيمة WHATSAPP_PROVIDER غير معروفة — الإرسال متوقف تمامًا حتى تصحيحها (meta أو vonage_sandbox أو 360dialog_sandbox)."
                  : sandbox
                    ? "الـSandbox غير مهيأ بعد — الإرسال التلقائي متوقف، ولن تُرسل أي رسالة حتى اكتمال الإعداد."
                    : "واتساب غير مهيأ بعد — الإرسال التلقائي متوقف، ولن تُرسل أي رسالة حتى اكتمال الإعداد."}
              </p>
              <p className="text-slate-400">المتغيرات الناقصة في إعدادات الخادم (Render):</p>
              <ul className="list-inside list-disc font-mono text-xs" dir="ltr">
                {(status.data?.missing ?? []).map((name) => <li key={name}>{name}</li>)}
              </ul>
              <p className="text-slate-400">اتبع دليل الإعداد العربي خطوة بخطوة: docs/whatsapp-setup-ar.md — وحتى يكتمل، استخدم روابط wa.me بالأسفل للتواصل اليدوي.</p>
            </div>
          )}
          <p className="mt-3 text-xs leading-5 text-slate-500">
            ملحوظة تشغيل: الخادم المجاني ينام عند الخمول، فتتأخر التذكيرات حتى يستيقظ ثم تُرسل تلقائيًا دون تكرار.
          </p>
        </section>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <h2 className="text-lg font-semibold">تسجيل موافقة مريض</h2>
            <div className="mt-4 grid gap-3">
              <label className="space-y-1 text-sm"><span className="text-slate-400">رقم الموبايل</span>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" placeholder="01001234567" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
              <label className="space-y-1 text-sm"><span className="text-slate-400">رقم ملف المريض (اختياري، لربط التذكيرات)</span>
                <input value={patientId} onChange={(e) => setPatientId(e.target.value)} dir="ltr" inputMode="numeric" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
              <label className="flex items-start gap-2 text-sm text-slate-300">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1" />
                <span>أؤكد أن المريض وافق صراحة على تلقي تأكيدات وتذكيرات المواعيد عبر واتساب، وعلم أنه يستطيع الإلغاء بإرسال «إلغاء».</span>
              </label>
              <button type="button" disabled={!enabled || !consent || record.isPending}
                onClick={() => record.mutate({ ...S, phone, patientId: patientId ? Number(patientId) : null, source: "staff", consentConfirmed: true })}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                تسجيل الموافقة
              </button>
            </div>
            <h3 className="mt-6 text-sm font-semibold text-slate-300">الموافقات المسجلة</h3>
            <ul className="mt-2 space-y-1 text-sm text-slate-400">
              {(optIns.data?.optIns ?? []).map((o: any) => (
                <li key={o.id} className="flex justify-between rounded-lg bg-slate-950 px-3 py-2">
                  <span dir="ltr">{o.phoneMasked}</span>
                  <span>{statusLabel[o.status] ?? o.status} · {o.source}</span>
                </li>
              ))}
              {enabled && !(optIns.data?.optIns ?? []).length && <li>لا موافقات مسجلة بعد.</li>}
            </ul>
          </section>

          <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <h2 className="text-lg font-semibold">الإرسال والتذكيرات</h2>
            <div className="mt-4 grid gap-3">
              <label className="space-y-1 text-sm"><span className="text-slate-400">رقم موبايل للاختبار (رقمك أنت)</span>
                <input value={testPhone} onChange={(e) => setTestPhone(e.target.value)} dir="ltr" placeholder="01001234567" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" /></label>
              <button type="button" disabled={!enabled || !sendingReady || sendTest.isPending}
                onClick={() => sendTest.mutate({ ...S, phone: testPhone })}
                className="rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                إرسال رسالة اختبار
              </button>
              {!sendingReady && <p className="text-xs text-slate-500">رسالة الاختبار متاحة بعد اكتمال إعداد مزوّد واتساب والمتغيرات.</p>}
              {sendingReady && sandbox && <p className="text-xs text-amber-300">قبل الاختبار: تأكد أن رقمك هو رقم الاختبار المرتبط بمفتاح الـSandbox، وإلا ستُرفض الرسالة.</p>}
              <button type="button" disabled={!enabled || runReminders.isPending}
                onClick={() => runReminders.mutate(S)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold disabled:opacity-50">
                تشغيل التذكيرات الآن
              </button>
            </div>

            <h3 className="mt-6 text-sm font-semibold text-slate-300">تواصل يدوي فوري (wa.me) — يعمل بلا إعداد</h3>
            <div className="mt-2 flex gap-2">
              <input value={chatPhone} onChange={(e) => setChatPhone(e.target.value)} dir="ltr" placeholder="01001234567" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm" />
              {waMe ? (
                <a href={waMe} target="_blank" rel="noreferrer" className="shrink-0 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white">فتح واتساب</a>
              ) : (
                <span className="shrink-0 rounded-lg bg-slate-800 px-4 py-2 text-sm text-slate-500">فتح واتساب</span>
              )}
            </div>
            <p className="mt-2 text-xs text-slate-500">رابط محادثة يدوية من حسابك الشخصي/حساب المنشأة؛ ليس إرسالًا تلقائيًا ولا يخضع لقوالب Meta.</p>
          </section>
        </div>

        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="text-lg font-semibold">طابور الرسائل</h2>
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            {(messages.data?.counts ?? []).map((c: any) => (
              <span key={c.status} className="rounded-full border border-slate-700 px-3 py-1">{statusLabel[c.status] ?? c.status}: {c.count}</span>
            ))}
          </div>
          <ul className="mt-3 space-y-1 text-sm text-slate-400">
            {(messages.data?.messages ?? []).map((m: any) => (
              <li key={m.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-slate-950 px-3 py-2">
                <span>#{m.id} · {m.templateKey ?? (m.direction === "inbound" ? "واردة" : "نصية")} · <span dir="ltr">{m.phoneMasked}</span></span>
                <span>{statusLabel[m.status] ?? m.status}{m.reminderKind ? ` · تذكير ${m.reminderKind}` : ""}{m.lastError ? ` · ${m.lastError}` : ""}</span>
              </li>
            ))}
            {enabled && !(messages.data?.messages ?? []).length && <li>لا رسائل بعد.</li>}
          </ul>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="text-lg font-semibold">قوالب الرسائل العربية</h2>
          <p className="mt-1 text-sm text-slate-400">
            {sandbox
              ? "في وضع Vonage Sandbox لا تُسجَّل قوالب عند Meta: تُرسل هذه النصوص العربية كنص عادي للأرقام المنضمة للـSandbox فقط وخلال نافذة 24 ساعة."
              : "سجّل هذه القوالب بنفس الاسم والنص في Meta WhatsApp Manager وانتظر اعتمادها قبل الإرسال الفعلي."}
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {(status.data?.templates ?? []).map((t: any) => (
              <article key={t.key} className="rounded-xl bg-slate-950 p-4">
                <div className="flex justify-between text-sm"><strong>{t.titleAr}</strong><span className="font-mono text-xs text-slate-500" dir="ltr">{t.metaName}</span></div>
                <p className="mt-2 text-sm leading-6 text-slate-300">{t.bodyAr}</p>
              </article>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
