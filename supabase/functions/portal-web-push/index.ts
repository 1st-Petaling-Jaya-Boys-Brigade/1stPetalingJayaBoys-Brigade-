import webPush from 'npm:web-push@3.6.7';
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@6.1.3';
import { handleTaskRequest, isTaskAction } from './task-brief.ts';
import { handleParentTaskWrite, isParentTaskWriteAction } from './parent-task.ts';

const PROJECT = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SERVICE_API_KEYS = new Set(Object.values(JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}')));
const PUBLIC_KEY = Deno.env.get('PORTAL_VAPID_PUBLIC_KEY') || '';
const PRIVATE_KEY = Deno.env.get('PORTAL_VAPID_PRIVATE_KEY') || '';
const SITE = 'https://1st-petaling-jaya-boys-brigade.github.io';
const ORIGIN = Deno.env.get('PORTAL_PUSH_ORIGIN') || SITE;
const CLIENT_ORIGINS = new Set([ORIGIN, 'https://localhost', 'capacitor://localhost']);
const encoder = new TextEncoder();
const dayMs = 86_400_000;
const MEMBER_FIELDS = 'ic,email,name,rank,department';
const ACTIONS_ISSUER = 'https://token.actions.githubusercontent.com';
const ACTIONS_KEYS = createRemoteJWKSet(new URL(ACTIONS_ISSUER + '/.well-known/jwks'));
const REMINDER_WORKFLOW = '1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/.github/workflows/task-overdue-reminders.yml@refs/heads/main';
const PROOF_IMAGE_MAX_BYTES = 256 * 1024;
const PROOF_PDF_MAX_BYTES = 2 * 1024 * 1024;
const PROOF_BUCKET = 'uniform-payment-proofs';
const FORM_SIGNATURE_BUCKET = 'form-signatures';
const formOrderPattern = /^FORM-[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}$/;
const formSignaturePattern = /^form-signature:(FORM-[A-F0-9-]{36}\/[0-9]{1,3}\.png)$/;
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

type Member = { ic: string; email: string; name: string; rank: string; department: string; password?: string;
  section?: string; att_section?: string; squad?: string };
type Device = { endpoint: string; member_ic: string; device_hash: string; p256dh: string; auth_key: string };
type ReminderAssignment = { assignee_ic?: string; assignee_email?: string; assignee_name?: string; reminder_kind?: string; due_day?: string };
type SignIn = { email: string; member_ic: string | null; expires_at: string };
type FcmServiceAccount = { project_id: string; client_email: string; private_key: string };
type PushMeta = { title?: string; body?: string; tab?: string; eventId?: string };
type SavedTaskComment = { id?: string; author_email?: string; text?: string; created_at?: string; edited_at?: string };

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

function taskCommentPreview(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return cleanPushText(value
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link]')
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, '[email]')
    .replace(/(?<![\p{L}\p{N}])\+?\d(?:[ .()-]*\d){7,}(?![\p{L}\p{N}])/gu, '[number]'), maxLen);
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
          // Use the installed app's default notification icon.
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
  const selected = typeof input.member === 'string' ? input.member.trim() : '';
  if (selected.length > 254) return null;
  const [primary, accounts, blocked] = await Promise.all([
    db<Member[]>('bb_members?select=' + MEMBER_FIELDS + ',password&' + filter('ic', selected || email)),
    selected ? [] : db<Member[]>('bb_members?select=' + MEMBER_FIELDS + ',password&email=ilike.' + encodeURIComponent(email.replace(/[\\%_*]/g, '\\$&')) + '&order=ic.asc&limit=20'),
    blockedEmails(),
  ]);
  const account = [...primary, ...accounts].find(member => accountEmail(member) === email && active(member) && member.password);
  if (!account || blocked.has(email) || !await matchesPassword(password, account.password!)) return null;
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = new Date(Date.now() + (input.remember === false ? dayMs / 2 : 30 * dayMs)).toISOString();
  await db('bb_portal_push_sessions', 'POST', { token_hash: await hash(token), email, member_ic: account.ic, expires_at: expiresAt });
  return { token, expiresAt, memberIc: account.ic };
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

  const members = await listPushMembers();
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

