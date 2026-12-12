import { createHash } from 'node:crypto';
import { AppError } from '../../common/app-error.js';
import { money } from '../../common/money.js';
import type { TenantClient } from '../../database/tenant-db.service.js';
import { type Access, can } from '../../rbac/rbac.service.js';
import { Code, slugOf } from '../shared.js';
import { cleanCell, decodeCsv, type Delimiter, detectDelimiter, type Encoding, headerKey, latinDigits, parseCsv } from './csv.js';

type Field = 'kind' | 'code' | 'nameAr' | 'nameEn' | 'price' | 'category' | 'specimen' | 'container' | 'resultType' | 'unit' | 'turnaroundHours' | 'fastingHours' | 'online' | 'active';
type Kind = 'TEST' | 'PACKAGE';
type ResultType = 'NUMERIC' | 'TEXT' | 'OPTION' | 'CALCULATED';

/** The columns the import reads, in the order the export writes them. The label is what the export writes; aliases are also understood. */
export const COLUMNS: { field: Field; label: string; aliases: string[] }[] = [
  { field: 'kind', label: 'النوع', aliases: ['type', 'kind'] },
  { field: 'code', label: 'الكود', aliases: ['كود', 'كود التحليل', 'code', 'test code'] },
  { field: 'nameAr', label: 'الاسم بالعربي', aliases: ['الاسم', 'اسم التحليل', 'الاسم عربي', 'name ar', 'arabic name', 'name arabic'] },
  { field: 'nameEn', label: 'الاسم بالإنجليزي', aliases: ['الاسم انجليزي', 'name en', 'english name', 'name english', 'name'] },
  { field: 'price', label: 'السعر', aliases: ['سعر', 'السعر الأساسي', 'price', 'base price'] },
  { field: 'category', label: 'القسم', aliases: ['قسم', 'category', 'section', 'department'] },
  { field: 'specimen', label: 'نوع العينة', aliases: ['العينة', 'عينة', 'specimen', 'specimen type', 'sample', 'sample type'] },
  { field: 'container', label: 'الأنبوبة', aliases: ['أنبوبة', 'container', 'container type', 'tube'] },
  { field: 'resultType', label: 'نوع النتيجة', aliases: ['result type'] },
  { field: 'unit', label: 'الوحدة', aliases: ['وحدة', 'unit'] },
  { field: 'turnaroundHours', label: 'وقت النتيجة بالساعات', aliases: ['وقت النتيجة', 'turnaround', 'turnaround hours', 'tat', 'tat hours'] },
  { field: 'fastingHours', label: 'ساعات الصيام', aliases: ['الصيام', 'صيام', 'fasting', 'fasting hours'] },
  { field: 'online', label: 'يتحجز أونلاين', aliases: ['أونلاين', 'حجز أونلاين', 'online', 'orderable online', 'online booking'] },
  { field: 'active', label: 'شغال', aliases: ['نشط', 'مفعل', 'active', 'is active'] },
];
const FIELD_OF = new Map<string, Field>(COLUMNS.flatMap((c) => [c.label, ...c.aliases].map((h) => [headerKey(h), c.field] as const)));
const LABEL = Object.fromEntries(COLUMNS.map((c) => [c.field, c.label])) as Record<Field, string>;
/** Columns that describe how a test is done; a package row leaves them empty. */
const TEST_ONLY: Field[] = ['category', 'specimen', 'container', 'resultType', 'unit', 'turnaroundHours', 'fastingHours'];

