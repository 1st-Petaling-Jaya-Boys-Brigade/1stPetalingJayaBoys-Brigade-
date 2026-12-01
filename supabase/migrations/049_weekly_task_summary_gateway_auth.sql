BEGIN;

-- Keep Edge gateway JWT verification enabled. The gateway token is the
-- project's public anon JWT. The independent private key authorizes the job.
SELECT cron.schedule('weekly-task-summary', '0 0 * * 6', $job$
  SELECT net.http_post(
    url := endpoint.decrypted_secret,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || gateway.decrypted_secret,
      'X-Weekly-Task-Summary-Key', auth.decrypted_secret
    ),
    body := '{"dryRun":false}'::jsonb,
    timeout_milliseconds := 25000
  )
  FROM (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'weekly_task_summary_endpoint' LIMIT 1) endpoint
  CROSS JOIN (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'weekly_task_summary_job_key' LIMIT 1) auth
  CROSS JOIN (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'weekly_task_summary_gateway_token' LIMIT 1) gateway
  WHERE endpoint.decrypted_secret ~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/weekly-task-summary$'
    AND length(auth.decrypted_secret) >= 32
    AND gateway.decrypted_secret ~ '^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$';
$job$);

COMMIT;
