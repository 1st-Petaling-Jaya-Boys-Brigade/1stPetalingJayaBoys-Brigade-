CREATE SCHEMA storage;
GRANT USAGE ON SCHEMA public TO anon, authenticated;
CREATE TABLE storage.buckets (id text PRIMARY KEY, public boolean NOT NULL);
CREATE TABLE storage.objects (bucket_id text REFERENCES storage.buckets, name text, PRIMARY KEY (bucket_id, name));
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT SELECT ON storage.objects TO anon, authenticated;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY fixture_storage_read ON storage.objects FOR SELECT USING (true);

CREATE TABLE public.bb_squads (id text PRIMARY KEY);
CREATE TABLE public.bb_members (ic text PRIMARY KEY, email text, department text, squad text REFERENCES bb_squads);
CREATE TABLE public.bb_tasks (id text PRIMARY KEY, title text);
CREATE TABLE public.bb_task_assignments (task_id text REFERENCES bb_tasks, member_ic text REFERENCES bb_members);
CREATE TABLE public.bb_badges (id text PRIMARY KEY, member_ic text REFERENCES bb_members);
CREATE TABLE public.bb_orders (
  order_number text PRIMARY KEY, ic text REFERENCES bb_members, status text,
  items jsonb, has_payment_proof boolean NOT NULL DEFAULT false
);
CREATE TABLE public.bb_config (key text PRIMARY KEY, value text);
CREATE TABLE public.bb_portal_push_sessions (
  token_hash text PRIMARY KEY, member_ic text REFERENCES bb_members, email text, expires_at timestamptz
);
ALTER TABLE public.bb_config ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.bb_orders, public.bb_config TO anon, authenticated;
CREATE POLICY fixture_orders_read ON public.bb_orders FOR SELECT USING (true);
CREATE POLICY fixture_config_read ON public.bb_config FOR SELECT USING (true);

CREATE FUNCTION public.bb_account_email_is_unblocked(text)
RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;

CREATE FUNCTION public.rpc_verify_admin_session(p_token text)
RETURNS json LANGUAGE sql AS $$
  SELECT CASE p_token
    WHEN repeat('c',64) THEN '{"valid":true,"permissions":["orders"]}'
    WHEN repeat('d',64) THEN '{"valid":true,"permissions":["uniform"]}'
    ELSE '{"valid":false}'
  END::json
$$;

INSERT INTO bb_squads VALUES ('demo-squad');
INSERT INTO bb_members VALUES
  ('demo-owner', 'family@example.test', 'HQ', 'demo-squad'),
  ('demo-other', 'family@example.test', 'HQ', 'demo-squad');
INSERT INTO bb_tasks VALUES ('demo-task', 'Synthetic drill');
INSERT INTO bb_task_assignments VALUES ('demo-task', 'demo-owner');
INSERT INTO bb_badges VALUES ('demo-badge', 'demo-owner');
INSERT INTO bb_config VALUES ('bb_custom_forms', '[{"id":"demo-form"}]');
INSERT INTO bb_orders VALUES
  ('BB-AAAAAAAAAAAAAAAA', 'demo-owner', 'pending', '[]', true),
  ('FORM-10000000-0000-0000-0000-000000000000', 'demo-owner', 'submitted',
    '{"form_id":"demo-form","answers":{"Signature":"form-signature:FORM-10000000-0000-0000-0000-000000000000/0.png"}}', false);
INSERT INTO bb_portal_push_sessions
  SELECT encode(sha256(convert_to(repeat(initial,64),'UTF8')),'hex'), ic, 'family@example.test', now()+interval '1 day'
  FROM (VALUES ('a','demo-owner'), ('b','demo-other')) AS sessions(initial, ic);
INSERT INTO storage.buckets VALUES ('form-signatures',true), ('uniform-payment-proofs',true), ('gallery',true);
INSERT INTO storage.objects VALUES
  ('form-signatures', 'FORM-10000000-0000-0000-0000-000000000000/0.png'),
  ('uniform-payment-proofs', encode(sha256(convert_to('demo-owner','UTF8')),'hex') || '/BB-AAAAAAAAAAAAAAAA.pdf'),
  ('gallery', 'demo.png');
