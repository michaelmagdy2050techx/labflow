"use client";

import { useQuery } from "@tanstack/react-query";
import { TubeCap } from "@/components/lab";
import { ApiError } from "@/lib/api";
import { labApi } from "../../context";
import { capColorLabel, type Category, type Container, type Lookup } from "../../model";

export const useCategories = () => useQuery({ queryKey: ["catalog", "categories"], queryFn: () => labApi.get<Category[]>("/v1/catalog/categories") });
export const useSpecimens = () => useQuery({ queryKey: ["catalog", "specimens"], queryFn: () => labApi.get<Lookup[]>("/v1/catalog/specimen-types") });
export const useContainers = () => useQuery({ queryKey: ["catalog", "containers"], queryFn: () => labApi.get<Container[]>("/v1/catalog/container-types") });

export function ContainerName({ c }: { c: Container | undefined }) {
  if (!c) return <span className="text-ink-3">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      {c.capColor && <TubeCap cap={c.capColor} title={capColorLabel[c.capColor]} />}
      {c.nameAr}
    </span>
  );
}

/** First validation issue whose path is one of the form's fields, for setError. */
export function fieldIssue<K extends string>(err: unknown, fields: readonly K[]): { field: K; message: string } | null {
  if (!(err instanceof ApiError)) return null;
  if (err.code === "CODE_TAKEN" && fields.includes("code" as K)) return { field: "code" as K, message: err.message };
  if (err.code !== "VALIDATION_ERROR" || !Array.isArray(err.details)) return null;
  for (const i of err.details as { path: string; message: string }[]) if (fields.includes(i.path as K)) return { field: i.path as K, message: i.message };
  return null;
}

/** Money as typed in a form: digits with up to two decimals. */
export const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;

/** Exact money arithmetic on the API's decimal strings ("150.5" → 15050n). */
export function piastres(v: string): bigint {
  const [i = "0", f = ""] = v.split(".");
  return BigInt(i) * 100n + BigInt((f + "00").slice(0, 2));
}
export const fromPiastres = (p: bigint) => `${p / 100n}.${(p % 100n).toString().padStart(2, "0")}`;