export const RESULT_TYPE_LABEL: Record<ResultType, string> = { NUMERIC: 'رقم', TEXT: 'نص', OPTION: 'اختيار', CALCULATED: 'محسوب' };
const words = <T>(value: T, ...ws: string[]) => ws.map((w) => [headerKey(w), value] as const);
const RESULT_TYPES = new Map<string, ResultType>([
  ...words<ResultType>('NUMERIC', 'رقم', 'رقمي', 'numeric', 'number'),
  ...words<ResultType>('TEXT', 'نص', 'نصي', 'text'),
  ...words<ResultType>('OPTION', 'اختيار', 'اختيار من قايمة', 'اختيار من قائمة', 'option', 'options', 'choice'),
  ...words<ResultType>('CALCULATED', 'محسوب', 'محسوب من تحاليل تانية', 'calculated', 'calc', 'formula'),
]);
const KINDS = new Map<string, Kind>([...words<Kind>('TEST', 'تحليل', 'test'), ...words<Kind>('PACKAGE', 'باقة', 'باقه', 'package', 'panel', 'profile', 'بروفايل')]);
const YES = new Set(['نعم', 'آه', 'أيوه', 'أيوة', 'yes', 'y', 'true', '1', 'صح'].map(headerKey));
const NO = new Set(['لا', 'لأ', 'no', 'n', 'false', '0', 'غلط'].map(headerKey));
const yesNo = (v: boolean) => (v ? 'نعم' : 'لا');

export interface Change {
  field: string;
  label: string;
  from: string | null;
  to: string | null;
}
export interface PlanRow {
  line: number;
  kind: Kind;
  code: string;
  name: string | null;
  action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'ERROR';
  changes: Change[];
  errors: string[];
  warnings: string[];
}
interface BranchPrice {
  branchId: string;
  from: string | null;
  to: string;
}
export type Op =
  | { kind: 'TEST'; action: 'CREATE'; code: string; data: Record<string, unknown>; price: string; branches: BranchPrice[] }
  | { kind: 'TEST'; action: 'UPDATE'; id: string; code: string; data: Record<string, unknown>; price: { from: string; to: string } | null; branches: BranchPrice[] }
  | { kind: 'PACKAGE'; action: 'UPDATE'; id: string; code: string; data: Record<string, unknown>; price: { from: string; to: string } | null };

export interface Plan {
  fileName: string | null;
  encoding: Encoding;
  delimiter: Delimiter;
  columns: { header: string; label: string | null }[];
  ignored: string[];
  summary: { rows: number; create: number; update: number; unchanged: number; errors: number; priceChanges: number };
  rows: PlanRow[];
  needsReason: boolean;
  fingerprint: string;
  ops: Op[];
}

class CellError extends Error {}
const fail = (message: string): never => {
  throw new CellError(message);
};
const fileError = (message: string): never => {
  throw AppError.badRequest('IMPORT_FILE_INVALID', message);
};

function moneyCell(raw: string, label: string): string {
  let v = latinDigits(raw).replace(/[\s‎‏؜]/g, '');
  if (/^-|-$|^\(.*\)$/.test(v)) fail(`${label} مينفعش يكون بالسالب.`);
  v = v.replace(/^\D*?(?=\.?\d)/, '').replace(/\D+$/, ''); // a currency written next to the number
  if (v.startsWith('.')) v = `0${v}`; // «.50» is half a pound, not fifty
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(v)) v = v.replace(/,/g, '');
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(v)) fail(`${label} «${raw}» مش رقم صحيح. اكتبه رقم بس، زي 150 أو 150.50.`);
  return money(v);
}

function intCell(raw: string, label: string, min: number, max: number): number {
  const v = latinDigits(raw).replace(/\s/g, '');
  if (!/^\d{1,5}(\.0+)?$/.test(v)) fail(`${label} لازم يكون رقم صحيح.`);
  const n = Number.parseInt(v, 10);
  if (n < min || n > max) fail(`${label} لازم يكون من ${min} لـ ${max}.`);
  return n;
}

function boolCell(raw: string, label: string): boolean {
  const k = headerKey(latinDigits(raw));
  if (YES.has(k)) return true;
  if (NO.has(k)) return false;
  return fail(`${label}: اكتب «نعم» أو «لا».`);
}

