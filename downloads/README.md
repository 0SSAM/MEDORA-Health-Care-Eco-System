# تنزيلات Medora / Medora downloads

- **الموقع الحي / Live:** https://medora-health-care-eco-system.onrender.com
- **الإصدار / Release:** [v1.7.0](https://github.com/0SSAM/MEDORA-Health-Care-Eco-System/releases/tag/v1.7.0)
- **أندرويد / Android:** `MEDORA-Android-1.7.apk` (versionCode 8) مرفق على إصدار v1.7.0، وبيتثبت فوق النسخ الأقدم بنفس مفتاح التوقيع. SHA-256: `bd47e31d206b83cb864557a71b889c11298b5484c0c047fa46a1e705222b6be4`
- **ويندوز / Windows:** ملف تثبيت واحد `MEDORA-Windows-1.7.0-Setup.exe` مرفق على إصدار v1.7.0 — شغّله واتبع خطوات التثبيت. مفيش أجزاء محتاجة تجميع. SHA-256: `d2a52b1e3387b354dd1249a6bdf616b1bac91bbe99616fd6e74b2fdb39a71461`
- **iPhone (PWA):** مفيش ملف IPA بيتثبت مباشرة من غير توقيع Apple؛ التثبيت من Safari عبر «إضافة إلى الشاشة الرئيسية» — شوف [دليل iPhone](iphone-pwa/README.md). مشروع Capacitor iOS كمصدر (`MEDORA-iOS-Source-1.7.zip`) مرفق على الإصدار وبيحتاج Mac/Xcode وتوقيع Apple أو TestFlight. SHA-256: `4fa9435f6580d5d45a161388bcb5aa63ee562124c9e185505b5da7417327f064`
- **PWA:** التطبيق نفسه PWA (`client/public/manifest.webmanifest` + `client/public/sw.js`) وبيتثبت من المتصفح على Android وiPhone وسطح المكتب.

كل النسخ بتتصل تلقائياً بالسيرفر المركزي. / All builds connect to the central server automatically.

- **المحلي المستقل / Standalone:** ويندوز 1.7 بيشتغل محليًا بالكامل (MariaDB مدمجة، نسخ احتياطي محلي مشفّر، من غير admin/admin — كلمة مرور أولية مولّدة). التفاصيل: [docs/standalone.md](../docs/standalone.md)

- **الصيدليات / Pharmacy:** إصدار 1.7 يضيف عمليات الصيدلية الكاملة لكل أنواع الصيدليات (مستقلة، سلسلة، مستشفى، تخصصية، إلكترونية، تركيب، توزيع مركزي وغيرها) في مصر والسعودية وعُمان: بوابات أمان الصرف، سجل المواد المراقبة، الاستدعاءات، الجرد، خطط إعادة الصرف، خدمات الصيدلية، مطابقة فواتير الموردين والتقارير. التفاصيل: [docs/pharmacy-operations.md](../docs/pharmacy-operations.md)
