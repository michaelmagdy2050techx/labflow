-- Booking and home collection: guard rails on capacity and schedule settings.
ALTER TABLE "CapacityUsage" ADD CONSTRAINT "CapacityUsage_booked_nonnegative" CHECK ("booked" >= 0);
ALTER TABLE "BranchWorkingHours" ADD CONSTRAINT "BranchWorkingHours_valid" CHECK (
  "weekday" BETWEEN 0 AND 6 AND "opensAt" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "closesAt" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND "opensAt" < "closesAt" AND "slotMinutes" BETWEEN 5 AND 480 AND "capacityPerSlot" >= 0);
ALTER TABLE "ZoneWorkingHours" ADD CONSTRAINT "ZoneWorkingHours_valid" CHECK (
  "weekday" BETWEEN 0 AND 6 AND "opensAt" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "closesAt" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "opensAt" < "closesAt");
ALTER TABLE "CoverageZone" ADD CONSTRAINT "CoverageZone_valid" CHECK ("travelFee" >= 0 AND "slotMinutes" BETWEEN 5 AND 480 AND "capacityPerSlot" >= 0);
ALTER TABLE "CollectorProfile" ADD CONSTRAINT "CollectorProfile_max_positive" CHECK ("maxVisitsPerDay" > 0);
ALTER TABLE "HomeVisit" ADD CONSTRAINT "HomeVisit_fee_nonnegative" CHECK ("travelFee" >= 0);
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_window" CHECK ("scheduledEnd" > "scheduledStart");
