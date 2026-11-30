import webPush from 'npm:web-push@3.6.7';
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@6.1.3';

const PROJECT = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SERVICE_API_KEYS = new Set(Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}')));
const PUBLIC_KEY = Deno.env.get('PORTAL_VAPID_PUBLIC_KEY') || '';
const PRIVATE_KEY = Deno.env.get('PORTAL_VAPID_PRIVATE_KEY') || '';
const SITE = 'https://1st-petaling-jaya-boys-brigade.github.io';
const ORIGIN = Deno.env.get('PORTAL_PUSH_ORIGIN') || SITE;
const CLIENT_ORIGINS = new Set([ORIGIN, 'https://localhost']);
const encoder = new TextEncoder();
const dayMs = 86_400_000;
const MEMBER_FIELDS = 'ic,email,name,rank,department';
const ACTIONS_ISSUER = 'https://token.actions.githubusercontent.com';
const ACTIONS_KEYS = createRemoteJWKSet(new URL(ACTIONS_ISSUER + '/.well-known/jwks'));
const REMINDER_WORKFLOW = '1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/.github/workflows/task-overdue-reminders.yml@refs/heads/main';
const PROOF_IMAGE_MAX_BYTES = 256 * 1024;
const PROOF_PDF_MAX_BYTES = 2 * 1024 * 1024;
const PROOF_BUCKET = 'uniform-payment-proofs';
const proofOrderPattern = /^BB-(?:[0-9]{4}(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[A-Z][0-9]{2}|[A-F0-9]{16})$/;
const MESSAGES: Record<string, [string, string, string]> = {
  announcement: ['Company announcement', 'A new announcement is available in the portal.', 'home'],
  task_assigned: ['Task assigned', 'Open the portal to view your task.', 'tasks'],
  task_comment: ['New task comment', 'Open the portal to view the comment.', 'tasks'],
  mention: ['New mention', 'You were mentioned in the portal.', 'tasks'],
  form: ['New form', 'A form is available in the portal.', 'order'],
  resource: ['New resource', 'A resource is available in the portal.', 'resources'],
  order_status: ['Order update', 'Open the portal to view your order status.', 'member'],
  forum_reply: ['Forum activity', 'There is a new reply or mention in the portal.', 'forum'],
  task_due_soon: ['Task due soon', 'You have tasks due within 2 days. Open Projects & Tasks to review.', 'tasks'],
  task_overdue: ['Overdue task reminder', 'Open Projects & Tasks to review your overdue tasks.', 'tasks'],
  test: ['1st PJ BB test notification', 'Background notifications are working on this device.', 'home'],
};

type Member = { ic: string; email: string; name: string; rank: string; department: string; password?: string };
type Device = { endpoint: string; member_ic: string; device_hash: string; p256dh: string; auth_key: string };
type ReminderAssignment = { assignee_ic?: string; assignee_email?: string; assignee_name?: string; reminder_kind?: string; due_day?: string };
type SignIn = { email: string; expires_at: string };
type FcmServiceAccount = { project_id: string; client_email: string; private_key: string };
type PushMeta = { title?: string; body?: string; tab?: string; eventId?: string };

const ALLOWED_TABS = new Set(['home', 'parade', 'tasks', 'resources', 'member', 'forum', 'orders', 'order', 'calendar', 'gallery', 'attendance', 'badges', 'admin']);
let fcmAccountCache: FcmServiceAccount | null | undefined;
let fcmTokenCache = '';
let fcmTokenExpiry = 0;

class ProviderRejected extends Error {}

function getFcmServiceAccount(): FcmServiceAccount | null {
  if (fcmAccountCache !== undefined) return fcmAccountCache;
  const raw = (Deno.env.get('FCM_SERVICE_ACCOUNT_JSON') || '').trim();
  if (!raw) {
    fcmAccountCache = null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.project_id === 'string' &&
      typeof parsed.client_email === 'string' &&
      typeof parsed.private_key === 'string'
    ) {
      fcmAccountCache = {
        project_id: parsed.project_id.trim(),
        client_email: parsed.client_email.trim(),
        private_key: parsed.private_key.replace(/\\n/g, '\n'),
      };
      return fcmAccountCache;
    }
  } catch {
    // Ignore malformed secret configuration safely
  }
  fcmAccountCache = null;
  return null;
}

function base64Url(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function pemToBytes(pem: string): Uint8Array {
  const clean = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function cleanPushText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

async function getFcmAccessToken(account: FcmServiceAccount): Promise<string> {
  const now = Date.now();
  if (fcmTokenCache && now < fcmTokenExpiry) return fcmTokenCache;
  const keyBytes = pemToBytes(account.private_key);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyBytes.buffer as ArrayBuffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const nowSec = Math.floor(now / 1000);
  const unsigned = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + base64Url(JSON.stringify({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    exp: nowSec + 3600,
    iat: nowSec,
  }));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, encoder.encode(unsigned));
  const assertion = unsigned + '.' + base64Url(new Uint8Array(signature));
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('FCM OAuth token exchange failed');
  }
  const tokenJson = await response.json();
  if (!tokenJson?.access_token) throw new Error('FCM OAuth token missing');
  fcmTokenCache = String(tokenJson.access_token);
  const expiresIn = typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 3600;
  fcmTokenExpiry = now + Math.max(60, expiresIn - 300) * 1000;
  return fcmTokenCache;
}

