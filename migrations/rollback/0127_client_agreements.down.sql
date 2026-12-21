-- Deletes every signed agreement. Export them first (Admin > Client Agreements).
DROP TABLE IF EXISTS "client_agreements";
DROP SEQUENCE IF EXISTS "client_agreement_no";
