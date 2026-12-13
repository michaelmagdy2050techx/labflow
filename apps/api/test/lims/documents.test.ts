import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';
import { outbox } from '../helpers/registration.js';

type SheetResult = { id: string; currentVersion: number; test: { id: string } };

/** The text of every page, letters folded back from their joined forms, plus the page count. */
async function pdfText(bytes: Buffer): Promise<{ pages: number; text: string }> {
  const doc = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, isEvalSupported: false }).promise;
  const parts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    parts.push(c.items.map((x) => ('str' in x ? x.str : '')).join(' '));
  }
  const pages = doc.numPages;
  await doc.destroy();
  return { pages, text: parts.join('\n').normalize('NFKC') };
}
const json = (b: Buffer) => JSON.parse(b.toString('utf8')) as { error: { code: string } };
const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)?.[1] ?? null;
const linkIn = (text: string) => /#t=([\w.-]+)/.exec(text)?.[1] ?? null;

describe('report PDF and tube labels', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let reception: HostClient;
  let tech: HostClient;
  let reviewer: HostClient;
  let receptionB: HostClient;
  let glu: string;
  let cbc: string;
  let phone = 0;

  const newPatient = async (extra: Record<string, unknown> = {}) =>
    (await s.owner.post('/api/v1/patients', {
      fullNameAr: 'منى فاروق عبد الحميد', sex: 'FEMALE', birthDate: '1988-04-11', phone: `0112${String(Date.now() + phone++).slice(-7)}`, ...extra,
    })).body.id as string;

  /** An order with glucose (and a blood count tube when asked), released unless asked not to. */
  const order = async (patientId: string, value: string, o: { release?: boolean; tubes?: 1 | 2 } = {}) => {
    const items = [{ testId: glu }, ...(o.tubes === 2 ? [{ testId: cbc }] : [])];
    const id = (await s.owner.post('/api/v1/orders', { patientId, branchId: s.branchA, items })).body.id as string;
    const specimens = (await reception.post(`/api/v1/orders/${id}/specimens/generate`)).body.specimens as { id: string; barcode: string }[];
    for (const sp of specimens) {
      expect((await reception.post(`/api/v1/specimens/${sp.id}/collect`)).status).toBe(200);
      expect((await tech.post('/api/v1/specimens/receive', { barcode: sp.barcode, branchId: s.branchA })).status).toBe(200);
    }
    const rows = (await tech.get(`/api/v1/orders/${id}/results`)).body.results as SheetResult[];
    const r = rows.find((x) => x.test.id === glu)!;
    expect((await tech.put(`/api/v1/results/${r.id}`, { value, version: 0 })).status).toBe(200);
    expect((await reviewer.post(`/api/v1/results/${r.id}/approve`, { decision: 'APPROVED' })).status).toBe(200);
    if (o.release !== false) expect((await reviewer.post(`/api/v1/orders/${id}/release`, { allowUnpaid: true, notifyPatient: false })).status).toBe(200);
    return { id, specimens, resultId: r.id };
  };

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    await t.platformDb.tenantEntitlementOverride.create({ data: { tenantId: s.lab.id, featureKey: 'module.online_booking', enabled: true, reason: 'test' } });
    reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchA] })).c;
    tech = (await staffWith(t, s, { roleKeys: ['TECHNICIAN'], branchIds: [s.branchA] })).c;
    reviewer = (await staffWith(t, s, { roleKeys: ['AUTHORIZED_REVIEWER'], branchIds: [s.branchA] })).c;
    receptionB = (await staffWith(t, s, { roleKeys: ['RECEPTION'], branchIds: [s.branchB] })).c;
    const serum = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'SERUM', nameAr: 'سيرم', nameEn: 'Serum' })).body.id;
    const blood = (await s.owner.post('/api/v1/catalog/specimen-types', { code: 'WB', nameAr: 'دم كامل', nameEn: 'Whole blood' })).body.id;
    glu = (await s.owner.post('/api/v1/catalog/tests', { code: 'GLU', nameAr: 'سكر صائم', nameEn: 'Fasting glucose', turnaroundHours: 24, price: '50', specimenTypeId: serum, defaultUnit: 'mg/dL', decimals: 0 })).body.id;
    cbc = (await s.owner.post('/api/v1/catalog/tests', { code: 'HB', nameAr: 'هيموجلوبين', nameEn: 'Hemoglobin', turnaroundHours: 24, price: '60', specimenTypeId: blood, defaultUnit: 'g/dL', decimals: 1 })).body.id;
    const range = await s.owner.post(`/api/v1/catalog/tests/${glu}/ranges`, { unit: 'mg/dL', low: '70', high: '100' });
    expect((await reviewer.post(`/api/v1/catalog/ranges/${range.body.id}/approve`)).status).toBe(200);
  }, 60_000);
  afterAll(() => t.close());

  it('makes the released report as a PDF once per version, keeps it encrypted, and gives the same file again', async () => {
    const p = await newPatient({ fullNameAr: 'منى <b>فاروق</b> & عبد الحميد' });
    const { id, resultId } = await order(p, '131');
    const sheet = (await s.owner.get(`/api/v1/orders/${id}/report`)).body as { order: { orderNo: string }; patient: { patientNo: string }; report: { verificationCode: string } };

    const res = await reviewer.download(`/api/v1/orders/${id}/report/pdf`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="report-${sheet.order.orderNo}-v1.pdf"`);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    const { pages, text } = await pdfText(res.body);
    expect(pages).toBe(1);
    for (const v of [sheet.order.orderNo, sheet.patient.patientNo, sheet.report.verificationCode, '131', 'mg/dL', '70 - 100', 'Fasting glucose']) expect(text).toContain(v);
    // the page footer: order number, version, page of pages
    expect(text.replace(/[\s\-\ue000-\uf8ff]/g, '')).toContain(`${sheet.order.orderNo.replace(/-/g, '')}/v11/1`);
    expect(text).toMatch(/\bH\b/);
    // the name is printed as text, never read as markup
    expect(text.replace(/\s/g, '')).toContain('<b>');

    // kept: the same bytes the second time, stored encrypted under the report version
    const again = await s.owner.download(`/api/v1/orders/${id}/report/pdf`);
    expect(again.body.equals(res.body)).toBe(true);
    const rep = await t.platformDb.report.findFirstOrThrow({ where: { tenantId: s.lab.id, orderId: id }, include: { file: true } });
    expect(rep.file).toMatchObject({ purpose: 'RESULT_REPORT', mime: 'application/pdf', uploadedByType: 'STAFF' });
    const onDisk = await readFile(resolve(process.env['FILE_STORAGE_DIR'] ?? './var/files', rep.file!.key));
    expect(onDisk.subarray(0, 5).toString('latin1')).not.toBe('%PDF-');
    const audit = await t.platformDb.auditLog.findMany({ where: { tenantId: s.lab.id, action: 'report.download', entityId: rep.id } });
    expect(audit).toHaveLength(2);

    // an amendment is a new version with its own file
    const r = (await reviewer.get(`/api/v1/orders/${id}/results`)).body.results.find((x: SheetResult) => x.id === resultId) as SheetResult;
    expect((await reviewer.post(`/api/v1/results/${resultId}/amend`, { value: '113', version: r.currentVersion, reason: 'خطأ في النقل', notifyPatient: false })).status).toBe(200);
    const v2 = await reviewer.download(`/api/v1/orders/${id}/report/pdf`);
    expect(v2.headers['content-disposition']).toContain('-v2.pdf');
    const t2 = (await pdfText(v2.body)).text;
    expect(t2).toContain('113');
    expect(t2).not.toContain('131');
    expect(t2.replace(/[\s\-\ue000-\uf8ff]/g, '')).toContain(`${sheet.order.orderNo.replace(/-/g, '')}/v2`);
  }, 60_000);

  it('follows who may see the report, and says when nothing was released', async () => {
    const p = await newPatient();
    const { id } = await order(p, '92');
    const waiting = await order(p, '95', { release: false });

    expect((await reception.download(`/api/v1/orders/${id}/report/pdf`)).status).toBe(200); // reception hands reports over
    expect((await tech.download(`/api/v1/orders/${id}/report/pdf`)).status).toBe(200);
    expect((await receptionB.download(`/api/v1/orders/${id}/report/pdf`)).status).toBe(404); // another branch's order
    expect((await other.owner.download(`/api/v1/orders/${id}/report/pdf`)).status).toBe(404);
    const none = await s.owner.download(`/api/v1/orders/${waiting.id}/report/pdf`);
    expect(none.status).toBe(404);
    expect(json(none.body).error.code).toBe('REPORT_NONE');
    expect((await new HostClient(t.app, s.lab.host).download(`/api/v1/orders/${id}/report/pdf`)).status).toBe(401);
  }, 60_000);

  it('lets the patient download the same file from the portal and from a result link', async () => {
    const email = 'pdf.portal@example.com';
    const p = await newPatient({ email, consents: { resultMessages: true } });
    const stranger = await newPatient();
    const { id } = await order(p, '88');
    const strangers = await order(stranger, '90');
    const staffCopy = await s.owner.download(`/api/v1/orders/${id}/report/pdf`);

    const c = new HostClient(t.app, s.lab.host);
    await t.redis.del(...(await t.redis.keys('rl:portal-*-ip:*')), `rl:portal-code:${s.lab.id}:${email}`);
    const code = await c.post('/api/v1/portal/auth/code', { email });
    const mail = outbox(t).filter((m) => m.to === email).at(-1)!;
    expect((await c.post('/api/v1/portal/auth/verify', { email, verificationId: code.body.verificationId, code: codeIn(mail.text) })).status).toBe(200);
    expect((await c.download(`/api/v1/portal/results/${id}/pdf`)).status).toBe(404); // not linked yet
    const [req] = (await s.owner.get('/api/v1/portal-links?status=PENDING')).body.items.filter((x: { patient: { id: string } }) => x.patient.id === p);
    expect((await s.owner.post(`/api/v1/portal-links/${req.id}/approve`, { relation: 'SELF' })).status).toBe(200);

    const mine = await c.download(`/api/v1/portal/results/${id}/pdf`);
    expect(mine.status).toBe(200);
    expect(mine.body.equals(staffCopy.body)).toBe(true);
    expect((await c.download(`/api/v1/portal/results/${strangers.id}/pdf`)).status).toBe(404);
    expect((await new HostClient(t.app, s.lab.host).download(`/api/v1/portal/results/${id}/pdf`)).status).toBe(401);
    expect(await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'report.download', actorType: 'PATIENT', metadata: { path: ['via'], equals: 'portal' } } })).not.toBeNull();

    // a result link opened with the receipt code
    const receipt = (await s.owner.get(`/api/v1/orders/${id}/access-code`)).body.code as string;
    const token = linkIn((await reception.post(`/api/v1/orders/${id}/result-link`)).body.url)!;
    const patient = new HostClient(t.app, s.lab.host);
    const ok = await patient.post('/api/v1/public/results/verify-receipt', { token, code: receipt });
    expect(ok.status).toBe(200);
    const viaLink = await patient.download('/api/v1/public/results/report/pdf', { token, accessToken: ok.body.accessToken });
    expect(viaLink.status).toBe(200);
    expect(viaLink.body.equals(staffCopy.body)).toBe(true);
    const expired = await patient.download('/api/v1/public/results/report/pdf', { token, accessToken: 'x'.repeat(43) });
    expect(json(expired.body).error.code).toBe('RESULT_ACCESS_EXPIRED');
    const outsider = await new HostClient(t.app, other.lab.host).download('/api/v1/public/results/report/pdf', { token, accessToken: ok.body.accessToken });
    expect(json(outsider.body).error.code).toBe('RESULT_ACCESS_EXPIRED');
  }, 90_000);

  it('prints tube labels as PDF and as ZPL, at the size the lab set', async () => {
    const p = await newPatient();
    const { id, specimens } = await order(p, '99', { tubes: 2, release: false });
    expect(specimens).toHaveLength(2);

    const pdf = await reception.download(`/api/v1/orders/${id}/labels/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const { pages, text } = await pdfText(pdf.body);
    expect(pages).toBe(2);
    for (const sp of specimens) expect(text).toContain(sp.barcode);
    expect(text).toContain('GLU');

    const zpl = await reception.download(`/api/v1/orders/${id}/labels/zpl`);
    expect(zpl.status).toBe(200);
    expect(zpl.headers['content-disposition']).toMatch(/^attachment; filename="labels-.+\.zpl"$/);
    const z = zpl.body.toString('utf8');
    expect(z.match(/\^XA/g)).toHaveLength(2);
    expect(z).toContain('^PW400'); // 50 mm at 203 dpi
    expect(z).toContain('^LL200');
    for (const sp of specimens) expect(z).toContain(`^FD${sp.barcode}^FS`);
    expect(z.match(/\^BCN,/g)).toHaveLength(2);
    expect(z).toMatch(/\^GFA,\d+,\d+,50,[0-9A-F]+\^FS/);
    // the picture has ink on it (the patient's name and the tube details)
    expect(/\^GFA,\d+,\d+,50,([0-9A-F]+)\^FS/.exec(z)![1]).toMatch(/[1-9A-F]/);

    // one tube only, e.g. a reprint
    const one = await reception.download(`/api/v1/orders/${id}/labels/zpl?specimenId=${specimens[1]!.id}`);
    expect(one.body.toString('utf8').match(/\^XA/g)).toHaveLength(1);
    expect(one.body.toString('utf8')).toContain(`^FD${specimens[1]!.barcode}^FS`);

    // the lab's printer: 38 × 25 mm at 300 dpi
    expect((await reception.put('/api/v1/lab/label-settings', { size: '38x25', dpi: 300 })).status).toBe(403);
    expect((await s.owner.put('/api/v1/lab/label-settings', { size: '40x20', dpi: 300 })).status).toBe(400);
    expect((await s.owner.put('/api/v1/lab/label-settings', { size: '38x25', dpi: 300 })).body).toMatchObject({ size: '38x25', dpi: 300 });
    expect((await reception.get('/api/v1/lab/label-settings')).body).toMatchObject({ size: '38x25', dpi: 300 });
    const z300 = (await reception.download(`/api/v1/orders/${id}/labels/zpl`)).body.toString('utf8');
    expect(z300).toContain('^PW449');
    expect(z300).toContain('^LL295');
    expect(z300).toContain('^BY3');

    // a rejected tube gets no label; other branches and labs get nothing
    const reasons = (await s.owner.post('/api/v1/catalog/rejection-reasons/standard')).body as { id: string; requiresRecollection: boolean }[];
    // the blood count tube (the glucose one already carries an approved result)
    const tubes = (await reception.get(`/api/v1/orders/${id}/specimens`)).body.specimens as { id: string; barcode: string; tests: { code: string }[] }[];
    const hb = tubes.find((x) => x.tests.some((y) => y.code === 'HB'))!;
    const reject = await tech.post(`/api/v1/specimens/${hb.id}/reject`, { reasonId: reasons.find((x) => !x.requiresRecollection)?.id ?? reasons[0]!.id, note: 'عينة متكسرة' });
    expect(reject.status).toBe(200);
    const after = (await reception.download(`/api/v1/orders/${id}/labels/zpl`)).body.toString('utf8');
    expect(after).not.toContain(`^FD${hb.barcode}^FS`);
    expect(after.match(/\^XA/g)).toHaveLength(1);
    expect((await receptionB.download(`/api/v1/orders/${id}/labels/pdf`)).status).toBe(404);
    expect((await other.owner.download(`/api/v1/orders/${id}/labels/zpl`)).status).toBe(404);

    const printed = await t.platformDb.auditLog.findMany({ where: { tenantId: s.lab.id, action: 'specimen.labels_print', entityId: id } });
    expect(printed.map((x) => (x.metadata as { format: string }).format).sort()).toEqual(['pdf', 'zpl', 'zpl', 'zpl', 'zpl']);
  }, 90_000);
});