function textCell(raw: string, label: string, min: number, max: number): string {
  const v = raw.replace(/\s+/g, ' ');
  if (v.length < min) fail(`${label} لازم يكون ${min} حروف على الأقل.`);
  if (v.length > max) fail(`${label} أطول من ${max} حرف.`);
  return v;
}

interface Named {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
}

/** Finds a category, specimen type or container by its code or either name. */
function finder<T extends Named>(items: T[], what: string) {
  const byKey = new Map<string, T[]>();
  for (const it of items) {
    for (const k of new Set([headerKey(it.code), headerKey(it.nameAr), headerKey(it.nameEn)])) {
      if (k) byKey.set(k, [...(byKey.get(k) ?? []), it]);
    }
  }
  return (raw: string): T => {
    const exact = items.find((it) => it.code.toUpperCase() === raw.toUpperCase());
    if (exact) return exact;
    const hits = byKey.get(headerKey(raw)) ?? [];
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) return fail(`فيه أكتر من ${what} بالاسم «${raw}». اكتب الكود بتاعه بدل الاسم.`);
    return fail(`${what} «${raw}» مش موجود. ضيفه من «الأقسام والعينات والأنابيب» الأول، أو سيب الخانة فاضية.`);
  };
}

/** «سعر فرع الشمال», «سعر الفرع الرئيسي», «سعر فرع مدينة نصر»: the word «فرع» once, whatever the branch is called. */
const branchPrice = (name: string) => (/^(ال)?فرع\s/.test(name.trim()) ? `سعر ${name.trim()}` : `سعر فرع ${name.trim()}`);

/** A branch named in a column header: by code or name, with or without the word «فرع». */
const branchKeys = (s: string) => {
  const k = headerKey(s);
  return [k, k.replace(/^(ال)?فرع /, '')];
};

/** Everything the plan compares against, read once. */
async function current(db: TenantClient) {
  const tests = await db.test.findMany({
    select: {
      id: true, code: true, nameAr: true, nameEn: true, price: true, categoryId: true, specimenTypeId: true, containerTypeId: true, resultType: true,
      defaultUnit: true, turnaroundHours: true, fastingHours: true, isOrderableOnline: true, isActive: true,
      _count: { select: { testReferenceRanges: { where: { status: 'APPROVED' } } } },
    },
  });
  const overrides = await db.testBranchAvailability.findMany({ where: { priceOverride: { not: null } }, select: { testId: true, branchId: true, priceOverride: true } });
  const packages = await db.testPackage.findMany({ select: { id: true, code: true, nameAr: true, nameEn: true, price: true, isOrderableOnline: true, isActive: true } });
  const categories = await db.testCategory.findMany({ select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true } });
  const specimens = await db.specimenType.findMany({ select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true } });
  const containers = await db.containerType.findMany({ select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true } });
  const branches = await db.branch.findMany({ orderBy: { createdAt: 'asc' }, select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true } });
  return { tests, overrides, packages, categories, specimens, containers, branches };
}

/**
 * What importing this file would do to the catalog, row by row. Matching is by code: a new code adds a test, a known
 * one updates only the cells that are filled and differ. Nothing is ever deleted, and tests missing from the file stay
 * as they are. The fingerprint covers every change and the current values it replaces, so applying can refuse a plan
 * that is no longer what the user reviewed.
 */
