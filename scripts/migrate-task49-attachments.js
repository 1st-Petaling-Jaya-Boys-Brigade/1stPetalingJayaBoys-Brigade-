#!/usr/bin/env node
/**
 * Safe One-Time Migration: Offload inline base64 `data:` task attachments
 * from Postgres (`bb_config` keys `bb_task_attachments_*`, notably task #49's
 * 1.48 MB `.docx` files) into Supabase Storage (`resources` / `gallery` fallback).
 *
 * Prerequisite for Office files (.docx/.xlsx/.pptx):
 *   Apply `supabase/migrations/042_task_doc_attachments_storage.sql` first so
 *   Supabase Storage accepts document MIME types.
 *
 * Usage:
 *   node scripts/migrate-task49-attachments.js           # Dry run (read-only)
 *   node scripts/migrate-task49-attachments.js --apply   # Upload & migrate via CAS
 */

const fs = require('fs');
const path = require('path');

function loadSupabaseConfig() {
  const configJs = fs.readFileSync(path.join(__dirname, '..', 'js', 'config.js'), 'utf8');
  const urlMatch = configJs.match(/['"](https:\/\/[a-z0-9]+\.supabase\.co)['"]/);
  const keyMatch = configJs.match(/['"](eyJhbGciOi[A-Za-z0-9._-]+)['"]/);
  const url = process.env.SUPA_URL || (urlMatch && urlMatch[1]) || '';
  const key = process.env.SUPA_KEY || (keyMatch && keyMatch[1]) || '';
  if (!url || !key) {
    throw new Error('Could not resolve SUPA_URL / SUPA_KEY from environment or js/config.js.');
  }
  return { url, key };
}

const EXT_TO_MIME = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv',
  txt: 'text/plain',
  rtf: 'application/rtf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
};

function parseDataAttachmentUri(dataUrl, fileName) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:([^;,]+)?(?:;[^;,]*)*;base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const rawMime = (match[1] || '').toLowerCase();
  const extMatch = String(fileName || '').match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : '';
  const mime = (rawMime && rawMime !== 'application/octet-stream')
    ? rawMime
    : (EXT_TO_MIME[ext] || 'application/octet-stream');
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  return { mime, buffer };
}

async function uploadToStorageWithFallback({ url, key, storagePath, mime, buffer }) {
  for (const bucket of ['resources', 'gallery']) {
    const uploadRes = await fetch(`${url}/storage/v1/object/${bucket}/${storagePath}`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: 'Bearer ' + key,
        'Content-Type': mime,
        'cache-control': 'max-age=31536000, public',
        'x-upsert': 'true'
      },
      body: buffer
    });
    if (uploadRes.ok) {
      const publicUrl = `${url}/storage/v1/object/public/${bucket}/${storagePath}`;
      const verifyRes = await fetch(publicUrl, { method: 'HEAD' });
      if (verifyRes.ok) {
        return { bucket, publicUrl };
      }
      throw new Error(`Uploaded to ${bucket}/${storagePath} but HEAD verify returned HTTP ${verifyRes.status}`);
    }
    const errText = await uploadRes.text().catch(() => '');
    if (bucket === 'gallery') {
      throw new Error(
        `Storage upload rejected for ${storagePath} (${mime}): HTTP ${uploadRes.status} ${errText}. ` +
        'Ensure supabase/migrations/042_task_doc_attachments_storage.sql is applied.'
      );
    }
  }
  throw new Error(`No Storage bucket accepted ${storagePath}`);
}

