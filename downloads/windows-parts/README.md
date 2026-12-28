# Medora Windows 1.2.0 — أجزاء التحميل / Download parts

## بالعربي

حزمة ويندوز `MEDORA-Windows-1.2.0.zip` حجمها حوالي 198 ميجا، فاتقسمت إلى **9 أجزاء** مرفوعة كملفات مرفقة (assets) على إصدار [v1.2.0](https://github.com/0SSAM/MEDORA-Health-Care-Eco-System/releases/tag/v1.2.0):

- `MEDORA-Windows-1.2.0.zip.part-aa`
- `MEDORA-Windows-1.2.0.zip.part-ab`
- `MEDORA-Windows-1.2.0.zip.part-ac`
- `MEDORA-Windows-1.2.0.zip.part-ad`
- `MEDORA-Windows-1.2.0.zip.part-ae`
- `MEDORA-Windows-1.2.0.zip.part-af`
- `MEDORA-Windows-1.2.0.zip.part-ag`
- `MEDORA-Windows-1.2.0.zip.part-ah`
- `MEDORA-Windows-1.2.0.zip.part-ai`

نزّل الأجزاء التسعة كلها في فولدر واحد، وبعدين اجمعهم:

**ويندوز (cmd):**

```bat
copy /b MEDORA-Windows-1.2.0.zip.part-aa+MEDORA-Windows-1.2.0.zip.part-ab+MEDORA-Windows-1.2.0.zip.part-ac+MEDORA-Windows-1.2.0.zip.part-ad+MEDORA-Windows-1.2.0.zip.part-ae+MEDORA-Windows-1.2.0.zip.part-af+MEDORA-Windows-1.2.0.zip.part-ag+MEDORA-Windows-1.2.0.zip.part-ah+MEDORA-Windows-1.2.0.zip.part-ai MEDORA-Windows-1.2.0.zip
```

**لينكس / ماك:**

```sh
cat MEDORA-Windows-1.2.0.zip.part-* > MEDORA-Windows-1.2.0.zip
```

اتأكد إن بصمة الملف المجمع SHA-256 هي:

```text
162ade883a99193a25984f5b239893bd25e0c5d6b4c1502363cb97afd4d2a7b8
```

بعدين فك ضغط `MEDORA-Windows-1.2.0.zip` وشغّل `win-unpacked/MEDORA.exe`. البرنامج بيتصل تلقائياً بالسيرفر المركزي، ومش محتاج أي معرفة بالسيرفر.

## English

The Windows package `MEDORA-Windows-1.2.0.zip` is about 198 MB, so it is split into **9 parts** attached as release assets on [v1.2.0](https://github.com/0SSAM/MEDORA-Health-Care-Eco-System/releases/tag/v1.2.0): `MEDORA-Windows-1.2.0.zip.part-aa` through `MEDORA-Windows-1.2.0.zip.part-ai`.

Download all nine parts into one folder, then reassemble:

**Windows (cmd):**

```bat
copy /b MEDORA-Windows-1.2.0.zip.part-aa+MEDORA-Windows-1.2.0.zip.part-ab+MEDORA-Windows-1.2.0.zip.part-ac+MEDORA-Windows-1.2.0.zip.part-ad+MEDORA-Windows-1.2.0.zip.part-ae+MEDORA-Windows-1.2.0.zip.part-af+MEDORA-Windows-1.2.0.zip.part-ag+MEDORA-Windows-1.2.0.zip.part-ah+MEDORA-Windows-1.2.0.zip.part-ai MEDORA-Windows-1.2.0.zip
```

**Linux / macOS:**

```sh
cat MEDORA-Windows-1.2.0.zip.part-* > MEDORA-Windows-1.2.0.zip
```

Verify the reassembled file's SHA-256:

```text
162ade883a99193a25984f5b239893bd25e0c5d6b4c1502363cb97afd4d2a7b8
```

Then unzip `MEDORA-Windows-1.2.0.zip` and run `win-unpacked/MEDORA.exe`. The app connects to the central server automatically; no server knowledge is needed.