export async function buildPlan(db: TenantClient, a: Access, bytes: Buffer, fileName: string | null): Promise<Plan> {
  const { text, encoding } = decodeCsv(bytes);
  const delimiter = detectDelimiter(text);
  const records = parseCsv(text, delimiter);
  const headerAt = records.findIndex((r) => r.some((c) => cleanCell(c)));
  if (headerAt < 0) fileError('الملف فاضي.');
  const header = records[headerAt]!;
  const cur = await current(db);

  // ---- columns
  const fieldAt = new Map<Field, number>();
  const branchCols: { index: number; branch: (typeof cur.branches)[number] }[] = [];
  const columns: Plan['columns'] = [];
  const ignored: string[] = [];
  header.forEach((h, index) => {
    const text = cleanCell(h).replace(/^﻿/, '');
    if (!text) return;
    const k = headerKey(text);
    const field = FIELD_OF.get(k);
    if (field) {
      if (fieldAt.has(field)) fileError(`عمود «${LABEL[field]}» متكرر في الملف.`);
      fieldAt.set(field, index);
      columns.push({ header: text, label: LABEL[field] });
      return;
    }
    const m = /^سعر (?:ال)?فرع (.+)$/.exec(k) ?? /^(?:branch price|price branch) (.+)$/.exec(k);
    if (m) {
      const want = new Set(branchKeys(m[1]!));
      const hits = cur.branches.filter((b) => [b.code, b.nameAr, b.nameEn].some((x) => branchKeys(x).some((v) => want.has(v))));
      if (!hits.length) fileError(`عمود «${text}»: مفيش فرع بالاسم أو الكود ده.`);
      if (hits.length > 1) fileError(`عمود «${text}»: فيه أكتر من فرع بالاسم ده. اكتب كود الفرع.`);
      const branch = hits[0]!;
      if (branchCols.some((c) => c.branch.id === branch.id)) fileError(`${branchPrice(branch.nameAr)} متكرر في الملف.`);
      branchCols.push({ index, branch });
      columns.push({ header: text, label: branchPrice(branch.nameAr) });
      return;
    }
    ignored.push(text);
    columns.push({ header: text, label: null });
  });
  if (!fieldAt.has('code')) fileError('الملف لازم يكون فيه عمود «الكود»، وأول سطر فيه لازم يكون أسماء الأعمدة.');

  const testByCode = new Map(cur.tests.map((t) => [t.code, t]));
  const packageByCode = new Map(cur.packages.map((x) => [x.code, x]));
  const overrideOf = new Map(cur.overrides.map((o) => [`${o.testId}:${o.branchId}`, money(o.priceOverride!.toString())]));
  const findCategory = finder(cur.categories, 'قسم');
  const findSpecimen = finder(cur.specimens, 'نوع عينة');
  const findContainer = finder(cur.containers, 'أنبوبة');
  const nameOf = (items: Named[], id: string | null) => (id ? (items.find((x) => x.id === id)?.nameAr ?? null) : null);
  const numericCodes = cur.tests.filter((t) => /^\d+$/.test(t.code));

  const rows: (PlanRow & { op?: Op })[] = [];
  for (let i = headerAt + 1; i < records.length; i++) {
    const r = records[i]!;
    const cell = (index: number | undefined) => (index === undefined ? '' : cleanCell(r[index]));
    if (![...fieldAt.values(), ...branchCols.map((c) => c.index)].some((idx) => cell(idx))) continue;
    const val = (f: Field) => cell(fieldAt.get(f));
    const errors: string[] = [];
    const warnings: string[] = [];
    const take = <T>(fn: () => T): T | undefined => {
      try {
        return fn();
      } catch (e) {
        if (e instanceof CellError) {
          errors.push(e.message);
          return undefined;
        }
        throw e;
      }
    };
    const row = { line: i + 1, errors, warnings, changes: [] as Change[] };

    const rawCode = val('code');
    const parsedCode = Code.safeParse(rawCode);
    const code = parsedCode.success ? parsedCode.data : rawCode.toUpperCase();
    if (!rawCode) errors.push('الكود فاضي.');
    else if (!parsedCode.success) errors.push(`الكود «${rawCode}» مش مقبول: حروف إنجليزي وأرقام و - أو _، لحد 24 حرف.`);

    let kind: Kind = 'TEST';
    const rawKind = val('kind');
    if (rawKind) {
      const k = KINDS.get(headerKey(rawKind));
      if (k) kind = k;
      else errors.push('النوع لازم يكون «تحليل» أو «باقة».');
    } else if (testByCode.has(code) && packageByCode.has(code)) {
      errors.push('الكود ده بتاع تحليل وباقة مع بعض. اكتب في عمود «النوع» تحليل أو باقة.');
    } else if (packageByCode.has(code)) kind = 'PACKAGE';

    const nameAr = take(() => (val('nameAr') ? textCell(val('nameAr'), 'الاسم بالعربي', 2, 160) : undefined));
    const nameEn = take(() => (val('nameEn') ? textCell(val('nameEn'), 'الاسم بالإنجليزي', 2, 160) : undefined));
    const price = take(() => (val('price') ? moneyCell(val('price'), 'السعر') : undefined));
    const online = take(() => (val('online') ? boolCell(val('online'), LABEL.online) : undefined));
    const active = take(() => (val('active') ? boolCell(val('active'), LABEL.active) : undefined));

    if (kind === 'PACKAGE') {
      const p = packageByCode.get(code);
      const skipped = [...TEST_ONLY.filter((f) => val(f)).map((f) => LABEL[f]), ...branchCols.filter((c) => cell(c.index)).map((c) => branchPrice(c.branch.nameAr))];
      if (skipped.length) warnings.push(`الأعمدة دي مش بتتطبق على الباقات واتسابت: ${skipped.join('، ')}.`);
      if (!p) {
        errors.push('مفيش باقة بالكود ده. الباقات الجديدة بتتعمل من صفحة الباقات عشان تختار تحاليلها.');
        rows.push({ ...row, kind, code, name: nameAr ?? null, action: 'ERROR' });
        continue;
      }
      const data: Record<string, unknown> = {};
      const change = (field: Field, from: string | null, to: string | null) => row.changes.push({ field, label: LABEL[field], from, to });
      if (nameAr !== undefined && nameAr !== p.nameAr) (data.nameAr = nameAr), change('nameAr', p.nameAr, nameAr);
      if (nameEn !== undefined && nameEn !== p.nameEn) (data.nameEn = nameEn), (data.slug = slugOf(nameEn, p.code)), change('nameEn', p.nameEn, nameEn);
      let priceOp: { from: string; to: string } | null = null;
      const old = money(p.price.toString());
      if (price !== undefined && price !== old) {
        data.price = price;
        priceOp = { from: old, to: price };
        change('price', old, price);
        if (!can(a, 'catalog.pricing')) errors.push('تغيير السعر محتاج صلاحية تعديل الأسعار.');
      }
      if (online !== undefined && online !== p.isOrderableOnline) (data.isOrderableOnline = online), change('online', yesNo(p.isOrderableOnline), yesNo(online));
      if (active !== undefined && active !== p.isActive) (data.isActive = active), change('active', yesNo(p.isActive), yesNo(active));
      rows.push({
        ...row,
        kind,
        code,
        name: nameAr ?? p.nameAr,
        action: errors.length ? 'ERROR' : row.changes.length ? 'UPDATE' : 'UNCHANGED',
        ...(row.changes.length ? { op: { kind: 'PACKAGE', action: 'UPDATE', id: p.id, code, data, price: priceOp } as Op } : {}),
      });
      continue;
    }

    const category = take(() => (val('category') ? findCategory(val('category')) : undefined));
    const specimen = take(() => (val('specimen') ? findSpecimen(val('specimen')) : undefined));
    const container = take(() => (val('container') ? findContainer(val('container')) : undefined));
    const resultType = take(() => (val('resultType') ? (RESULT_TYPES.get(headerKey(val('resultType'))) ?? fail('نوع النتيجة لازم يكون رقم أو نص أو اختيار.')) : undefined));
    const unit = take(() => (val('unit') ? textCell(val('unit'), 'الوحدة', 1, 40) : undefined));
    const tat = take(() => (val('turnaroundHours') ? intCell(val('turnaroundHours'), 'وقت النتيجة', 1, 2160) : undefined));
    const fasting = take(() => (val('fastingHours') ? intCell(val('fastingHours'), 'ساعات الصيام', 0, 72) : undefined));
    const branchPrices = branchCols.flatMap((c) => {
      const raw = cell(c.index);
      const to = raw ? take(() => moneyCell(raw, branchPrice(c.branch.nameAr))) : undefined;
      return to === undefined ? [] : [{ branch: c.branch, to }];
    });
    for (const [x, what] of [[category, 'القسم'], [specimen, 'نوع العينة'], [container, 'الأنبوبة']] as const) {
      if (x && !x.isActive) warnings.push(`${what} «${x.nameAr}» موقوف.`);
    }
    const branchAllowed = (branchId: string) => can(a, 'catalog.update', branchId) && can(a, 'catalog.pricing', branchId);

    const t = testByCode.get(code);
    if (!t) {
      const missing = [
        !val('nameAr') && LABEL.nameAr,
        !val('nameEn') && LABEL.nameEn,
        !val('price') && LABEL.price,
        !val('turnaroundHours') && LABEL.turnaroundHours,
      ].filter(Boolean);
      if (missing.length) errors.push(`تحليل جديد، ناقصه: ${missing.join('، ')}.`);
      if (resultType === 'CALCULATED') errors.push('التحليل المحسوب بيتضاف من «إضافة تحليل» عشان معادلته.');
      if (!can(a, 'catalog.pricing')) errors.push('إضافة تحليل بسعره محتاج صلاحية تعديل الأسعار.');
      for (const b of branchPrices) if (!branchAllowed(b.branch.id)) errors.push(`${branchPrice(b.branch.nameAr)} محتاج صلاحية تعديل الأسعار في الفرع ده.`);
      if (/^\d+$/.test(code)) {
        const twin = numericCodes.find((x) => x.code !== code && x.code.replace(/^0+/, '') === code.replace(/^0+/, ''));
        if (twin) warnings.push(`فيه تحليل كوده ${twin.code}. لو Excel شال الأصفار اللي في أول الكود، صلّحها عشان ميتعملش تحليل مكرر.`);
      }
      const set = (field: string, label: string, to: string | null) => to !== null && row.changes.push({ field, label, from: null, to });
      set('price', LABEL.price, price ?? null);
      set('category', LABEL.category, category?.nameAr ?? null);
      set('specimen', LABEL.specimen, specimen?.nameAr ?? null);
      set('container', LABEL.container, container?.nameAr ?? null);
      set('resultType', LABEL.resultType, RESULT_TYPE_LABEL[resultType ?? 'NUMERIC']);
      set('unit', LABEL.unit, unit ?? null);
      set('turnaroundHours', LABEL.turnaroundHours, tat === undefined ? null : String(tat));
      if (fasting) set('fastingHours', LABEL.fastingHours, String(fasting));
      if (online === false) set('online', LABEL.online, yesNo(false));
      if (active === false) set('active', LABEL.active, yesNo(false));
      for (const b of branchPrices) set(`branch:${b.branch.id}`, branchPrice(b.branch.nameAr), b.to);
      const ok = !errors.length;
      rows.push({
        ...row,
        kind,
        code,
        name: nameAr ?? null,
        action: ok ? 'CREATE' : 'ERROR',
        ...(ok
          ? {
              op: {
                kind: 'TEST',
                action: 'CREATE',
                code,
                data: {
                  code, slug: slugOf(nameEn!, code), nameAr, nameEn, price, categoryId: category?.id ?? null, specimenTypeId: specimen?.id ?? null,
                  containerTypeId: container?.id ?? null, resultType: resultType ?? 'NUMERIC', defaultUnit: unit ?? null, turnaroundHours: tat,
                  fastingHours: fasting ?? 0, isOrderableOnline: online ?? true, isActive: active ?? true,
                },
                price: price!,
                branches: branchPrices.map((b) => ({ branchId: b.branch.id, from: null, to: b.to })),
              } as Op,
            }
          : {}),
      });
      continue;
    }

    const data: Record<string, unknown> = {};
    const change = (field: string, label: string, from: string | null, to: string | null) => row.changes.push({ field, label, from, to });
    if (nameAr !== undefined && nameAr !== t.nameAr) (data.nameAr = nameAr), change('nameAr', LABEL.nameAr, t.nameAr, nameAr);
    if (nameEn !== undefined && nameEn !== t.nameEn) (data.nameEn = nameEn), (data.slug = slugOf(nameEn, t.code)), change('nameEn', LABEL.nameEn, t.nameEn, nameEn);
    let priceOp: { from: string; to: string } | null = null;
    const old = money(t.price.toString());
    if (price !== undefined && price !== old) {
      data.price = price;
      priceOp = { from: old, to: price };
      change('price', LABEL.price, old, price);
      if (!can(a, 'catalog.pricing')) errors.push('تغيير السعر محتاج صلاحية تعديل الأسعار.');
    }
    if (category && category.id !== t.categoryId) (data.categoryId = category.id), change('category', LABEL.category, nameOf(cur.categories, t.categoryId), category.nameAr);
    if (specimen && specimen.id !== t.specimenTypeId) (data.specimenTypeId = specimen.id), change('specimen', LABEL.specimen, nameOf(cur.specimens, t.specimenTypeId), specimen.nameAr);
    if (container && container.id !== t.containerTypeId) (data.containerTypeId = container.id), change('container', LABEL.container, nameOf(cur.containers, t.containerTypeId), container.nameAr);
    if (resultType && resultType !== t.resultType) {
      if (resultType === 'CALCULATED') errors.push('تحويل التحليل لمحسوب بيتعمل من صفحة التحليل عشان المعادلة.');
      else if (t._count.testReferenceRanges) errors.push('التحليل عليه قيم مرجعية معتمدة، فنوع نتيجته مينفعش يتغير من الملف.');
      data.resultType = resultType;
      change('resultType', LABEL.resultType, RESULT_TYPE_LABEL[t.resultType], RESULT_TYPE_LABEL[resultType]);
    }
    if (unit !== undefined && unit !== t.defaultUnit) (data.defaultUnit = unit), change('unit', LABEL.unit, t.defaultUnit, unit);
    if (tat !== undefined && tat !== t.turnaroundHours) (data.turnaroundHours = tat), change('turnaroundHours', LABEL.turnaroundHours, String(t.turnaroundHours), String(tat));
    if (fasting !== undefined && fasting !== t.fastingHours) (data.fastingHours = fasting), change('fastingHours', LABEL.fastingHours, String(t.fastingHours), String(fasting));
    if (online !== undefined && online !== t.isOrderableOnline) (data.isOrderableOnline = online), change('online', LABEL.online, yesNo(t.isOrderableOnline), yesNo(online));
    if (active !== undefined && active !== t.isActive) (data.isActive = active), change('active', LABEL.active, yesNo(t.isActive), yesNo(active));
    const branches: BranchPrice[] = [];
    for (const b of branchPrices) {
      const from = overrideOf.get(`${t.id}:${b.branch.id}`) ?? null;
      if (from === b.to) continue;
      branches.push({ branchId: b.branch.id, from, to: b.to });
      change(`branch:${b.branch.id}`, branchPrice(b.branch.nameAr), from, b.to);
      if (!branchAllowed(b.branch.id)) errors.push(`${branchPrice(b.branch.nameAr)} محتاج صلاحية تعديل الأسعار في الفرع ده.`);
    }
    rows.push({
      ...row,
      kind,
      code,
      name: nameAr ?? t.nameAr,
      action: errors.length ? 'ERROR' : row.changes.length ? 'UPDATE' : 'UNCHANGED',
      ...(row.changes.length ? { op: { kind: 'TEST', action: 'UPDATE', id: t.id, code, data, price: priceOp, branches } as Op } : {}),
    });
  }

  // the same code twice in one file: neither row is applied
  const byKey = new Map<string, typeof rows>();
  for (const r of rows) if (r.code) byKey.set(`${r.kind}:${r.code}`, [...(byKey.get(`${r.kind}:${r.code}`) ?? []), r]);
  for (const same of byKey.values()) {
    if (same.length < 2) continue;
    for (const r of same) {
      const others = same.filter((x) => x !== r).map((x) => x.line);
      r.errors.push(`الكود ده متكرر في الملف (سطر ${others.join(' و ')}).`);
    }
  }
  for (const r of rows) {
    if (r.errors.length) {
      r.action = 'ERROR';
      delete r.op;
    }
  }

  const ops = rows.flatMap((r) => (r.op ? [r.op] : []));
  const priceChanges = ops.reduce((n, o) => n + (o.action === 'UPDATE' ? (o.price ? 1 : 0) + (o.kind === 'TEST' ? o.branches.length : 0) : 0), 0);
  const count = (x: PlanRow['action']) => rows.filter((r) => r.action === x).length;
  return {
    fileName,
    encoding,
    delimiter,
    columns,
    ignored,
    summary: { rows: rows.length, create: count('CREATE'), update: count('UPDATE'), unchanged: count('UNCHANGED'), errors: count('ERROR'), priceChanges },
    rows: rows.map(({ op: _op, ...r }) => r),
    needsReason: priceChanges > 0,
    fingerprint: createHash('sha256').update(JSON.stringify(ops)).digest('hex'),
    ops,
  };
}

