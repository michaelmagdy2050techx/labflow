"use client";

import { useState } from "react";
import { Button, Field, Input, Notice, Textarea } from "@/components/ui";
import { errorText, labApi, useLabMutation } from "../../context";
import type { Supplier } from "../../model";

type Fields = { name: string; phone: string; email: string; taxNumber: string; address: string };

/** Add or edit a supplier. Empty optional fields are saved as empty. */
export function SupplierForm({ s, onDone, onCancel }: { s?: Supplier; onDone: (s: Supplier) => void; onCancel: () => void }) {
  const [f, setF] = useState<Fields>({ name: s?.name ?? "", phone: s?.phone ?? "", email: s?.email ?? "", taxNumber: s?.taxNumber ?? "", address: s?.address ?? "" });
  const save = useLabMutation(
    (b: Fields) => {
      const body = { name: b.name.trim(), phone: b.phone.trim() || null, email: b.email.trim() || null, taxNumber: b.taxNumber.trim() || null, address: b.address.trim() || null };
      return s ? labApi.patch<Supplier>(`/v1/suppliers/${s.id}`, body) : labApi.post<Supplier>("/v1/suppliers", body);
    },
    onDone,
  );
  const set = (k: keyof Fields) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(f);
      }}
    >
      <div className="sm:col-span-2">
        <Field label="اسم المورد">
          <Input value={f.name} maxLength={120} onChange={set("name")} />
        </Field>
      </div>
      <Field label="التليفون" hint="اختياري">
        <Input ltr inputMode="tel" value={f.phone} maxLength={20} onChange={set("phone")} />
      </Field>
      <Field label="الإيميل" hint="اختياري">
        <Input ltr type="email" value={f.email} maxLength={120} onChange={set("email")} />
      </Field>
      <Field label="الرقم الضريبي" hint="اختياري">
        <Input ltr value={f.taxNumber} maxLength={40} onChange={set("taxNumber")} />
      </Field>
      <div className="sm:col-span-2">
        <Field label="العنوان" hint="اختياري">
          <Textarea value={f.address} maxLength={300} onChange={set("address")} />
        </Field>
      </div>
      {save.isError && (
        <div className="sm:col-span-2">
          <Notice>{errorText(save.error)}</Notice>
        </div>
      )}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button type="button" onClick={onCancel}>
          إلغاء
        </Button>
        <Button tone="primary" busy={save.isPending} disabled={!f.name.trim()}>
          {s ? "احفظ" : "ضيف المورد"}
        </Button>
      </div>
    </form>
  );
}