async function sendFcmTopic(account: FcmServiceAccount, accessToken: string, topic: string, category: string, targetId: string, meta?: PushMeta, tagOverride?: string): Promise<boolean> {
  const [defaultTitle, defaultBody, defaultTab] = MESSAGES[category];
  const title = cleanPushText(meta?.title, 80) || defaultTitle;
  const body = cleanPushText(meta?.body, 160) || defaultBody;
  const rawTab = typeof meta?.tab === 'string' ? meta.tab.trim().toLowerCase() : '';
  const tab = ALLOWED_TABS.has(rawTab) ? rawTab : defaultTab;
  const notifTag = tagOverride || meta?.eventId || ('portal_' + String(targetId || category || 'general'));
  const fcmUrl = 'https://fcm.googleapis.com/v1/projects/' + encodeURIComponent(account.project_id) + '/messages:send';
  const payload = {
    message: {
      topic,
      notification: { title, body },
      data: {
        title,
        body,
        snippet: body,
        category,
        tab,
        targetId,
        ...(meta?.eventId ? { notifId: meta.eventId } : {}),
      },
      android: {
        priority: 'HIGH',
        notification: {
          channel_id: 'portal-alerts-v2',
          notification_priority: 'PRIORITY_MAX',
          visibility: 'PUBLIC',
          default_sound: true,
          default_vibrate_timings: true,
          sound: 'portal_chime',
          icon: 'ic_launcher',
          tag: notifTag,
        },
      },
    },
  };
  const response = await fetch(fcmUrl, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new ProviderRejected('FCM provider rejected delivery');
  return true;
}

async function fanoutFcm(topics: string[], category: string, target: string, targetId = '', meta?: PushMeta, dedupDaily = false) {
  const account = getFcmServiceAccount();
  if (!account || !topics.length) return { sent: 0, failed: 0 };
  let accessToken = '';
  try {
    accessToken = await getFcmAccessToken(account);
  } catch {
    return { sent: 0, failed: topics.length };
  }
  const ledgerPrefix = category === 'task_due_soon' ? 'fcm/due_soon/' : 'fcm/';
  const dailyTag = dedupDaily ? ('portal_' + category + '_' + target) : undefined;
  let sent = 0;
  let failed = 0;
  for (let index = 0; index < topics.length; index += 10) {
    const results = await Promise.allSettled(topics.slice(index, index + 10).map(async topic => {
      if (!dedupDaily) return sendFcmTopic(account, accessToken, topic, category, targetId, meta);
      const key = await hash(ledgerPrefix + topic);
      const claim = await db<unknown[]>('bb_task_reminder_deliveries?on_conflict=reminder_day,recipient_key', 'POST',
        { reminder_day: target, recipient_key: key }, 'resolution=ignore-duplicates,return=representation');
      if (!claim.length) return false;
      try {
        return await sendFcmTopic(account, accessToken, topic, category, '', meta, dailyTag);
      } catch (error) {
        if (error instanceof ProviderRejected) {
          await db('bb_task_reminder_deliveries?' + filter('reminder_day', target) + '&' + filter('recipient_key', key), 'DELETE');
        }
        throw error;
      }
    }));
    for (const result of results) {
      if (result.status === 'rejected') failed++;
      else if (result.value) sent++;
    }
  }
  return { sent, failed };
}

const normalize = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const accountEmail = (member: Member) => normalize(member.email || member.ic.split('__')[0]);
const hex = (bytes: Uint8Array) => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const hash = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
const tokenPattern = /^[\da-f]{64}$/;
const filter = (column: string, value: string) => column + '=eq.' + encodeURIComponent(value);

async function db<T>(path: string, method = 'GET', body?: unknown, prefer?: string): Promise<T> {
  const response = await fetch(PROJECT + '/rest/v1/' + path, {
    method,
    headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error('Database request failed');
  const result = await response.text();
  return result ? JSON.parse(result) : undefined as T;
}

function budget(key: string, limit: number, seconds: number) {
  return db<boolean>('rpc/rpc_claim_portal_push_limit', 'POST', { p_key: key, p_limit: limit, p_seconds: seconds });
}

async function isReminderSender(request: Request) {
  if (request.headers.has('origin')) return false;
  const key = request.headers.get('apikey');
  if (key && (key === SERVICE || SERVICE_API_KEYS.has(key))) return true;

  const authorization = request.headers.get('authorization') || '';
  if (SERVICE && authorization === 'Bearer ' + SERVICE) return true;
  // Legacy service-role JWTs can differ from the function's injected key.
  // Have PostgREST validate the JWT and require permission on a server-only table.
  const legacyKey = key || authorization.replace(/^Bearer /, '');
  if (!/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(legacyKey)) return false;
  const response = await fetch(PROJECT + '/rest/v1/bb_portal_push_devices?select=endpoint&limit=0', {
    headers: { apikey: legacyKey, Authorization: 'Bearer ' + legacyKey },
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  await response.body?.cancel();
  return response.ok;
}

async function isScheduledReminderJob(request: Request) {
  const token = request.headers.get('X-Portal-Reminder-Identity');
  if (request.headers.has('origin') || !token || token.length > 8192) return false;
  try {
    const { payload } = await jwtVerify(token, ACTIONS_KEYS, {
      algorithms: ['RS256'],
      issuer: ACTIONS_ISSUER,
      audience: PROJECT + '/functions/v1/portal-web-push/scheduled-reminders',
      requiredClaims: ['exp', 'iat'],
      maxTokenAge: '10m',
    });
    return payload.repository_id === '1188705089' && payload.ref === 'refs/heads/main' &&
      payload.workflow_ref === REMINDER_WORKFLOW &&
      ['schedule', 'workflow_dispatch'].includes(String(payload.event_name));
  } catch {
    return false;
  }
}

function active(member: Member) {
  return !['deleted', 'archived_deleted'].includes(normalize(member.department)) && !normalize(member.ic).startsWith('archived_');
}

async function blockedEmails() {
  const [row] = await db<{ value: string | unknown[] }[]>('bb_config?select=value&key=eq.bb_blocked_emails');
  const values = typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value || [];
  if (!Array.isArray(values)) throw new Error('Invalid access configuration');
  return new Set(values.map(value => normalize(typeof value === 'object' && value ? value.email : value)));
}

async function matchesPassword(password: string, stored: string) {
  const fields = stored.match(/^pbkdf2:sha256:100000:([a-f\d]{32}):([a-f\d]{64})$/i);
  if (!fields) return false;
  const salt = Uint8Array.from(fields[1].match(/../g)!, n => parseInt(n, 16));
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const derived = hex(new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256)));
  const expected = fields[2].toLowerCase();
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ derived.charCodeAt(i);
  return difference === 0;
}

async function issueSession(input: Record<string, unknown>, request: Request) {
  const email = normalize(input.email);
  const password = typeof input.password === 'string' ? input.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !password || password.length > 1024) return null;
  const ip = request.headers.get('x-real-ip') || request.headers.get('cf-connecting-ip') || 'unknown';
  if (!await budget('sign-in-ip:' + await hash(ip), 120, 900) || !await budget('sign-in-email:' + await hash(email), 8, 900)) return null;
  const [primary, accounts, blocked] = await Promise.all([
    db<Member[]>('bb_members?select=' + MEMBER_FIELDS + ',password&' + filter('ic', email)),
    db<Member[]>('bb_members?select=' + MEMBER_FIELDS + ',password&email=ilike.' + encodeURIComponent(email.replace(/[\\%_*]/g, '\\$&')) + '&order=ic.asc&limit=20'),
    blockedEmails(),
  ]);
  const account = [...primary, ...accounts].find(member => accountEmail(member) === email && active(member) && member.password);
  if (!account || blocked.has(email) || !await matchesPassword(password, account.password!)) return null;
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = new Date(Date.now() + (input.remember === false ? dayMs / 2 : 30 * dayMs)).toISOString();
  await db('bb_portal_push_sessions', 'POST', { token_hash: await hash(token), email, expires_at: expiresAt });
  return { token, expiresAt };
}

function webPushEndpoint(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.pathname === '/') return '';
    const host = url.hostname;
    const supported = host.endsWith('.push.apple.com')
      || (host === 'fcm.googleapis.com' && url.pathname.startsWith('/fcm/send/'))
      || (host === 'updates.push.services.mozilla.com' && url.pathname.startsWith('/wpush/'))
      || host.endsWith('.notify.windows.com');
    return supported ? url.href : '';
  } catch { return ''; }
}

