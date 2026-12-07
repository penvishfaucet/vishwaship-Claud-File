-- Business expenses: is the GST on this row input credit (claimed against GST payable) or a cost?
ALTER TABLE "business_expenses" ADD COLUMN IF NOT EXISTS "gst_credit" boolean NOT NULL DEFAULT false;
