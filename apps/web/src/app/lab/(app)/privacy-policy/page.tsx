"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Notice, Panel, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { can, fmtDate, type PrivacyPolicy } from "../../model";

interface Overview {
  current: PrivacyPolicy | null;
  versions: { version: string; publishedAt: string }[];
}
const MAX = 20_000;

/**
 * The lab's own privacy policy: what patients agree to, shown on the lab's site at /privacy. LabFlow ships no
 * text of its own. Every publish is a new numbered version; earlier ones stay readable.
 */
export default function PrivacyPolicyPage() {
  const c = useLab();
  const canPublish = can(c.access, "settings.manage");
  const q = useQuery({ queryKey: ["privacy-policy"], queryFn: () => labApi.get<Overview>("/v1/privacy-policy") });
  const [draft, setDraft] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [published, setPublished] = useState<string | null>(null);
  const publish = useLabMutation(
    (content: string) => labApi.post<Overview>("/v1/privacy-policy", { content }),
    (o) => {
      setDraft(null);
      setPublished(o.current?.version ?? null);
    },
  );

  if (q.isPending) return <p className="text-sm text-ink-3">جاري التحميل…</p>;
  if (q.isError) return <Notice>{errorText(q.error)}</Notice>;
  const { current, versions } = q.data;
  const next = String(versions.reduce((n, v) => Math.max(n, Number.parseInt(v.version, 10) || 0), 0) + 1);
  const editing = draft !== null;
  const older = versions.filter((v) => v.version !== current?.version);

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">سياسة الخصوصية</h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-2">
            النص اللي المرضى بيوافقوا عليه، وبيظهر على موقع المعمل في صفحة{" "}
            <a href="/privacy" target="_blank" rel="noopener" className="text-cobalt-ink hover:underline">
              <bdi dir="ltr">/privacy</bdi>
            </a>
            . كل موافقة بتتسجل على رقم النسخة اللي المريض وافق عليها.
          </p>
        </div>
        {canPublish && current && !editing && (
          <Button tone="primary" onClick={() => { publish.reset(); setPublished(null); setDraft(current.content); }}>
            اكتب نسخة جديدة
          </Button>
        )}
      </div>

      {published && !editing && <Notice tone="ok">اتنشرت النسخة {published}. المرضى هيشوفوها من دلوقتي على موقع المعمل.</Notice>}

      {canPublish && (editing || !current) ? (
        <Panel title={current ? `نسخة جديدة (رقم ${next})` : "اكتب سياسة الخصوصية بتاعة المعمل"}>
          <form
            className="space-y-3 px-4 py-3"
            onSubmit={(e) => {
              e.preventDefault();
              publish.mutate(draft ?? "");
            }}
          >
            <p className="text-sm text-ink-2">
              اكتبها بنفسك أو مع المستشار القانوني بتاعكم؛ LabFlow مبيكتبش سياسة جاهزة. الأفضل تغطي: البيانات اللي بتسجلوها، بتستخدموها في إيه، مين بيشوفها، بتحتفظوا بيها قد إيه، وحقوق المريض وإزاي يكلّمكم.
            </p>
            <label className="block">
              <span className="sr-only">نص السياسة</span>
              <Textarea className="min-h-80 leading-7" value={draft ?? ""} maxLength={MAX} onChange={(e) => setDraft(e.target.value)} data-testid="policy-editor" />
            </label>
            <p className="text-xs text-ink-3">
              <bdi>{(draft ?? "").trim().length}</bdi> من <bdi>{MAX}</bdi> حرف
            </p>
            {current && (
              <Notice tone="warn">
                بعد النشر، المرضى اللي وافقوا على نسخة {current.version} هيظهروا إنهم موافقين على نسخة قديمة، لحد ما يوافقوا على الجديدة من المعمل أو من حسابهم على الموقع.
              </Notice>
            )}
            {publish.isError && <Notice>{errorText(publish.error)}</Notice>}
            <div className="flex justify-end gap-2">
              {current && (
                <Button type="button" onClick={() => setDraft(null)}>
                  إلغاء
                </Button>
              )}
              <Button tone="primary" type="submit" busy={publish.isPending} disabled={(draft ?? "").trim().length < 50}>
                انشر النسخة {next}
              </Button>
            </div>
          </form>
        </Panel>
      ) : null}

      {current ? (
        <Panel
          title={
            <>
              النسخة الحالية: {current.version}
              <span className="ms-2 text-sm font-normal text-ink-3">اتنشرت {fmtDate(current.publishedAt, true)}</span>
            </>
          }
        >
          <div className="max-w-prose whitespace-pre-wrap px-4 py-4 text-[15px] leading-8" data-testid="policy-current">
            {current.content}
          </div>
        </Panel>
      ) : (
        !canPublish && <Notice tone="warn">المعمل لسه منشرش سياسة خصوصية، فمينفعش تتسجل موافقة المرضى عليها. مدير المعمل يقدر يكتبها وينشرها من الصفحة دي.</Notice>
      )}

      {older.length > 0 && (
        <Panel title="النسخ اللي فاتت">
          <ul className="divide-y divide-line-2">
            {older.map((v) => (
              <li key={v.version} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="font-medium">نسخة {v.version}</span>
                <span className="text-ink-3">اتنشرت {fmtDate(v.publishedAt, true)}</span>
                <Button className="ms-auto px-2.5 py-1" onClick={() => setViewing(v.version)}>
                  اعرض النص
                </Button>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <OldVersion version={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

function OldVersion({ version, onClose }: { version: string | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ["privacy-policy", "version", version],
    queryFn: () => labApi.get<PrivacyPolicy>(`/v1/privacy-policy/versions/${version}`),
    enabled: !!version,
    staleTime: Infinity,
  });
  return (
    <Dialog open={!!version} onClose={onClose} title={`سياسة الخصوصية: نسخة ${version ?? ""}`} wide>
      {q.isPending ? (
        <p className="text-sm text-ink-3">جاري التحميل…</p>
      ) : q.isError ? (
        <Notice>{errorText(q.error)}</Notice>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-ink-3">اتنشرت {fmtDate(q.data.publishedAt, true)}. ده النص اللي وافق عليه المرضى اللي سجّلوا موافقتهم على النسخة دي.</p>
          <div className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap rounded-md border border-line px-3 py-2 text-sm leading-7">{q.data.content}</div>
          <div className="flex justify-end">
            <Button onClick={onClose}>قفل</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