function topicPart(value: string) {
  return normalize(value).replace(/[^a-z0-9\-_~]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 100);
}

async function scheduledReminderTopics() {
  let assignments: ReminderAssignment[] = [];
  let blocked: Set<string>;
  try {
    const [rows, blockedSet] = await Promise.all([
      db<ReminderAssignment[]>('rpc/rpc_task_reminder_assignments', 'POST', {}),
      blockedEmails(),
    ]);
    assignments = Array.isArray(rows) ? rows : [];
    blocked = blockedSet;
  } catch {
    const [rows, blockedSet] = await Promise.all([
      db<ReminderAssignment[]>('rpc/rpc_overdue_reminder_assignments', 'POST', {}),
      blockedEmails(),
    ]);
    assignments = Array.isArray(rows) ? rows.map(row => ({ ...row, reminder_kind: 'overdue' })) : [];
    blocked = blockedSet;
  }
  if (!assignments.length) return { overdueTopics: [] as string[], dueSoonTopics: [] as string[] };

  const members: Member[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = await db<Member[]>('bb_members?select=ic,email,name,department&order=ic.asc&limit=200&offset=' + offset);
    members.push(...page);
    if (page.length < 200) break;
  }
  const activeMembers = members.filter(active);
  const topicCounts = new Map<string, number>();
  for (const member of activeMembers) {
    const part = topicPart(accountEmail(member));
    if (part) topicCounts.set(part, (topicCounts.get(part) || 0) + 1);
  }
  const findMember = (key: string, field: 'ic' | 'email' | 'name') => {
    if (!key) return null;
    const matches = activeMembers.filter(member => normalize(member[field]) === key);
    return matches.length === 1 ? matches[0] : null;
  };
  const overdueTopics = new Set<string>();
  const dueSoonTopics = new Set<string>();
  for (const assignment of assignments) {
    const keys = [assignment.assignee_ic, assignment.assignee_email]
      .flatMap(value => (value || '').split(',').map(normalize)).filter(Boolean);
    const matches = keys.length ? keys.map(key => findMember(key, 'ic') || findMember(key, 'email'))
      : [findMember(normalize(assignment.assignee_name), 'name')];
    const targetSet = assignment.reminder_kind === 'due_soon' ? dueSoonTopics : overdueTopics;
    for (const member of matches) {
      if (!member || !active(member)) continue;
      const memberIdentity = accountEmail(member);
      if (!memberIdentity || blocked.has(memberIdentity)) continue;
      const part = topicPart(memberIdentity);
      if (part && topicCounts.get(part) === 1) targetSet.add('user_' + part);
    }
  }
  return {
    overdueTopics: [...overdueTopics].sort(),
    dueSoonTopics: [...dueSoonTopics].sort(),
  };
}

