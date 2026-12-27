"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * The support path for a landlord whose approval email never arrives.
 *
 * Rendered on the settings page only when its query string carries the paste
 * flag, and linked from nowhere, so it is reached by typing the URL. What is
 * typed here lives in the input's own state and nowhere else: it is not put in
 * the URL, in browser storage, in a query cache or in a log line, the field is
 * never filled from a GET, and it is emptied again the moment the save
 * finishes, whether it worked or not.
 */
export function HolosignPasteKeyCard({
  apiUrl,
  onSaved,
}: {
  apiUrl: string;
  onSaved: () => void;
}) {
  const t = useTranslations("signing");
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"bad_key" | "failed" | null>(null);

  const save = async () => {
    const typed = value.trim();
    if (typed === "") return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`${apiUrl}/api/v1/holosign/paste-key`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: typed }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok) {
        toast.success(t("toasts.keySaved"));
        onSaved();
        return;
      }
      // A refusal by the provider and a value the API would not even pass on
      // read the same to the landlord: both mean this is not a key that works,
      // and the one message tells them what to check.
      setError(json?.code === "BAD_KEY" || res.status === 400 ? "bad_key" : "failed");
    } catch {
      setError("failed");
    } finally {
      setSaving(false);
      setValue("");
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("paste.title")}</CardTitle>
        <CardDescription>{t("paste.intro")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="signing-paste-key">{t("paste.fieldLabel")}</Label>
          <Input
            id="signing-paste-key"
            type="password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">{t("paste.fieldHint")}</p>
        </div>
        {error && (
          <p className="text-sm text-red-700">
            {error === "bad_key" ? t("paste.badKey") : t("errors.failed")}
          </p>
        )}
        <Button onClick={save} disabled={saving || value.trim() === ""}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t("paste.saveButton")}
        </Button>
      </CardContent>
    </Card>
  );
}