async function migrateTaskAttachmentRow({ url, key, row, apply }) {
  const configKey = row.key;
  const taskId = configKey.replace(/^bb_task_attachments_/, '');
  const expectedUpdatedAt = row.updated_at || null;
  const list = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  if (!Array.isArray(list) || !list.length) return 0;

  const beforeBytes = Buffer.byteLength(JSON.stringify(list), 'utf8');
  let migratedCount = 0;

  for (const att of list) {
    if (!att || typeof att.url !== 'string' || !att.url.startsWith('data:')) continue;
    const parsed = parseDataAttachmentUri(att.url, att.name);
    if (!parsed) continue;

    const cleanName = String(att.name || 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `tasks/${taskId}/${Date.now()}_${cleanName}`;
    const kb = (parsed.buffer.length / 1024).toFixed(1);

    if (!apply) {
      console.log(`  [DRY RUN] ${configKey} -> ${cleanName} (${kb} KB ${parsed.mime}) => tasks/${taskId}/...`);
      att.url = `${url}/storage/v1/object/public/resources/${storagePath}`;
      migratedCount++;
      continue;
    }

    const uploaded = await uploadToStorageWithFallback({
      url,
      key,
      storagePath,
      mime: parsed.mime,
      buffer: parsed.buffer
    });
    att.url = uploaded.publicUrl;
    att.path = storagePath;
    att.bucket = uploaded.bucket;
    migratedCount++;
    console.log(`  [UPLOADED] ${configKey} -> ${cleanName} (${kb} KB ${parsed.mime}) => ${uploaded.bucket}/${storagePath}`);
  }

  if (migratedCount === 0) return 0;

  const afterBytes = Buffer.byteLength(JSON.stringify(list), 'utf8');
  console.log(`[${configKey}] ${migratedCount} inline file(s). Payload: ${(beforeBytes / 1024).toFixed(1)} KB -> ${(afterBytes / 1024).toFixed(1)} KB`);

  if (!apply) return migratedCount;

  const headers = {
    apikey: key,
    Authorization: 'Bearer ' + key,
    'Content-Type': 'application/json',
    Prefer: 'return=representation'
  };
  let patchUrl = `${url}/rest/v1/bb_config?key=eq.${encodeURIComponent(configKey)}`;
  if (expectedUpdatedAt) {
    patchUrl += `&updated_at=eq.${encodeURIComponent(expectedUpdatedAt)}`;
  }
  const patchRes = await fetch(patchUrl, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      value: JSON.stringify(list),
      updated_at: new Date().toISOString()
    })
  });
  if (!patchRes.ok) {
    throw new Error(`CAS update failed for ${configKey}: HTTP ${patchRes.status} ${await patchRes.text()}`);
  }
  const updatedRows = await patchRes.json();
  if (!Array.isArray(updatedRows) || !updatedRows.length) {
    throw new Error(`CAS conflict on ${configKey} (updated concurrently). Re-run script safely.`);
  }
  console.log(`  [SAVED] ${configKey} updated safely via CAS.`);
  return migratedCount;
}

async function main() {
  const apply = process.argv.includes('--apply');
  console.log('=== Task Inline Base64 Attachments -> Supabase Storage Migration ===');
  console.log('Mode:', apply ? 'APPLY (writing to Storage + bb_config)' : 'DRY RUN (read-only preview; pass --apply to execute)');

  const cfg = loadSupabaseConfig();
  const headers = {
    apikey: cfg.key,
    Authorization: 'Bearer ' + cfg.key,
    'Content-Type': 'application/json'
  };
  const res = await fetch(`${cfg.url}/rest/v1/bb_config?key=like.bb_task_attachments_*&select=key,value,updated_at`, { headers });
  if (!res.ok) throw new Error(`Failed to fetch bb_task_attachments_*: HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) {
    console.log('No task attachment rows found.');
    return;
  }

  let totalMigrated = 0;
  for (const row of rows) {
    if (!row || !row.key) continue;
    totalMigrated += await migrateTaskAttachmentRow({ ...cfg, row, apply });
  }
  console.log(`Done. Inline attachment(s) flagged/migrated: ${totalMigrated}.`);
}

if (require.main === module) {
  main().catch(err => {
    console.error('Migration error:', err.message || err);
    process.exit(1);
  });
}

module.exports = { parseDataAttachmentUri, migrateTaskAttachmentRow };