const nco = (member: Member) => ['lance corporal', 'corporal', 'sergeant', 'staff sergeant', 'warrant officer'].includes(normalize(member.rank));
const officer = (member: Member) => ['captain', 'honarary captain', 'honorary captain', 'lieutenant', 'chaplain', 'warrant officer', 'instructor'].includes(normalize(member.rank));
const departmentTopic = (member: Member) => normalize(member.department) && normalize(member.department) !== 'none' ? 'dept_' + topicPart(member.department) : '';

function targetTopics(member: Member) {
  return new Set([
    'announcements', departmentTopic(member),
    ...(nco(member) || officer(member) ? ['dept_nco'] : []),
    ...(officer(member) || normalize(member.rank) === 'staff sergeant' ? ['dept_officers'] : []),
    ...[member.ic, member.email, accountEmail(member), member.name, member.name?.replace(/\s+/g, '')].filter(Boolean).map(id => 'user_' + topicPart(id)),
  ]);
}

async function recipients(topics: string[]) {
  if (!topics.length) return [];
  const [devices, blocked] = await Promise.all([
    db<Device[]>('bb_portal_push_devices?select=*&order=endpoint.asc&limit=1000'), blockedEmails(),
  ]);
  if (!devices.length) return [];
  const ids = Array.from(new Set(devices.map(device => device.member_ic)));
  const members: Member[] = [];
  for (let offset = 0; offset < ids.length; offset += 50) {
    const chunk = ids.slice(offset, offset + 50).map(id => '"' + id.replace(/["\\]/g, '\\$&') + '"').join(',');
    members.push(...await db<Member[]>('bb_members?select=' + MEMBER_FIELDS + '&ic=in.(' + encodeURIComponent(chunk) + ')'));
  }
  const matches = members.filter(member => active(member) && !blocked.has(accountEmail(member)))
    .map(member => ({ member, topics: targetTopics(member) }));
  const eligible = new Set<string>();
  for (const topic of topics) {
    const owners = matches.filter(match => match.topics.has(topic));
    if (topic.startsWith('user_') && owners.length !== 1) continue;
    for (const { member } of owners) eligible.add(member.ic);
  }
  return devices.filter(device => eligible.has(device.member_ic));
}

async function deliver(device: Device, type: string, target: string, targetId = '', meta?: PushMeta) {
  const endpoint = webPushEndpoint(device.endpoint);
  if (!endpoint) return false;
  const [defaultTitle, defaultBody, defaultTab] = MESSAGES[type];
  const title = cleanPushText(meta?.title, 80) || defaultTitle;
  const body = cleanPushText(meta?.body, 160) || defaultBody;
  const rawTab = typeof meta?.tab === 'string' ? meta.tab.trim().toLowerCase() : '';
  const tab = ALLOWED_TABS.has(rawTab) ? rawTab : defaultTab;
  const params = new URLSearchParams({ notif_tab: tab, notif_cat: type });
  if (targetId) params.set('notif_target', targetId);
  if (meta?.eventId) params.set('notif_id', meta.eventId);
  const url = './index.html?' + params.toString() + '#' + tab;
  const isReminder = type === 'task_overdue' || type === 'task_due_soon';
  const details = webPush.generateRequestDetails({ endpoint, keys: { p256dh: device.p256dh, auth: device.auth_key } }, JSON.stringify({
    title, body, tab, category: type, targetId, tag: meta?.eventId || 'portal-web-' + type + '-' + target,
    notifId: meta?.eventId, url,
  }), { TTL: isReminder ? 43_200 : 3_600, urgency: 'high', vapidDetails: { subject: SITE, publicKey: PUBLIC_KEY, privateKey: PRIVATE_KEY } });
  const response = await fetch(endpoint, {
    method: 'POST', headers: details.headers as HeadersInit, body: new Uint8Array(details.body!),
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  if ([404, 410].includes(response.status)) {
    await db('bb_portal_push_devices?' + filter('endpoint', endpoint) + '&' + filter('device_hash', device.device_hash), 'DELETE');
    return false;
  }
  if (!response.ok) throw new ProviderRejected('Push provider rejected delivery');
  return true;
}

async function fanout(devices: Device[], type: string, target: string, targetId = '', meta?: PushMeta, dedupDaily = false) {
  const ledgerPrefix = type === 'task_due_soon' ? 'web/due_soon/' : 'web/';
  let sent = 0;
  let failed = 0;
  for (let index = 0; index < devices.length; index += 10) {
    const results = await Promise.allSettled(devices.slice(index, index + 10).map(async device => {
      if (!dedupDaily) return deliver(device, type, target, targetId, meta);
      const key = await hash(ledgerPrefix + device.endpoint);
      const claim = await db<unknown[]>('bb_task_reminder_deliveries?on_conflict=reminder_day,recipient_key', 'POST',
        { reminder_day: target, recipient_key: key }, 'resolution=ignore-duplicates,return=representation');
      if (!claim.length) return false;
      try {
        return await deliver(device, type, target, '', meta);
      } catch (error) {
        // Retry explicit provider rejections on the next run. Keep the claim if the outcome is unknown.
        if (error instanceof ProviderRejected) {
          await db('bb_task_reminder_deliveries?' + filter('reminder_day', target) + '&' + filter('recipient_key', key), 'DELETE');
        }
        throw error;
      }
    }));
    for (const result of results) {
      if (result.status === 'rejected') failed++;
      else if (result.value) sent++;
    }
  }
  return { sent, failed };
}

async function readPaymentUpload(request: Request) {
  const limit = PROOF_PDF_MAX_BYTES + 4096;
  const declaredSize = Number(request.headers.get('content-length'));
  if (declaredSize > limit) return null;
  const reader = request.body!.getReader();
  let buffer = new Uint8Array(Number.isSafeInteger(declaredSize) && declaredSize > 0 ? declaredSize : 64 * 1024);
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.length > limit) {
      await reader.cancel();
      return null;
    }
    if (size + value.length > buffer.length) {
      const next = new Uint8Array(Math.min(limit, Math.max(buffer.length * 2, size + value.length)));
      next.set(buffer.subarray(0, size));
      buffer = next;
    }
    buffer.set(value, size);
    size += value.length;
  }
  return new Response(buffer.subarray(0, size), {
    headers: { 'Content-Type': request.headers.get('content-type')! },
  }).formData();
}

async function paymentProofExtension(file: FormDataEntryValue | null) {
  if (!(file instanceof File)) return '';
  if (file.type === 'application/pdf') {
    if (file.size > PROOF_PDF_MAX_BYTES) return '';
    const [header, tail] = await Promise.all([file.slice(0, 5).text(), file.slice(-1024).text()]);
    return header === '%PDF-' && /%%EOF\s*$/.test(tail) ? '.pdf' : '';
  }
  if (file.type !== 'image/jpeg' || file.size < 5 || file.size > PROOF_IMAGE_MAX_BYTES) return '';
  const [first, last] = await Promise.all([file.slice(0, 3).arrayBuffer(), file.slice(-2).arrayBuffer()]);
  const [start, end] = [new Uint8Array(first), new Uint8Array(last)];
  return start[0] === 255 && start[1] === 216 && start[2] === 255 && end[0] === 255 && end[1] === 217 ? '.jpg' : '';
}

function proofStorage(path: string, method: string, body?: BodyInit, headers: Record<string, string> = {}, timeout = 7500) {
  return fetch(PROJECT + '/storage/v1/object/' + path, {
    method,
    body,
    headers: { apikey: SERVICE, Authorization: 'Bearer ' + SERVICE, ...headers },
    signal: AbortSignal.timeout(timeout),
    redirect: 'error',
  });
}

Deno.serve(async request => {
  const origin = request.headers.get('origin');
  const trustedOrigin = Boolean(origin && CLIENT_ORIGINS.has(origin));
  const cors = { 'Access-Control-Allow-Origin': trustedOrigin ? origin! : ORIGIN, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin', 'Cache-Control': 'no-store' };
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: cors });
  if (origin && !trustedOrigin) return json({ error: 'Invalid request origin' }, 403);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method === 'GET') return json({ applicationServerKey: PUBLIC_KEY });
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const hasWebPush = Boolean(PUBLIC_KEY && PRIVATE_KEY);
  const hasFcm = Boolean(getFcmServiceAccount());
  try {
    let data;
    let proof: FormDataEntryValue | null = null;
    if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
      if (!trustedOrigin || !request.body) return json({ error: 'Invalid upload request' }, 403);
      const form = await readPaymentUpload(request);
      if (!form) return json({ error: 'Proof of payment exceeds the upload limit' }, 413);
      data = { action: 'payment_proof_upload', token: form.get('token'), member: form.get('member'), order: form.get('order') };
      proof = form.get('proof');
    } else {
      const raw = await request.text();
      if (raw.length > 12_000) return json({ error: 'Invalid request' }, 413);
      data = JSON.parse(raw);
    }
    const action = data?.action;
    if (!hasWebPush && !hasFcm && !['session', 'signout', 'payment_proof_upload', 'payment_proof_view', 'payment_proof_delete'].includes(action)) {
      return json({ error: 'Push service is unavailable' }, 503);
    }
    const rawTopics = Array.isArray(data?.topics) ? data.topics : [];
    const topics = Array.from(new Set<string>(rawTopics.slice(0, 100).filter((topic: unknown) =>
      typeof topic === 'string' && /^(announcements|(?:user|dept)_[\w~-]{1,108})$/.test(topic))));

    if (action === 'remind' || action === 'scheduled_remind') {
      const scheduled = action === 'scheduled_remind';
      const authorized = scheduled ? await isScheduledReminderJob(request) : await isReminderSender(request);
      if (!authorized) return json({ error: 'Unauthorized' }, 401);
      if (scheduled && (!hasWebPush || !hasFcm)) return json({ error: 'Push provider configuration is incomplete' }, 503);
      const rawDueSoon = Array.isArray(data?.dueSoonTopics) ? data.dueSoonTopics : [];
      const sanitizedDueSoon = Array.from(new Set<string>(rawDueSoon.slice(0, 100).filter((topic: unknown) =>
        typeof topic === 'string' && /^user_[\w~-]{1,108}$/.test(topic))));
      const topicBuckets = scheduled
        ? await scheduledReminderTopics()
        : { overdueTopics: topics.filter(topic => topic.startsWith('user_')), dueSoonTopics: sanitizedDueSoon };
      const overdueTopics = topicBuckets.overdueTopics;
      const dueSoonTopics = topicBuckets.dueSoonTopics;
      if (scheduled && data.dryRun === true) {
        await getFcmAccessToken(getFcmServiceAccount()!);
        return json({
          dryRun: true,
          recipients: overdueTopics.length + dueSoonTopics.length,
          overdueRecipients: overdueTopics.length,
          dueSoonRecipients: dueSoonTopics.length,
        });
      }
      const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
      const expired = encodeURIComponent(new Date().toISOString());
      await Promise.all([
        db('bb_portal_push_sessions?expires_at=lt.' + expired, 'DELETE'),
        db('bb_portal_push_limits?resets_at=lt.' + expired, 'DELETE'),
        db('bb_task_reminder_deliveries?reminder_day=lt.' + new Date(Date.now() - 7 * dayMs).toISOString().slice(0, 10), 'DELETE'),
      ]);
      const [webOverdue, fcmOverdue, webDueSoon, fcmDueSoon] = await Promise.all([
        hasWebPush && overdueTopics.length ? fanout(await recipients(overdueTopics), 'task_overdue', day, '', undefined, true) : Promise.resolve({ sent: 0, failed: 0 }),
        hasFcm && overdueTopics.length ? fanoutFcm(overdueTopics, 'task_overdue', day, '', undefined, true) : Promise.resolve({ sent: 0, failed: 0 }),
        hasWebPush && dueSoonTopics.length ? fanout(await recipients(dueSoonTopics), 'task_due_soon', day, '', undefined, true) : Promise.resolve({ sent: 0, failed: 0 }),
        hasFcm && dueSoonTopics.length ? fanoutFcm(dueSoonTopics, 'task_due_soon', day, '', undefined, true) : Promise.resolve({ sent: 0, failed: 0 }),
      ]);
      const webSent = webOverdue.sent + webDueSoon.sent;
      const webFailed = webOverdue.failed + webDueSoon.failed;
      const fcmSent = fcmOverdue.sent + fcmDueSoon.sent;
      const fcmFailed = fcmOverdue.failed + fcmDueSoon.failed;
      const combined = {
        sent: webSent,
        failed: webFailed,
        fcmSent,
        fcmFailed,
        overdueSent: webOverdue.sent + fcmOverdue.sent,
        dueSoonSent: webDueSoon.sent + fcmDueSoon.sent,
      };
      const failed = webFailed || fcmFailed;
      return json(combined, failed && (scheduled || !(webSent || fcmSent)) ? 502 : 200);
    }
    if (!trustedOrigin) return json({ error: 'Invalid request origin' }, 403);
    if (action === 'session') {
      const result = await issueSession(data, request);
      return result ? json(result) : json({ error: 'Portal sign-in could not be verified' }, 401);
    }
    if (action === 'payment_proof_view' || action === 'payment_proof_delete') {
      if (typeof data.token !== 'string' || !tokenPattern.test(data.token) || !proofOrderPattern.test(data.order)) {
        return json({ error: 'Invalid proof request' }, 400);
      }
      const admin = await db<{ valid: boolean; scope: string; permissions?: string[] }>(
        'rpc/rpc_verify_admin_session', 'POST', { p_token: data.token }
      );
      if (!admin?.valid || (admin.scope !== 'super_admin' && !admin.permissions?.includes('uniform'))) {
        return json({ error: 'Uniform order access required' }, 403);
      }
      if (action === 'payment_proof_delete') {
        const [order] = await db<{ ic: string; has_payment_proof?: boolean }[]>(
          'bb_orders?select=ic,has_payment_proof&' + filter('order_number', data.order) + '&limit=1'
        );
        if (!order || !order.ic) return json({ ok: true, deleted: 0 });
        const basePath = PROOF_BUCKET + '/' + await hash(order.ic) + '/' + data.order;
        let deleted = 0;
        let deleteFailed = false;
        for (const ext of ['.jpg', '.pdf']) {
          const res = await proofStorage(basePath + ext, 'DELETE');
          if (res.ok) {
            deleted++;
            await res.body?.cancel();
          } else {
            const errText = await res.text().catch(() => '');
            if (res.status !== 404 && !(res.status === 400 && /not_found|not found/i.test(errText))) {
              deleteFailed = true;
            }
          }
        }
        if (deleteFailed) return json({ error: 'Payment proof could not be deleted' }, 502);
        return json({ ok: true, deleted });
      }
      const [order] = await db<{ ic: string }[]>('bb_orders?select=ic&has_payment_proof=eq.true&' + filter('order_number', data.order) + '&limit=1');
      if (!order) return json({ error: 'Payment proof is unavailable' }, 404);
      const path = PROOF_BUCKET + '/' + await hash(order.ic) + '/' + data.order;
      const options = JSON.stringify({ expiresIn: 120 });
      const headers = { 'Content-Type': 'application/json' };
      let result = await proofStorage('sign/' + path + '.jpg', 'POST', options, headers);
      let contentType = 'image/jpeg';
      if (result.status === 404 || result.status === 400) {
        await result.body?.cancel();
        result = await proofStorage('sign/' + path + '.pdf', 'POST', options, headers);
        contentType = 'application/pdf';
      }
      if (!result.ok) return json({ error: 'Payment proof is unavailable' }, 404);
      const { signedURL } = await result.json();
      if (typeof signedURL !== 'string' || !signedURL.startsWith('/object/sign/')) {
        return json({ error: 'Payment proof is unavailable' }, 502);
      }
      const url = new URL(PROJECT + '/storage/v1' + signedURL);
      if (contentType === 'application/pdf') url.searchParams.set('download', 'payment-proof.pdf');
      return json({ url: url.href, contentType });
    }
    const deviceKey = typeof data.deviceKey === 'string' ? data.deviceKey : '';
    const endpoint = webPushEndpoint(data.subscription?.endpoint || data.endpoint);
    if (action === 'unregister' && endpoint && tokenPattern.test(deviceKey)) {
      await db('bb_portal_push_devices?' + filter('endpoint', endpoint) + '&' + filter('device_hash', await hash(deviceKey)), 'DELETE');
      return json({ ok: true });
    }
    if (typeof data.token !== 'string' || !tokenPattern.test(data.token)) return json({ error: 'Sign in to use notifications' }, 401);
    const tokenHash = await hash(data.token);
    if (action === 'signout') {
      await db('bb_portal_push_sessions?' + filter('token_hash', tokenHash), 'DELETE');
      return json({ ok: true });
    }
    const [session] = await db<SignIn[]>('bb_portal_push_sessions?select=email,expires_at&' + filter('token_hash', tokenHash));
    if (!session || Date.parse(session.expires_at) <= Date.now() || (await blockedEmails()).has(session.email)) return json({ error: 'Sign in to use notifications' }, 401);
    const [actor] = await db<Member[]>('bb_members?select=' + MEMBER_FIELDS + '&' + filter('ic', String(data.member || '').slice(0, 254)));
    if (!actor || !active(actor) || accountEmail(actor) !== session.email) return json({ error: 'Member could not be verified' }, 403);

    if (action === 'payment_proof_upload') {
      const extension = await paymentProofExtension(proof);
      if (!proofOrderPattern.test(data.order) || !(proof instanceof File) || !extension) {
        return json({ error: 'A valid JPEG screenshot or PDF receipt is required' }, 400);
      }
      if (!await budget('payment-proof:' + await hash(session.email), 16, 86400)) {
        return json({ error: 'Too many payment proof uploads' }, 429);
      }
      const path = PROOF_BUCKET + '/' + await hash(actor.ic) + '/' + data.order + extension;
      const result = await proofStorage(path, 'POST', proof, {
        'Content-Type': proof.type,
        'Cache-Control': 'private, no-store',
      }, extension === '.pdf' ? 25000 : 7500);
      if (result.ok) return json({ ok: true });
      if (result.status === 409 || result.status === 400) {
        const existing = await proofStorage(path, 'HEAD');
        if (existing.ok) return json({ ok: true });
      }
      return json({ error: 'Proof of payment could not be stored' }, 502);
    }

    if (action === 'register') {
      if (!hasWebPush) return json({ error: 'Web Push is unavailable' }, 503);
      const p256dh = data.subscription?.keys?.p256dh;
      const authKey = data.subscription?.keys?.auth;
      if (!endpoint || !tokenPattern.test(deviceKey) || typeof p256dh !== 'string' || !/^[\w-]{87}$/.test(p256dh)
          || typeof authKey !== 'string' || !/^[\w-]{22}$/.test(authKey)) return json({ error: 'Invalid Web Push subscription' }, 400);
      if (!await budget('register:' + await hash(session.email), 15, 900)) return json({ error: 'Too many registration attempts' }, 429);
      const deviceHash = await hash(deviceKey);
      const record = { endpoint, member_ic: actor.ic, device_hash: deviceHash, p256dh, auth_key: authKey };
      const added = await db<Device[]>('bb_portal_push_devices?on_conflict=endpoint', 'POST', record, 'resolution=ignore-duplicates,return=representation');
      if (!added.length) {
        const changed = await db<Device[]>('bb_portal_push_devices?' + filter('endpoint', endpoint) + '&' + filter('device_hash', deviceHash), 'PATCH', record, 'return=representation');
        if (!changed.length) return json({ error: 'Reset the device subscription and try again' }, 409);
      }
      return json({ ok: true });
    }
    if (action === 'test' && endpoint && tokenPattern.test(deviceKey)) {
      if (!hasWebPush) return json({ error: 'Web Push is unavailable' }, 503);
      if (!await budget('test:' + await hash(session.email), 4, 900)) return json({ error: 'Too many tests' }, 429);
      const devices = await db<Device[]>('bb_portal_push_devices?select=*&' + filter('endpoint', endpoint)
        + '&' + filter('member_ic', actor.ic) + '&' + filter('device_hash', await hash(deviceKey)));
      const result = await fanout(devices, 'test', String(Date.now()));
      return json(result, result.sent ? 200 : 409);
    }
    if (action !== 'notify' || typeof data.category !== 'string' || !Object.hasOwn(MESSAGES, data.category)
        || data.category === 'test') return json({ error: 'Invalid notification' }, 400);
    if (!await budget('notify:' + await hash(session.email), 20, 60)) return json({ error: 'Too many notifications' }, 429);
    const category: string = data.category;
    const privileged = ['announcement', 'order_status', 'resource', 'form'].includes(category) || topics.some(topic => !topic.startsWith('user_'));
    let staff = officer(actor);
    if (privileged && !staff) {
      const role = await db<{ role?: string }>('rpc/rpc_get_user_role', 'POST', { p_email: session.email });
      staff = ['admin', 'super_admin'].includes(role?.role || '');
    }
    if (['announcement', 'order_status', 'resource', 'form'].includes(category) && !staff) return json({ error: 'Notification audience restricted' }, 403);
    if (['task_assigned', 'task_comment', 'task_due_soon', 'task_overdue', 'mention'].includes(category) && !staff && !nco(actor) && !departmentTopic(actor)) {
      return json({ error: 'Task access required' }, 403);
    }
    const isTaskReminderCategory = category === 'task_due_soon' || category === 'task_overdue';
    const permitted = topics.filter(topic => topic.startsWith('user_') || (!isTaskReminderCategory && (staff || (category !== 'forum_reply' && topic === departmentTopic(actor)))));
    const targetId = String(data.target || '').replace(/[^\w-]/g, '').slice(0, 80);
    const target = targetId || String(Date.now());
    const meta: PushMeta = {
      title: typeof data.title === 'string' ? data.title : undefined,
      body: typeof data.body === 'string' ? data.body : undefined,
      tab: typeof data.tab === 'string' ? data.tab : undefined,
      eventId: category === 'task_comment' && typeof data.eventId === 'string' && /^notif-mention-[\w-]{1,80}$/.test(data.eventId)
        ? data.eventId : undefined,
    };
    const [webResult, fcmResult] = await Promise.all([
      hasWebPush ? recipients(permitted).then(devices => fanout(devices, category, target, targetId, meta, false))
        .catch(() => ({ sent: 0, failed: 1 })) : Promise.resolve({ sent: 0, failed: 0 }),
      hasFcm ? fanoutFcm(permitted, category, target, targetId, meta, false) : Promise.resolve({ sent: 0, failed: 0 }),
    ]);
    const combined = {
      sent: webResult.sent,
      failed: webResult.failed,
      fcmSent: fcmResult.sent,
      fcmFailed: fcmResult.failed,
    };
    const totalSent = webResult.sent + fcmResult.sent;
    const totalFailed = webResult.failed + fcmResult.failed;
    return json(combined, totalFailed && !totalSent ? 502 : 200);
  } catch {
    return json({ error: 'Portal service could not complete the request' }, 500);
  }
});
