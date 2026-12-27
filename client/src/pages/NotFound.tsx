import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { MedoraLogo } from "@/components/MedoraLogo";
import { useLocalization } from "@/contexts/LocalizationContext";
import { Home } from "lucide-react";
import { useLocation } from "wouter";

export default function NotFound() {
  const [, setLocation] = useLocation();
  const { language, direction } = useLocalization();
  const english = language === "en";

  return (
    <main dir={direction} className="flex min-h-screen w-full items-center justify-center bg-gradient-to-br from-slate-50 to-slate-100 px-4">
      <Card className="w-full max-w-lg border-0 bg-white/80 shadow-lg backdrop-blur-sm">
        <CardContent className="pb-8 pt-8 text-center">
          <div className="mb-6 flex justify-center">
            <MedoraLogo className="h-16 w-16" />
          </div>

          <h1 className="mb-2 text-4xl font-bold text-slate-900">404</h1>

          <h2 className="mb-4 text-xl font-semibold text-slate-700">
            {english ? "Page not found" : "الصفحة غير موجودة"}
          </h2>

          <p className="mb-8 leading-relaxed text-slate-600">
            {english
              ? "Sorry, the page you are looking for doesn't exist. It may have been moved or deleted."
              : "عذراً، الصفحة التي تبحث عنها غير موجودة. ربما تم نقلها أو حذفها."}
          </p>

          <div id="not-found-button-group" className="flex flex-col justify-center gap-3 sm:flex-row">
            <Button
              onClick={() => setLocation("/")}
              className="rounded-lg bg-[#0d1b2a] px-6 py-2.5 text-white shadow-md transition-all duration-200 hover:bg-[#16324a] hover:shadow-lg"
            >
              <Home className="me-2 h-4 w-4" />
              {english ? "Go home" : "العودة للصفحة الرئيسية"}
            </Button>
            <Button
              variant="outline"
              onClick={() => setLocation("/login")}
              className="rounded-lg px-6 py-2.5"
            >
              {english ? "Sign in" : "تسجيل الدخول"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