async function listPushMembers() {
  const members: Member[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = await db<Member[]>('bb_members?select=' + MEMBER_FIELDS + ',section,att_section,squad&order=ic.asc&limit=200&offset=' + offset);
    members.push(...page);
    if (page.length < 200) return members;
  }
}

function taskCommentIdentity(value: unknown) {
  const key = normalize(value).replace(/\s+/g, ' ');
  return /^\d[\d -]*\d$/.test(key) ? key.replace(/[ -]/g, '') : key;
}

function taskCommentDepartmentTopic(member: Member) {
  const department = normalize(member.department);
  if (department === 'officer' || department === 'officers') return 'dept_officers';
  for (const group of ['secretariat', 'logistics', 'media', 'hq']) {
    if (department.includes(group)) return 'dept_' + group;
  }
  return departmentTopic(member);
}

type MentionRoles = { super_admins?: string[]; admins?: Record<string, unknown> };

// Resolve groups from current membership. Never forward raw group topics to devices for targeted messages.
function mentionGroups(member: Member, roles: MentionRoles) {
  const groups = new Set(['announcements']);
  const rank = normalize(member.rank);
  const section = normalize(member.att_section || member.section);
  const dept = normalize(member.department);
  if (officer(member) || ['staff sergeant', 'officer'].includes(rank) || /^officers?$/.test(section) || /^officers?$/.test(dept)) {
    groups.add('dept_officers');
  }
  if (['lance corporal', 'corporal', 'sergeant', 'staff sergeant'].includes(rank)) groups.add('dept_nco');
  if (rank) groups.add('group_rank_' + rank.replace(/\s+/g, '_'));
  for (const word of dept.split(/\W+/)) {
    if (['hq', 'media', 'secretariat', 'logistics'].includes(word)) groups.add('dept_' + word);
  }
  if (/^senior\b/.test(section)) groups.add('group_seniors');
  if (/^(pre[- ]?)?junior\b/.test(section)) groups.add('group_juniors');
  const squad = normalize(member.squad).replace(/squad|platoon|[^a-z0-9]/g, '');
  const code = squad.replace(/^alpha/, 'a').replace(/^papa/, 'p').replace(/^zulu/, 'z');
  if (/^[apz][12]$/.test(code)) groups.add('group_' + code);
  for (const group of ['alpha', 'papa', 'zulu', 'hotel']) {
    if (squad.startsWith(group) || (/^[apzh][12]$/.test(code) && code[0] === group[0])) groups.add('group_' + group);
  }
  const email = accountEmail(member);
  if (email === 'jeshuakoh2008@gmail.com') groups.add('group_creator');
  if (groups.has('group_creator') || roles.super_admins?.includes(email)) groups.add('group_super_admins');
  if (groups.has('group_super_admins') || Array.isArray(roles.admins?.[email])) groups.add('group_admins');
  return groups;
}

