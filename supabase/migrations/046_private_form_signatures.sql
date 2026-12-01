BEGIN;

-- Signatures are private and are served through verified, short-lived URLs.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('form-signatures', 'form-signatures', false, 375000, ARRAY['image/png'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

CREATE FUNCTION public.bb_form_signature_path(p_path text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT p_path ~ '^FORM-[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}/[0-9]{1,3}\.png$';
$$;

ALTER TABLE public.bb_portal_storage_deletions
  DROP CONSTRAINT bb_portal_storage_deletion_managed_path,
  ADD CONSTRAINT bb_portal_storage_deletion_managed_path CHECK (
    (bucket_id = 'uniform-payment-proofs'
      AND object_path ~ '^[a-f0-9]{64}/BB-([0-9]{4}(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[A-Z][0-9]{2}|[A-F0-9]{16})\.(jpg|pdf)$')
    OR (bucket_id = 'form-signatures' AND public.bb_form_signature_path(object_path))
  );

CREATE FUNCTION public.bb_queue_deleted_form_signatures()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.bb_portal_storage_deletions (bucket_id, object_path)
  SELECT bucket_id, name FROM storage.objects
  WHERE bucket_id = 'form-signatures'
    AND name LIKE OLD.order_number || '/%'
    AND public.bb_form_signature_path(name)
  ON CONFLICT DO NOTHING;
  RETURN OLD;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.bb_queue_deleted_form_signatures() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER bb_queue_deleted_form_signatures
AFTER DELETE ON public.bb_orders FOR EACH ROW
WHEN (OLD.order_number ~ '^FORM-[A-F0-9-]{36}$')
EXECUTE FUNCTION public.bb_queue_deleted_form_signatures();

-- A failed submission can leave a staged file. Leave time for the write to
-- settle before queuing cleanup, and process a bounded batch per scheduled run.
CREATE FUNCTION public.rpc_queue_abandoned_form_signatures()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.bb_portal_storage_deletions (bucket_id, object_path)
  SELECT s.bucket_id, s.name
  FROM storage.objects s
  WHERE s.bucket_id = 'form-signatures'
    AND s.created_at < now() - interval '24 hours'
    AND public.bb_form_signature_path(s.name)
    AND NOT EXISTS (SELECT 1 FROM public.bb_orders o WHERE o.order_number = split_part(s.name, '/', 1))
    AND NOT EXISTS (
      SELECT 1 FROM public.bb_portal_storage_deletions q
      WHERE q.bucket_id = s.bucket_id AND q.object_path = s.name
    )
  ORDER BY s.created_at
  LIMIT 100
  ON CONFLICT DO NOTHING;
$$;
REVOKE EXECUTE ON FUNCTION public.rpc_queue_abandoned_form_signatures() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_queue_abandoned_form_signatures() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
