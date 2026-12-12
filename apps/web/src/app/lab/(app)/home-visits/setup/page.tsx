"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Dialog } from "@/components/dialog";
import { Button, Field, Input, Notice, Panel, Select, Textarea } from "@/components/ui";
import { errorText, labApi, useLab, useLabMutation } from "../../../context";
import { AMOUNT } from "../../catalog/hooks";
import { can, type Collector, egp, Tag, weekdayLabel, type Zone } from "../../../model";
import { clock } from "../../appointments/booking";

const SETUP = "homevisits.configure";
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const INT = /^\d+$/;

export default function HomeSetupPage() {
  const c = useLab();
  const zones = useQuery({ queryKey: ["zones"], queryFn: () => labApi.get<{ items: Zone[] }>("/v1/home-collection/zones") });
  const collectors = useQuery({ queryKey: ["collectors"], queryFn: () => labApi.get<{ items: Collector[] }>("/v1/home-collection/collectors") });
  const [dialog, setDialog] = useState<{ kind: "zone"; zone?: Zone } | { kind: "collector"; collector?: Collector } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (!can(c.access, SETUP)) return <Notice>مش مسموحلك تضبط الزيارات المنزلية.</Notice>;
  const close = (msg: string) => (setDialog(null), setNotice(msg));
  const activeZones = zones.data?.items.filter((z) => z.isActive) ?? [];

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <Link href="/home-visits" className="text-xs text-ink-3 hover:underline">
          الزيارات المنزلية
        </Link>
        <h1 className="text-xl font-bold">المناطق والمناديب</h1>
        <p className="text-sm text-ink-2">كل منطقة تابعة لفرع، ليها رسوم زيارة ومواعيد وعدد زيارات في الميعاد. المندوب بيستلم زيارات المناطق اللي بيغطيها بس.</p>
      </div>
      {notice && <Notice tone="ok">{notice}</Notice>}

      <Panel
        title="المناطق"
        actions={
          <Button className="px-2.5 py-1" tone="primary" onClick={() => (setNotice(null), setDialog({ kind: "zone" }))}>
            ضيف منطقة
          </Button>
        }
      >
        {zones.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : zones.isError ? (
          <div className="p-4">
            <Notice>{errorText(zones.error)}</Notice>
          </div>
        ) : zones.data.items.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">مفيش مناطق لسه. ضيف أول منطقة بتسحب منها عينات من البيوت.</p>
        ) : (
          <ul className="divide-y divide-line-2">
            {zones.data.items.map((z) => (
              <li key={z.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center" data-testid={`zone-${z.nameAr}`}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {z.nameAr} {!z.isActive && <Tag tone="crit">متوقفة</Tag>}
                    <Tag>{z.branch.nameAr}</Tag>
                  </p>
                  <p className="text-sm text-ink-2">
                    رسوم {egp(z.travelFee)} ، {z.capacityPerSlot} زيارة كل {z.slotMinutes} دقيقة ، {z.collectors} مندوب
                  </p>
                  {z.districts.length > 0 && <p className="text-xs text-ink-3">{z.districts.join("، ")}</p>}
                  <p className="text-xs text-ink-3">
                    {z.hours.length ? z.hours.map((h) => `${weekdayLabel[h.weekday]} ${clock(h.opensAt)}–${clock(h.closesAt)}`).join(" ، ") : "مفيش أيام شغل، مش هتظهر للحجز"}
                  </p>
                </div>
                {can(c.access, SETUP, z.branchId) && (
                  <Button className="self-start" onClick={() => (setNotice(null), setDialog({ kind: "zone", zone: z }))}>
                    تعديل
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="المناديب"
        actions={
          <Button className="px-2.5 py-1" tone="primary" disabled={activeZones.length === 0} onClick={() => (setNotice(null), setDialog({ kind: "collector" }))}>
            ضيف مندوب
          </Button>
        }
      >
        {collectors.isPending ? (
          <p className="p-4 text-sm text-ink-3">جاري التحميل…</p>
        ) : collectors.isError ? (
          <div className="p-4">
            <Notice>{errorText(collectors.error)}</Notice>
          </div>
        ) : collectors.data.items.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-2">
            {activeZones.length === 0 ? "ضيف منطقة الأول، وبعدها اختار الموظفين اللي هيسحبوا العينات." : "مفيش مناديب لسه. المندوب لازم يكون موظف عنده حساب، ويفضل يكون دوره \"مندوب سحب\"."}
          </p>
        ) : (
          <ul className="divide-y divide-line-2">
            {collectors.data.items.map((m) => (
              <li key={m.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {m.user.fullNameAr}
                    {!m.user.isActive ? <Tag tone="crit">حسابه موقوف</Tag> : !m.isAvailable && <Tag tone="warn">مش متاح</Tag>}
                  </p>
                  <p className="text-sm text-ink-2">
                    {m.zones.map((z) => z.nameAr).join("، ")} ، لحد {m.maxVisitsPerDay} زيارة في اليوم
                    {m.vehicleType && ` ، ${m.vehicleType}`}
                  </p>
                </div>
                <Button className="self-start" onClick={() => (setNotice(null), setDialog({ kind: "collector", collector: m }))}>
                  تعديل
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Dialog open={dialog?.kind === "zone"} onClose={() => setDialog(null)} title={dialog?.kind === "zone" && dialog.zone ? "تعديل المنطقة" : "منطقة جديدة"} wide>
        {dialog?.kind === "zone" && <ZoneForm zone={dialog.zone} onDone={(z) => close(`المنطقة "${z.nameAr}" اتحفظت.`)} onCancel={() => setDialog(null)} />}
      </Dialog>
      <Dialog open={dialog?.kind === "collector"} onClose={() => setDialog(null)} title={dialog?.kind === "collector" && dialog.collector ? "تعديل المندوب" : "مندوب جديد"} wide>
        {dialog?.kind === "collector" && <CollectorForm collector={dialog.collector} zones={activeZones} onDone={(m) => close(`${m.user.fullNameAr} اتحفظ.`)} onCancel={() => setDialog(null)} />}
      </Dialog>
    </div>
  );
}

function ZoneForm({ zone, onDone, onCancel }: { zone?: Zone; onDone: (z: Zone) => void; onCancel: () => void }) {
  const c = useLab();
  const branches = c.branches.filter((b) => b.isActive && can(c.access, SETUP, b.id));
  const [f, setF] = useState({
    branchId: zone?.branchId ?? branches[0]?.id ?? "",
    nameAr: zone?.nameAr ?? "",
    nameEn: zone && zone.nameEn !== zone.nameAr ? zone.nameEn : "",
    districts: zone?.districts.join("\n") ?? "",
    travelFee: zone?.travelFee ?? "",
    slotMinutes: String(zone?.slotMinutes ?? 60),
    capacityPerSlot: String(zone?.capacityPerSlot ?? 1),
    isActive: zone?.isActive ?? true,
  });
  const [hours, setHours] = useState(() =>
    weekdayLabel.map((_, w) => {
      const h = zone?.hours.find((x) => x.weekday === w);
      return { on: !!h || (!zone && w !== 5), opensAt: h?.opensAt ?? "09:00", closesAt: h?.closesAt ?? "14:00" };
    }),
  );
  const slot = Number(f.slotMinutes);
  const problems = [
    f.nameAr.trim().length < 2 && "اكتب اسم المنطقة",
    !AMOUNT.test(f.travelFee.trim()) && "رسوم الزيارة رقم بحد أقصى خانتين عشريتين (ممكن 0)",
    (!INT.test(f.slotMinutes) || slot < 15 || slot > 480) && "مدة الميعاد من 15 لـ 480 دقيقة",
    (!INT.test(f.capacityPerSlot) || Number(f.capacityPerSlot) < 1 || Number(f.capacityPerSlot) > 100) && "عدد الزيارات في الميعاد من 1 لـ 100",
    hours.some((h) => h.on && (!h.opensAt || !h.closesAt || mins(h.closesAt) <= mins(h.opensAt))) && "وقت النهاية لازم يكون بعد البداية في كل يوم",
  ].filter(Boolean) as string[];
  const save = useLabMutation(() => {
    const body = {
      nameAr: f.nameAr.trim(),
      nameEn: f.nameEn.trim() || null,
      districts: f.districts.split(/[\n،,]/).map((d) => d.trim()).filter((d) => d.length >= 2),
      travelFee: f.travelFee.trim(),
      slotMinutes: slot,
      capacityPerSlot: Number(f.capacityPerSlot),
      hours: hours.flatMap((h, weekday) => (h.on ? [{ weekday, opensAt: h.opensAt, closesAt: h.closesAt }] : [])),
    };
    return zone ? labApi.put<Zone>(`/v1/home-collection/zones/${zone.id}`, { ...body, isActive: f.isActive }) : labApi.post<Zone>("/v1/home-collection/zones", { ...body, branchId: f.branchId });
  }, onDone);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="اسم المنطقة">
          <Input value={f.nameAr} onChange={(e) => setF({ ...f, nameAr: e.target.value })} maxLength={100} required />
        </Field>
        <Field label="الاسم بالإنجليزي (اختياري)">
          <Input ltr value={f.nameEn} onChange={(e) => setF({ ...f, nameEn: e.target.value })} maxLength={100} />
        </Field>
        {!zone && (
          <Field label="الفرع اللي العينات بترجعله">
            <Select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nameAr}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="رسوم الزيارة" hint="بتتضاف على فاتورة الطلب لما يتسجل من الزيارة">
          <Input ltr inputMode="decimal" value={f.travelFee} onChange={(e) => setF({ ...f, travelFee: e.target.value })} required />
        </Field>
        <Field label="مدة الميعاد (دقيقة)">
          <Input ltr inputMode="numeric" value={f.slotMinutes} onChange={(e) => setF({ ...f, slotMinutes: e.target.value })} />
        </Field>
        <Field label="زيارات في نفس الميعاد">
          <Input ltr inputMode="numeric" value={f.capacityPerSlot} onChange={(e) => setF({ ...f, capacityPerSlot: e.target.value })} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="الأحياء اللي بتغطيها" hint="حي في كل سطر. بتساعد الاستقبال يختار المنطقة الصح.">
            <Textarea rows={3} value={f.districts} onChange={(e) => setF({ ...f, districts: e.target.value })} />
          </Field>
        </div>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">أيام ومواعيد الزيارات</legend>
        {hours.map((h, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <label className="flex w-24 items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-cobalt" checked={h.on} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} />
              {weekdayLabel[i]}
            </label>
            {h.on && (
              <>
                <Input type="time" aria-label={`${weekdayLabel[i]} من`} className="w-32!" value={h.opensAt} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, opensAt: e.target.value } : x)))} />
                <span className="text-sm text-ink-3">لـ</span>
                <Input type="time" aria-label={`${weekdayLabel[i]} لـ`} className="w-32!" value={h.closesAt} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, closesAt: e.target.value } : x)))} />
              </>
            )}
          </div>
        ))}
      </fieldset>
      {zone && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-cobalt" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
          المنطقة شغالة وبتظهر للحجز
        </label>
      )}
      {problems.length > 0 && f.nameAr && <p className="text-xs text-crit">{problems[0]}</p>}
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          رجوع
        </Button>
        <Button tone="primary" busy={save.isPending} disabled={problems.length > 0}>
          احفظ المنطقة
        </Button>
      </div>
    </form>
  );
}

