# Encrypted off-site backup and recovery

The workflow runs in the Brigade's dedicated private GitHub backup repository. The database archive contains schema and data from `public` and `bb_order_security`, including tasks, forms, uniform orders, badges, squad information, portal accounts, and configuration. The separate object archive contains all Supabase Storage buckets, including private receipts and signatures, with a manifest of original bucket names, keys, content metadata, byte counts, and SHA-256 hashes. The backup does not cover Supabase platform settings, Edge Function secrets, or files hosted elsewhere.

| Item | Policy |
| --- | --- |
| Schedule | Daily at 02:27 Malaysia time |
| Recovery point objective | 24 hours under normal daily operation. A missed or delayed run makes the latest verified recovery point older. Database and Storage are captured separately and may differ by the run duration. |
| Retention | Seven days. Each successful run deletes only expired releases with the workflow's exact backup tag format. |
| Access | Recovery leads only in the private repository. The workflow has the public age recipient. Keep a copy of the private recovery key offline with the designated custodian. |
| Budget | Standard private GitHub runner and encrypted release assets. The workflow refuses a source snapshot larger than 64 MiB and is limited to 25 minutes per scheduled run. Monitor included runner usage, Supabase egress shared with the portal, and repository usage. Measure actual run duration and monthly usage before enabling. Configure a zero-spend GitHub Actions budget where available. |
| Failures | A failed or cancelled backup job files a GitHub issue with the run link. Set `BACKUP_ALERT_ASSIGNEE` to a maintainer who receives issue notifications. Check the latest published recovery point after schedule disruptions. |

## Configure production

Use the **private backup repository** and restrict write access to the maintainers who are authorized to handle production backup credentials. The workflow runs scheduled and manual backups on its `main` branch only. Leave `SUPABASE_BACKUP_ENABLED` unset until the recovery and notification drills pass.

Store `BACKUP_PGHOST`, `BACKUP_PGUSER`, `BACKUP_PGPASSWORD`, `SOURCE_S3_ACCESS_KEY_ID`, and `SOURCE_S3_SECRET_ACCESS_KEY` as GitHub Actions repository secrets in that private repository. Use a dedicated database login with read access to the portal schemas and Storage catalog that can read through row-level policies. Verify the connection uses the Supabase session pooler and validates TLS certificates. Generate a dedicated Supabase Storage S3 credential for backup. Supabase project S3 access keys have broad Storage privileges, so restrict access to the backup repository, avoid reusing the key elsewhere, and rotate it on suspicion of exposure.

The workflow checks the database hostname with `verify-full` and trusts the Supabase root certificate in `scripts/supabase-backup-ca.crt`. If Supabase changes the root, replace that file using the CA download in [Supabase's connection documentation](https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/database-token-access-for-trusted-partners#step-4-connect) and verify a supervised backup.

Set repository variables `BACKUP_PGPORT`, `BACKUP_PGDATABASE`, `SOURCE_S3_ENDPOINT`, `SOURCE_S3_REGION`, `BACKUP_AGE_RECIPIENT`, and `BACKUP_ALERT_ASSIGNEE`. Use the endpoint and region listed in Supabase Storage S3 connection settings. The workflow checks repository privacy and verifies the encrypted archives by downloading and hashing them before publishing the recovery point. Only a published release containing `complete.json` and both matching archives is usable.

Run `synthetic-backup` to restore a real PostgreSQL test record and synthetic file from a verified private release. Run `alert-drill` to deliberately fail a job and check that the assigned maintainer receives the issue notification. Close the drill issue afterward. Run one supervised production backup before enabling the daily schedule.

## Restore

Download both archives and `complete.json` from the chosen private release. Check sizes and SHA-256 hashes against the marker. Use age v1.4.0 or newer for a hybrid recovery key. Decrypt the archives on a trusted computer into restricted temporary storage.

```sh
age --decrypt --identity /secure/portal-backup.agekey --output database.dump database.dump.age
age --decrypt --identity /secure/portal-backup.agekey --output objects.tar objects.tar.age
pg_restore --list database.dump
pg_restore --exit-on-error --single-transaction --no-owner --dbname "$RECOVERY_DATABASE" database.dump
```

Restore into an isolated Supabase project with compatible roles and extensions. Resolve schema conflicts there before considering a live restore. Review RLS, grants, owners of security-definer functions, member login, and view permissions before switching traffic. Recreate bucket settings with privacy intact using the archived bucket manifest. Upload each numbered archive entry through the Storage API using its original bucket and key, and reapply its content metadata. Check object hashes and confirm private receipts and signatures resolve only through their authorized routes. Run an isolated recovery drill quarterly and dispose of plaintext test copies afterward.

### Restore checklist

1. Confirm the backup schedule is active and the chosen release is published with both encrypted archives and `complete.json`. Record the recovery point, destination and start time. Use synthetic records for routine drills. For a real incident, restrict the recovery host, target and key to authorized recovery leads.
2. Create an empty target with compatible PostgreSQL roles and extensions. Block outbound network access before loading data. Disable database webhooks, scheduled jobs and Workers or Edge Functions that send WhatsApp, email or push. Use test identities and leave production notification credentials out of the target. Keep the portal pointed at production until a separate cutover decision.
3. Verify ciphertext sizes and SHA-256 hashes against `complete.json`, then decrypt using the offline age key in restricted temporary storage. Inspect the dump list and restore the schema and data with errors treated as fatal. Check grants, RLS, function owners and extensions. Resolve managed schema conflicts in the isolated target. Check that the API roles have the intended `USAGE` on restored schemas, particularly if the restore recreated `public`.
4. Recreate Storage buckets with the recorded visibility and settings. Replay required Storage policies because the database dump covers `public` and `bb_order_security`. Upload each numbered entry to its original bucket and key through the Storage API. Reapply content metadata and verify the restored count, size and SHA-256 of each file. Keep the private file-serving routes enabled only in the isolated target.
5. Reconcile table counts from a source-side baseline where available. Check a task and its assignee, badge and squad links, form configuration and its submitted response, and order ownership and the corresponding receipt. Compare both sides of each relationship. If a baseline is unavailable, record that limitation and verify the relationships and file references independently.
6. Open a signature as its submitting member and as a forms admin. Open a receipt as a uniform admin. Confirm anonymous readers, an unrelated member and admins with the wrong scope receive no private file or signed URL. Check a deliberately public file and confirm its bytes and content type. For incident rehearsal on Supabase, perform these checks over the actual restored Storage and file-serving routes.
7. Record elapsed time from starting the recovery through passing the checks, and record preparation, downloads, and cleanup times separately where applicable. Save aggregate evidence without member details, signed URLs or secrets. Destroy the disposable target and plaintext copies. Keep the encrypted recovery point and offline key under their normal access controls.

### Repeat the synthetic drill

On Linux with Docker, Python 3.11 or newer, and age v1.4.0, run `python3 scripts/test-portal-restore.py` from the portal checkout. The backup workflow also runs it on relevant pull requests. The harness uses separate source and restore PostgreSQL 17 containers and the portal's restored row policies. It builds both archives using the existing encrypted backup code. It supplies synthetic S3 objects and a temporary release directory, then checks the actual portal file-access handler against the restored records and bytes using a local Storage adapter. Every database and handler container starts with `--network none`, and the handler has no provider credentials. Only prerequisite Docker image pulls use the network.

The timer starts after synthetic archive creation, includes target provisioning, archive verification, database and file restore, and access checks, and stops before cleanup. Treat the measured time as a synthetic drill result. Downloads, Supabase-managed service setup, and a production-scale restore can add time.
