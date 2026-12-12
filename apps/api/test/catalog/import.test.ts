import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import type { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

/** A spreadsheet file as Excel writes it: cells with the separator, quotes or line breaks are quoted. */
const csv = (rows: string[][], sep = ',') =>
  rows.map((r) => r.map((c) => (/[",;\t\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(sep)).join('\r\n');
const utf8Bom = (text: string) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
/** Arabic Windows code page, built from the platform's own decoder so the test does not carry a table. */
const cp1256 = (() => {
  const dec = new TextDecoder('windows-1256');
  const byChar = new Map<string, number>();
  for (let b = 255; b >= 0; b--) byChar.set(dec.decode(Uint8Array.of(b)), b);
  return (text: string) =>
    Buffer.from(
      [...text].map((ch) => {
        const b = byChar.get(ch);
        if (b === undefined) throw new Error(`not in windows-1256: ${ch}`);
        return b;
      }),
    );
})();

const HEAD = ['النوع', 'الكود', 'الاسم بالعربي', 'الاسم بالإنجليزي', 'السعر', 'القسم', 'نوع العينة', 'الأنبوبة', 'نوع النتيجة', 'الوحدة', 'وقت النتيجة بالساعات', 'ساعات الصيام', 'يتحجز أونلاين', 'شغال'];
/** One row by column name; the rest left empty. */
const row = (cells: Partial<Record<(typeof HEAD)[number] | string, string>>, head: string[] = HEAD) => head.map((h) => cells[h] ?? '');

describe('catalog import: tests and prices from a CSV file', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let glu: string;
  let tsh: string;
  let lipid: string;

  const send = (c: HostClient, path: string, body: Buffer | string, name = 'catalog.csv') =>
    c.post(path, typeof body === 'string' ? utf8Bom(body) : body, { 'Content-Type': 'text/csv', 'X-File-Name': encodeURIComponent(name) });
  const preview = (c: HostClient, body: Buffer | string) => send(c, '/api/v1/catalog/import/preview', body);
  const apply = (c: HostClient, body: Buffer | string, fingerprint: string, reason?: string) =>
    send(c, `/api/v1/catalog/import?${new URLSearchParams({ fingerprint, ...(reason ? { reason } : {}) })}`, body);
  const testByCode = async (c: HostClient, code: string) => {
    const list = (await c.get(`/api/v1/catalog/tests?q=${code}`)).body as { id: string; code: string }[];
    const hit = list.find((x) => x.code === code);
    return hit ? ((await c.get(`/api/v1/catalog/tests/${hit.id}`)).body as Record<string, unknown> & { id: string }) : null;
  };

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    for (const [path, body] of [
      ['categories', { code: 'CHEM', nameAr: 'كيمياء', nameEn: 'Chemistry' }],
      ['categories', { code: 'HEM', nameAr: 'دم', nameEn: 'Hematology' }],
      ['specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' }],
      ['container-types', { code: 'RED', nameAr: 'أنبوبة حمرا', nameEn: 'Red tube', capColor: 'red' }],
    ] as const) {
      const r = await s.owner.post(`/api/v1/catalog/${path}`, body);
      if (r.status !== 201) throw new Error(`${path}: ${JSON.stringify(r.body)}`);
    }
    const mk = async (code: string, nameAr: string, price: string) => {
      const r = await s.owner.post('/api/v1/catalog/tests', { code, nameAr, nameEn: `${code} test`, turnaroundHours: 4, price });
      if (r.status !== 201) throw new Error(`test: ${JSON.stringify(r.body)}`);
      return r.body.id as string;
    };
    glu = await mk('GLU', 'سكر صائم', '80');
    tsh = await mk('TSH', 'هرمون الغدة', '150');
    const chol = await mk('CHOL', 'كوليسترول', '60');
    const tg = await mk('TG', 'دهون ثلاثية', '70');
    await mk('0101', 'تحليل بكود أرقام', '20');
    lipid = (await s.owner.post('/api/v1/catalog/packages', { code: 'LIPID', nameAr: 'باقة الدهون', nameEn: 'Lipid profile', testIds: [chol, tg], price: '110' })).body.id;
  });
  afterAll(() => t.close());

  it('reads what Excel saves: UTF-8 with a BOM, Arabic Windows with semicolons, UTF-16 with tabs, and quoted cells', async () => {
    // Arabic-Indic digits exist in Unicode files only; the Windows code page has Latin ones
    const rows = (price: string) => [HEAD, row({ الكود: 'k', 'الاسم بالعربي': 'بوتاسيوم', 'الاسم بالإنجليزي': 'Potassium, "serum"\nlevel', السعر: price, 'وقت النتيجة بالساعات': '4' })];
    const asUtf8 = await preview(s.owner, csv(rows('٤٥')));
    expect(asUtf8.status).toBe(200);
    expect(asUtf8.body).toMatchObject({ fileName: 'catalog.csv', encoding: 'utf-8', delimiter: ',', ignored: [], summary: { rows: 1, create: 1, update: 0, unchanged: 0, errors: 0 } });
    expect(asUtf8.body.rows[0]).toMatchObject({ line: 2, kind: 'TEST', code: 'K', name: 'بوتاسيوم', action: 'CREATE', errors: [] });
    expect(asUtf8.body.rows[0].changes).toContainEqual({ field: 'price', label: 'السعر', from: null, to: '45.00' });

    const asWindows = await preview(s.owner, cp1256(csv(rows('45'), ';')));
    expect(asWindows.body).toMatchObject({ encoding: 'windows-1256', delimiter: ';', summary: { create: 1, errors: 0 } });
    expect(asWindows.body.rows[0]).toMatchObject({ code: 'K', name: 'بوتاسيوم' });
    const asUnicode = await preview(s.owner, utf16(csv(rows('٤٥'), '\t')));
    expect(asUnicode.body).toMatchObject({ encoding: 'utf-16le', delimiter: '\t', summary: { create: 1, errors: 0 } });
    expect(asUnicode.body.rows[0].name).toBe('بوتاسيوم');
    // the same plan whatever the file looked like
    expect(asWindows.body.fingerprint).toBe(asUtf8.body.fingerprint);
    expect(asUnicode.body.fingerprint).toBe(asUtf8.body.fingerprint);

    // headers are matched loosely (spelling, case, English names)
    const loose = await preview(s.owner, csv([['Code', 'الاسم بالعربى', 'English Name', 'price', 'TAT'], ['k', 'بوتاسيوم', 'Potassium', '45', '4']]));
    expect(loose.body).toMatchObject({ summary: { create: 1, errors: 0 } });

    // prices as people type them; anything that could be read two ways is an error, never a guess
    const prices = await preview(s.owner, csv([['الكود', 'السعر'], ['GLU', '95 ج.م'], ['TSH', 'EGP 1,250.5'], ['CHOL', '.5'], ['TG', '1.234,50'], ['0101', '-20']]));
    const priceOf = (code: string) => prices.body.rows.find((r: { code: string }) => r.code === code);
    expect(priceOf('GLU').changes).toEqual([{ field: 'price', label: 'السعر', from: '80.00', to: '95.00' }]);
    expect(priceOf('TSH').changes).toEqual([{ field: 'price', label: 'السعر', from: '150.00', to: '1250.50' }]);
    expect(priceOf('CHOL').changes).toEqual([{ field: 'price', label: 'السعر', from: '60.00', to: '0.50' }]);
    expect(priceOf('TG').errors).toEqual(['السعر «1.234,50» مش رقم صحيح. اكتبه رقم بس، زي 150 أو 150.50.']);
    expect(priceOf('0101').errors).toEqual(['السعر مينفعش يكون بالسالب.']);

    const xlsx = await preview(s.owner, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]));
    expect(xlsx.status).toBe(400);
    expect(xlsx.body.error).toMatchObject({ code: 'IMPORT_FILE_INVALID' });
    expect(xlsx.body.error.message).toContain('CSV UTF-8');
    expect((await s.owner.post('/api/v1/catalog/import/preview', { rows: [] })).body.error.code).toBe('IMPORT_FILE_INVALID');
    expect((await preview(s.owner, csv([['الاسم', 'السعر'], ['سكر', '10']]))).body.error.message).toContain('عمود «الكود»');
    expect((await preview(s.owner, csv([['الكود', 'سعر فرع المريخ'], ['GLU', '10']]))).body.error.message).toContain('مفيش فرع');
    expect((await preview(s.owner, csv([['الكود', 'السعر', 'Price'], ['GLU', '10', '11']]))).body.error.message).toContain('متكرر');
    expect((await preview(s.owner, 'الكود,الاسم\r\n"GLU,سكر\r\n')).body.error.code).toBe('IMPORT_FILE_INVALID');
  });

  it('shows every new test, every change and every mistake row by row, and writes nothing', async () => {
    const head = [...HEAD, 'سعر فرع A', 'ملاحظات'];
    const file = csv([
      head,
      row({ النوع: 'تحليل', الكود: 'cbc', 'الاسم بالعربي': 'صورة دم كاملة', 'الاسم بالإنجليزي': 'Complete blood count', السعر: '١٢٥', القسم: 'دم', 'نوع النتيجة': 'رقم', 'وقت النتيجة بالساعات': '٢٤', 'يتحجز أونلاين': 'نعم', 'سعر فرع A': '140', ملاحظات: 'أي حاجة' }, head),
      row({ الكود: 'GLU', السعر: '95.50 ج.م', 'نوع العينة': 'SERUM', الأنبوبة: 'أنبوبة حمرا', الوحدة: 'mg/dL', 'ساعات الصيام': '8' }, head),
      row({ الكود: 'TSH', السعر: '150' }, head),
      row({ النوع: 'باقة', الكود: 'LIPID', السعر: '120' }, head),
      row({ الكود: 'NEW1', 'الاسم بالعربي': 'تحليل ناقص', السعر: '50' }, head),
      row({ الكود: 'BAD CODE!', 'الاسم بالعربي': 'كود غلط', 'الاسم بالإنجليزي': 'Bad', السعر: '10', 'وقت النتيجة بالساعات': '4' }, head),
      row({ الكود: 'K1', 'الاسم بالعربي': 'بوتاسيوم', 'الاسم بالإنجليزي': 'Potassium', السعر: 'خمسين', القسم: 'كيمياء', 'وقت النتيجة بالساعات': '4' }, head),
      row({ الكود: 'K2', 'الاسم بالعربي': 'صوديوم', 'الاسم بالإنجليزي': 'Sodium', السعر: '30', القسم: 'قسم مش موجود', 'وقت النتيجة بالساعات': '4' }, head),
      row({ الكود: 'DUP', 'الاسم بالعربي': 'مكرر', 'الاسم بالإنجليزي': 'Twice', السعر: '10', 'وقت النتيجة بالساعات': '4' }, head),
      row({ الكود: 'dup', 'الاسم بالعربي': 'مكرر', 'الاسم بالإنجليزي': 'Twice', السعر: '10', 'وقت النتيجة بالساعات': '4' }, head),
      row({ النوع: 'باقة', الكود: 'NOPE', السعر: '10' }, head),
      row({ الكود: 'CALC', 'الاسم بالعربي': 'محسوب', 'الاسم بالإنجليزي': 'Calculated', السعر: '10', 'نوع النتيجة': 'محسوب', 'وقت النتيجة بالساعات': '4' }, head),
      row({ الكود: '101', 'الاسم بالعربي': 'كود من غير أصفار', 'الاسم بالإنجليزي': 'Lost zeros', السعر: '20', 'وقت النتيجة بالساعات': '4' }, head),
      row({}, head),
    ]);
    const r = await preview(s.owner, file);
    expect(r.status).toBe(200);
    expect(r.body.ignored).toEqual(['ملاحظات']);
    expect(r.body.columns).toContainEqual({ header: 'سعر فرع A', label: 'سعر فرع A' });
    expect(r.body.summary).toEqual({ rows: 13, create: 2, update: 2, unchanged: 1, errors: 8, priceChanges: 2 });
    expect(r.body.needsReason).toBe(true);
    const at = (line: number) => r.body.rows.find((x: { line: number }) => x.line === line);

    expect(at(2)).toMatchObject({ code: 'CBC', name: 'صورة دم كاملة', action: 'CREATE', errors: [] });
    expect(at(2).changes).toEqual(
      expect.arrayContaining([
        { field: 'price', label: 'السعر', from: null, to: '125.00' },
        { field: 'category', label: 'القسم', from: null, to: 'دم' },
        { field: 'turnaroundHours', label: 'وقت النتيجة بالساعات', from: null, to: '24' },
        expect.objectContaining({ label: 'سعر فرع A', from: null, to: '140.00' }),
      ]),
    );
    expect(at(3)).toMatchObject({ code: 'GLU', name: 'سكر صائم', action: 'UPDATE' });
    expect(at(3).changes).toEqual([
      { field: 'price', label: 'السعر', from: '80.00', to: '95.50' },
      { field: 'specimen', label: 'نوع العينة', from: null, to: 'سيرم' },
      { field: 'container', label: 'الأنبوبة', from: null, to: 'أنبوبة حمرا' },
      { field: 'unit', label: 'الوحدة', from: null, to: 'mg/dL' },
      { field: 'fastingHours', label: 'ساعات الصيام', from: '0', to: '8' },
    ]);
    expect(at(4)).toMatchObject({ code: 'TSH', action: 'UNCHANGED', changes: [] });
    expect(at(5)).toMatchObject({ kind: 'PACKAGE', code: 'LIPID', action: 'UPDATE', changes: [{ field: 'price', label: 'السعر', from: '110.00', to: '120.00' }] });
    expect(at(6)).toMatchObject({ action: 'ERROR', errors: ['تحليل جديد، ناقصه: الاسم بالإنجليزي، وقت النتيجة بالساعات.'] });
    expect(at(7).errors[0]).toContain('الكود «BAD CODE!» مش مقبول');
    expect(at(8).errors).toEqual(['السعر «خمسين» مش رقم صحيح. اكتبه رقم بس، زي 150 أو 150.50.']);
    expect(at(9).errors[0]).toContain('قسم «قسم مش موجود» مش موجود');
    expect(at(10).errors).toEqual(['الكود ده متكرر في الملف (سطر 11).']);
    expect(at(11).errors).toEqual(['الكود ده متكرر في الملف (سطر 10).']);
    expect(at(12).errors[0]).toContain('مفيش باقة بالكود ده');
    expect(at(13).errors).toEqual(['التحليل المحسوب بيتضاف من «إضافة تحليل» عشان معادلته.']);
    expect(at(14)).toMatchObject({ code: '101', action: 'CREATE' });
    expect(at(14).warnings[0]).toContain('0101');

    // a preview changes nothing
    expect(await testByCode(s.owner, 'CBC')).toBeNull();
    expect((await testByCode(s.owner, 'GLU'))!.price).toBe('80.00');
    expect((await s.owner.post(`/api/v1/catalog/import?fingerprint=${r.body.fingerprint}&reason=x`, {})).body.error.code).toBe('IMPORT_FILE_INVALID');
    const refused = await apply(s.owner, file, r.body.fingerprint, 'أسعار جديدة');
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('IMPORT_HAS_ERRORS');
    expect(await testByCode(s.owner, 'CBC')).toBeNull();
  });

  it('applies a clean file exactly as reviewed, in one go, with price history and an audit entry', async () => {
    const head = [...HEAD, 'سعر فرع (فرع A)'];
    const file = csv([
      head,
      row({ الكود: 'CBC', 'الاسم بالعربي': 'صورة دم كاملة', 'الاسم بالإنجليزي': 'Complete blood count', السعر: '125', القسم: 'HEM', 'وقت النتيجة بالساعات': '24', 'سعر فرع (فرع A)': '140' }, head),
      row({ الكود: 'GLU', السعر: '95.50', 'نوع العينة': 'سيرم', الوحدة: 'mg/dL', 'ساعات الصيام': '8', 'سعر فرع (فرع A)': '90' }, head),
      row({ الكود: 'TSH', 'الاسم بالإنجليزي': 'Thyroid stimulating hormone' }, head),
      row({ الكود: 'LIPID', السعر: '120', شغال: 'نعم' }, head),
    ]);
    const p = await preview(s.owner, file);
    expect(p.body.summary).toEqual({ rows: 4, create: 1, update: 3, unchanged: 0, errors: 0, priceChanges: 3 });

    expect((await apply(s.owner, file, p.body.fingerprint)).body.error.code).toBe('REASON_REQUIRED');
    expect((await apply(s.owner, file, '0'.repeat(64), 'أسعار السنة الجديدة')).body.error.code).toBe('IMPORT_STALE');
    const done = await apply(s.owner, file, p.body.fingerprint, 'أسعار السنة الجديدة');
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ created: 1, updated: 3, unchanged: 0, priceChanges: 3 });

    const cbc = (await testByCode(s.owner, 'CBC'))!;
    expect(cbc).toMatchObject({ nameAr: 'صورة دم كاملة', nameEn: 'Complete blood count', slug: 'complete-blood-count-cbc', price: '125.00', turnaroundHours: 24, fastingHours: 0, resultType: 'NUMERIC', isActive: true, isOrderableOnline: true });
    expect(cbc.branches).toEqual([{ branchId: s.branchA, isAvailable: true, priceOverride: '140.00' }]);
    expect((cbc.priceHistory as { reason: string; newPrice: string; branchId: string | null }[]).map((h) => [h.reason, h.newPrice, h.branchId]).sort()).toEqual(
      [['سعر أول إضافة (من ملف)', '125.00', null], ['سعر خاص بالفرع (من ملف)', '140.00', s.branchA]].sort(),
    );
    const g = (await testByCode(s.owner, 'GLU'))!;
    expect(g).toMatchObject({ price: '95.50', defaultUnit: 'mg/dL', fastingHours: 8 });
    expect(g.branches).toEqual([{ branchId: s.branchA, isAvailable: true, priceOverride: '90.00' }]);
    expect((g.priceHistory as { reason: string; oldPrice: string | null; newPrice: string }[]).filter((h) => h.reason === 'أسعار السنة الجديدة').map((h) => [h.oldPrice, h.newPrice]).sort()).toEqual([
      ['80.00', '95.50'],
      [null, '90.00'],
    ].sort());
    expect((await testByCode(s.owner, 'TSH'))!).toMatchObject({ nameEn: 'Thyroid stimulating hormone', slug: 'thyroid-stimulating-hormone-tsh', price: '150.00' });
    const pkgs = (await s.owner.get('/api/v1/catalog/packages')).body as { id: string; price: string }[];
    expect(pkgs.find((x) => x.id === lipid)!.price).toBe('120.00');

    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'catalog.import' }, orderBy: { at: 'desc' } });
    expect(log).toMatchObject({ entityType: 'TestCatalog', metadata: { fileName: 'catalog.csv', reason: 'أسعار السنة الجديدة', created: 1, updated: 3, priceChanges: 3 } });
    expect((log!.metadata as { changes: { code: string }[] }).changes.map((c) => c.code)).toEqual(['CBC', 'GLU', 'TSH', 'LIPID']);
    expect(await t.platformDb.priceHistory.count({ where: { tenantId: s.lab.id, packageId: lipid, reason: 'أسعار السنة الجديدة', oldPrice: '110', newPrice: '120' } })).toBe(1);

    // sending the same file again does nothing twice: the reviewed plan no longer matches
    expect((await apply(s.owner, file, p.body.fingerprint, 'أسعار السنة الجديدة')).body.error.code).toBe('IMPORT_STALE');
    expect((await preview(s.owner, file)).body.summary).toMatchObject({ create: 0, update: 0, unchanged: 4, errors: 0, priceChanges: 0 });
  });

  it('refuses a reviewed file when the catalog changed in the meantime', async () => {
    const file = csv([HEAD, row({ الكود: 'TSH', السعر: '160' }), row({ الكود: 'FT4', 'الاسم بالعربي': 'هرمون حر', 'الاسم بالإنجليزي': 'Free T4', السعر: '140', 'وقت النتيجة بالساعات': '6' })]);
    const p = await preview(s.owner, file);
    expect(p.body.summary).toMatchObject({ create: 1, update: 1, errors: 0 });
    expect((await s.owner.post(`/api/v1/catalog/tests/${tsh}/price`, { price: '155', reason: 'تعديل من الشاشة' })).status).toBe(201);
    const stale = await apply(s.owner, file, p.body.fingerprint, 'أسعار');
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('IMPORT_STALE');
    expect(await testByCode(s.owner, 'FT4')).toBeNull();
    expect((await testByCode(s.owner, 'TSH'))!.price).toBe('155.00');
  });

  it('keeps the same permissions as editing by hand: prices need the pricing permission, branch prices in that branch', async () => {
    const reader = (await staffWith(t, s, { permissions: ['catalog.read'] })).c;
    expect((await preview(reader, csv([HEAD, row({ الكود: 'GLU', السعر: '1' })]))).body.error.code).toBe('PERMISSION_DENIED');
    expect((await reader.get('/api/v1/catalog/import/export')).status).toBe(200);

    const editor = (await staffWith(t, s, { permissions: ['catalog.read', 'catalog.update'] })).c;
    const p = await preview(
      editor,
      csv([HEAD, row({ الكود: 'GLU', السعر: '99' }), row({ الكود: 'NEWX', 'الاسم بالعربي': 'جديد', 'الاسم بالإنجليزي': 'New', السعر: '10', 'وقت النتيجة بالساعات': '4' })]),
    );
    expect(p.body.rows.map((x: { errors: string[] }) => x.errors)).toEqual([['تغيير السعر محتاج صلاحية تعديل الأسعار.'], ['إضافة تحليل بسعره محتاج صلاحية تعديل الأسعار.']]);
    // names are fine, and need no reason
    const rename = csv([HEAD, row({ الكود: 'GLU', 'الاسم بالعربي': 'سكر صايم' })]);
    const rp = await preview(editor, rename);
    expect(rp.body).toMatchObject({ needsReason: false, summary: { update: 1, errors: 0 } });
    expect((await apply(editor, rename, rp.body.fingerprint)).body).toEqual({ created: 0, updated: 1, unchanged: 0, priceChanges: 0 });
    expect((await testByCode(s.owner, 'GLU'))!.nameAr).toBe('سكر صايم');

    // pricing held in branch A only: the lab-wide price is allowed as by hand, branch B's price is not
    const local = (await staffWith(t, s, { permissions: ['catalog.read', 'catalog.update', 'catalog.pricing'], branchScoped: true, branchIds: [s.branchA] })).c;
    const head = [...HEAD, 'سعر فرع A', 'سعر فرع B'];
    const lp = await preview(local, csv([head, row({ الكود: 'TSH', السعر: '151', 'سعر فرع A': '152', 'سعر فرع B': '153' }, head)]));
    expect(lp.body.rows[0]).toMatchObject({ action: 'ERROR', errors: ['سعر فرع B محتاج صلاحية تعديل الأسعار في الفرع ده.'] });
    const onlyA = csv([head, row({ الكود: 'TSH', السعر: '151', 'سعر فرع A': '152' }, head)]);
    const ap = await preview(local, onlyA);
    expect(ap.body.summary).toMatchObject({ update: 1, errors: 0, priceChanges: 2 });
    expect((await apply(local, onlyA, ap.body.fingerprint, 'عرض الفرع')).body).toEqual({ created: 0, updated: 1, unchanged: 0, priceChanges: 2 });
    expect((await testByCode(s.owner, 'TSH'))!).toMatchObject({ price: '151.00', branches: [{ branchId: s.branchA, isAvailable: true, priceOverride: '152.00' }] });
  });

  it('never reaches another lab: codes, categories and branches are the uploading lab’s own', async () => {
    const file = csv([HEAD, row({ الكود: 'GLU', 'الاسم بالعربي': 'سكر', 'الاسم بالإنجليزي': 'Glucose', السعر: '70', القسم: 'كيمياء', 'وقت النتيجة بالساعات': '2' })]);
    const p = await preview(other.owner, file);
    expect(p.body.rows[0].errors[0]).toContain('قسم «كيمياء» مش موجود');
    expect((await preview(other.owner, csv([['الكود', `سعر فرع ${s.branchA}`], ['GLU', '10']]))).body.error.code).toBe('IMPORT_FILE_INVALID');

    const clean = csv([HEAD, row({ الكود: 'GLU', 'الاسم بالعربي': 'سكر', 'الاسم بالإنجليزي': 'Glucose', السعر: '70', 'وقت النتيجة بالساعات': '2' })]);
    const cp = await preview(other.owner, clean);
    expect(cp.body.rows[0]).toMatchObject({ code: 'GLU', action: 'CREATE' });
    expect((await apply(other.owner, clean, cp.body.fingerprint)).body).toMatchObject({ created: 1 });
    expect((await testByCode(other.owner, 'GLU'))!.price).toBe('70.00');
    expect((await testByCode(s.owner, 'GLU'))!.price).toBe('95.50');
    expect((await s.owner.get(`/api/v1/catalog/tests/${(await testByCode(other.owner, 'GLU'))!.id}`)).status).toBe(404);
  });

  it('exports the catalog in the same format, and importing the export back changes nothing', async () => {
    // a result type cannot change once approved ranges exist
    const reviewer = (await staffWith(t, s, { permissions: ['catalog.read', 'catalog.ranges.edit', 'catalog.ranges.approve'] })).c;
    const d = await s.owner.post(`/api/v1/catalog/tests/${glu}/ranges`, { unit: 'mg/dL', low: '70', high: '100' });
    expect((await reviewer.post(`/api/v1/catalog/ranges/${d.body.id}/approve`)).status).toBe(200);
    const locked = await preview(s.owner, csv([HEAD, row({ الكود: 'GLU', 'نوع النتيجة': 'نص' })]));
    expect(locked.body.rows[0].errors).toEqual(['التحليل عليه قيم مرجعية معتمدة، فنوع نتيجته مينفعش يتغير من الملف.']);

    const e = await s.owner.get('/api/v1/catalog/import/export');
    expect(e.status).toBe(200);
    expect(e.body.headers).toEqual([...HEAD, 'سعر فرع A', 'سعر فرع B']);
    const byCode = new Map((e.body.rows as string[][]).map((r) => [r[1], r]));
    expect(byCode.get('CBC')).toEqual(['تحليل', 'CBC', 'صورة دم كاملة', 'Complete blood count', '125.00', 'دم', '', '', 'رقم', '', '24', '0', 'نعم', 'نعم', '140.00', '']);
    expect(byCode.get('GLU')!.slice(0, 7)).toEqual(['تحليل', 'GLU', 'سكر صايم', 'GLU test', '95.50', '', 'سيرم']);
    expect(byCode.get('LIPID')).toEqual(['باقة', 'LIPID', 'باقة الدهون', 'Lipid profile', '120.00', '', '', '', '', '', '', '', 'نعم', 'نعم', '', '']);

    const back = await preview(s.owner, csv([e.body.headers, ...e.body.rows]));
    expect(back.body.summary).toMatchObject({ create: 0, update: 0, errors: 0, priceChanges: 0 });
    expect(back.body.summary.unchanged).toBe(e.body.rows.length);

    const empty = await other.owner.get('/api/v1/catalog/import/export');
    expect(empty.body.headers).toEqual([...HEAD, 'سعر فرع A', 'سعر فرع B']);
    expect(empty.body.rows.map((r: string[]) => r[1])).toEqual(['GLU']);
  });
});