function CollectorForm({ collector, zones, onDone, onCancel }: { collector?: Collector; zones: Zone[]; onDone: (m: Collector) => void; onCancel: () => void }) {
  const candidates = useQuery({
    queryKey: ["collectors", "candidates"],
    queryFn: () => labApi.get<{ items: { id: string; fullNameAr: string; phone: string | null }[] }>("/v1/home-collection/collectors/candidates"),
    enabled: !collector,
  });
  const [userId, setUserId] = useState("");
  const [zoneIds, setZoneIds] = useState<string[]>(collector?.zones.map((z) => z.id) ?? []);
  const [max, setMax] = useState(String(collector?.maxVisitsPerDay ?? 8));
  const [vehicle, setVehicle] = useState(collector?.vehicleType ?? "");
  const [available, setAvailable] = useState(collector?.isAvailable ?? true);
  const maxOk = INT.test(max) && Number(max) >= 1 && Number(max) <= 100;
  const save = useLabMutation(() => {
    const body = { zoneIds, maxVisitsPerDay: Number(max), vehicleType: vehicle.trim() || null };
    return collector ? labApi.put<Collector>(`/v1/home-collection/collectors/${collector.id}`, { ...body, isAvailable: available }) : labApi.post<Collector>("/v1/home-collection/collectors", { ...body, userId });
  }, onDone);
  // zones the collector already covers stay listed even if a zone was stopped
  const shown = [...zones, ...(collector?.zones.filter((z) => !zones.some((x) => x.id === z.id)) ?? [])] as { id: string; nameAr: string }[];

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      {collector ? (
        <p className="font-medium">{collector.user.fullNameAr}</p>
      ) : (
        <Field label="الموظف" hint="لازم يكون عنده صلاحية سحب العينات عشان يشوف زياراته من موبايله.">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)} required>
            <option value="">{candidates.isPending ? "جاري التحميل…" : "اختار الموظف"}</option>
            {candidates.data?.items.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullNameAr}
                {u.phone ? ` (${u.phone})` : ""}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <fieldset>
        <legend className="mb-1 text-sm font-medium">المناطق اللي بيغطيها</legend>
        <div className="grid grid-cols-2 gap-2">
          {shown.map((z) => (
            <label key={z.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-cobalt"
                checked={zoneIds.includes(z.id)}
                onChange={(e) => setZoneIds(e.target.checked ? [...zoneIds, z.id] : zoneIds.filter((x) => x !== z.id))}
              />
              {z.nameAr}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="أقصى عدد زيارات في اليوم">
          <Input ltr inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} />
        </Field>
        <Field label="وسيلة المواصلات (اختياري)">
          <Input value={vehicle} onChange={(e) => setVehicle(e.target.value)} maxLength={60} placeholder="موتوسيكل، عربية…" />
        </Field>
      </div>
      {collector && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-cobalt" checked={available} onChange={(e) => setAvailable(e.target.checked)} />
          متاح لاستلام زيارات
        </label>
      )}
      {save.isError && <Notice>{errorText(save.error)}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          رجوع
        </Button>
        <Button tone="primary" busy={save.isPending} disabled={(!collector && !userId) || zoneIds.length === 0 || !maxOk}>
          احفظ المندوب
        </Button>
      </div>
    </form>
  );
}
