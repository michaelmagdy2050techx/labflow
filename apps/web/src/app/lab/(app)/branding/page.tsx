"use client";

import { useQuery } from "@tanstack/react-query";
import { useState, type CSSProperties } from "react";
import { Button, Field, Input, Notice, Panel, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../context";
import { contrastWithWhite, type LabBranding } from "../../model";

const APP_COLOR = "#1f4fa3";
const MAX_LOGO = 1024 * 1024;
const FOOTER_MAX = 300;
/** Dark enough for white text; a starting point, any colour that passes works. */
const SUGGESTED = ["#0f766e", "#166534", "#1e3a8a", "#6d28d9", "#9f1239", "#92400e", "#334155"];
const HEX = /^#[0-9a-f]{6}$/;

export default function BrandingPage() {
  const q = useQuery({ queryKey: ["branding"], queryFn: () => labApi.get<LabBranding>("/v1/lab/branding") });
  // kept here: the editor starts over from the saved values after each save
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <h1 className="text-xl font-bold">شكل المعمل</h1>
        <p className="text-sm text-ink-2">اللوجو واللون بيظهروا في لوحة المعمل وصفحات المرضى والتقارير. ذيل التقرير بيتطبع تحت كل تقرير جديد.</p>
      </div>
      {q.isError && <Notice>{errorText(q.error)}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}
      {q.data && <Editor key={`${q.data.primaryColor}|${q.data.reportFooterAr}`} saved={q.data} setNotice={setNotice} />}
    </div>
  );
}

