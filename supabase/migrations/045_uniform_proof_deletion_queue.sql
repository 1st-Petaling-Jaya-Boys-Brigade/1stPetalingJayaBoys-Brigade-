BEGIN;

CREATE TABLE public.bb_portal_storage_deletions (
  bucket_id text NOT NULL,
  object_path text NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (bucket_id, object_path),
  CONSTRAINT bb_portal_storage_deletion_managed_path CHECK (
    bucket_id = 'uniform-payment-proofs'
    AND object_path ~ '^[a-f0-9]{64}/BB-([0-9]{4}(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[A-Z][0-9]{2}|[A-F0-9]{16})\.(jpg|pdf)$'
  )
);

ALTER TABLE public.bb_portal_storage_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bb_portal_storage_deletions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.bb_portal_storage_deletions TO service_role;
CREATE INDEX bb_portal_storage_deletions_pending_idx
ON public.bb_portal_storage_deletions (next_attempt_at) WHERE deleted_at IS NULL;

-- Protect receipt-backed rows from the legacy browser DELETE path.
CREATE POLICY bb_orders_delete_receipt_via_server
ON public.bb_orders AS RESTRICTIVE FOR DELETE TO anon, authenticated
USING (NOT has_payment_proof);

CREATE FUNCTION public.rpc_delete_uniform_order(p_token text, p_order text, p_member text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_session json := public.rpc_verify_admin_session(p_token);
  v_path text;
  v_retired boolean := false;
  v_pending boolean;
BEGIN
  IF NOT coalesce((v_session->>'valid')::boolean, false)
      OR NOT coalesce(v_session->>'scope' = 'super_admin' OR (v_session->'permissions')::jsonb ? 'uniform', false) THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;
  IF p_order IS NULL OR p_order !~ '^BB-([0-9]{4}(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[A-Z][0-9]{2}|[A-F0-9]{16})$'
      OR p_member IS NULL OR length(p_member) NOT BETWEEN 1 AND 256 THEN
    RETURN jsonb_build_object('authorized', true, 'deleted', false);
  END IF;

  v_path := encode(sha256(convert_to(p_member, 'UTF8')), 'hex') || '/' || p_order;
  PERFORM pg_advisory_xact_lock(hashtextextended('uniform-proof:' || v_path, 0));
  DELETE FROM public.bb_orders
  WHERE order_number = p_order AND ic::text = p_member
  RETURNING true INTO v_retired;
  IF v_retired THEN
    INSERT INTO public.bb_portal_storage_deletions (bucket_id, object_path)
    VALUES ('uniform-payment-proofs', v_path || '.jpg'), ('uniform-payment-proofs', v_path || '.pdf')
    ON CONFLICT (bucket_id, object_path) DO NOTHING;
  END IF;

  SELECT bool_or(deleted_at IS NULL) INTO v_pending
  FROM public.bb_portal_storage_deletions
  WHERE bucket_id = 'uniform-payment-proofs' AND object_path IN (v_path || '.jpg', v_path || '.pdf');
  RETURN jsonb_build_object('authorized', true, 'deleted', v_pending IS NOT NULL, 'receiptPending', coalesce(v_pending, false));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_delete_uniform_order(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_delete_uniform_order(text, text, text) TO service_role;

-- The exact retired path cannot be reused by a retried checkout or a concurrent
-- Storage upload. Both checks serialize with the order deletion transaction.
CREATE FUNCTION public.guard_retired_uniform_proof()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_path text;
BEGIN
  IF TG_TABLE_SCHEMA = 'storage' THEN
    IF NEW.bucket_id <> 'uniform-payment-proofs' THEN RETURN NEW; END IF;
    v_path := left(NEW.name, -4);
  ELSE
    IF NEW.order_number IS NULL OR NEW.order_number NOT LIKE 'BB-%' OR NEW.ic IS NULL THEN RETURN NEW; END IF;
    v_path := encode(sha256(convert_to(NEW.ic::text, 'UTF8')), 'hex') || '/' || NEW.order_number;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('uniform-proof:' || v_path, 0));
  IF EXISTS (
    SELECT 1 FROM public.bb_portal_storage_deletions
    WHERE bucket_id = 'uniform-payment-proofs' AND object_path IN (v_path || '.jpg', v_path || '.pdf')
  ) THEN
    RAISE EXCEPTION 'This order number is closed for this member' USING ERRCODE = 'PT410';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_retired_uniform_proof() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_retired_uniform_order BEFORE INSERT ON public.bb_orders
FOR EACH ROW EXECUTE FUNCTION public.guard_retired_uniform_proof();
CREATE TRIGGER guard_retired_uniform_proof BEFORE INSERT OR UPDATE ON storage.objects
FOR EACH ROW WHEN (NEW.bucket_id = 'uniform-payment-proofs')
EXECUTE FUNCTION public.guard_retired_uniform_proof();

COMMIT;
