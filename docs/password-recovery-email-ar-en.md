# استعادة كلمة المرور بالبريد / Password-recovery e-mail

## العربية

استعادة كلمة المرور بالبريد **اختيارية ومغلقة افتراضياً (fail-closed)**: لا يُرسل أي رابط ولا يُنشأ أي رمز ما لم تُهيأ متغيرات البيئة كاملة على الخادم. عند عدم التهيئة تقول شاشة الدخول ذلك صراحة وتوجّه المستخدم إلى مسؤول المؤسسة.

### التهيئة (متغيرات خادم فقط، لا تضعها أبداً في `VITE_*`)

| المتغير | مطلوب | ملاحظات |
|---|---|---|
| `SMTP_HOST` | نعم | خادم SMTP الخاص بالمؤسسة/المزود |
| `SMTP_FROM` | نعم* | عنوان الإرسال؛ *أو `REPORT_FROM_EMAIL` كبديل |
| `PUBLIC_BASE_URL` | نعم | أصل عام `https://...` (يُسمح بـ `http` لـ localhost فقط). الرابط المرسل: `PUBLIC_BASE_URL/login?resetToken=...` |
| `SMTP_PORT` | لا | افتراضي `587` |
| `SMTP_SECURE` | لا | `true` = TLS فوري (عادة منفذ 465)؛ افتراضياً يُفعَّل تلقائياً مع 465 |
| `SMTP_REQUIRE_TLS` | لا | افتراضي `true`: يُلغى الإرسال إن لم يعرض الخادم STARTTLS |
| `SMTP_USER` / `SMTP_PASS` | معاً أو لا شيء | بيانات اعتماد SMTP (AUTH PLAIN/LOGIN)؛ تُرسل عبر TLS فقط |
| `SMTP_FROM_NAME` | لا | افتراضي `MEDORA` |
| `SMTP_TIMEOUT_MS` | لا | افتراضي `10000` |
| `SMTP_ALLOW_PLAIN` | لا | `true` فقط لمرحّل محلي موثوق داخل الشبكة؛ لا تستخدمه مع بيانات اعتماد حقيقية عبر شبكة |

على Render: اضبط القيم في لوحة التحكم (المتغيرات موجودة في `render.yaml` بقيمة `sync: false`)، واضبط `PUBLIC_BASE_URL` على رابط الخدمة العام بعد أول نشر.

### شروط عمل الاستعادة لحساب ما

- أن يكون للحساب **بريد إلكتروني حقيقي** مسجل (من إدارة حسابات الموظفين). العناوين التجريبية مثل `doctor@medora.local` لا تستقبل بريداً ولن يُرسل إليها شيء.
- أن يكون الحساب مفعّلاً، وألا يشارك البريد نفسه أكثر من حساب (عند التكرار لا يُرسل شيء حتى لا يصل الرابط لشخص خطأ).

### سلوك الأمان

- يطلب المستخدم الاستعادة باسم المستخدم **أو** البريد من شاشة الدخول.
- عند التهيئة تكون الاستجابة **موحدة دائماً** («إذا كان الحساب موجوداً ومرتبطاً ببريد صحيح…») سواء وُجد الحساب أم لا، أو كان معطلاً، أو بلا بريد صالح، أو تجاوز حد المعدل، أو فشل التسليم — منعاً لتعداد الحسابات (anti-enumeration). العمل نفسه يتم دون انتظار حتى لا يكشف التوقيت شيئاً.
- الرابط **أحادي الاستخدام** وصالح **30 دقيقة**؛ إصدار رابط جديد يُبطل الروابط السابقة غير المستخدمة، وإذا فشل تسليم الرسالة يُبطل رمزها فوراً. يُخزن في قاعدة البيانات تجزئة الرمز فقط (`password_reset_tokens`)، وبعد نجاح إعادة التعيين تُلغى كل جلسات المستخدم.
- حدود المعدل: 3 طلبات/15 دقيقة لكل معرّف و10/15 دقيقة لكل IP، فوق حد المصادقة العام. ملاحظة: الحدود داخل العملية الواحدة؛ عند تشغيل أكثر من نسخة خادم يلزم مخزن مشترك (Redis) لاحقاً.
- الرسالة عربية/إنجليزية (multipart نصي + HTML)، ولا تُسجل كلمات المرور أو الرموز أو عناوين البريد في سجل التدقيق؛ يُسجل فقط حدث `password_reset_requested` باسم المستخدم.
- لا توجد تبعية بريد جديدة: عميل SMTP صغير مدمج (`server/domain/smtp-mailer.ts`) فوق `net`/`tls` في Node.

