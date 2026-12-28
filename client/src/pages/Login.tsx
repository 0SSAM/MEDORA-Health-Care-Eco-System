import { FormEvent, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/_core/hooks/useAuth";
import { isOAuthConfigured, startLogin } from "@/const";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trpc } from "@/lib/trpc";
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, KeyRound, Loader2, ShieldCheck, UserRound } from "lucide-react";
import { useLocation } from "wouter";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { MedoraLockup } from "@/components/MedoraLogo";
import { useLocalization } from "@/contexts/LocalizationContext";
import { resetIdentityBoundClientState } from "@/lib/identitySessionBoundary";
import { getServerBaseUrl, isNativeApp, setServerBaseUrl, storeInternalSessionToken } from "@/lib/serverConfig";

const copy = {
  ar: {
    checkingSession: "جارٍ التحقق من الجلسة…",
    brandSubtitle: "منظومة الرعاية الصحية المتكاملة",
    heroTitle: "منظومة الرعاية الصحية المتكاملة الآمنة",
    heroBody: "دخول مؤسسي بصلاحيات مرتبطة بالفرع والجهة والاختصاص، مع سجل تدقيق للموظفين. لا تُرسل كلمات المرور إلى سجل التدقيق.",
    protectionTitle: "حماية متعددة الطبقات",
    protectionBody: "جلسات، صلاحيات، وحظر محاولات متكررة.",
    recoveryCardTitle: "استعادة كلمة المرور",
    recoveryCardBody: "رابط بريدي أحادي الاستخدام عند تهيئة بريد المؤسسة، أو إعادة تعيين بواسطة المسؤول.",
    backHome: "العودة للصفحة العامة",
    staffKicker: "تسجيل دخول الموظفين",
    title: "دخول آمن حسب الدور",
    subtitle: "استخدم اسم المستخدم وكلمة المرور التي أنشأها مسؤول مؤسستك.",
    alreadyIn: "أنت مسجل الدخول بالفعل",
    account: "الحساب",
    role: "الدور",
    authenticatedUser: "مستخدم مصادق",
    openWorkspace: "فتح مساحة العمل",
    logoutThenLogin: "تسجيل الخروج ثم دخول موظف",
    resetTitle: "إعادة تعيين كلمة المرور",
    recoveryTitle: "استعادة كلمة المرور",
    resetBody: "أنشئ كلمة مرور جديدة ثم سجّل الدخول من جديد.",
    recoveryHonest: "إرسال روابط إعادة التعيين بالبريد غير مهيأ في هذه النسخة، لذلك لن يصلك رابط تلقائياً. تواصل مع مسؤول مؤسستك لإعادة تعيين كلمة المرور، أو استخدم رابط إعادة تعيين سلّمه لك المسؤول مباشرة إن وُجد.",
    recoveryIntro: "أدخل اسم المستخدم أو البريد الإلكتروني المرتبط بحسابك، وسنرسل رابط إعادة تعيين أحادي الاستخدام صالحاً لمدة 30 دقيقة إلى بريد الحساب إن وُجد.",
    recoveryIdentifier: "اسم المستخدم أو البريد الإلكتروني",
    recoveryIdentifierPlaceholder: "مثال: cashier.branch1 أو name@hospital.org",
    sendRecoveryLink: "إرسال رابط إعادة التعيين",
    sendingRecoveryLink: "جارٍ الإرسال…",
    recoveryGeneric: "إذا كان الحساب موجوداً ومرتبطاً ببريد إلكتروني صحيح، فستصلك رسالة تحتوي على رابط إعادة تعيين صالح لمدة 30 دقيقة. تحقق أيضاً من مجلد الرسائل غير المرغوبة، أو تواصل مع مسؤول مؤسستك إن لم يصلك شيء.",
    errRecoveryIdentifier: "أدخل اسم مستخدم أو بريداً إلكترونياً صحيحاً.",
    errRecoveryRequest: "تعذر إرسال طلب الاستعادة حالياً. تأكد من الاتصال وحاول مرة أخرى، أو تواصل مع مسؤول مؤسستك.",
    username: "اسم المستخدم",
    password: "كلمة المرور",
    newPassword: "كلمة المرور الجديدة",
    confirmPassword: "تأكيد كلمة المرور",
    serverUrl: "عنوان السيرفر",
    usernamePlaceholder: "مثال: cashier.branch1",
    signIn: "دخول الموظفين",
    verifying: "جارٍ التحقق من البيانات…",
    checking: "جارٍ التحقق…",
    savePassword: "حفظ كلمة المرور",
    forgot: "نسيت كلمة المرور؟",
    backToLogin: "العودة إلى تسجيل الدخول",
    orAdmin: "أو حساب الإدارة",
    adminLogin: "المتابعة إلى دخول الإدارة الآمن",
    adminNotConfigured: "دخول الإدارة عبر مزود الهوية الخارجي غير مهيأ في هذه النسخة. استخدم دخول الموظفين أعلاه.",
    errBothEmpty: "أدخل اسم المستخدم وكلمة المرور للمتابعة.",
    errUsername: "أدخل اسم مستخدم صحيحاً لا يقل عن 3 أحرف.",
    errPassword: "أدخل كلمة المرور للمتابعة.",
    errServer: "أدخل عنوان سيرفر صحيحاً يبدأ بـ http:// أو https://",
    errRateLimited: "تم إيقاف المحاولات مؤقتاً للحماية. انتظر قليلاً ثم حاول مرة أخرى.",
    errVerify: "تعذر الوصول إلى السيرفر حالياً. تأكد من الاتصال بالإنترنت وعنوان السيرفر ثم حاول مرة أخرى (قد يستغرق السيرفر المجاني دقيقة للاستيقاظ).",
    errRejected: "رفض السيرفر طلب الدخول (سياسة أمان). حدّث التطبيق لآخر نسخة أو تواصل مع المسؤول.",
    errResetLink: "تعذر تحديث كلمة المرور. قد يكون الرابط منتهياً أو مستخدماً من قبل.",
  },
  en: {
    checkingSession: "Checking your session…",
    brandSubtitle: "Health Care Eco System",
    heroTitle: "The secure, integrated health care ecosystem",
    heroBody: "Institutional sign-in with branch-, organization- and jurisdiction-scoped permissions and a staff audit trail. Passwords are never written to the audit log.",
    protectionTitle: "Layered protection",
    protectionBody: "Sessions, permissions, and repeated-attempt lockout.",
    recoveryCardTitle: "Password recovery",
    recoveryCardBody: "A single-use emailed link when institution mail is configured, or an admin-assisted reset.",
    backHome: "Back to the public page",
    staffKicker: "Staff sign-in",
    title: "Secure, role-based sign-in",
    subtitle: "Use the username and password created by your organization admin.",
    alreadyIn: "You are already signed in",
    account: "Account",
    role: "Role",
    authenticatedUser: "Authenticated user",
    openWorkspace: "Open workspace",
    logoutThenLogin: "Sign out, then sign in as staff",
    resetTitle: "Reset password",
    recoveryTitle: "Password recovery",
    resetBody: "Create a new password, then sign in again.",
    recoveryHonest: "Sending password-reset links by email is not configured in this deployment, so no link will arrive automatically. Contact your organization admin to reset your password, or use a reset link the admin handed you directly if you have one.",
    recoveryIntro: "Enter the username or email address linked to your account and we will send a single-use reset link, valid for 30 minutes, to the account email if one exists.",
    recoveryIdentifier: "Username or email address",
    recoveryIdentifierPlaceholder: "e.g. cashier.branch1 or name@hospital.org",
    sendRecoveryLink: "Send reset link",
    sendingRecoveryLink: "Sending…",
    recoveryGeneric: "If the account exists and has a valid email address, a message with a reset link valid for 30 minutes is on its way. Check your spam folder too, or contact your organization admin if nothing arrives.",
    errRecoveryIdentifier: "Enter a valid username or email address.",
    errRecoveryRequest: "The recovery request could not be sent right now. Check your connection and try again, or contact your organization admin.",
    username: "Username",
    password: "Password",
    newPassword: "New password",
    confirmPassword: "Confirm password",
    serverUrl: "Server address",
    usernamePlaceholder: "e.g. cashier.branch1",
    signIn: "Staff sign-in",
    verifying: "Verifying your details…",
    checking: "Checking…",
    savePassword: "Save password",
    forgot: "Forgot your password?",
    backToLogin: "Back to sign-in",
    orAdmin: "Or an admin account",
    adminLogin: "Continue to secure admin sign-in",
    adminNotConfigured: "Admin sign-in through the external identity provider is not configured in this deployment. Use staff sign-in above.",
    errBothEmpty: "Enter your username and password to continue.",
    errUsername: "Enter a valid username of at least 3 characters.",
    errPassword: "Enter your password to continue.",
    errServer: "Enter a valid server address starting with http:// or https://",
    errRateLimited: "Attempts are temporarily paused for protection. Wait a moment and try again.",
    errVerify: "Could not reach the server. Check your internet connection and server address, then try again (the free server may take a minute to wake).",
    errRejected: "The server rejected the sign-in request (security policy). Update the app or contact your admin.",
    errResetLink: "The password could not be updated. The link may be expired or already used.",
  },
} as const;

