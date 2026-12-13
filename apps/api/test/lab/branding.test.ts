import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contrastWithWhite } from '../../src/branding/branding.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { HostClient } from '../helpers/http.js';
import { seedLab, type SeededLab, staffWith } from '../helpers/lab.js';

const png = (tag: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`logo body ${tag}`)]);

describe('lab branding: logo, colour, report footer', () => {
  let t: TestApp;
  let s: SeededLab;
  let other: SeededLab;
  let anon: HostClient;
  const profile = async (c: HostClient = anon) => (await c.get('/api/v1/public/tenant')).body.branding as { primaryColor: string | null; logoUrl: string | null } | null;

  beforeAll(async () => {
    t = await createTestApp();
    s = await seedLab(t);
    other = await seedLab(t);
    anon = new HostClient(t.app, s.lab.host);
  });
  afterAll(async () => t?.close());

  it('starts with no colour and no logo: the app keeps its own look', async () => {
    const b = await profile();
    expect(b?.primaryColor ?? null).toBeNull();
    expect(b?.logoUrl ?? null).toBeNull();
    expect((await anon.get('/api/v1/public/tenant/logo')).status).toBe(404);
    expect((await s.owner.get('/api/v1/lab/branding')).body).toEqual({ primaryColor: null, reportFooterAr: null, logo: null });
  });

  it('takes a colour dark enough for white text, and the lab\'s own report footer', async () => {
    expect(contrastWithWhite('#ffffff')).toBeCloseTo(1);
    const light = await s.owner.put('/api/v1/lab/branding', { primaryColor: '#22C55E', reportFooterAr: null });
    expect(light.status).toBe(400);
    expect(JSON.stringify(light.body)).toContain('أغمق');
    expect((await s.owner.put('/api/v1/lab/branding', { primaryColor: 'teal', reportFooterAr: null })).status).toBe(400);
    expect((await s.owner.put('/api/v1/lab/branding', { primaryColor: '#0F766E', reportFooterAr: 'x'.repeat(301) })).status).toBe(400);
    expect((await s.owner.put('/api/v1/lab/branding', { primaryColor: '#0F766E', reportFooterAr: '1\n2\n3\n4\n5' })).status).toBe(400);
    expect((await s.owner.put('/api/v1/lab/branding', { primaryColor: '#0F766E', reportFooterAr: null, showPoweredBy: false })).status).toBe(400);

    const ok = await s.owner.put('/api/v1/lab/branding', { primaryColor: '#0F766E', reportFooterAr: '  مواعيد العمل من 8 الصبح لـ 10 بالليل  \nخط ساخن 19000' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ primaryColor: '#0f766e', reportFooterAr: 'مواعيد العمل من 8 الصبح لـ 10 بالليل\nخط ساخن 19000' });
    expect((await profile())?.primaryColor).toBe('#0f766e');
    // the other lab is untouched
    expect((await profile(new HostClient(t.app, other.lab.host)))?.primaryColor ?? null).toBeNull();
    const log = await t.platformDb.auditLog.findFirst({ where: { tenantId: s.lab.id, action: 'settings.branding' }, orderBy: { at: 'desc' } });
    expect(log?.metadata).toMatchObject({ primaryColor: { from: null, to: '#0f766e' }, footerChanged: true });
  });

  it('stores the logo encrypted, serves it publicly, and replaces or removes it', async () => {
    expect((await s.owner.put('/api/v1/lab/branding/logo', Buffer.from('%PDF-1.4 not a logo'), { 'Content-Type': 'application/pdf' })).body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    expect((await s.owner.put('/api/v1/lab/branding/logo', Buffer.from('<svg/>'), { 'Content-Type': 'image/png' })).body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    const big = Buffer.concat([png('big'), Buffer.alloc(1024 * 1024)]);
    expect((await s.owner.put('/api/v1/lab/branding/logo', big, { 'Content-Type': 'image/png' })).body.error.code).toBe('FILE_TOO_LARGE');

    const up = await s.owner.put('/api/v1/lab/branding/logo', png('one'), { 'Content-Type': 'image/png', 'X-File-Name': 'logo.png' });
    expect(up.status).toBe(200);
    expect(up.body.logo).toMatchObject({ fileName: 'logo.png', mime: 'image/png' });
    const first = (await profile())!.logoUrl!;
    expect(first).toMatch(/^\/api\/v1\/public\/tenant\/logo\?v=/);
    const served = await anon.download(first);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect(served.body.equals(png('one'))).toBe(true);
    const file = await t.platformDb.storedFile.findFirstOrThrow({ where: { tenantId: s.lab.id, purpose: 'TENANT_LOGO' } });
    expect(file.encIv).toBeTruthy();

    // a new logo is a new address, and the old file is retired
    await s.owner.put('/api/v1/lab/branding/logo', png('two'), { 'Content-Type': 'image/png' });
    const second = (await profile())!.logoUrl!;
    expect(second).not.toBe(first);
    expect((await anon.download(second)).body.equals(png('two'))).toBe(true);
    expect((await t.platformDb.storedFile.findUniqueOrThrow({ where: { id: file.id } })).deletedAt).not.toBeNull();
    // another lab's host never serves this lab's logo
    expect((await new HostClient(t.app, other.lab.host).get('/api/v1/public/tenant/logo')).status).toBe(404);

    const gone = await s.owner.delete('/api/v1/lab/branding/logo');
    expect(gone.body.logo).toBeNull();
    expect((await profile())?.logoUrl).toBeNull();
    expect((await anon.get('/api/v1/public/tenant/logo')).status).toBe(404);
  });

  it('only someone with the branding permission for the whole lab changes it', async () => {
    const reception = (await staffWith(t, s, { roleKeys: ['RECEPTION'] })).c;
    expect((await reception.get('/api/v1/lab/branding')).status).toBe(403);
    expect((await reception.put('/api/v1/lab/branding', { primaryColor: null, reportFooterAr: null })).status).toBe(403);
    expect((await reception.put('/api/v1/lab/branding/logo', png('x'), { 'Content-Type': 'image/png' })).status).toBe(403);
    const branchManager = (await staffWith(t, s, { permissions: ['settings.branding'], branchScoped: true, branchIds: [s.branchA] })).c;
    expect((await branchManager.put('/api/v1/lab/branding', { primaryColor: null, reportFooterAr: null })).body.error.code).toBe('OUT_OF_SCOPE');
    expect((await anon.put('/api/v1/lab/branding', { primaryColor: null, reportFooterAr: null })).status).toBe(401);
  });
});