### التحقق بعد التهيئة

1. أعد تشغيل الخادم/انشر، ثم افتح شاشة الدخول ← «نسيت كلمة المرور؟»: يجب أن يظهر نموذج الطلب لا رسالة «غير مهيأ».
2. اطلب الاستعادة لحساب تجريبي ببريد حقيقي تملكه، وتأكد من وصول الرسالة وعمل الرابط مرة واحدة فقط.
3. جرّب معرّفاً غير موجود: يجب أن ترى الرسالة الموحدة نفسها دون أي بريد.

---

## English

Password-recovery e-mail is **optional and fail-closed**: no link is sent and no token is minted until the server environment is fully configured. When it is not configured, the login screen says so honestly and directs the user to their organization admin.

### Configuration (server-side only, never `VITE_*`)

| Variable | Required | Notes |
|---|---|---|
| `SMTP_HOST` | yes | Institution/provider SMTP server |
| `SMTP_FROM` | yes* | Sender address; *or fall back to `REPORT_FROM_EMAIL` |
| `PUBLIC_BASE_URL` | yes | Public `https://...` origin (`http` allowed for localhost only). Links are `PUBLIC_BASE_URL/login?resetToken=...` |
| `SMTP_PORT` | no | Default `587` |
| `SMTP_SECURE` | no | `true` = implicit TLS (usually port 465); auto-enabled for 465 |
| `SMTP_REQUIRE_TLS` | no | Default `true`: abort if the server does not offer STARTTLS |
| `SMTP_USER` / `SMTP_PASS` | together or neither | SMTP credentials (AUTH PLAIN/LOGIN), sent over TLS only |
| `SMTP_FROM_NAME` | no | Default `MEDORA` |
| `SMTP_TIMEOUT_MS` | no | Default `10000` |
| `SMTP_ALLOW_PLAIN` | no | `true` only for a trusted in-network local relay; never with real credentials over a network |

On Render, set the values in the dashboard (the keys exist in `render.yaml` with `sync: false`) and set `PUBLIC_BASE_URL` to the public service URL after the first deploy.

### Per-account requirements

- The account must have a **real e-mail address** registered (employee account management). Seeded addresses such as `doctor@medora.local` cannot receive mail and nothing is sent to them.
- The account must be active, and its e-mail must not be shared by another credential (on duplicates nothing is sent, so a link can never reach the wrong person).

### Security behaviour

- Users request recovery by username **or** e-mail from the login screen.
- When configured, the response is **always generic** ("If the account exists and has a valid email address…") whether the account exists, is disabled, has no usable e-mail, is rate-limited, or delivery fails — anti-enumeration. The work itself is dispatched unawaited so timing reveals nothing either.
- Links are **single-use** and valid for **30 minutes**; issuing a new link invalidates earlier unused ones, and a token whose e-mail could not be delivered is invalidated immediately. Only the token hash is stored (`password_reset_tokens`), and a successful reset revokes all of the user's sessions.
- Rate limits: 3 requests/15 min per identifier and 10/15 min per IP, on top of the generic auth limit. Note: limits are in-process; running multiple server instances will need a shared store (e.g. Redis) later.
- The message is Arabic/English (multipart text + HTML). Passwords, tokens, and e-mail addresses are never written to the audit log; only a `password_reset_requested` event with the username is recorded.
- No new mail dependency: a small built-in SMTP client (`server/domain/smtp-mailer.ts`) on Node's `net`/`tls`.

### Verify after configuring

1. Restart/redeploy, open the login screen → "Forgot your password?": the request form should appear instead of the "not configured" note.
2. Request recovery for a test account with a real mailbox you own; confirm the message arrives and the link works exactly once.
3. Try a non-existent identifier: the same generic message must appear and no mail is sent.