function Editor({ saved, setNotice }: { saved: LabBranding; setNotice: (s: string | null) => void }) {
  const c = useLab();
  const [color, setColor] = useState<string | null>(saved.primaryColor);
  const [text, setText] = useState(saved.primaryColor ?? "");
  const [footer, setFooter] = useState(saved.reportFooterAr ?? "");
  const [fileError, setFileError] = useState<string | null>(null);

  const ratio = color ? contrastWithWhite(color) : null;
  const readable = ratio === null || ratio >= 4.5;
  const lines = footer.split("\n").length;
  const footerOk = footer.trim().length <= FOOTER_MAX && lines <= 4;
  const dirty = color !== saved.primaryColor || footer.trim() !== (saved.reportFooterAr ?? "");

  const save = useLabMutation(
    () => labApi.put<LabBranding>("/v1/lab/branding", { primaryColor: color, reportFooterAr: footer.trim() || null }),
    () => setNotice("اتحفظ. اللون بيتطبق على طول، والتقارير الجديدة هتطلع بالشكل ده. التقارير اللي اتعملت قبل كده بتفضل زي ما هي."),
  );
  const upload = useLabMutation((f: File) => labApi.upload<LabBranding>("/v1/lab/branding/logo", f), () => setNotice("اترفع اللوجو."));
  const remove = useLabMutation(() => labApi.delete<LabBranding>("/v1/lab/branding/logo"), () => setNotice("اتشال اللوجو."));

  const pick = (v: string | null) => {
    setNotice(null);
    setColor(v);
    setText(v ?? "");
  };
  const typed = (v: string) => {
    setText(v);
    const hex = (v.startsWith("#") ? v : `#${v}`).trim().toLowerCase();
    if (HEX.test(hex)) setColor(hex);
  };
  const choose = (f: File | undefined) => {
    setFileError(null);
    setNotice(null);
    if (!f) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(f.type)) return setFileError("اللوجو لازم يكون صورة PNG أو JPG أو WEBP.");
    if (f.size > MAX_LOGO) return setFileError("أقصى حجم للوجو 1 ميجا. صغّر الصورة وارفعها تاني.");
    upload.mutate(f);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-4">
        <Panel title="اللوجو">
          <div className="flex flex-wrap items-center gap-4">
            <div className="grid h-20 w-40 place-items-center rounded-md border border-dashed border-line bg-bench p-2">
              {saved.logo ? (
                // eslint-disable-next-line @next/next/no-img-element -- the lab's own file, served by the API
                <img src={saved.logo.url} alt="لوجو المعمل" className="max-h-16 max-w-36 object-contain" data-testid="logo-current" />
              ) : (
                <span className="text-xs text-ink-3">مفيش لوجو</span>
              )}
            </div>
            <div className="space-y-2 text-sm">
              <div className="flex flex-wrap gap-2">
                <label className="inline-flex cursor-pointer items-center rounded-md bg-cobalt px-3.5 py-2 font-medium text-white hover:bg-cobalt-ink has-focus-visible:outline-2">
                  {upload.isPending ? "بيترفع…" : saved.logo ? "غيّر اللوجو" : "ارفع لوجو"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    data-testid="logo-file"
                    disabled={upload.isPending}
                    onChange={(e) => {
                      choose(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
                {saved.logo && (
                  <Button tone="danger" busy={remove.isPending} onClick={() => remove.mutate(undefined)}>
                    شيل اللوجو
                  </Button>
                )}
              </div>
              <p className="text-xs text-ink-3">PNG أو JPG أو WEBP، لحد 1 ميجا. الأحسن صورة عرضها أكبر من طولها وخلفيتها شفافة أو بيضا.</p>
            </div>
          </div>
          {(fileError || upload.isError || remove.isError) && <div className="mt-3"><Notice>{fileError ?? errorText(upload.error ?? remove.error)}</Notice></div>}
        </Panel>

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setNotice(null);
            save.mutate(undefined);
          }}
        >
          <Panel title="لون المعمل">
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2" role="group" aria-label="ألوان مقترحة">
                {SUGGESTED.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-label={`اختار ${s}`}
                    aria-pressed={color === s}
                    onClick={() => pick(s)}
                    className="size-9 rounded-md border-2 border-paper ring-1 ring-line aria-pressed:ring-2 aria-pressed:ring-ink"
                    style={{ background: s }}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <Field label="أو اختار أي لون">
                  <div className="flex items-center gap-2">
                    <input type="color" aria-label="منتقي الألوان" value={color ?? APP_COLOR} onChange={(e) => pick(e.target.value)} className="h-10 w-12 cursor-pointer rounded-md border border-line bg-paper p-1" />
                    <Input ltr aria-label="كود اللون" placeholder={APP_COLOR} value={text} maxLength={7} onChange={(e) => typed(e.target.value)} className="w-28!" data-testid="color-hex" />
                  </div>
                </Field>
                {color && (
                  <Button type="button" onClick={() => pick(null)}>
                    رجّع لون LabFlow
                  </Button>
                )}
              </div>
              {color ? (
                readable ? (
                  <p className="text-xs text-ok" data-testid="contrast">الكلام الأبيض عليه مقروء ({ratio!.toFixed(1)} من 4.5 مطلوب على الأقل).</p>
                ) : (
                  <Notice tone="warn">
                    <span data-testid="contrast">اللون ده فاتح، والكلام الأبيض على الزراير مش هيتقري ({ratio!.toFixed(1)}، المطلوب 4.5 على الأقل). اختار درجة أغمق.</span>
                  </Notice>
                )
              ) : (
                <p className="text-xs text-ink-3">مستخدم لون LabFlow الأساسي.</p>
              )}
            </div>
          </Panel>

          <Panel title="ذيل التقرير">
            <Field label="كلام بيتطبع تحت كل تقرير" hint={`مثلاً مواعيد العمل أو رقم خدمة العملاء أو رقم الترخيص. لحد ${FOOTER_MAX} حرف و4 سطور. ${footer.trim().length}/${FOOTER_MAX}`}>
              <Textarea rows={3} value={footer} onChange={(e) => setFooter(e.target.value)} maxLength={FOOTER_MAX + 20} data-testid="footer" />
            </Field>
            {!footerOk && <p className="mt-2 text-xs text-crit">أقصى {FOOTER_MAX} حرف و4 سطور.</p>}
          </Panel>

          {save.isError && <Notice>{errorText(save.error)}</Notice>}
          <div className="flex justify-end">
            <Button tone="primary" busy={save.isPending} disabled={!dirty || !readable || !footerOk}>
              احفظ اللون والذيل
            </Button>
          </div>
        </form>
      </div>

      <Preview color={color} logo={saved.logo?.url ?? null} name={c.lab.nameAr} footer={footer.trim()} />
    </div>
  );
}

/** The chosen colour before saving: same building blocks as the real pages, coloured locally. */
function Preview({ color, logo, name, footer }: { color: string | null; logo: string | null; name: string; footer: string }) {
  const style = color ? ({ "--lab-brand": color } as CSSProperties) : undefined;
  const mark = logo ? (
    // eslint-disable-next-line @next/next/no-img-element -- the lab's own file, served by the API
    <img src={logo} alt="" className="max-h-8 max-w-24 object-contain" />
  ) : (
    <span aria-hidden className="size-4 rounded bg-cobalt" />
  );
  return (
    <aside className="space-y-3 lg:sticky lg:top-4 lg:self-start" aria-label="معاينة" data-testid="preview" {...(color ? { "data-lab-brand": "" } : {})} style={style}>
      <p className="text-sm font-medium text-ink-2">كده هيبان</p>
      <div className="rounded-lg border border-line bg-paper p-4">
        <p className="flex items-center justify-center gap-2 font-bold">
          {mark}
          {name}
        </p>
        <div className="mt-3 flex items-center justify-center gap-2 text-sm">
          <span className="rounded-md bg-cobalt px-3 py-1.5 font-medium text-white">دخول</span>
          <span className="rounded-md bg-cobalt-wash px-2.5 py-1.5 text-cobalt-ink">الطلبات</span>
          <span className="text-cobalt underline">رابط</span>
        </div>
      </div>
      <div className="rounded-lg border border-line bg-white p-4 text-[11px] leading-relaxed text-[#111]">
        <div className="flex items-center gap-2 border-b-2 pb-2" style={{ borderColor: color ?? "#111" }}>
          {logo && (
            // eslint-disable-next-line @next/next/no-img-element -- the lab's own file, served by the API
            <img src={logo} alt="" className="max-h-7 max-w-20 object-contain" />
          )}
          <span className="text-sm font-bold" style={{ color: color ?? "#111" }}>
            {name}
          </span>
        </div>
        <div className="my-3 space-y-1.5" aria-hidden>
          <div className="h-1.5 w-3/4 rounded bg-[#e5e7eb]" />
          <div className="h-1.5 w-1/2 rounded bg-[#e5e7eb]" />
          <div className="h-1.5 w-2/3 rounded bg-[#e5e7eb]" />
        </div>
        <div className="border-t border-[#bbb] pt-2 text-[10px] text-[#555]">
          <p>كود التحقق</p>
          {footer && <p className="mt-1 whitespace-pre-line text-[#111]" data-testid="preview-footer">{footer}</p>}
        </div>
        <p className="mt-2 text-[10px] text-[#777]">شكل تقريبي لراس التقرير وذيله. التقرير نفسه PDF مقاس A4.</p>
      </div>
    </aside>
  );
}