function Notice({ error, success }: { error?: string; success?: string }) {
  if (!error && !success) return null;
  return (
    <div role="alert" aria-live="polite" className={`flex items-start gap-2 rounded-xl p-3 text-sm leading-6 ${error ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"}`}>
      {error ? <AlertCircle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" /> : <CheckCircle2 className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />}
      <span>{error || success}</span>
    </div>
  );
}

export default function Login() {
  const { user, loading, logout } = useAuth();
  const { language, direction } = useLocalization();
  const t = copy[language === "en" ? "en" : "ar"];
  const BackArrow = direction === "rtl" ? ArrowRight : ArrowLeft;
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const resetToken = useMemo(() => new URLSearchParams(window.location.search).get("resetToken") || "", []);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [internalError, setInternalError] = useState("");
  const [recoveryOpen, setRecoveryOpen] = useState(Boolean(resetToken));
  const [resetPassword, setResetPassword] = useState("");
  const [resetConfirm, setResetConfirm] = useState("");
  const [recoveryError, setRecoveryError] = useState("");
  const [recoverySuccess, setRecoverySuccess] = useState("");
  const [recoveryIdentifier, setRecoveryIdentifier] = useState("");
  const [serverUrl, setServerUrl] = useState(() => getServerBaseUrl());
  const showServerField = isNativeApp() || Boolean(getServerBaseUrl());
  const oauthConfigured = isOAuthConfigured();

  const internalLogin = trpc.auth.internalLogin.useMutation({
    onSuccess: async result => {
      if (!result.success) { setInternalError(result.message); return; }
      if ("sessionToken" in result) storeInternalSessionToken(result.sessionToken);
      setInternalError("");
      // Employee account changes must never reuse the preceding user's cached
      // tenant-scoped records, errors, or short-lived authorization header.
      resetIdentityBoundClientState(queryClient);
      // Reload so every workspace query starts against the newly committed
      // server-backed session rather than an in-memory SPA state.
      window.location.assign("/workspace");
    },
    onError: error => setInternalError(error.data?.code === "TOO_MANY_REQUESTS" ? t.errRateLimited : error.data?.httpStatus === 403 ? t.errRejected : t.errVerify),
  });
  // Account-independent deployment status: lets this screen say honestly
  // whether an emailed link can arrive before the user waits for one.
  const recoveryStatus = trpc.auth.passwordRecoveryStatus.useQuery(undefined, {
    enabled: recoveryOpen && !resetToken,
    retry: false,
    staleTime: 60_000,
  });
  const requestReset = trpc.auth.requestPasswordReset.useMutation({
    onSuccess: result => {
      if (!result.deliveryConfigured) { setRecoverySuccess(""); setRecoveryError(t.recoveryHonest); return; }
      setRecoveryError(""); setRecoverySuccess(t.recoveryGeneric);
    },
    onError: error => setRecoveryError(error.data?.code === "TOO_MANY_REQUESTS" ? t.errRateLimited : t.errRecoveryRequest),
  });
  const completeReset = trpc.auth.resetPassword.useMutation({
    onSuccess: result => {
      if (!result.success) { setRecoveryError(result.message); return; }
      setRecoveryError(""); setRecoverySuccess(result.message); setResetPassword(""); setResetConfirm("");
      window.history.replaceState({}, "", "/login");
    },
    onError: () => setRecoveryError(t.errResetLink),
  });

  const submitLogin = (event: FormEvent) => {
    event.preventDefault(); setInternalError("");
    if (username.trim().length < 3 && !password) { setInternalError(t.errBothEmpty); return; }
    if (username.trim().length < 3) { setInternalError(t.errUsername); return; }
    if (!password) { setInternalError(t.errPassword); return; }
    if (showServerField && serverUrl.trim() && !setServerBaseUrl(serverUrl)) { setInternalError(t.errServer); return; }
    internalLogin.mutate({ username, password });
  };
  const submitRecoveryRequest = (event: FormEvent) => {
    event.preventDefault(); setRecoveryError(""); setRecoverySuccess("");
    const identifier = recoveryIdentifier.trim();
    if (identifier.length < 3 || (identifier.includes("@") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier))) { setRecoveryError(t.errRecoveryIdentifier); return; }
    if (showServerField && serverUrl.trim() && !setServerBaseUrl(serverUrl)) { setRecoveryError(t.errServer); return; }
    requestReset.mutate({ identifier });
  };
  const submitReset = (event: FormEvent) => {
    event.preventDefault(); setRecoveryError(""); setRecoverySuccess("");
    completeReset.mutate({ token: resetToken, password: resetPassword, confirmPassword: resetConfirm });
  };

  if (loading) return <main dir={direction} className="grid min-h-screen place-items-center bg-[#f4f7fb] text-slate-600"><div className="flex items-center gap-3" role="status" aria-live="polite"><Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" /> {t.checkingSession}</div></main>;

  return (
    <main dir={direction} className="relative grid min-h-screen overflow-hidden bg-[#f4f7fb] px-5 py-8 text-slate-900 sm:px-8">
      <div className="absolute start-5 top-5 z-10 sm:start-8 sm:top-8"><LanguageSwitcher /></div>
      <div className="pointer-events-none absolute -left-24 top-12 h-72 w-72 rounded-full bg-cyan-200/40 blur-3xl" />
      <div className="pointer-events-none absolute -right-24 bottom-0 h-96 w-96 rounded-full bg-teal-200/30 blur-3xl" />
      <section className="relative m-auto grid w-full max-w-5xl overflow-hidden rounded-[2rem] border border-white/80 bg-white/85 shadow-[0_30px_100px_rgba(13,27,42,0.14)] backdrop-blur-xl lg:grid-cols-[1.05fr_.95fr]" aria-labelledby="login-title">
        <div className="flex flex-col justify-between bg-[#0d1b2a] p-8 text-white sm:p-12">
          <div>
            <div aria-label="MEDORA Health Care Eco System">
              <MedoraLockup dark subtitle={t.brandSubtitle} logoClassName="h-16 w-16" />
            </div>
            <h1 className="mt-7 text-3xl font-bold leading-tight sm:text-4xl">{t.heroTitle}</h1>
            <p className="mt-5 max-w-md text-sm leading-7 text-slate-300">{t.heroBody}</p>
          </div>
          <div className="mt-12 grid gap-3 text-sm text-slate-300 sm:grid-cols-2">
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4"><strong className="block text-white">{t.protectionTitle}</strong><span className="mt-1 block">{t.protectionBody}</span></div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-4"><strong className="block text-white">{t.recoveryCardTitle}</strong><span className="mt-1 block">{t.recoveryCardBody}</span></div>
          </div>
        </div>
        <div className="p-8 sm:p-12">
          <button type="button" onClick={() => setLocation("/")} className="mb-8 inline-flex items-center gap-2 text-sm text-slate-500 transition hover:text-slate-900"><BackArrow className="h-4 w-4" /> {t.backHome}</button>
          <div className="max-w-md">
            <p className="text-sm font-semibold text-cyan-700">{t.staffKicker}</p>
            <h2 id="login-title" className="mt-2 text-3xl font-bold tracking-tight">{t.title}</h2>
            <p className="mt-3 text-sm leading-6 text-slate-500">{t.subtitle}</p>
            {user ? (
              <div className="mt-8 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
                <p className="font-semibold">{t.alreadyIn}</p>
                <p className="mt-1 text-sm leading-6">{t.account}: {user.name || t.authenticatedUser} · {t.role}: {user.role}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button type="button" onClick={() => setLocation("/workspace")} className="bg-[#0d1b2a] hover:bg-[#16324a]">{t.openWorkspace}</Button>
                  <Button type="button" variant="outline" onClick={() => void logout()} className="border-emerald-300 bg-white">{t.logoutThenLogin}</Button>
                </div>
              </div>
            ) : recoveryOpen ? (
              <>
                <div className="mt-8 flex items-center gap-3 text-cyan-800"><KeyRound className="h-5 w-5" /><h3 className="text-xl font-bold">{resetToken ? t.resetTitle : t.recoveryTitle}</h3></div>
                {resetToken ? (
                  <>
                    <p className="mt-3 text-sm leading-6 text-slate-500">{t.resetBody}</p>
                    <form className="mt-6 space-y-4" onSubmit={submitReset}>
                      <div className="space-y-2"><Label htmlFor="reset-password">{t.newPassword}</Label><Input id="reset-password" type="password" autoComplete="new-password" value={resetPassword} onChange={e => setResetPassword(e.target.value)} disabled={completeReset.isPending} /></div>
                      <div className="space-y-2"><Label htmlFor="reset-confirm">{t.confirmPassword}</Label><Input id="reset-confirm" type="password" autoComplete="new-password" value={resetConfirm} onChange={e => setResetConfirm(e.target.value)} disabled={completeReset.isPending} /></div>
                      <Notice error={recoveryError} success={recoverySuccess} />
                      <Button type="submit" disabled={completeReset.isPending} className="h-12 w-full bg-[#0d1b2a] hover:bg-[#16324a]">{completeReset.isPending ? <><Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" /> {t.checking}</> : <><KeyRound className="me-2 h-4 w-4" /> {t.savePassword}</>}</Button>
                    </form>
                  </>
                ) : recoveryStatus.data && !recoveryStatus.data.emailConfigured ? (
                  <div className="mt-4 flex items-start gap-2 rounded-xl bg-amber-50 p-4 text-sm leading-6 text-amber-900" role="note">
                    <ShieldCheck className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{t.recoveryHonest}</span>
                  </div>
                ) : (
                  <>
                    <p className="mt-3 text-sm leading-6 text-slate-500">{t.recoveryIntro}</p>
                    <form className="mt-6 space-y-4" onSubmit={submitRecoveryRequest} noValidate>
                      <div className="space-y-2"><Label htmlFor="recovery-identifier">{t.recoveryIdentifier}</Label><Input id="recovery-identifier" autoComplete="username" inputMode="email" value={recoveryIdentifier} onChange={e => setRecoveryIdentifier(e.target.value)} placeholder={t.recoveryIdentifierPlaceholder} disabled={requestReset.isPending} aria-invalid={Boolean(recoveryError)} /></div>
                      <Notice error={recoveryError} success={recoverySuccess} />
                      <Button type="submit" disabled={requestReset.isPending} className="h-12 w-full bg-[#0d1b2a] hover:bg-[#16324a]">{requestReset.isPending ? <><Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" /> {t.sendingRecoveryLink}</> : <><KeyRound className="me-2 h-4 w-4" /> {t.sendRecoveryLink}</>}</Button>
                    </form>
                  </>
                )}
                <button type="button" onClick={() => { setRecoveryOpen(false); setRecoveryError(""); setRecoverySuccess(""); }} className="mt-6 w-full text-sm text-slate-500 hover:text-slate-900">{t.backToLogin}</button>
              </>
            ) : (
              <>
                <form className="mt-8 space-y-4" onSubmit={submitLogin} noValidate>
                  {showServerField && <div className="space-y-2"><Label htmlFor="medora-server-url">{t.serverUrl}</Label><Input id="medora-server-url" inputMode="url" autoComplete="url" value={serverUrl} onChange={e => setServerUrl(e.target.value)} placeholder="https://medora.example.com" dir="ltr" /></div>}
                  <div className="space-y-2"><Label htmlFor="internal-username">{t.username}</Label><Input id="internal-username" autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} placeholder={t.usernamePlaceholder} disabled={internalLogin.isPending} aria-invalid={Boolean(internalError)} /></div>
                  <div className="space-y-2"><Label htmlFor="internal-password">{t.password}</Label><Input id="internal-password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} disabled={internalLogin.isPending} aria-invalid={Boolean(internalError)} /></div>
                  <Notice error={internalError} />
                  <Button type="submit" disabled={internalLogin.isPending} className="h-12 w-full bg-[#0d1b2a] text-base hover:bg-[#16324a]">{internalLogin.isPending ? <><Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" /> {t.verifying}</> : <><UserRound className="me-2 h-4 w-4" /> {t.signIn}</>}</Button>
                </form>
                <button type="button" onClick={() => { setRecoveryOpen(true); setRecoveryIdentifier(username.trim()); setRecoveryError(""); setRecoverySuccess(""); }} className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-cyan-800 hover:text-cyan-950"><KeyRound className="h-4 w-4" /> {t.forgot}</button>
                <div className="my-7 flex items-center gap-3 text-xs text-slate-400"><span className="h-px flex-1 bg-slate-200" /><span>{t.orAdmin}</span><span className="h-px flex-1 bg-slate-200" /></div>
                {oauthConfigured ? (
                  <Button type="button" variant="outline" onClick={() => startLogin()} className="h-12 w-full border-cyan-200 bg-white text-cyan-900 hover:bg-cyan-50">{t.adminLogin}</Button>
                ) : (
                  <p className="rounded-xl bg-slate-50 p-4 text-sm leading-6 text-slate-500" role="note">{t.adminNotConfigured}</p>
                )}
              </>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
