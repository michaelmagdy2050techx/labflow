"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Notice, Panel } from "@/components/ui";
import { useLab } from "../../../context";
import { can } from "../../../model";
import { PoForm, PURCHASE } from "../po-form";

export default function NewPurchaseOrder() {
  const c = useLab();
  const router = useRouter();
  if (!c.branches.some((b) => b.isActive && can(c.access, PURCHASE, b.id))) return <Notice>مش مسموحلك تعمل أوامر شراء في أي فرع.</Notice>;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div>
        <Link href="/purchase-orders" className="text-sm text-ink-3 hover:underline">
          أوامر الشراء
        </Link>
        <h1 className="text-xl font-bold">أمر شراء جديد</h1>
        <p className="text-sm text-ink-2">بيتحفظ كمسودة. بعد ما تبعته للاعتماد، حد تاني غيرك يعتمده قبل ما يتبعت للمورد.</p>
      </div>
      <Panel>
        <div className="p-4">
          <PoForm onDone={(po) => router.push(`/purchase-orders/${po.id}`)} onCancel={() => router.push("/purchase-orders")} />
        </div>
      </Panel>
    </div>
  );
}
