"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/api";

export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : "حصلت مشكلة. جرب تاني.");

/** Mutation that refreshes every console view a platform action can change. */
export function useConsoleMutation<V>(fn: (v: V) => Promise<unknown>, after?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all(["tenant", "tenants", "overview", "invoices", "plans", "billing-settings"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      after?.();
    },
  });
}

export function Item({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-ink-3">{k}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}
