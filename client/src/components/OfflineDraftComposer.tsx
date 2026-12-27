import { useState } from "react";
import { CloudOff, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { enqueueOfflineDraft } from "@/lib/offlineQueue";
import {
  buildCallCentreDraft,
  buildCustomerCareDraft,
  readDeviceAttestation,
  saveDeviceAttestation,
  type OfflineDraftModule,
} from "@/lib/offlineDrafts";

type Props = {
  module: OfflineDraftModule;
  branchId: number | null;
  online: boolean;
  onQueued: () => void | Promise<void>;
};

/**
 * Offline-first entry for non-regulated service drafts. Saving always writes
 * to the encrypted on-device outbox first; Home's sync loop uploads and
 * replays automatically when connectivity is available.
 */
export function OfflineDraftComposer({ module, branchId, online, onQueued }: Props) {
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [subject, setSubject] = useState("");
  const [channel, setChannel] = useState<"phone" | "whatsapp" | "web" | "in_person">("phone");
  const [priority, setPriority] = useState<"low" | "normal" | "high" | "urgent">("normal");
  const [callbackAt, setCallbackAt] = useState("");
  const [screenLock, setScreenLock] = useState(() => readDeviceAttestation()?.screenLockAssured ?? false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setMessage(null);
    if (!branchId) {
      setError("لا يوجد فرع معروف على هذا الجهاز بعد. اتصل بالإنترنت مرة واحدة لتحميل بيانات الفرع.");
      return;
    }
    setSaving(true);
    try {
      saveDeviceAttestation(screenLock);
      const draft = module === "customerCare"
        ? buildCustomerCareDraft({ fullName, phone, consentStatus: "pending", chronicCareEnabled: false, notes, branchId })
        : buildCallCentreDraft({
            subject,
            channel,
            direction: "inbound",
            priority,
            branchId,
            ...(callbackAt ? { callbackAt: new Date(callbackAt).toISOString() } : {}),
          });
      await enqueueOfflineDraft({ idempotencyKey: "", ...draft });
      setFullName("");
      setPhone("");
      setNotes("");
      setSubject("");
      setCallbackAt("");
      setMessage(online
        ? "اتحفظت على الجهاز وهيتم رفعها وتفعيلها على السيرفر دلوقتي."
        : "اتحفظت على الجهاز مشفرة، وهتترفع تلقائيًا أول ما الإنترنت يرجع.");
      await onQueued();
    } catch {
      setError("ما قدرناش نحفظ المسودة. اتأكد من البيانات وحاول تاني.");
    } finally {
      setSaving(false);
    }
  };

  const selectClass = "h-10 w-full rounded-md border border-slate-200 bg-white px-3 text-sm";

  return (
    <Card className="border-slate-200 shadow-sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <CloudOff className="h-5 w-5 text-cyan-700" aria-hidden="true" />
          {module === "customerCare" ? "تسجيل عميل جديد (يعمل بدون إنترنت)" : "تسجيل مكالمة / طلب (يعمل بدون إنترنت)"}
        </CardTitle>
        <p className="text-sm text-slate-600">
          البيانات بتتحفظ مشفرة على الجهاز وتترفع تلقائيًا عند عودة الاتصال.
          {online ? " أنت متصل دلوقتي، فهتترفع فورًا." : " أنت غير متصل، فهتفضل في الانتظار على الجهاز."}
        </p>
      </CardHeader>
      <CardContent>
        <form className="grid gap-3 md:grid-cols-2" onSubmit={save}>
          {module === "customerCare" ? (
            <>
              <div className="space-y-1">
                <Label htmlFor="offline-full-name">اسم العميل</Label>
                <Input id="offline-full-name" value={fullName} onChange={e => setFullName(e.target.value)} required minLength={2} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="offline-phone">رقم الموبايل</Label>
                <Input id="offline-phone" value={phone} onChange={e => setPhone(e.target.value)} required minLength={7} inputMode="tel" />
              </div>
              <div className="space-y-1 md:col-span-2">
                <Label htmlFor="offline-notes">ملاحظات (اختياري)</Label>
                <Input id="offline-notes" value={notes} onChange={e => setNotes(e.target.value)} />
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1 md:col-span-2">
                <Label htmlFor="offline-subject">موضوع المكالمة / الطلب</Label>
                <Input id="offline-subject" value={subject} onChange={e => setSubject(e.target.value)} required minLength={2} placeholder="مثال: طلب حجز موعد متابعة" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="offline-channel">القناة</Label>
                <select id="offline-channel" className={selectClass} value={channel} onChange={e => setChannel(e.target.value as typeof channel)}>
                  <option value="phone">تليفون</option>
                  <option value="whatsapp">واتساب</option>
                  <option value="web">ويب</option>
                  <option value="in_person">حضور شخصي</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="offline-priority">الأولوية</Label>
                <select id="offline-priority" className={selectClass} value={priority} onChange={e => setPriority(e.target.value as typeof priority)}>
                  <option value="low">منخفضة</option>
                  <option value="normal">عادية</option>
                  <option value="high">عالية</option>
                  <option value="urgent">عاجلة</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="offline-callback">ميعاد معاودة الاتصال (اختياري)</Label>
                <Input id="offline-callback" type="datetime-local" value={callbackAt} onChange={e => setCallbackAt(e.target.value)} />
              </div>
            </>
          )}
          <label className="flex items-start gap-2 text-sm text-slate-700 md:col-span-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={screenLock}
              onChange={e => setScreenLock(e.target.checked)}
            />
            <span>
              أؤكد إن الجهاز ده محمي بقفل شاشة. من غير التأكيد ده المسودات هتترفع للسيرفر
              لكن مش هتتفعل تلقائيًا، وهتحتاج مراجعة يدوية.
            </span>
          </label>
          {error && <p className="text-sm text-rose-700 md:col-span-2" role="alert">{error}</p>}
          {message && <p className="text-sm text-emerald-700 md:col-span-2" role="status">{message}</p>}
          <div className="md:col-span-2">
            <Button type="submit" disabled={saving} className="gap-2">
              <Save className="h-4 w-4" aria-hidden="true" />
              {saving ? "جارٍ الحفظ…" : "حفظ على الجهاز"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
