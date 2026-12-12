import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../auth/guards.js';
import { money } from '../common/money.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TenantDb } from '../database/tenant-db.service.js';
import { EntitlementService, RequireFeature } from '../entitlements/entitlements.service.js';
import { scheduleOf } from '../booking/capacity.js';
import { addDays, labWall } from '../booking/clock.js';
import { onlineSettings } from '../booking/online-settings.js';
import { labClock } from '../finance/numbering.js';
import { day } from '../inventory/stock.js';
import { AppError } from '../common/app-error.js';
import { TenantRoute } from '../tenancy/surface.js';
import { RequestContextStore } from '../tenancy/tenant-context.js';
import { Items, PlaceQuery, placeOf, quoteFor } from './place.js';

const AvailabilityQuery = z.intersection(PlaceQuery, z.object({ date: day }));
const QuoteBody = z.intersection(PlaceQuery, z.object({ items: Items }));

/** Bookings open this long before a slot at the latest, so the lab has time to see them. */
export const LEAD_MINUTES = 30;

/**
 * What anyone can see before signing in, on the lab's own host: branches and areas served, the tests and
 * packages the lab offers online with their prices and preparation, free slots and a price quote.
 * Free slots show only "available or not", never how many people booked.
 */
@Public()
@ApiTags('online-booking')
@TenantRoute()
@RequireFeature('module.online_booking')
@Controller('v1/public/booking')
export class PublicBookingController {
  constructor(
    private readonly db: TenantDb,
    private readonly entitlements: EntitlementService,
  ) {}

  @Get('info')
  async info() {
    const tenantId = RequestContextStore.tenant().id;
    const home = await this.entitlements.isEnabled(tenantId, 'module.home_collection');
    return this.db.read(tenantId, async (db) => {
      const [lab, clock, settings] = await Promise.all([db.tenant.findFirstOrThrow({ select: { nameAr: true, nameEn: true } }), labClock(db), onlineSettings(db)]);
      const branches = await db.branch.findMany({
        where: { isActive: true, branchWorkingHours: { some: {} } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, nameAr: true, nameEn: true, addressAr: true, phone: true },
      });
      const zones = home
        ? await db.coverageZone.findMany({
            where: { isActive: true, branch: { isActive: true }, zoneWorkingHours: { some: {} } },
            orderBy: { nameAr: 'asc' },
            select: { id: true, nameAr: true, nameEn: true, area: true, travelFee: true },
          })
        : [];
      return {
        lab,
        currency: clock.currency,
        today: labWall(new Date(), clock.timeZone).date,
        branches,
        zones: zones.map(({ area, travelFee, ...z }) => ({ ...z, travelFee: money(travelFee.toString()), districts: districtsOf(area) })),
        policy: { autoConfirm: settings.autoConfirm, changeNoticeHours: settings.changeNoticeHours, maxDaysAhead: settings.maxDaysAhead, noteAr: settings.noteAr },
      };
    });
  }

  @Get('catalog')
  async catalog(@Query(new ZodPipe(PlaceQuery)) q: z.output<typeof PlaceQuery>) {
    const tenantId = RequestContextStore.tenant().id;
    return this.db.read(tenantId, async (db) => {
      const place = await placeOf(db, tenantId, q, this.entitlements);
      const offeredHere = { isActive: true, NOT: { testBranchAvailabilities: { some: { branchId: place.branchId, isAvailable: false } } } };
      const tests = await db.test.findMany({
        where: { ...offeredHere, isOrderableOnline: true },
        orderBy: { nameAr: 'asc' },
        select: {
          id: true, nameAr: true, nameEn: true, descriptionAr: true, preparationAr: true, fastingHours: true, turnaroundHours: true, price: true,
          category: { select: { nameAr: true } },
          testBranchAvailabilities: { where: { branchId: place.branchId }, select: { priceOverride: true } },
        },
      });
      const packages = await db.testPackage.findMany({
        where: { isActive: true, isOrderableOnline: true, NOT: { testPackageItems: { some: { test: { NOT: offeredHere } } } } },
        orderBy: [{ sortOrder: 'asc' }, { nameAr: 'asc' }],
        select: {
          id: true, nameAr: true, nameEn: true, descriptionAr: true, price: true,
          testPackageItems: { orderBy: { sortOrder: 'asc' }, select: { test: { select: { nameAr: true, fastingHours: true, preparationAr: true } } } },
        },
      });
      return {
        travelFee: place.travelFee,
        tests: tests.map(({ price, testBranchAvailabilities: [o], category, ...t }) => ({ ...t, category: category?.nameAr ?? null, price: money((o?.priceOverride ?? price).toString()) })),
        packages: packages.map(({ price, testPackageItems, ...p }) => ({
          ...p,
          price: money(price.toString()),
          tests: testPackageItems.map((i) => i.test.nameAr),
          fastingHours: Math.max(0, ...testPackageItems.map((i) => i.test.fastingHours)),
          preparationAr: [...new Set(testPackageItems.map((i) => i.test.preparationAr).filter((x): x is string => !!x))].join('\n') || null,
        })),
      };
    });
  }

  @Get('availability')
  async availability(@Query(new ZodPipe(AvailabilityQuery)) q: z.output<typeof AvailabilityQuery>) {
    const tenantId = RequestContextStore.tenant().id;
    return this.db.read(tenantId, async (db) => {
      const [{ timeZone }, settings] = await Promise.all([labClock(db), onlineSettings(db)]);
      const place = await placeOf(db, tenantId, q, this.entitlements);
      assertBookableDate(q.date, labWall(new Date(), timeZone).date, settings.maxDaysAhead);
      const d = await scheduleOf(db, place.resource, q.date, timeZone);
      const from = Date.now() + LEAD_MINUTES * 60_000;
      return {
        date: d.date,
        open: d.open,
        reason: d.reason,
        slots: d.slots.map((s) => ({ time: s.time, endTime: labWall(s.end, timeZone).time, available: s.left > 0 && s.start.getTime() >= from })),
      };
    });
  }

  @Post('quote')
  @HttpCode(200)
  async quote(@Body(new ZodPipe(QuoteBody)) b: z.output<typeof QuoteBody>) {
    const tenantId = RequestContextStore.tenant().id;
    return this.db.read(tenantId, async (db) => quoteFor(db, await placeOf(db, tenantId, b, this.entitlements), b.items));
  }
}

export function assertBookableDate(date: string, today: string, maxDaysAhead: number) {
  if (date < today) throw AppError.badRequest('SLOT_PAST', 'اليوم ده عدى.');
  if (date > addDays(today, maxDaysAhead)) throw AppError.badRequest('DATE_TOO_FAR', `الحجز متاح لحد ${maxDaysAhead} يوم قدام بس.`);
}

const districtsOf = (area: unknown): string[] => {
  const a = area as { kind?: string; districts?: unknown } | null;
  return a?.kind === 'districts' && Array.isArray(a.districts) ? a.districts.filter((x): x is string => typeof x === 'string') : [];
};
