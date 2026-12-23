# Supabase Free plan capacity checklist

## Weekly review

- **Owner:** Portal maintainer. The organization billing owner handles Supabase quota notices and is the backup reviewer. Review Mondays at 10:00 Kuala Lumpur time. The recurring Codex reminder is set in the maintainer's chat. On warning, check the affected metric daily until it recovers. The maintainer shares critical findings with the portal team through the team's usual channel.
- [ ] Open [Organization → Usage](https://supabase.com/dashboard/org/bwxyetqdyjrcvkiytnwx/usage). Select **All projects** for organization quotas. Record the displayed cycle, time of review in UTC, and the most recent complete day. Keep partial days and separate cycles separate.
- [ ] Open [production Observability](https://supabase.com/dashboard/project/mjfclxcklkbgsivvvlfe/observability/database). Use the last 24 hours for the weekly check. Compare similar activity windows, including a busy parade or registration period when possible. Record CPU, RAM, connections, and Realtime client pressure. Use the 60-minute view for active incidents.
- [ ] Check [production Auth rate limits](https://supabase.com/dashboard/project/mjfclxcklkbgsivvvlfe/auth/rate-limits) and the [Auth report](https://supabase.com/dashboard/project/mjfclxcklkbgsivvvlfe/observability/auth) for request or error trends. Use a short, filtered Auth log query only when needed to classify a failure.
- [ ] Save aggregate readings, source window, alert level, action, owner, and next check in the team's private operations notes. Supabase sends applicable quota notices to the billing email. The billing owner should verify that inbox is monitored. Internal warning and critical thresholds are checked by the reviewer.

## Production baseline

Recorded **2026-12-23 around 03:41 UTC**. Organization Usage was set to **All projects**, cycle **December 22, 2026 to January 22, 2027**. Cycle-to-date figures reflect dashboard refresh lag. Database size is for the production project. The compute summary used **December 23, 10:40–11:40 MYT**.

| Metric | Reading |
| --- | ---: |
| Database size | 30.82 MB in the Usage card |
| Storage size, cycle average | 0.028 GB |
| Uncached egress, cycle to date | 0.090 GB |
| Cached egress, cycle to date | 0.001 GB |
| Logs Ingest / Logs Query, cycle to date | 0.012 GB / 0 GB displayed, with no query data yet |
| Postgres public sequential scans and rows read, cumulative at 03:41:46 UTC | 495,794 scans / 35,145,819 rows. Of the rows, 28,498,797 were from `bb_config` and 2,914,652 from `bb_tasks`. |
| CPU and RAM, 60-minute averages | 5% CPU / 41% RAM |
| Database connections | 20 peak in 60 minutes. SQL point sample at 03:41:11 UTC showed 17 client backends and `max_connections = 60`. |
| Realtime clients and messages, cycle to date | 4 peak concurrent connections / 207 messages |
| Auth MAU | 0 displayed, with no data yet in the Usage card and up to 24 hours of reporting lag |
| Auth and email rates | Configured sign-in/token refresh 150 per 5 minutes per IP. Token verification and signup/OTP/recovery groups each show 30 per 5 minutes per IP, with endpoint-specific counters. Emails uses built-in delivery, whose documented project cap is 2 per hour. The Auth report for 10:45–11:45 MYT showed no data for requests, recovery, or errors and flagged up to 24 hours of lag. Actual peak rates and email send counts are unmeasured. |

The previous cycle, November 22 to December 22, closed at **1.13 GB Logs Ingest** and **195.078 GB Logs Query**. Check both meters independently. Supabase showed a Logs Ingest billing grace period into early 2027 and no Logs Query enforcement date. Use both allowances for planning.

Between the December 21 deployment sample and the December 23 sample, the unchanged server start and reset markers and increasing counters support comparison. Over **36.61 hours**, public tables added 731,460 sequential rows and 5,796 scans, equivalent to roughly **480,000 rows and 3,800 scans per 24 hours** over that window. This is a provisional operational baseline. The December pre-deployment scan sample was only 135 seconds. Use [the log and scan follow-up](LOG_AND_SCAN_CAPACITY.md) for comparable daily windows and the read-only SQL query.

## Thresholds and responses

**Warning** means record the cause and start daily review. **Critical** means notify the portal team that day, assign an owner, and pause avoidable load while investigating. For cumulative meters, also warn when the average over the most recent three complete days projects a cycle overrun even if the current total is below 70%. Include the remaining cycle days in that calculation. Confirm changes with the same metric and measurement window.

| Metric and source | Free allowance or reference | Warn / critical | Response |
| --- | --- | --- | --- |
| Database size — Usage → Database Size per project. Diagnose with Observability → Database → Table Size. | 500 MB per project | 350 / 425 MB | Inspect the largest growing tables and indexes. Review retention and confirm backup recoverability before any cleanup. |
| Storage size — Usage → Storage Size. The allowance uses an hourly-weighted cycle average. Use bucket totals to diagnose growth. | 1 GB organization-wide | 0.70 / 0.85 GB | Identify growing buckets. Reduce upload sizes and review approved retention for obsolete objects. Preserve access controls and records under retention. |
| Uncached egress — Usage → Egress. Use the quota card because the category breakdown can also include cached traffic. | 5 GB per organization per cycle | 3.5 / 4.25 GB | Identify the highest-volume service. Trim API payloads and polling, and reduce media sizes or downloads. |
| Cached egress — Usage → Cached Egress | Separate 5 GB per organization per cycle | 3.5 / 4.25 GB | Investigate repeated media traffic and large files. Resize images and suppress duplicate loads. Keep private files behind authorization. |
| Logs Ingest — Usage → Log Ingestion | 1 GB per organization per cycle, about 33 MB/day over 30 days | 0.70 / 0.85 GB | Find the busiest service over a short window. Remove repetitive success logs and polling noise while retaining actionable errors and audit history. |
| Logs Query — Usage → Log Query | 100 GB displayed for Free, tracked ahead of enforcement | 70 / 85 GB | Stop recurring or broad log queries. Use dashboard charts and targeted time ranges. |
| PostgreSQL scans and rows — SQL Editor, `pg_stat_user_tables` | No separate metered scan quota | More than 1.5× / 2× the provisional rates above on two comparable daily windows, or investigate immediately if scan growth coincides with an outage | Compare deltas for `bb_config` and `bb_tasks`. Check request volume and query plans in a controlled setting. Discard windows with reset, restart or decreasing counters. |
| CPU / RAM — Observability → Database | Nano shared CPU, 500 MB RAM. Thresholds are operational. | CPU 70% / 85%, RAM 75% / 90%, sustained for 15 minutes or over three consecutive chart buckets spanning at least 15 minutes | Check simultaneous slow queries, connection pressure, swap and scheduled jobs. Reduce nonessential work and review expensive queries. Escalate immediately for out-of-memory errors. |
| Database connections — Observability → Database Connections, with SQL for the configured direct limit | 60 configured direct. Nano shared pooler default documented at 200 clients. Use a separate pooler count where available. | Direct 42 / 51. Pooler 140 / 170 of 200. | Review overlapping jobs, long or idle transactions, and whether supported application clients reuse pooled connections. Count reserved and platform connections when assessing available headroom. |
| Realtime clients — Usage → Realtime Concurrent Peak Connections. Use Observability → Realtime → Connected Clients for project trends. | 200 peak connections included. Check the separately enforced project limit in Realtime settings. | 140 / 170 | Remove duplicate subscriptions and close unused clients. Investigate disconnect and join-limit errors in a short window. |
| Realtime messages — Usage → Realtime Messages, with the project Realtime report for bursts. | 2,000,000 messages per cycle plus project throughput limits | 1.4m / 1.7m or any sustained throughput rejection | Reduce fan-out, duplicated events, and unused presence. Preserve authorized change signals. |
| Auth MAU — Usage → Monthly Active Users | 50,000 per organization per cycle | 35,000 / 42,500 | Investigate unexpected growth and synthetic or abusive traffic before raising limits. MAU counts distinct Auth users, not request volume. |
| Auth request rates — Auth → Rate Limits for limits. Observability → Auth and Logs → Auth for requests, status and errors. | Per endpoint, IP, and time window. Use the project settings. | 70% / 85% of a configured rate if comparable grouped counts are available. Investigate the first unexpected 429 and escalate repeated failures affecting users. | Confirm endpoint, status, time, and whether users share a network. Apply retry backoff and investigate loops before changing any rate. |
| Auth emails — Auth → Emails for provider, Auth → Rate Limits for capacity, and narrow Auth logs for rate-limit and send errors. Use the provider dashboard for delivery metrics if custom SMTP is configured. | Built-in service currently 2 emails/hour for the project. Custom SMTP has separate provider and Auth limits. | Built-in 1 send/hour / 2 sends/hour or an email rate-limit error. For custom SMTP use 70% / 85% of the lower applicable quota. | Pause bulk invites or repeated resets. Follow the expected cooldown and check provider acceptance. Plan approved SMTP changes separately if the portal needs more capacity. |

Sources checked on December 23, 2026. [Billing and quotas](https://supabase.com/docs/guides/platform/billing-on-supabase), [Storage size](https://supabase.com/docs/guides/platform/manage-your-usage/storage-size), [cached and uncached egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress), [Logs Ingest](https://supabase.com/docs/guides/platform/manage-your-usage/logs-ingest), [Logs Query](https://supabase.com/docs/guides/platform/manage-your-usage/logs-query), [Observability Reports](https://supabase.com/docs/guides/observability/reports), [Nano connection defaults](https://supabase.com/kb/troubleshooting/how-to-change-max-database-connections-_BQ8P5), [Realtime limits](https://supabase.com/docs/guides/realtime/limits), [Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits), [built-in email limits](https://supabase.com/docs/guides/auth/auth-smtp), and [Fair Use and quota notices](https://supabase.com/docs/guides/platform/billing-faq).
