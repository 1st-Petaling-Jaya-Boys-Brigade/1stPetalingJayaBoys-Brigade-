/**
 * 1st Petaling Jaya Boys' Brigade Portal
 * Application Configuration & Constants
 */

if (typeof window !== 'undefined') {
  // Use a stable HTTPS download endpoint with its own access controls.
  window.ANDROID_APK_URL = window.__ENV__?.VITE_ANDROID_APK_URL
    || 'https://github.com/1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/releases/download/v1.0.0/app-release.apk';
}

var PORTAL_APP_VERSION = (typeof window !== 'undefined' && window.__ENV__ && window.__ENV__.VITE_PORTAL_APP_VERSION)
  || (typeof process !== 'undefined' && process.env && process.env.VITE_PORTAL_APP_VERSION)
  || '20261201c';

var PORTAL_APK_MANIFEST_URL =
  'https://github.com/1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/releases/download/v1.0.0/app-version.json';

var PORTAL_SUPABASE_URL = 'https://mjfclxcklkbgsivvvlfe.supabase.co';

var SUPA_URL = (typeof window !== 'undefined' && window.__ENV__ && window.__ENV__.VITE_SUPABASE_URL)
  || (typeof process !== 'undefined' && process.env && (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL))
  || PORTAL_SUPABASE_URL;

var SUPA_KEY = (typeof window !== 'undefined' && window.__ENV__ && window.__ENV__.VITE_SUPABASE_ANON_KEY)
  || (typeof process !== 'undefined' && process.env && (process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY))
  || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1qZmNseGNrbGtiZ3NpdnZ2bGZlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQxODUyMDYsImV4cCI6MjA4OTc2MTIwNn0.ZYsaHnPJ1LXrk4iYP5pYgNKjyksXPsK8ZxkXPFeEcOM';

// Cloudflare Turnstile CAPTCHA
// 1x00000000000000000000AA: Cloudflare testing sitekey (Always passes)
// 2x00000000000000000000AB: Cloudflare testing sitekey (Always blocks)
var TURNSTILE_SITE_KEY = (typeof window !== 'undefined' && window.__ENV__ && window.__ENV__.VITE_TURNSTILE_SITE_KEY)
  || (typeof process !== 'undefined' && process.env && (process.env.VITE_TURNSTILE_SITE_KEY || process.env.TURNSTILE_SITE_KEY))
  || '1x00000000000000000000AA';

var MEMBERS_JUNIORS_RANKS = [
  'Pre-Junior',
  'Junior',
  'Assistance Junior Leader',
  'Junior Leader',
  'Chief Junior Leader'
];

var MEMBERS_SENIOR_RANKS = [
  'Recruit',
  'Private'
];

var NCO_RANKS = [
  'Lance Corporal',
  'Corporal',
  'Sergeant'
];

var OFFICER_RANKS = [
  'Captain',
  'Honarary Captain',
  'Lieutenant',
  'Warrant Officer',
  'Instructor',
  'Staff Sergeant'
];

var GEMINI_API_KEY = (typeof window !== 'undefined' && window.__ENV__ && window.__ENV__.VITE_GEMINI_API_KEY)
  || (typeof process !== 'undefined' && process.env && (process.env.VITE_GEMINI_API_KEY || process.env.GEMINI_API_KEY))
  || '';

var GOOGLE_OAUTH_CLIENT_ID = (typeof window !== 'undefined' && window.__ENV__ && window.__ENV__.VITE_GOOGLE_OAUTH_CLIENT_ID)
  || (typeof process !== 'undefined' && process.env && (process.env.VITE_GOOGLE_OAUTH_CLIENT_ID || process.env.GOOGLE_OAUTH_CLIENT_ID))
  || '';

var DEPARTMENT_KEYS = [
  'secretariat',
  'logistics',
  'media',
  'hq',
  'officers'
];

var FILE_LIMITS = {
  PHOTO_MAX_BYTES: 15 * 1024 * 1024,
  VIDEO_MAX_BYTES: 50 * 1024 * 1024,
  DOCUMENT_MAX_BYTES: 25 * 1024 * 1024,
  RECEIPT_MAX_BYTES: 10 * 1024 * 1024
};

