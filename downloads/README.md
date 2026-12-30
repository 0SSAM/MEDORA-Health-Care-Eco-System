# تنزيلات Medora / Medora downloads

- **الموقع الحي / Live:** https://medora-health-care-eco-system.onrender.com
- **الإصدار / Release:** [v1.6.0](https://github.com/0SSAM/MEDORA-Health-Care-Eco-System/releases/tag/v1.6.0)
- **أندرويد / Android:** `MEDORA-Android-1.6.apk` (versionCode 7) مرفق على إصدار v1.6.0، وبيتثبت فوق النسخ الأقدم بنفس مفتاح التوقيع. SHA-256: `aeff74414638835d382267eab14ab2f7618e9568b233b1191bf9cebaf3ac2d84`
- **ويندوز / Windows:** ملف تثبيت واحد `MEDORA-Windows-1.6.0-Setup.exe` مرفق على إصدار v1.6.0 — شغّله واتبع خطوات التثبيت. مفيش أجزاء محتاجة تجميع. SHA-256: `3f6781cad0c6ddd72329539521e6c3225c891331ac3bf2b41068c34a7975010b`
- **iPhone (PWA):** مفيش ملف IPA بيتثبت مباشرة من غير توقيع Apple؛ التثبيت من Safari عبر «إضافة إلى الشاشة الرئيسية» — شوف [دليل iPhone](iphone-pwa/README.md). مشروع Capacitor iOS كمصدر (`MEDORA-iOS-Source-1.6.zip`) مرفق على الإصدار وبيحتاج Mac/Xcode وتوقيع Apple أو TestFlight. SHA-256: `9f4fde7d917286164611d05d56befef71e1b22e558cda247d7818343e50bf5ae`
- **PWA:** التطبيق نفسه PWA (`client/public/manifest.webmanifest` + `client/public/sw.js`) وبيتثبت من المتصفح على Android وiPhone وسطح المكتب.

كل النسخ بتتصل تلقائياً بالسيرفر المركزي. / All builds connect to the central server automatically.

- **المحلي المستقل / Standalone:** ويندوز 1.6 بيشتغل محليًا بالكامل (MariaDB مدمجة، نسخ احتياطي محلي مشفّر، من غير admin/admin — كلمة مرور أولية مولّدة). التفاصيل: [docs/standalone.md](../docs/standalone.md)
