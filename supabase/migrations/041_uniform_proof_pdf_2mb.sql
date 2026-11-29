-- Tighten uniform payment proof PDF ceiling from 10 MB to 2 MB.
-- Images are already client-compressed to <= 256 KB JPEG; keeping PDFs <= 2 MB
-- prevents multi-megabyte bank statements from consuming Storage quota.
BEGIN;

UPDATE storage.buckets
SET file_size_limit = 2097152
WHERE id = 'uniform-payment-proofs';

COMMIT;
