-- Forward + RTO (RTO cover): the RTO cost taken from the client's RTO cover pool for this return (0 = not covered).
ALTER TABLE "rto_charges" ADD COLUMN IF NOT EXISTS "cover_paise" bigint NOT NULL DEFAULT 0;
