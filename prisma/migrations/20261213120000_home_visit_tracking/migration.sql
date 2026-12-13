-- Following a home visit: the collector's last position while on the way (cleared when the visit ends),
-- and the patient's follow-the-visit link (only an HMAC of its secret is kept).
ALTER TABLE "HomeVisit" ADD COLUMN "trackLatitude" DECIMAL(9,6),
ADD COLUMN "trackLongitude" DECIMAL(9,6),
ADD COLUMN "trackedAt" TIMESTAMP(3),
ADD COLUMN "trackTokenHash" TEXT,
ADD COLUMN "trackTokenExpiresAt" TIMESTAMP(3);
