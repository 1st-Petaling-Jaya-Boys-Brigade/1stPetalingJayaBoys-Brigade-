# Private form responses and uniform orders

Release migration `061_private_realtime_records.sql`, the `portal-web-push` and `portal-google-auth` functions, and the updated portal assets together. Verify the member session column from migration 056 and the blocklist helper from migration 055 before running migration 061. Password and Google sign-ins both need to return the exact member profile ID with the verified session. Run the checks below against a staging project when available. Older bundles use the public order table without verified session headers. Once the migration is applied those bundles cannot read or write private records. Refresh mobile web and let Android finish its portal update before testing. A member with an older session that is not tied to a specific profile needs to sign in again.

The shared Realtime channel carries the affected area and action only. The database verifies the member session for that exact profile, including for family accounts sharing an email. Forms and Uniform Store admin permissions grant independent access. The verified file handlers sign only a matching signature or receipt for two minutes. Signed links should be treated as private until they expire.

## Legacy attachments and linked copies

New form submissions upload signatures to the private signature bucket. The legacy generic file question is disabled. Historical attachments embedded in a response are protected by the same row access rules as the response. The migrated database also blocks direct browser access to the historical `receipts` bucket.

The portal can export order data and copies of receipts to a separately configured Google Sheets and Drive archive. Drive sharing is controlled by the archive owner. Check the spreadsheet, receipt folder, inherited sharing, and old receipt links before describing an archive as private. Historical response links to public gallery or resource objects, or to external URLs, also need a separate inventory. Moving or restricting a shared file requires checking where else it is linked. Database policies cannot revoke a previously downloaded copy or a link hosted outside the protected buckets.

## Synthetic release check

Use separate browser profiles or test Android installations. Create an owner and a second profile sharing an email, a Forms-only administrator, and a Uniform Store-only administrator. Use a test order with a receipt, a form response with a signature, and a historical-style embedded response attachment. Verify these before release.

- The owner submits the form or order. The matching admin view and the owner's other active session refresh after the save. Status changes and deletions refresh through the same mechanism.
- The second profile sees no record or attachment. Each restricted admin sees only records and files authorized for their area. Shared Realtime messages carry no record, identity, status, or file URL.
- The receipt and signature buckets do not allow direct browser reads or signing. The verified handler rejects an unrelated profile or admin and signs a referenced file only for someone authorized to open it.

The repeatable local checks are `node --test scripts/private-record-realtime.test.js supabase/tests/private-order-files.test.cjs`, `node supabase/tests/private-order-records.test.cjs <PGlite dist/index.cjs>`, and `node scripts/verify-browser-layout.js`. Run `node scripts/verify-private-record-android.cjs <port>` against the debug APK on a disposable Android emulator with its WebView debugging socket forwarded to that local port. The browser and Android fixtures stub the transport. The database test applies the real row and Storage policies to synthetic records, and the file test runs the Edge Function handlers with synthetic database and Storage responses.