var usesHostedPortalSchema = SUPA_URL.replace(/\/$/, '') === PORTAL_SUPABASE_URL;
var APP_CONFIG = Object.freeze({
  PORTAL_APP_VERSION: PORTAL_APP_VERSION,
  PORTAL_APK_MANIFEST_URL: PORTAL_APK_MANIFEST_URL,
  // The hosted portal uses direct member verification and stores Story Highlights in bb_config.
  LEGACY_MEMBER_AUTH_RPCS: !usesHostedPortalSchema,
  LEGACY_STORIES_TABLE: !usesHostedPortalSchema,
  SUPABASE_URL: SUPA_URL,
  SUPABASE_ANON_KEY: SUPA_KEY,
  // The portal's hosted schema uses the avatar directory. Custom schemas can opt into a member-row mirror.
  MEMBER_PHOTO_URL_COLUMN: (typeof window !== 'undefined' && window.__ENV__?.VITE_MEMBER_PHOTO_URL_COLUMN === 'true')
    || (typeof process !== 'undefined' && process.env?.VITE_MEMBER_PHOTO_URL_COLUMN === 'true'),
  TURNSTILE_SITE_KEY: TURNSTILE_SITE_KEY,
  GEMINI_API_KEY: GEMINI_API_KEY,
  GOOGLE_OAUTH_CLIENT_ID: GOOGLE_OAUTH_CLIENT_ID,
  DEPARTMENTS: DEPARTMENT_KEYS,
  LIMITS: FILE_LIMITS
});


/**
 * Canonical helper to check if a member rank qualifies as NCO / Leader
 * @param {string} rank
 * @returns {boolean}
 */
function isNcoRank(rank) {
  if (!rank || typeof rank !== 'string') return false;
  var r = rank.trim();
  var ranks = typeof NCO_RANKS !== 'undefined' ? NCO_RANKS : (typeof window !== 'undefined' && window.NCO_RANKS ? window.NCO_RANKS : []);
  var offRanks = typeof OFFICER_RANKS !== 'undefined' ? OFFICER_RANKS : (typeof window !== 'undefined' && window.OFFICER_RANKS ? window.OFFICER_RANKS : []);
  return ranks.indexOf(r) !== -1 || offRanks.indexOf(r) !== -1;
}

// Attach to global window for browser compatibility
if (typeof window !== 'undefined') {
  window.PORTAL_APP_VERSION = PORTAL_APP_VERSION;
  window.PORTAL_APK_MANIFEST_URL = PORTAL_APK_MANIFEST_URL;
  window.SUPA_URL = SUPA_URL;
  window.SUPA_KEY = SUPA_KEY;
  window.TURNSTILE_SITE_KEY = TURNSTILE_SITE_KEY;
  window.GEMINI_API_KEY = GEMINI_API_KEY;
  window.GOOGLE_OAUTH_CLIENT_ID = GOOGLE_OAUTH_CLIENT_ID;
  window.APP_CONFIG = APP_CONFIG;
  window.MEMBERS_JUNIORS_RANKS = MEMBERS_JUNIORS_RANKS;
  window.MEMBERS_SENIOR_RANKS = MEMBERS_SENIOR_RANKS;
  window.NCO_RANKS = NCO_RANKS;
  window.OFFICER_RANKS = OFFICER_RANKS;
  window.isNcoRank = isNcoRank;
  window.DEPARTMENT_KEYS = DEPARTMENT_KEYS;
  window.FILE_LIMITS = FILE_LIMITS;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    APP_CONFIG,
    PORTAL_APP_VERSION,
    PORTAL_APK_MANIFEST_URL,
    SUPA_URL,
    SUPA_KEY,
    TURNSTILE_SITE_KEY,
    GEMINI_API_KEY,
    GOOGLE_OAUTH_CLIENT_ID,
    MEMBERS_JUNIORS_RANKS,
    MEMBERS_SENIOR_RANKS,
    NCO_RANKS,
    OFFICER_RANKS,
    isNcoRank,
    DEPARTMENT_KEYS,
    FILE_LIMITS
  };
}
