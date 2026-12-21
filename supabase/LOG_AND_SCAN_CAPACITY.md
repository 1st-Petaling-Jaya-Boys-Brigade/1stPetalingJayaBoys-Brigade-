# Supabase log and scan capacity

The December 15 I/O work and the December 21 production samples are the baseline for this change. The live database already reported the `optimize_disk_io_indexes` migration. This change reduces requests from the portal. It requires no database migration or logging policy change.

## Before deployment

The organization dashboard reported 1.113 GB of Logs Ingest against a 1 GB allowance and 194.264 GB of Logs Query against the displayed 100 GB allowance for November 22 to December 22, 2026. The Logs Query value measures reads from the logging service. It is separate from PostgreSQL table scans.

| Dashboard day | Log ingestion |
| --- | ---: |
| December 17 | 3.898 MB |
| December 18 | 2.971 MB |
| December 19 | 1.494 MB |
| December 20 | 72.917 MB |
| December 21, partial | 8.089 MB |

The rolling 24-hour Logs Explorer sample on December 21 had 70,117 API Gateway events out of 75,315 events across sources. The most frequent API targets were `bb_config` (33,253), `bb_members` (9,662), `bb_tasks` (8,938), and `bb_orders` (6,389). Separate samples gave 14,299 configuration prefix requests, 10,231 configuration key-batch requests, and 6,536 task ID, status and title fingerprint requests. These are event counts. Use the usage dashboard for metered bytes.

| Production sequential rows read | December 21 09:55:01 UTC | December 21 09:57:16 UTC | Increase |
| --- | ---: | ---: | ---: |
| All public-schema tables | 34,285,520 | 34,288,367 | 2,847 |
| `bb_config` | 27,813,711 | 27,815,614 | 1,903 |
| `bb_tasks` | 2,774,432 | 2,775,006 | 574 |

The counters are cumulative and that delta is a short pre-deployment sample. The query fingerprint with the most portal shared-buffer accesses was the `bb_config` prefix read. The next highest portal fingerprint was an exact configuration-key read. No PostgreSQL statistics were reset while collecting these measurements.

## Controlled comparison

The same synthetic member and idle-tab scenario ran against the old and new pollers. The member fixture lacked task access.

| Metric | Before | After |
| --- | ---: | ---: |
| Full notification refreshes for 20 calendar events | 20 | 0 |
| Targeted calendar refreshes for the same events | 20 | 20 |
| Requests in one background polling cycle | 6 | 4 |
| Task and comment queries within that cycle | 2 | 0 |
| Background polling interval | 25 s | 120 s |

The portal still refreshes the affected data on realtime events and keeps its periodic inbox fallback. The inbox sweep skips detail prefetch when the linked-subtask service is active. Legacy checklists retain the prefetch so their subtasks can still appear in notifications. The open task dialog retains its own detail polling. Postgres error and DDL logging, portal error reporting, and database audit writes remain in use.

## Measure after deployment

1. Record the deployed web version and deployment time. Use at least three complete, comparable billing-dashboard days after the rollout, and separate partial days, staging usage and unusual activity. Compare median and peak daily Logs Ingest. Use **33.3 MB per day** as a planning average for a 1 GB, 30-day cycle. Check the running cycle total as well because a single high-traffic day can move it materially.
2. Compare the same fixed 24-hour API Gateway routes and query families. Query only the needed source and time window, and aggregate by route family before returning results. Avoid recurring Logs Explorer queries. Track Logs Query usage separately against the dashboard allowance.
3. Capture the query below at both ends of a 24-hour window before and after rollout. Subtract `seq_rows` and `seq_scans` for matching tables to get daily activity. A changed reset timestamp or decreasing counters invalidates that window. Record the total request volume alongside these figures to distinguish reduced traffic from less work per request.

```sql
SELECT now() AS sampled_at, pg_postmaster_start_time() AS server_started_at,
       d.stats_reset, s.relname, s.seq_scan AS seq_scans, s.seq_tup_read AS seq_rows,
       s.idx_scan AS index_scans
FROM pg_stat_user_tables s
CROSS JOIN pg_stat_database d
WHERE d.datname = current_database()
  AND s.schemaname = 'public'
ORDER BY s.relname;
```

4. Check a synthetic failed request in staging for its redacted error event. Run the verified-account and badge/squad audit tests, then verify existing production audit history with an aggregate query. Keep raw identifiers, request URLs, and audit payloads out of the measurement report.

[Supabase Logs Ingest documentation](https://supabase.com/docs/guides/platform/manage-your-usage/logs-ingest) and [Supabase Logs Query documentation](https://supabase.com/docs/guides/platform/manage-your-usage/logs-query) explain the allowances and enforcement status.