async function mentionAudience(members: Member[], actor: Member, blocked: Set<string>, topics: string[], recipientKeys?: unknown[]) {
  const matched = new Set<string>();
  const owners = new Map<string, string | null>();
  const groups = topics.filter(topic => !topic.startsWith('user_'));
  let roles: MentionRoles = {};
  if (groups.some(group => group === 'group_admins' || group === 'group_super_admins')) {
    const [row] = await db<{ value: string | MentionRoles }[]>('bb_config?select=value&key=eq.bb_admin_roles');
    roles = typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value || {};
  }
  for (const member of members) {
    const subscriptions = targetTopics(member);
    const name = normalize(member.name);
    const shortName = name.split(/\s+/)[0];
    const emailPrefix = accountEmail(member).split('@')[0];
    for (const alias of [shortName, emailPrefix, taskCommentIdentity(member.ic)]) {
      if (alias) subscriptions.add('user_' + topicPart(alias));
    }
    for (const topic of subscriptions) {
      if (!topic.startsWith('user_')) continue;
      if (!owners.has(topic)) owners.set(topic, member.ic);
      else if (owners.get(topic) !== member.ic) owners.set(topic, null);
    }
    const membership = mentionGroups(member, roles);
    if (groups.some(group => membership.has(group))) matched.add(member.ic);
  }
  if (Array.isArray(recipientKeys)) {
    const keys = recipientKeys.slice(0, 100).filter(value => typeof value === 'string' && value.length <= 254)
      .map(taskCommentIdentity).filter(key => key && key !== 'unassigned');
    for (const key of new Set(keys)) {
      const icMatches = members.filter(member => taskCommentIdentity(member.ic) === key);
      const emailMatches = icMatches.length ? icMatches : members.filter(member => accountEmail(member) === key);
      const matches = emailMatches.length ? emailMatches : members.filter(member => taskCommentIdentity(member.name) === key);
      if (matches.length === 1) matched.add(matches[0].ic);
    }
  } else {
    for (const topic of topics) {
      const owner = owners.get(topic);
      if (owner) matched.add(owner);
    }
  }
  const recipients = members.filter(member => matched.has(member.ic) && member.ic !== actor.ic &&
    active(member) && !blocked.has(accountEmail(member)));
  const fcmTopics = recipients.flatMap(member => {
    const identity = [accountEmail(member), member.ic].find(value => value && owners.get('user_' + topicPart(value)) === member.ic);
    return identity ? ['user_' + topicPart(identity)] : [];
  });
  return { memberIds: recipients.map(member => member.ic), fcmTopics };
}

