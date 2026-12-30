import { useState } from "react";
import { NO_SCOPE, useConfirmedScope } from "@/lib/useConfirmedScope";
import { trpc } from "@/lib/trpc";
import { MedoraLogo } from "@/components/MedoraLogo";


const surface = "rounded-2xl border border-slate-200/80 bg-white/85 p-5 shadow-[0_18px_48px_rgba(15,23,42,0.06)] backdrop-blur";
const field = "w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 outline-none transition focus:border-slate-400 focus:bg-white focus:ring-2 focus:ring-slate-200";

export default function FinanceHubPage() {
  const S = useConfirmedScope() ?? NO_SCOPE;
  const [memo, setMemo] = useState("قيد يومية");
  const [dAcc, setDAcc] = useState("1010");
  const [cAcc, setCAcc] = useState("4010");
  const [amt, setAmt] = useState(500);
  const [payDir, setPayDir] = useState<"in" | "out">("in");
  const [payAmt, setPayAmt] = useState(300);
  const [flash, setFlash] = useState("");
  const [paymentsBefore, setPaymentsBefore] = useState("");

  const coa = trpc.finance.chartOfAccounts.useQuery(S, { retry: false });
  const tb = trpc.finance.trialBalance.useQuery(S, { retry: false });
  const cash = trpc.finance.cashPosition.useQuery(S, { retry: false });
  const reconciliation = trpc.finance.reconciliation.useQuery(S, { retry: false });
  const post = trpc.finance.postJournal.useMutation({
    onSuccess: (d) => { setFlash(`✓ قيد رقم ${d.journalEntryId} بإجمالي ${d.total}`); tb.refetch(); },
    onError: (e) => setFlash("✗ " + e.message),
  });
  const migrate = trpc.finance.migrateLegacyLedger.useMutation({
    onSuccess: (d) => {
      setFlash(d.dryRun
        ? `معاينة الترحيل: ${"journalToMigrate" in d ? d.journalToMigrate : 0} قيد قديم + ${"paymentsToMigrate" in d ? d.paymentsToMigrate : 0} دفعة، إجمالي مدين ${d.debitTotal}، متخطى (مُرحّل سابقاً) ${d.skippedAlreadyMigrated}، غير متوازن ${d.skippedUnbalancedJournalIds.length}`
        : `✓ تم ترحيل ${"migratedJournal" in d ? d.migratedJournal : 0} قيد قديم و${"migratedPayments" in d ? d.migratedPayments : 0} دفعة إلى GL (إجمالي ${d.debitTotal})؛ إعادة التشغيل آمنة ولا تُكرر الترحيل`);
      reconciliation.refetch(); tb.refetch(); cash.refetch();
    },
    onError: (e) => setFlash("✗ " + e.message),
  });
  const pay = trpc.finance.recordPayment.useMutation({
    onSuccess: (d) => { setFlash(`✓ دفعة رقم ${d.paymentId}`); cash.refetch(); },
    onError: (e) => setFlash("✗ " + e.message),
  });

  return (
    <main dir="rtl" className="min-h-screen bg-[linear-gradient(145deg,#f7f9fb,#eef2f5)] px-4 py-6 text-slate-900 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-col gap-4 border-b border-slate-200/80 pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="mb-3 flex items-center gap-3"><MedoraLogo className="h-11 w-11" title="" /><div className="text-[11px] font-semibold uppercase tracking-[0.22em] text-slate-500">MEDORA / FINANCE</div></div>
            <h1 className="text-3xl font-semibold tracking-tight text-slate-950">المركز المالي</h1>
            <p className="mt-1 text-sm text-slate-500">قيود مزدوجة، حركة نقدية وميزان مراجعة ضمن النطاق المؤسسي المحدد. دفتر الأستاذ العام (GL) هو سجل النظام الوحيد؛ نفس دفتر نقطة البيع والمحاسبة.</p>
            <a href="/workspace/finance" className="mt-2 inline-block text-sm font-semibold text-cyan-700 hover:underline">← العودة إلى وحدة المالية</a>
          </div>
          <div className="rounded-full border border-slate-200 bg-white/80 px-3 py-1.5 text-xs font-medium text-slate-600">EGP · Branch {S.branchId}</div>
        </header>

        {flash && <div role="status" className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium shadow-sm">{flash}</div>}

        <section className="grid gap-5 lg:grid-cols-3">
          <div className={surface}>
            <div className="mb-4 flex items-start justify-between gap-3">
              <div><h2 className="font-semibold text-slate-950">قيد يومية</h2><p className="mt-1 text-xs text-slate-500">Double-entry posting</p></div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">GL</span>
            </div>
            <div className="space-y-3">
              <input value={memo} onChange={(e) => setMemo(e.target.value)} className={field} placeholder="البيان" />
              <div className="grid gap-2 sm:grid-cols-2">
                <select value={dAcc} onChange={(e) => setDAcc(e.target.value)} className={field}>
                  {(coa.data?.accounts ?? []).map((a: any) => <option key={a.code} value={a.code}>{a.code} — {a.nameAr} (مدين)</option>)}
                </select>
                <select value={cAcc} onChange={(e) => setCAcc(e.target.value)} className={field}>
                  {(coa.data?.accounts ?? []).map((a: any) => <option key={a.code} value={a.code}>{a.code} — {a.nameAr} (دائن)</option>)}
                </select>
              </div>
              <input type="number" min="0" value={amt} onChange={(e) => setAmt(Number(e.target.value))} className={field} aria-label="مبلغ القيد" />
              <button disabled={post.isPending} data-testid="post-journal" onClick={() => post.mutate({ ...S, memo, lines: [{ accountCode: dAcc, debit: amt, credit: 0 }, { accountCode: cAcc, debit: 0, credit: amt }] })} className="w-full rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50">
                {post.isPending ? "جارٍ الترحيل…" : "ترحيل القيد"}
              </button>
            </div>
          </div>

          <div className={surface}>
            <div className="mb-4 flex items-start justify-between gap-3">
              <div><h2 className="font-semibold text-slate-950">النقدية والمدفوعات</h2><p className="mt-1 text-xs text-slate-500">Cash movement</p></div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">CASH</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setPayDir("in")} className={`rounded-xl border px-3 py-2 text-sm font-semibold transition ${payDir === "in" ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-slate-50 text-slate-600"}`}>قبض</button>
              <button onClick={() => setPayDir("out")} className={`rounded-xl border px-3 py-2 text-sm font-semibold transition ${payDir === "out" ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-slate-50 text-slate-600"}`}>صرف</button>
            </div>
            <input type="number" min="0" value={payAmt} onChange={(e) => setPayAmt(Number(e.target.value))} className={`${field} mt-3`} aria-label="مبلغ الدفع" />
            <button disabled={pay.isPending} data-testid="record-payment" onClick={() => pay.mutate({ ...S, direction: payDir, amount: payAmt, method: "cash" })} className="mt-3 w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition hover:bg-slate-50 disabled:opacity-50">{pay.isPending ? "جارٍ الحفظ…" : "تسجيل الحركة"}</button>
            <div className="mt-5 grid grid-cols-3 gap-2 text-center text-xs">
              <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">قبض</div><b className="mt-1 block text-slate-950">{cash.data?.inflow ?? 0}</b></div>
              <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">صرف</div><b className="mt-1 block text-slate-950">{cash.data?.outflow ?? 0}</b></div>
              <div className="rounded-xl bg-slate-950 p-3 text-white"><div className="text-slate-300">الصافي</div><b className="mt-1 block">{cash.data?.net ?? 0}</b></div>
            </div>
          </div>

          <div className={`${surface} lg:row-span-2`}>
            <div className="mb-4 flex items-start justify-between gap-3">
              <div><h2 className="font-semibold text-slate-950">ميزان المراجعة</h2><p className="mt-1 text-xs text-slate-500">Trial balance · live query</p></div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">TB</span>
            </div>
            <div className="max-h-[34rem] space-y-1 overflow-auto pr-1 text-xs">
              {(tb.data?.rows ?? []).map((r: any) => (
                <div key={r.code} className="flex items-center justify-between gap-3 border-b border-slate-100 py-2.5">
                  <span className="min-w-0 truncate font-medium text-slate-700">{r.code} {r.nameAr}</span>
                  <span dir="ltr" className="shrink-0 font-semibold text-slate-900">{r.balance}</span>
                </div>
              ))}
              {!tb.data?.rows?.length && <div className="rounded-xl bg-slate-50 p-6 text-center text-slate-500">لا توجد أرصدة لعرضها ضمن النطاق الحالي.</div>}
            </div>
          </div>
        </section>

        <section className={surface} aria-label="Ledger reconciliation">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div><h2 className="font-semibold text-slate-950">مطابقة الدفاتر</h2><p className="mt-1 text-xs text-slate-500">Ledger reconciliation · GL is the system of record; legacy journal, payments cash book and party balance subledger are read-only comparisons.</p></div>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600">GL</span>
          </div>
          {reconciliation.isError ? (
            <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">تعذر تحميل المطابقة ضمن النطاق الحالي.</p>
          ) : reconciliation.data ? (
            <div className="space-y-3 text-sm">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">دفتر الأستاذ العام (مدين/دائن)</div><b className="mt-1 block" dir="ltr">{reconciliation.data.gl.debit} / {reconciliation.data.gl.credit}</b><span className="text-xs text-slate-500">{reconciliation.data.gl.balanced ? "متوازن" : `غير متوازن: ${reconciliation.data.gl.difference}`} · {reconciliation.data.gl.entries} قيد</span></div>
                <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">الدفتر القديم (للقراءة فقط)</div><b className="mt-1 block" dir="ltr">{reconciliation.data.legacyJournal ? `${reconciliation.data.legacyJournal.debit} / ${reconciliation.data.legacyJournal.credit}` : "—"}</b><span className="text-xs text-slate-500">{reconciliation.data.legacyJournal?.entries ?? 0} سطر مرحّل</span></div>
                <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">دفتر النقدية مقابل GL 1010</div><b className="mt-1 block" dir="ltr">{reconciliation.data.payments.net} / {reconciliation.data.glCashBalance}</b><span className="text-xs text-slate-500">مبيعات POS النقدية ترحّل إلى GL فقط</span></div>
                <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">أرصدة الأطراف (مورد/عميل)</div><b className="mt-1 block" dir="ltr">{reconciliation.data.balanceSubledger.approvedDebit} / {reconciliation.data.balanceSubledger.approvedCredit}</b><span className="text-xs text-slate-500">{reconciliation.data.balanceSubledger.pendingCount} قيد بانتظار الاعتماد</span></div>
              </div>
              {reconciliation.data.discrepancies.length ? (
                <ul className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900" dir="ltr">
                  {reconciliation.data.discrepancies.map(note => <li key={note}>{note}</li>)}
                </ul>
              ) : (
                <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">لا توجد فروق مطابقة: الدفتر متوازن والنقدية متفقة.</p>
              )}
            </div>
          ) : (
            <p className="text-sm text-slate-500">جارٍ تحميل المطابقة…</p>
          )}
          {reconciliation.data && (
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">مُرحّل من الدفتر القديم إلى GL</div><b className="mt-1 block" dir="ltr">{reconciliation.data.migrated.journalEntries} entries · {reconciliation.data.migrated.journalDebit}</b><span className="text-xs text-slate-500">ودفعات مُرحّلة: {reconciliation.data.migrated.payments}</span></div>
              <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-500">رصيد تسوية المدفوعات 1990</div><b className="mt-1 block" dir="ltr">{reconciliation.data.clearing1990Balance}</b><span className="text-xs text-slate-500">يُوزَّع بقيد يدوي بعد تحديد مصدر الإيراد/المصروف</span></div>
              <div className="rounded-xl border border-dashed border-slate-300 p-3">
                <label className="text-xs font-semibold text-slate-600">ترحيل الدفتر القديم إلى GL (idempotent)
                  <input type="date" value={paymentsBefore} onChange={(e) => setPaymentsBefore(e.target.value)} className={`${field} mt-1`} aria-label="ترحيل الدفعات قبل تاريخ" />
                </label>
                <p className="mt-1 text-[11px] leading-4 text-slate-500">اترك التاريخ فارغاً لترحيل القيود القديمة فقط. اختر تاريخاً قبل بدء ترحيل الدفعات إلى GL لترحيل دفعات دفتر النقدية الأقدم منه (نقدية 1010 مقابل تسوية 1990).</p>
                <div className="mt-2 flex gap-2">
                  <button disabled={migrate.isPending} onClick={() => migrate.mutate({ ...S, dryRun: true, paymentsBefore: paymentsBefore ? new Date(paymentsBefore) : undefined })} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50">معاينة</button>
                  <button disabled={migrate.isPending} data-testid="migrate-legacy-ledger" onClick={() => migrate.mutate({ ...S, dryRun: false, paymentsBefore: paymentsBefore ? new Date(paymentsBefore) : undefined })} className="rounded-xl bg-slate-950 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50">تنفيذ الترحيل</button>
                </div>
              </div>
            </div>
          )}
          {!coa.data?.accounts?.length && !coa.isLoading && (
            <p className="mt-3 rounded-xl border border-dashed border-slate-300 p-3 text-sm text-slate-500">لا توجد حسابات GL بعد لهذا الفرع؛ تُنشأ حسابات البيع تلقائياً عند أول عملية بيع، أو أنشئ حساباً من وحدة المالية ← المحاسبة.</p>
          )}
        </section>
      </div>
    </main>
  );
}