/** The catalog in the import's own format, so a lab can edit it in a spreadsheet and import it back. */
export async function exportCatalog(db: TenantClient): Promise<{ headers: string[]; rows: string[][] }> {
  const cur = await current(db);
  const branches = cur.branches.filter((b) => b.isActive);
  const perBranch = branches.length > 1;
  // a name is written when it identifies one item; otherwise the code is
  const label = (items: Named[], id: string | null) => {
    const it = id ? items.find((x) => x.id === id) : undefined;
    if (!it) return '';
    return items.filter((x) => headerKey(x.nameAr) === headerKey(it.nameAr)).length > 1 ? it.code : it.nameAr;
  };
  const overrideOf = new Map(cur.overrides.map((o) => [`${o.testId}:${o.branchId}`, money(o.priceOverride!.toString())]));
  const headers = [...COLUMNS.map((c) => c.label), ...(perBranch ? branches.map((b) => branchPrice(label(cur.branches, b.id))) : [])];
  const byName = <T extends { nameEn: string; code: string }>(x: T[]) => [...x].sort((p, q) => p.nameEn.localeCompare(q.nameEn) || p.code.localeCompare(q.code));
  const rows = [
    ...byName(cur.tests).map((t) => [
      'تحليل', t.code, t.nameAr, t.nameEn, money(t.price.toString()), label(cur.categories, t.categoryId), label(cur.specimens, t.specimenTypeId),
      label(cur.containers, t.containerTypeId), RESULT_TYPE_LABEL[t.resultType], t.defaultUnit ?? '', String(t.turnaroundHours), String(t.fastingHours),
      yesNo(t.isOrderableOnline), yesNo(t.isActive), ...(perBranch ? branches.map((b) => overrideOf.get(`${t.id}:${b.id}`) ?? '') : []),
    ]),
    ...byName(cur.packages).map((x) => [
      'باقة', x.code, x.nameAr, x.nameEn, money(x.price.toString()), '', '', '', '', '', '', '', yesNo(x.isOrderableOnline), yesNo(x.isActive),
      ...(perBranch ? branches.map(() => '') : []),
    ]),
  ];
  return { headers, rows };
}