async function devicesForMemberIds(ids: string[]) {
  const devices: Device[] = [];
  for (let index = 0; index < ids.length; index += 50) {
    const chunk = ids.slice(index, index + 50).map(id => '"' + id.replace(/["\\]/g, '\\$&') + '"').join(',');
    for (let offset = 0; ; offset += 200) {
      const page = await db<Device[]>('bb_portal_push_devices?select=*&member_ic=in.(' + encodeURIComponent(chunk) +
        ')&order=endpoint.asc&limit=200&offset=' + offset);
      devices.push(...page);
      if (page.length < 200) break;
    }
  }
  return devices;
}

async function savedTaskComment(targetId: string, eventId: string, actor: Member) {
  if (!targetId || !eventId) return null;
  const [row] = await db<{ value?: string | SavedTaskComment[] }[]>('bb_config?select=value&' +
    filter('key', 'bb_task_comments_' + targetId));
  const comments: unknown = typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value;
  if (!Array.isArray(comments)) return null;
  const id = eventId.slice('notif-mention-'.length);
  return comments.find((comment: SavedTaskComment) => comment?.id === id &&
    normalize(comment.author_email) === accountEmail(actor) && typeof comment.text === 'string') as SavedTaskComment | undefined;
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

type StorageDeletion = { bucket_id: string; object_path: string };

async function retryStorageDeletions(queue = 'bb_portal_storage_deletions') {
  const pending = await db<StorageDeletion[]>(
    queue + '?select=bucket_id,object_path&deleted_at=is.null&next_attempt_at=lte.'
      + encodeURIComponent(new Date().toISOString()) + '&order=next_attempt_at.asc&limit=24',
  );
  let removed = 0;
  let deferred = 0;
  for (let offset = 0; offset < pending.length; offset += 6) {
    await Promise.all(pending.slice(offset, offset + 6).map(async item => {
      const { bucket_id, object_path } = item;
      const row = queue + '?' + filter('bucket_id', bucket_id) + '&' + filter('object_path', object_path) + '&deleted_at=is.null';
      try {
        const path = [bucket_id, ...object_path.split('/')].map(encodeURIComponent).join('/');
        const result = await proofStorage(path, 'DELETE');
        const message = !result.ok && result.status === 400 ? await result.text() : '';
        if (result.ok || result.status === 404 || /not_found|not found/i.test(message)) {
          if (!message) await result.body?.cancel();
          await db(row, 'PATCH', { deleted_at: new Date().toISOString() });
          removed++;
          return;
        }
        if (!message) await result.body?.cancel();
      } catch {
        // Leave the entry in the queue when the Storage request or confirmation fails.
      }
      await db(row, 'PATCH', { next_attempt_at: new Date(Date.now() + 3_600_000).toISOString() });
      deferred++;
    }));
  }
  return { removed, deferred };
}

async function findFormSignature(orderId: unknown, reference: unknown, memberId?: string) {
  if (typeof orderId !== 'string' || !formOrderPattern.test(orderId) || typeof reference !== 'string') return null;
  const path = formSignaturePattern.exec(reference)?.[1];
  if (!path || !path.startsWith(orderId + '/')) return null;
  const [order] = await db<{ ic: string; items: unknown }[]>('bb_orders?select=ic,items&' + filter('order_number', orderId) + '&limit=1');
  if (!order || (memberId !== undefined && order.ic !== memberId)) return null;
  const items = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
  const answers = items?.answers;
  if (!answers || !Object.values(answers).includes(reference)) return null;
  const result = await proofStorage('sign/' + FORM_SIGNATURE_BUCKET + '/' + path, 'POST',
    JSON.stringify({ expiresIn: 120 }), { 'Content-Type': 'application/json' });
  if (!result.ok) return null;
  const { signedURL } = await result.json();
  if (typeof signedURL !== 'string' || !signedURL.startsWith('/object/sign/' + FORM_SIGNATURE_BUCKET + '/')) return null;
  return { url: PROJECT + '/storage/v1' + signedURL };
}

Deno.serve(async request => {
  const origin = request.headers.get('origin');
  const trustedOrigin = Boolean(origin && CLIENT_ORIGINS.has(origin));
  const cors = { 'Access-Control-Allow-Origin': trustedOrigin ? origin! : ORIGIN, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin', 'Cache-Control': 'no-store' };
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: cors });
  if (origin && !trustedOrigin) return json({ error: 'Invalid request origin' }, 403);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method === 'GET') return json({
    applicationServerKey: PUBLIC_KEY,
    taskBriefsEnabled: Deno.env.get('PORTAL_TASK_BRIEFS_ENABLED') === 'true',
    taskParentWritesEnabled: Deno.env.get('PORTAL_TASK_PARENT_WRITES_ENABLED') === 'true',
  });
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
      const signature = form.get('action') === 'form_signature_upload';
      data = { action: signature ? 'form_signature_upload' : 'payment_proof_upload',
        token: form.get('token'), member: form.get('member'), order: form.get('order'),
        formId: form.get('formId'), index: form.get('index') };
      proof = form.get('proof');
    } else {
      const raw = await request.text();
      if (raw.length > 96_000) return json({ error: 'Invalid request' }, 413);
      data = JSON.parse(raw);
      // A patch can include both the edited rich text and its previous value.
      if (raw.length > 12_000 && !['task_child_patch', 'task_child_content'].includes(data?.action) && !isParentTaskWriteAction(data?.action)) {
        return json({ error: 'Invalid request' }, 413);
      }
    }
    const action = data?.action;
    if (isParentTaskWriteAction(action)) {
      if (Deno.env.get('PORTAL_TASK_PARENT_WRITES_ENABLED') !== 'true') return json({ error: 'Task editing is unavailable' }, 503);
      if (typeof data.token !== 'string' || !tokenPattern.test(data.token)) return json({ error: 'Sign in to edit Tasks' }, 401);
      if (typeof data.member !== 'string' || !data.member || data.member.length > 254) return json({ error: 'Invalid task request' }, 400);
      const result = await handleParentTaskWrite(action, data, { ic: data.member, tokenHash: await hash(data.token) }, db);
      return json(result.body, result.status);
    }
    if (isTaskAction(action)) {
      // Parent tasks and member roles must be protected from legacy Data API writes first.
      if (Deno.env.get('PORTAL_TASK_BRIEFS_ENABLED') !== 'true') return json({ error: 'Task briefs are unavailable' }, 503);
      if (typeof data.token !== 'string' || !tokenPattern.test(data.token)) return json({ error: 'Sign in to open Tasks' }, 401);
      if (typeof data.member !== 'string' || !data.member || data.member.length > 254) return json({ error: 'Invalid task request' }, 400);
      const result = await handleTaskRequest(action, data, { ic: data.member, tokenHash: await hash(data.token) }, db);
      return json(result.body, result.status);
    }
    if (action === 'scheduled_storage_cleanup') {
      if (!await isScheduledReminderJob(request)) return json({ error: 'Unauthorized' }, 401);
      const [storage, database] = await Promise.allSettled([
        (async () => {
          const signatureInventoryComplete = await db('rpc/rpc_queue_abandoned_form_signatures', 'POST', {})
            .then(() => true, () => false);
          const storage = await retryStorageDeletions();
          const subtaskStorage = Deno.env.get('PORTAL_TASK_BRIEFS_ENABLED') === 'true'
            ? await retryStorageDeletions('bb_task_subtask_storage_deletions')
            : null;
          return { ...storage, signatureInventoryComplete, subtaskStorage };
        })(),
        db('rpc/rpc_cleanup_portal_data', 'POST', {}),
      ]);
      const result = storage.status === 'fulfilled' ? storage.value : null;
      const storageCleanupComplete = result !== null && result.signatureInventoryComplete && result.deferred === 0;
      const databaseCleanupComplete = database.status === 'fulfilled';
      return json({ ...result, storageCleanupComplete, databaseCleanupComplete },
        storageCleanupComplete && databaseCleanupComplete ? 200 : 502);
    }
    if (!hasWebPush && !hasFcm && !['session', 'signout', 'payment_proof_upload', 'payment_proof_view', 'payment_proof_delete', 'uniform_order_delete', 'form_signature_upload', 'form_signature_view', 'form_signature_view_admin'].includes(action)) {
      return json({ error: 'Push service is unavailable' }, 503);
    }
    const rawTopics = Array.isArray(data?.topics) ? data.topics : [];
    const topics = Array.from(new Set<string>(rawTopics.slice(0, 100).filter((topic: unknown) =>
      typeof topic === 'string' && /^(announcements|(?:user|dept|group)_[\w~-]{1,108})$/.test(topic))));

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
    if (action === 'payment_proof_delete') {
      return json({ error: 'Refresh the portal to delete the order and its receipt together' }, 403);
    }
    if (action === 'uniform_order_delete') {
      if (typeof data.token !== 'string' || !tokenPattern.test(data.token) || typeof data.order !== 'string'
          || !proofOrderPattern.test(data.order) || typeof data.member !== 'string' || !data.member || data.member.length > 256) {
        return json({ error: 'Invalid order deletion request' }, 400);
      }
      const result = await db<{ authorized: boolean; deleted?: boolean; receiptPending?: boolean }>(
        'rpc/rpc_delete_uniform_order', 'POST', { p_token: data.token, p_order: data.order, p_member: data.member },
      );
      if (!result?.authorized) return json({ error: 'Uniform order access required' }, 403);
      if (!result.deleted) return json({ error: 'Order could not be found' }, 404);
      return json({ deleted: true, receiptPending: result.receiptPending === true });
    }
    if (action === 'form_signature_view_admin') {
      if (typeof data.token !== 'string' || !tokenPattern.test(data.token)) return json({ error: 'Forms administration session required' }, 403);
      const admin = await db<{ valid: boolean; scope: string; permissions?: string[] }>(
        'rpc/rpc_verify_admin_session', 'POST', { p_token: data.token }
      );
      if (!admin?.valid || (admin.scope !== 'super_admin' && !admin.permissions?.includes('orders'))) {
        return json({ error: 'Forms administration session required' }, 403);
      }
      const result = await findFormSignature(data.order, data.reference);
      return result ? json(result) : json({ error: 'Signature unavailable' }, 404);
    }
    if (action === 'payment_proof_view') {
      if (typeof data.token !== 'string' || !tokenPattern.test(data.token) || !proofOrderPattern.test(data.order)) {
        return json({ error: 'Invalid proof request' }, 400);
      }
      const admin = await db<{ valid: boolean; scope: string; permissions?: string[] }>(
        'rpc/rpc_verify_admin_session', 'POST', { p_token: data.token }
      );
      if (!admin?.valid || (admin.scope !== 'super_admin' && !admin.permissions?.includes('uniform'))) {
        return json({ error: 'Uniform order access required' }, 403);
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
    const signInError = 'Sign in to use notifications';
    if (typeof data.token !== 'string' || !tokenPattern.test(data.token)) return json({ error: signInError }, 401);
    const tokenHash = await hash(data.token);
    if (action === 'signout') {
      await db('bb_portal_push_sessions?' + filter('token_hash', tokenHash), 'DELETE');
      return json({ ok: true });
    }
    const [session] = await db<SignIn[]>('bb_portal_push_sessions?select=email,member_ic,expires_at&' + filter('token_hash', tokenHash));
    if (!session || Date.parse(session.expires_at) <= Date.now()) return json({ error: signInError }, 401);
    const blocked = await blockedEmails();
    if (blocked.has(session.email)) return json({ error: signInError }, 401);
    const [actor] = await db<Member[]>('bb_members?select=' + MEMBER_FIELDS + '&' + filter('ic', String(data.member || '').slice(0, 254)));
    if (!actor || !active(actor) || accountEmail(actor) !== session.email) return json({ error: 'Member could not be verified' }, 403);

    if (['form_signature_view', 'form_signature_upload', 'payment_proof_upload'].includes(action) &&
        actor.ic !== session.member_ic) return json({ error: 'Sign in again to verify this member account' }, 403);

    if (action === 'form_signature_view') {
      const result = await findFormSignature(data.order, data.reference, actor.ic);
      return result ? json(result) : json({ error: 'Signature unavailable' }, 404);
    }
    if (action === 'form_signature_upload') {
      if (!(proof instanceof File) || proof.type !== 'image/png' || proof.size < 24 || proof.size > 375_000 ||
          !formOrderPattern.test(data.order) || typeof data.formId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(data.formId) ||
          typeof data.index !== 'string' || !/^(0|[1-9][0-9]{0,2})$/.test(data.index)) {
        return json({ error: 'Invalid form signature' }, 400);
      }
      const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10];
      const fileHeader = new Uint8Array(await proof.slice(0, pngHeader.length).arrayBuffer());
      if (!pngHeader.every((byte, i) => fileHeader[i] === byte)) return json({ error: 'Invalid PNG signature' }, 400);
      const [row] = await db<{ value: unknown }[]>('bb_config?select=value&key=eq.bb_custom_forms&limit=1');
      const catalog = typeof row?.value === 'string' ? JSON.parse(row.value) : row?.value;
      const form = Array.isArray(catalog) ? catalog.find(item => item?.id === data.formId && item?.type === 'builtin') : null;
      const fields = form?.items?.length ? form.items : form?.fields;
      if (!form || form.status === 'paused' || form.active === false || fields?.[Number(data.index)]?.type !== 'signature') {
        return json({ error: 'This form signature field is unavailable' }, 409);
      }
      if (!await budget('form-signature:' + await hash(session.email), 60, 86400)) {
        return json({ error: 'Signature upload limit reached' }, 429);
      }
      const [existing] = await db<unknown[]>('bb_orders?select=order_number&' + filter('order_number', data.order) + '&limit=1');
      if (existing) return json({ error: 'Form response already submitted' }, 409);
      const path = data.order + '/' + data.index + '.png';
      const result = await proofStorage(FORM_SIGNATURE_BUCKET + '/' + path, 'POST', proof, { 'Content-Type': 'image/png' });
      if (!result.ok) return json({ error: 'Signature could not be stored' }, 502);
      return json({ reference: 'form-signature:' + path });
    }
    if (action === 'payment_proof_upload') {
      const extension = await paymentProofExtension(proof);
      if (!proofOrderPattern.test(data.order) || !(proof instanceof File) || !extension) {
        return json({ error: 'A valid JPEG screenshot or PDF receipt is required' }, 400);
      }
      if (!await budget('payment-proof:' + await hash(session.email), 16, 86400)) {
        return json({ error: 'Too many payment proof uploads' }, 429);
      }
      const proofPath = await hash(actor.ic) + '/' + data.order + extension;
      const retired = await db<StorageDeletion[]>(
        'bb_portal_storage_deletions?select=object_path&' + filter('bucket_id', PROOF_BUCKET) + '&' + filter('object_path', proofPath) + '&limit=1',
      );
      if (retired.length) return json({ error: 'This order number is closed' }, 410);
      const path = PROOF_BUCKET + '/' + proofPath;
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
    const actorDepartment = category === 'task_comment' ? taskCommentDepartmentTopic(actor) : departmentTopic(actor);
    let permitted = topics.filter(topic => topic.startsWith('user_') ||
      (!isTaskReminderCategory && (staff || (category !== 'forum_reply' && topic === actorDepartment))));
    const targetId = String(data.target || '').replace(/[^\w-]/g, '').slice(0, 80);
    const target = targetId || String(Date.now());
    // Older clients sent a company push before their targeted push. Check the full saved
    // notice because neither the push preview nor the realtime snippet contains the full audience.
    if (category === 'announcement' && permitted.includes('announcements')) {
      if (!targetId) return json({ error: 'Announcement ID required' }, 400);
      const [notice] = await db<{ title: string; body: string }[]>('bb_announcements?select=title,body&' + filter('id', targetId));
      if (!notice) return json({ error: 'Announcement not found' }, 404);
      const text = [notice.title, notice.body].join('\n').replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;|&#160;/gi, ' ').replace(/&#0*64;|&#x0*40;/gi, '@');
      if (/(^|[^\p{L}\p{N}\p{M}_.@+-])@[\p{L}\p{N}_]/u.test(text) &&
          !/(^|[^\p{L}\p{N}\p{M}_.@+-])@(?:all|everyone|everybody)(?![\p{L}\p{N}\p{M}_@+-]|\.[\p{L}\p{N}\p{M}])/iu.test(text)) {
        return json({ sent: 0, fcmSent: 0 });
      }
      permitted = ['announcements'];
    }
    let meta: PushMeta = {
      title: typeof data.title === 'string' ? data.title : undefined,
      body: typeof data.body === 'string' ? data.body : undefined,
      tab: typeof data.tab === 'string' ? data.tab : undefined,
      eventId: category === 'task_comment' && typeof data.eventId === 'string' && /^notif-mention-[\w-]{1,80}$/.test(data.eventId)
        ? data.eventId : undefined,
    };
    let recipientIds: string[] | undefined;
    if (category === 'task_comment') {
      const comment = await savedTaskComment(targetId, meta.eventId || '', actor);
      if (!comment) return json({ error: 'Task comment could not be verified' }, 404);
      const version = comment.edited_at || comment.created_at;
      const hasVersion = typeof data.commentVersion === 'string' && data.commentVersion.length > 0;
      if (hasVersion && data.commentVersion !== version) return json({ sent: 0, fcmSent: 0 });
      const commenter = taskCommentPreview(actor.name, 42) || 'A member';
      meta = {
        ...meta,
        title: commenter + (comment.edited_at ? ' mentioned you in a task comment' : ' commented on a task'),
        body: hasVersion ? taskCommentPreview(comment.text, 140) : undefined,
        tab: 'tasks',
      };
    }
    if (category === 'task_comment' || (['mention', 'forum_reply', 'announcement'].includes(category) && !permitted.includes('announcements'))) {
      const audience = await mentionAudience(await listPushMembers(), actor, blocked, permitted, data.recipientKeys);
      permitted = audience.fcmTopics;
      recipientIds = audience.memberIds;
    }
    const [webResult, fcmResult] = await Promise.all([
      hasWebPush ? (recipientIds ? devicesForMemberIds(recipientIds) : recipients(permitted))
        .then(devices => fanout(devices, category, target, targetId, meta, false))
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
