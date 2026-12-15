/**
 * 1st Petaling Jaya Boys' Brigade Portal - Tasks & Kanban Board Module
 *
 * Implements NCO department project board, role-based NCO access checks (isNCO),
 * Kanban status transitions (To Do -> In Progress -> Done) with HTML5 drag-and-drop,
 * My Tasks view across projects, Task Brief/Detail modal inspection, dynamic task assignment
 * notifications, and Officer Admin task management (creation, rich description, assignee assignment, deletion).
 * Renders in a dedicated Projects & Tasks view under #page-tasks.
 */

/* global supa, escapeHtml, sanitizeHtml, sanitizeText, sessionGet, sessionSet, showToast, showConfirmModal, isNCO, isNcoRank, reGetValue, reSetValue, reClearValue, syncTaskNotifications, verifyAdminSessionSync, executeRichFormat, isAdmin, isSuperAdmin, setDismissedNotifId, renderNotifications, sendPortalPushNotification, cleanSnippet, resolveMentionTargets, getMentionDirectoryMembers, highlightPortalMentions, hasPortalMention */

// ── Department Configuration ───────────────────────────────────────────────
var DEPT_CONFIG = {
  department_nco: { label: 'Department NCO', color: 'var(--accent)', cls: 'dept-nco', prefix: 'NCO' },
  secretariat:    { label: 'Secretariat',    color: '#ce93d8',      cls: 'dept-secretariat', prefix: 'SEC' },
  logistics:      { label: 'Logistics',      color: '#42a5f5',      cls: 'dept-logistics',   prefix: 'LOG' },
  media:          { label: 'Media',          color: '#ffb74d',      cls: 'dept-media',       prefix: 'MED' },
  hq:             { label: 'HQ',             color: '#10b981',      cls: 'dept-hq',          prefix: 'HQ'  },
  officers:       { label: 'Officers',       color: '#f59e0b',      cls: 'dept-officers',    prefix: 'OFF' },
  officer:        { label: 'Officers',       color: '#f59e0b',      cls: 'dept-officers',    prefix: 'OFF' }
};

var STATUS_ORDER = ['planning', 'todo', 'inprogress', 'inreview', 'completed'];

var DEFAULT_PROJECT_STATUSES = [
  { id: 'planning',   label: 'Planning',    color: '#a855f7', cls: 'status-planning' },
  { id: 'todo',       label: 'To Do',       color: 'var(--text-secondary)', cls: 'status-todo' },
  { id: 'inprogress', label: 'In Progress', color: '#3b82f6', cls: 'status-inprogress' },
  { id: 'inreview',   label: 'In Review',   color: '#f59e0b', cls: 'status-inreview' },
  { id: 'completed',  label: 'Complete',    color: '#10b981', cls: 'status-completed' }
];

var STATUS_CONFIG = {
  planning:   { label: 'Planning',    color: '#a855f7', cls: 'status-planning' },
  todo:       { label: 'To Do',       color: 'var(--text-secondary)', cls: 'status-todo' },
  inprogress: { label: 'In Progress', color: '#3b82f6', cls: 'status-inprogress' },
  inreview:   { label: 'In Review',   color: '#f59e0b', cls: 'status-inreview' },
  completed:  { label: 'Complete',    color: '#10b981', cls: 'status-completed' }
};

var _projectStatusesMap = {};

try {
  if (typeof localStorage !== 'undefined') {
    var rawCachedStatuses = localStorage.getItem('bb_project_statuses');
    if (rawCachedStatuses) {
      var parsedMap = JSON.parse(rawCachedStatuses);
      if (parsedMap && typeof parsedMap === 'object') {
        _projectStatusesMap = parsedMap;
      }
    }
  }
} catch (_) {}

function setElementDisplayNone(el) {
  if (!el || !el.style) return;
  if (typeof el.style.setProperty === 'function') {
    try { el.style.setProperty('display', 'none', 'important'); } catch (_) { el.style.display = 'none'; }
  } else {
    el.style.display = 'none';
  }
  if (el.classList && typeof el.classList.add === 'function') {
    el.classList.add('hidden');
  }
}

function showElementDisplay(el, val) {
  if (!el || !el.style) return;
  if (typeof el.style.removeProperty === 'function') {
    try { el.style.removeProperty('display'); } catch (_) {}
  }
  el.style.display = val || '';
  if (el.classList && typeof el.classList.remove === 'function') {
    el.classList.remove('hidden');
  }
}

function getDefaultProjectStatuses() {
  return DEFAULT_PROJECT_STATUSES.map(function(s) {
    return Object.assign({}, s);
  });
}

function getProjectStatuses(projectName) {
  var p = (projectName || _activeProject || '').toLowerCase().trim();
  if (p && _projectStatusesMap[p] && Array.isArray(_projectStatusesMap[p]) && _projectStatusesMap[p].length > 0) {
    return _projectStatusesMap[p];
  }
  return getDefaultProjectStatuses();
}

function compactTaskStatus(value) {
  return String(value || '').toLowerCase().replace(/[\s_-]+/g, '');
}

function getTaskStatusKind(label) {
  var key = compactTaskStatus(label);
  if (key === 'complete' || key === 'done') return 'completed';
  return Object.hasOwn(STATUS_CONFIG, key) ? key : '';
}

function findProjectTaskStatus(status, statuses) {
  var value = String(status || '').toLowerCase().trim();
  if (!value) return null;
  var id = function(column) { return String(column.id || column.key || '').toLowerCase().trim(); };
  var label = function(column) { return String(column.label || '').toLowerCase().trim(); };
  var compact = compactTaskStatus(value);
  var kind = getTaskStatusKind(value);
  return statuses.find(function(column) { return id(column) === value; })
    || statuses.find(function(column) { return label(column) === value; })
    || statuses.find(function(column) {
      return compact && (compactTaskStatus(id(column)) === compact || compactTaskStatus(label(column)) === compact);
    })
    || (kind && statuses.find(function(column) { return getTaskStatusKind(label(column)) === kind; }))
    || null;
}

function taskMatchesStatus(task, statusObj, projectName) {
  if (!task || !statusObj) return false;
  var match = findProjectTaskStatus(task.status, projectName ? getProjectStatuses(projectName) : [statusObj]);
  return !!match && (match.id || match.key) === (statusObj.id || statusObj.key);
}

function isValidTaskStatus(status, projectName) {
  if (!status) return false;
  var s = String(status).toLowerCase().trim();
  if (STATUS_ORDER.indexOf(s) !== -1 || s === 'done' || s === 'complete') return true;
  var pStatuses = getProjectStatuses(projectName);
  for (var i = 0; i < pStatuses.length; i++) {
    var st = pStatuses[i];
    if (st.id.toLowerCase() === s || st.label.toLowerCase() === s) return true;
  }
  for (var p in _projectStatusesMap) {
    if (Object.prototype.hasOwnProperty.call(_projectStatusesMap, p)) {
      var arr = _projectStatusesMap[p] || [];
      for (var j = 0; j < arr.length; j++) {
        if (arr[j].id.toLowerCase() === s || arr[j].label.toLowerCase() === s) return true;
      }
    }
  }
  return false;
}

function isTaskCompleted(task, projectName) {
  if (!task) return false;
  var pName = projectName || getTaskProjectName(task) || _activeProject;
  var match = findProjectTaskStatus(task.status, getProjectStatuses(pName));
  return !!match && getTaskStatusKind(match.label) === 'completed';
}

function normalizeTaskStatus(status, projectName) {
  if (!status) return 'todo';
  var s = String(status).toLowerCase().trim();
  var match = findProjectTaskStatus(s, getProjectStatuses(projectName));
  if (match) return match.id;
  var kind = getTaskStatusKind(s);
  if (kind) return kind;

  for (var p in _projectStatusesMap) {
    if (Object.prototype.hasOwnProperty.call(_projectStatusesMap, p)) {
      var arr = _projectStatusesMap[p] || [];
      for (var j = 0; j < arr.length; j++) {
        if (arr[j].id.toLowerCase() === s || arr[j].label.toLowerCase() === s) {
          return arr[j].id;
        }
      }
    }
  }

  return 'todo';
}

function getColBody(status) {
  var s = String(status || '').toLowerCase().trim();
  var exact = document.getElementById('col-' + s) || document.querySelector('[data-col-body="' + s + '"]');
  if (exact) return exact;
  if (s === 'completed' || s === 'done' || s === 'complete') {
    return document.getElementById('col-completed') || document.getElementById('col-done') || document.querySelector('[data-col-body="completed"]') || document.querySelector('[data-col-body="done"]');
  }
  return null;
}

function getColCount(status) {
  var s = String(status || '').toLowerCase().trim();
  var exact = document.getElementById('count-' + s) || document.querySelector('[data-col-count="' + s + '"]');
  if (exact) return exact;
  if (s === 'completed' || s === 'done' || s === 'complete') {
    return document.getElementById('count-completed') || document.getElementById('count-done') || document.querySelector('[data-col-count="completed"]') || document.querySelector('[data-col-count="done"]');
  }
  return null;
}

function getColElement(status) {
  var s = String(status || '').toLowerCase().trim();
  var exact = document.getElementById('taskcol-' + s) || document.querySelector('.task-col[data-col-status="' + s + '"]');
  if (exact) return exact;
  if (s === 'completed' || s === 'done' || s === 'complete') {
    return document.getElementById('taskcol-completed') || document.getElementById('taskcol-done') || document.querySelector('.task-col[data-col-status="completed"]') || document.querySelector('.task-col[data-col-status="done"]');
  }
  return null;
}

function getTabCount(status) {
  var s = String(status || '').toLowerCase().trim();
  var exact = document.getElementById('tab-count-' + s) || document.querySelector('[data-tab-count="' + s + '"]');
  if (exact) return exact;
  if (s === 'completed' || s === 'done' || s === 'complete') {
    return document.getElementById('tab-count-completed') || document.getElementById('tab-count-done') || document.querySelector('[data-tab-count="completed"]') || document.querySelector('[data-tab-count="done"]');
  }
  return null;
}

var _activeTasksSection = 'parade'; // 'parade' | 'board'
var _tasksViewMode      = 'projects'; // 'projects' | 'board' | 'mytasks'
var _projectDisplayMode = 'board';    // Default Project section view: 'board' ('board' | 'list' | 'calendar')
var _myTasksDisplayMode = 'list';     // Default Tasks section view: 'list' ('board' | 'list' | 'calendar')
var _activeProject      = '';
var _companyProjects    = [];
var _activeDetailTaskId = null;
var _activeTaskPollTimer = null;
var _taskBriefDrafts = new Map();
var _taskBriefReads = new Map();
var _taskBriefSectionReads = new Map();
var _taskBriefReturnFocus = null;
var TASK_BRIEF_SAVE_INTERVAL = 400;
var _justDragged = false;
var _draggedTaskId = null;
var _cachedDepartmentMembers = [];
if (typeof window !== 'undefined') window._cachedDepartmentMembers = _cachedDepartmentMembers;
var _currentDeptFilter  = 'all';
var _taskSearchQuery    = '';
var _myTasksScopeFilter = 'me';      // 'me' | 'all'
var _myTasksStatusFilter = 'open';   // 'open' | 'completed' | 'overdue' | 'late' | 'near' | 'all'
var _myTasksProjectFilter = 'all';   // 'all' | <projectName>
var _myTasksAssigneeFilter = 'all';  // 'all' | <assigneeName>
var _myTasksSortBy = null;           // null | 'priority' | 'due'
var _myTasksSortDir = null;          // null | 'asc' | 'desc'
var _projListSortBy = null;          // null | 'priority' | 'due'
var _projListSortDir = null;         // null | 'asc' | 'desc'
var _projectProgressFilter = 'all';  // 'all' | '25' | '50' | '75' | '100'
var _projectMemberFilter   = 'all';  // 'all' | <memberName>
var _projectSearchQuery    = '';

// Task Calendar state (Month / Year views, Malaysia local calendar date)
var _taskCalInitIso = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
var _taskCalSubMode = 'month'; // 'month' | 'year'
var _taskCalYear    = parseInt(_taskCalInitIso.slice(0, 4), 10) || new Date().getFullYear();
var _taskCalMonth   = (parseInt(_taskCalInitIso.slice(5, 7), 10) || (new Date().getMonth() + 1)) - 1; // 0..11
var _taskCalPopoverDate = null;
var _taskCalPopoverContext = 'project'; // 'project' | 'mytasks'
var _taskCalLastTrigger = null;

function resetTaskCalendarToToday() {
  var todayIso = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  _taskCalSubMode = 'month';
  _taskCalYear = parseInt(todayIso.slice(0, 4), 10) || new Date().getFullYear();
  _taskCalMonth = (parseInt(todayIso.slice(5, 7), 10) || (new Date().getMonth() + 1)) - 1;
  if (typeof closeTaskCalendarDayPopover === 'function') closeTaskCalendarDayPopover();
}
if (typeof window !== 'undefined') window.resetTaskCalendarToToday = resetTaskCalendarToToday;

function resetTasksFiltersToDefault() {
  _projectDisplayMode    = 'board';
  _myTasksDisplayMode    = 'list';
  if (typeof window !== 'undefined') window._projectDisplayMode = 'board';
  resetTaskCalendarToToday();
  _myTasksScopeFilter    = 'me';
  _myTasksStatusFilter   = 'open';
  _myTasksProjectFilter  = 'all';
  _myTasksAssigneeFilter = 'all';
  _myTasksSortBy         = null;
  _myTasksSortDir        = null;
  _projListSortBy        = null;
  _projListSortDir       = null;
  _taskSearchQuery       = '';
  _projectProgressFilter = 'all';
  _projectMemberFilter   = 'all';
  _projectSearchQuery    = '';
  if (typeof document !== 'undefined') {
    var searchEl = document.getElementById('task-search-input');
    if (searchEl) searchEl.value = '';
    var myMenu = document.querySelector('.my-tasks-filter-dropdown');
    if (myMenu) myMenu.style.display = 'none';
    var projMenu = document.querySelector('.project-filter-dropdown');
    if (projMenu) projMenu.style.display = 'none';
  }
}
if (typeof window !== 'undefined') window.resetTasksFiltersToDefault = resetTasksFiltersToDefault;
var _allLoadedTasks     = [];
var _adminTaskFilter    = 'all';
var _allAdminTasks      = [];
var _taskMap            = {};
var _deletedTaskIds    = {};
var _isSubmittingTask   = false;
var _isDeletingTask     = false;
var _taskStatusWrites   = new Set();

// Synchronous local memory cache restoration for instant 0ms Projects & Tasks load
try {
  if (typeof localStorage !== 'undefined') {
    var _cachedTasksData = JSON.parse(localStorage.getItem('bb_cached_tasks') || '[]');
    if (Array.isArray(_cachedTasksData) && _cachedTasksData.length) {
      _allLoadedTasks = deduplicateTasks(_cachedTasksData);
      _allLoadedTasks.forEach(function(t) {
        if (t && t.id) _taskMap[t.id] = t;
      });
      if (typeof window !== 'undefined') window._taskMap = _taskMap;
    }
  }
} catch (_) {}

/**
 * Priority SVG icon renderer according to requirements:
 * - Low: Blue flat line ("-")
 * - Medium: Yellow 1 arrow up ("^")
 * - High: Red 2 arrows up ("^ on top of ^")
 */
function getPriorityIconSvg(priority, size, useDownChevron) {
  var s = size || 13;
  var p = (priority || 'medium').toLowerCase();
  if (p === 'high') {
    return '<svg class="priority-icon-svg priority-icon-high" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 11 12 6 7 11"/><polyline points="17 18 12 13 7 18"/></svg>';
  }
  if (p === 'low') {
    return '<svg class="priority-icon-svg priority-icon-low" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (useDownChevron ? '<polyline points="6 9 12 15 18 9"/>' : '<line x1="5" y1="12" x2="19" y2="12"/>') + '</svg>';
  }
  return '<svg class="priority-icon-svg priority-icon-medium" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>';
}

/**
 * Extracts estimate value from task object (property or description tag)
 */
function getTaskEstimate(t) {
  if (!t) return '';
  if (t.estimate && String(t.estimate).trim()) return String(t.estimate).trim();
  if (t.estimated_hours != null && String(t.estimated_hours).trim()) {
    var rawHours = String(t.estimated_hours).trim();
    return /^[0-9]+(\.[0-9]+)?$/.test(rawHours) ? rawHours + 'h' : rawHours;
  }
  if (t.description) {
    var match = t.description.match(/Estimate:\s*([^\]|\n\r]+)/i);
    if (match && match[1] && match[1].trim()) return match[1].trim();
  }
  return '';
}

/**
 * Extracts creator name from task object (property or description tag)
 */
function getTaskCreatorName(t) {
  if (!t) return 'Jeshua Koh';
  if (t.creator_name && String(t.creator_name).trim()) return String(t.creator_name).trim();
  if (t.description) {
    var match = t.description.match(/\[(?:[^\]]*\|\s*)?Creator:\s*([^\]|]+)/i);
    if (match && match[1] && match[1].trim()) return match[1].trim();
  }
  return 'Jeshua Koh';
}

/**
 * Ensures project tag, estimate tag, and creator tag are never stripped when updating descriptions
 */
function buildTaskDescriptionWithMeta(t, rawCleanDesc, overrides = {}) {
  var pName = (t && t.project_name && t.project_name.trim())
    ? t.project_name.trim()
    : (getTaskProjectName(t) || (rawCleanDesc ? getTaskProjectName({ description: rawCleanDesc }) : '') || _activeProject || '');
  var est = (t && t.estimate && String(t.estimate).trim())
    ? String(t.estimate).trim()
    : (getTaskEstimate(t) || (rawCleanDesc ? getTaskEstimate({ description: rawCleanDesc }) : '') || '');
  if (Object.hasOwn(overrides, 'project_name')) pName = overrides.project_name || '';
  if (Object.hasOwn(overrides, 'estimate')) est = overrides.estimate || '';
  var creator = '';
  if (t && t.creator_name && String(t.creator_name).trim()) {
    creator = String(t.creator_name).trim();
  } else if (t?.description || rawCleanDesc) {
    var cMatch = (t?.description || rawCleanDesc).match(/\[(?:[^\]]*\|\s*)?Creator:\s*([^\]|]+)/i);
    if (cMatch && cMatch[1] && cMatch[1].trim()) {
      creator = cMatch[1].trim();
    }
  }
  var body = getTaskBriefBody(rawCleanDesc);
  var tags = [];
  if (pName && pName !== 'General Project' && !pName.toLowerCase().includes('sprint')) {
    tags.push('Project: ' + pName);
  }
  if (est) {
    tags.push('Estimate: ' + est);
  }
  if (creator) {
    tags.push('Creator: ' + creator);
  }
  if (tags.length) {
    return body + (body ? '\n\n' : '') + '[' + tags.join(' | ') + ']';
  }
  return body;
}

/**
 * Formats due date string safely without timezone date shifts
 */
function formatTaskDueDateStr(val) {
  if (!val) return 'Due Date';
  var parts = String(val).split('T')[0].split('-');
  if (parts.length === 3) {
    var year = parseInt(parts[0], 10);
    var month = parseInt(parts[1], 10) - 1;
    var day = parseInt(parts[2], 10);
    var d = new Date(year, month, day);
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString('en-MY', { day: 'numeric', month: 'short' });
    }
  }
  var d2 = new Date(val);
  return !isNaN(d2.getTime()) ? d2.toLocaleDateString('en-MY', { day: 'numeric', month: 'short' }) : 'Due Date';
}

/**
 * Opens native browser date picker directly on due date button click
 */
function openTaskDueDatePicker(e) {
  if (e) {
    if (typeof e.stopPropagation === 'function') e.stopPropagation();
    if (typeof e.preventDefault === 'function') e.preventDefault();
  }
  var input = document.querySelector('.tdm-due-input');
  if (!input) return;

  if (typeof input.showPicker === 'function') {
    try {
      input.showPicker();
      return;
    } catch (err) {
      console.warn('showPicker error:', err);
    }
  }
  try {
    input.focus();
  } catch (_) {}
}

/**
 * Extracts project name from task object (column or description tag)
 */
function getTaskProjectName(t) {
  if (!t) return '';
  if (t.project_name && t.project_name.trim()) return t.project_name.trim();
  if (t.project && typeof t.project === 'string' && t.project.trim()) return t.project.trim();
  if (t.description) {
    var match = t.description.match(/\[Project:\s*([^\]|]+)/i);
    if (match && match[1] && match[1].trim()) return match[1].trim();
  }
  if (t.department && DEPT_CONFIG[t.department.toLowerCase()]) {
    return DEPT_CONFIG[t.department.toLowerCase()].label;
  }
  return '';
}

/**
 * Safely deduplicates task items across temporary optimistic IDs and server-persisted records.
 * Ensures that if a real database task already exists, any matching temporary optimistic task
 * (matched by title and project/department) is seamlessly discarded.
 * @param {Array<Object>} tasks
 * @returns {Array<Object>}
 */
function deduplicateTasks(tasks) {
  if (!Array.isArray(tasks)) return [];
  var seenIds = Object.create(null);
  var persistedKeys = Object.create(null);

  // Pass 1: Index landed server tasks (non-temp IDs)
  tasks.forEach(function(t) {
    if (!t || !t.id) return;
    var idStr = String(t.id).trim();
    if (!idStr.toLowerCase().startsWith('temp_')) {
      var titleKey = String(t.title || '').trim().toLowerCase();
      var projKey = (t.project_name || getTaskProjectName(t) || '').trim().toLowerCase();
      if (titleKey) {
        persistedKeys[titleKey + '::' + projKey] = true;
        persistedKeys[titleKey] = true;
      }
    }
  });

  // Pass 2: Filter out duplicate IDs and fulfilled temporary tasks
  return tasks.filter(function(t) {
    if (!t || !t.id) return false;
    var idStr = String(t.id).trim();
    if (seenIds[idStr]) return false;
    if (idStr.toLowerCase().startsWith('temp_')) {
      var titleKey = String(t.title || '').trim().toLowerCase();
      var projKey = (t.project_name || getTaskProjectName(t) || '').trim().toLowerCase();
      if (titleKey && (persistedKeys[titleKey + '::' + projKey] || persistedKeys[titleKey])) {
        return false; // Already landed on server as a real task!
      }
    }
    seenIds[idStr] = true;
    return true;
  });
}

/**
 * Persists _companyProjects to localStorage and Supabase bb_config
 */
async function saveProjectsCatalog() {
  var client = getSupaClient();
  if (client) {
    try {
      if (typeof client.safeConfigUpdate === 'function') {
        var mergedProjects = await client.safeConfigUpdate('bb_projects', function(currentRemote, baseSnapshot) {
          var baseSet = new Set(Array.isArray(baseSnapshot) ? baseSnapshot : []);
          var remoteArr = Array.isArray(currentRemote) ? currentRemote : [];
          var out = _companyProjects.slice();
          remoteArr.forEach(function(p) {
            if (p && out.indexOf(p) === -1 && !baseSet.has(p)) {
              out.push(p);
            }
          });
          return out;
        });
        if (Array.isArray(mergedProjects)) {
          _companyProjects = mergedProjects;
        }
      } else {
        await client.req('POST', 'bb_config?on_conflict=key', { key: 'bb_projects', value: JSON.stringify(_companyProjects) }, {
          headers: { 'Prefer': 'resolution=merge-duplicates' }
        });
      }
    } catch (_) {
      try {
        await client.patch('bb_config?key=eq.bb_projects', { value: JSON.stringify(_companyProjects) });
      } catch (_) {
        try { await client.post('bb_config', { key: 'bb_projects', value: JSON.stringify(_companyProjects) }); } catch (_) {}
      }
    }
  }
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem('bb_company_projects', JSON.stringify(_companyProjects)); } catch (_) {}
    if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') window.PortalRealtime.broadcast('projects', 'update');
  }
}

/**
 * Persists _projectStatusesMap to localStorage and Supabase bb_config
 */
async function saveProjectStatusesCatalog() {
  var client = getSupaClient();
  if (client) {
    try {
      if (typeof client.safeConfigUpdate === 'function') {
        var mergedStatuses = await client.safeConfigUpdate('bb_project_statuses', _projectStatusesMap, {
          mergeObjects: true
        });
        if (mergedStatuses && typeof mergedStatuses === 'object' && !Array.isArray(mergedStatuses)) {
          _projectStatusesMap = mergedStatuses;
        }
      } else {
        await client.req('POST', 'bb_config?on_conflict=key', { key: 'bb_project_statuses', value: JSON.stringify(_projectStatusesMap) }, {
          headers: { 'Prefer': 'resolution=merge-duplicates' }
        });
      }
    } catch (_) {
      try {
        await client.patch('bb_config?key=eq.bb_project_statuses', { value: JSON.stringify(_projectStatusesMap) });
      } catch (_) {
        try { await client.post('bb_config', { key: 'bb_project_statuses', value: JSON.stringify(_projectStatusesMap) }); } catch (_) {}
      }
    }
  }
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem('bb_project_statuses', JSON.stringify(_projectStatusesMap)); } catch (_) {}
    if (typeof window !== 'undefined') window._projectStatusesMap = _projectStatusesMap;
    if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') {
      window.PortalRealtime.broadcast('projects', 'update', { key: 'bb_project_statuses', map: _projectStatusesMap });
      window.PortalRealtime.broadcast('project_statuses', 'update', { key: 'bb_project_statuses', map: _projectStatusesMap });
    }
  }
}

/**
 * Loads _projectStatusesMap from localStorage and Supabase bb_config
 */
async function loadProjectStatusesCatalog() {
  if (typeof localStorage !== 'undefined') {
    try {
      var cached = localStorage.getItem('bb_project_statuses');
      if (cached) {
        var parsed = JSON.parse(cached);
        if (parsed && typeof parsed === 'object') {
          _projectStatusesMap = Object.assign({}, _projectStatusesMap, parsed);
          if (typeof window !== 'undefined') window._projectStatusesMap = _projectStatusesMap;
        }
      }
    } catch (_) {}
  }
  var client = getSupaClient();
  if (client) {
    try {
      var rows = await client.get('bb_config?key=eq.bb_project_statuses&select=value', { cache: false });
      if (Array.isArray(rows) && rows.length && rows[0].value) {
        var remoteMap = JSON.parse(rows[0].value);
        if (remoteMap && typeof remoteMap === 'object') {
          _projectStatusesMap = Object.assign({}, remoteMap);
          if (typeof client.recordConfigSnapshot === 'function') {
            client.recordConfigSnapshot('bb_project_statuses', _projectStatusesMap);
          }
          if (typeof window !== 'undefined') window._projectStatusesMap = _projectStatusesMap;
          if (typeof localStorage !== 'undefined') {
            try { localStorage.setItem('bb_project_statuses', JSON.stringify(_projectStatusesMap)); } catch (_) {}
          }
        }
      }
    } catch (_) {}
  }
}

/**
 * Live updates _projectStatusesMap from real-time broadcast and triggers re-render
 * @param {Object} newMap
 */
function applyProjectStatusesUpdate(newMap) {
  if (!newMap || typeof newMap !== 'object') return;
  _projectStatusesMap = Object.assign({}, newMap);
  if (typeof window !== 'undefined') window._projectStatusesMap = _projectStatusesMap;
  try { localStorage.setItem('bb_project_statuses', JSON.stringify(_projectStatusesMap)); } catch (_) {}
  if (typeof refreshCurrentTasksView === 'function') {
    refreshCurrentTasksView();
  }
}

/**
 * Loads _companyProjects from localStorage, Supabase bb_config, and existing tasks
 */
async function loadProjectsCatalog() {
  if (typeof localStorage !== 'undefined') {
    try {
      var cached = localStorage.getItem('bb_company_projects');
      if (cached) {
        var arr = JSON.parse(cached);
        if (Array.isArray(arr)) {
          arr.forEach(function(p) {
            if (p && _companyProjects.indexOf(p) === -1) _companyProjects.push(p);
          });
        }
      }
    } catch (_) {}
  }
  var client = getSupaClient();
  if (client) {
    try {
      var rows = await client.get('bb_config?key=eq.bb_projects&select=value');
      if (Array.isArray(rows) && rows.length && rows[0].value) {
        var remoteArr = JSON.parse(rows[0].value);
        if (Array.isArray(remoteArr)) {
          remoteArr.forEach(function(p) {
            if (p && _companyProjects.indexOf(p) === -1) _companyProjects.push(p);
          });
          if (typeof client.recordConfigSnapshot === 'function') {
            client.recordConfigSnapshot('bb_projects', remoteArr);
          }
        }
      }
    } catch (_) {}
  }
  if (Array.isArray(_allLoadedTasks)) {
    _allLoadedTasks.forEach(function(t) {
      var p = getTaskProjectName(t);
      if (p && p !== 'General Project' && _companyProjects.indexOf(p) === -1) {
        _companyProjects.push(p);
      }
    });
  }
  await loadProjectStatusesCatalog();
}

/**
 * Resolves Supabase client instance across browser and test environments
 */
function getSupaClient() {
  if (typeof supa !== 'undefined' && supa) return supa;
  if (typeof window !== 'undefined' && window.supa) return window.supa;
  return null;
}

/**
 * Safe fallback for checking NCO permissions
 * @param {string} rank
 * @returns {boolean}
 */
function checkIsNCO(rank) {
  if (typeof isNcoRank === 'function') return isNcoRank(rank);
  if (typeof window !== 'undefined' && typeof window.isNcoRank === 'function') {
    return window.isNcoRank(rank);
  }
  if (!rank) return false;
  var ncoRanks =
    typeof window !== 'undefined' && window.NCO_RANKS
      ? window.NCO_RANKS
      : ['Lance Corporal', 'Corporal', 'Sergeant', 'Staff Sergeant', 'Warrant Officer'];
  if (ncoRanks.indexOf(rank) !== -1) return true;
  if (typeof isNCO === 'function') return isNCO(rank);
  if (typeof window !== 'undefined' && typeof window.isNCO === 'function') {
    return window.isNCO(rank);
  }
  return false;
}

/**
 * Mobile Kanban column tab switcher (To Do / In Progress / Done)
 * @param {string} tab
 * @param {HTMLElement} [btn]
 */
function switchTaskTab(tab, btn) {
  if (typeof document === 'undefined') return;
  var target = normalizeTaskStatus(tab, _activeProject);
  var pStatuses = getProjectStatuses(_activeProject);
  pStatuses.forEach(function(t) {
    var col = getColElement(t.id);
    if (col) col.classList.toggle('mobile-active', t.id.toLowerCase() === target.toLowerCase());
  });
  document.querySelectorAll('.task-col[data-col-status]').forEach(function(col) {
    var cStat = col.getAttribute('data-col-status') || '';
    if (cStat) {
      col.classList.toggle('mobile-active', cStat.toLowerCase() === target.toLowerCase());
    }
  });
  document.querySelectorAll('.task-col-tab').forEach(function(b) {
    b.classList.remove('active', 'mobile-active');
  });
  if (btn) {
    btn.classList.add('active', 'mobile-active');
  }
}

/**
 * Checks whether a member or rank has permission to view the Projects & Tasks tab.
 * Gating rule: Members and even NCOs cannot see or access Projects & Tasks unless
 * Checks whether a member has an assigned department role.
 * A member has department role access ONLY if they have been
 * explicitly assigned to a department by an admin.
 *
 * @param {Object|string} [memberOrDept] Member object or department string
 * @param {string} [_rank] Optional rank string
 * @returns {boolean}
 */
function hasDepartmentRole(memberOrDept, _rank) {
  var explicit = typeof memberOrDept === 'string' || (memberOrDept && typeof memberOrDept === 'object');
  var profile = typeof memberOrDept === 'string' ? { department: memberOrDept } : memberOrDept;
  if (!explicit) profile = currentTaskUser();
  if (!profile) return false;
  return Boolean(taskDepartmentKey(profile.department));
}

function taskDepartmentKey(value) {
  var key = String(value || '').toLowerCase().trim();
  if (!key) return '';
  if (['department nco', 'dept nco', 'nco'].includes(key) || key.indexOf('department nco') !== -1 || key.indexOf('dept nco') !== -1) return 'department_nco';
  if (key === 'officer' || key === 'officers' || key.indexOf('officer') !== -1) return 'officers';
  if (key === 'secretariat' || key.indexOf('secretariat') !== -1) return 'secretariat';
  if (key === 'logistics' || key.indexOf('logistics') !== -1) return 'logistics';
  if (key === 'media' || key.indexOf('media') !== -1) return 'media';
  if (key === 'hq' || key.indexOf('hq') !== -1) return 'hq';
  return Object.hasOwn(DEPT_CONFIG, key) ? key : '';
}

function currentTaskUser() {
  if (typeof sessionGet !== 'function' || !(sessionGet('ic') || sessionGet('email'))) return null;
  return { department: sessionGet('department'), rank: sessionGet('rank'), section: sessionGet('section') };
}

function isTaskOfficer(profile, rank) {
  if (!profile) return false;
  var section = String(profile.att_section || profile.section || '').toLowerCase().trim();
  return section === 'officer' || ['Officer', 'Captain', 'Honarary Captain', 'Honorary Captain', 'Lieutenant', 'Chaplain', 'Warrant Officer', 'Instructor'].includes(profile.rank || rank);
}

function hasTaskAdminSession() {
  try {
    return typeof verifyAdminSessionSync === 'function' && verifyAdminSessionSync() &&
      (typeof RBAC === 'undefined' || RBAC.hasModulePermission('tasks'));
  } catch (_) {
    return false;
  }
}

function hasTaskBoardAdminAccess() {
  return hasTaskAdminSession() || Boolean(currentTaskUser() &&
    typeof window !== 'undefined' && window.RBAC?.hasModulePermission('tasks'));
}

function taskDepartmentForProject(projectName) {
  var key = taskDepartmentKey(projectName);
  if (key) return key;
  var project = _allLoadedTasks.find(function(task) { return getTaskProjectName(task).toLowerCase() === String(projectName || '').toLowerCase(); });
  var user = currentTaskUser();
  return taskDepartmentKey(project?.department) || taskDepartmentKey(user?.department) || 'officers';
}

function canManageTaskDepartment(department) {
  var user = currentTaskUser();
  if (!user) return false;
  if (isTaskOfficer(user) || hasTaskBoardAdminAccess()) return true;
  var key = taskDepartmentKey(department);
  return Boolean(key && taskDepartmentKey(user.department) === key);
}

function findManagedTask(id) {
  var task = (typeof window !== 'undefined' && window._taskMap && window._taskMap[id]) || _taskMap[id] ||
    _allLoadedTasks.find(function(row) { return String(row.id) === String(id); });
  if (task?.parent_task_id && (!syncLinkedSubtaskOwner() || !findSubtask(id))) return null;
  return task && canManageTaskDepartment(task.department || getTaskProjectName(task)) ? task : null;
}

/**
 * Predicate to check if a member has a department role or officer role for task assignment
 * @param {Object} m
 * @returns {boolean}
 */
function isMemberDepartmentRole(m) {
  if (!m) return false;
  var isDel = (typeof isDeletedOrTestAccount === 'function')
    ? isDeletedOrTestAccount(m)
    : (m.rank === 'Deleted' || m.department === 'deleted' || String(m.ic || '').toLowerCase().startsWith('archived_'));
  if (isDel) return false;
  if (hasDepartmentRole(m)) return true;

  // Direct department name check
  if (m.department && taskDepartmentKey(m.department)) return true;

  // Check NCO ranks and Officer ranks
  var rankStr = String(m.rank || '').trim().toLowerCase();
  var isRankEligible = ['captain', 'lieutenant', 'chaplain', 'warrant officer', 'instructor', 'officer',
                        'staff sergeant', 'sergeant', 'corporal', 'lance corporal'].includes(rankStr);
  if (isRankEligible) return true;

  // Check section
  var secStr = String(m.att_section || m.section || '').trim().toLowerCase();
  if (secStr === 'officer' || secStr === 'nco') return true;

  // Check role
  var roleStr = String(m.role || '').trim().toLowerCase();
  if (['admin', 'super_admin', 'officer', 'nco'].includes(roleStr)) return true;

  // Known testing or administrative accounts
  var nameStr = String(m.name || '').trim().toLowerCase();
  var idStr = String(m.email || m.ic || '').trim().toLowerCase();
  if (nameStr === 'tester account' || idStr === 'jeshuakoh1601@gmail.com' ||
      nameStr === 'jeshua koh' || idStr === 'jeshuakoh2008@gmail.com') {
    return true;
  }

  return false;
}

/**
 * Switches between Weekly Parade view and Projects & Tasks view
 * @param {string} section ('parade' | 'board')
 */
function switchTaskSectionView(section) {
  if (typeof document === 'undefined') return;
  _activeTasksSection = section || 'parade';

  // Update segmented nav pills
  document.querySelectorAll('.tasks-nav-pill').forEach(function(btn) {
    var isTarget = btn.getAttribute('data-task-view') === _activeTasksSection;
    btn.classList.toggle('active', isTarget);
    btn.setAttribute('aria-selected', String(isTarget));
  });

  var nd   = document.getElementById('tasks-no-dept');
  var gate = document.getElementById('tasks-gate');
  var board = document.getElementById('tasks-board');

  if (_activeTasksSection === 'parade') {
    if (nd) nd.style.display = 'block';
    if (board) board.style.display = 'none';
    if (gate) gate.style.display = 'none';
  } else {
    // Projects & Tasks section
    if (nd) nd.style.display = 'none';
    var ic = (typeof sessionGet === 'function') ? (sessionGet('ic') || sessionGet('email')) : '';
    var isAllowed = hasDepartmentRole();

    if (!ic) {
      if (gate) {
        gate.style.display = 'block';
        gate.innerHTML = '<div class="gate-icon" style="margin:0 auto 16px;width:56px;height:56px;border-radius:50%;background:var(--bg-card-subtle);display:flex;align-items:center;justify-content:center;color:var(--accent);border:1px solid var(--border-subtle);"><svg class="ui-icon-xl" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></div>'
          + '<div class="page-title" style="text-align:center;">Members Only</div>'
          + '<div class="page-subtitle" style="text-align:center;margin-bottom:10px;">Login to View Tasks</div>'
          + '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:24px;">You need to be logged in to see your department tasks.</div>'
          + '<button class="submit-btn gold" onclick="goToMemberTab()"><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg> Login / Register</button>';
      }
      if (board) board.style.display = 'none';
    } else if (!isAllowed) {
      if (gate) {
        gate.style.display = 'block';
        gate.innerHTML = '<div class="gate-icon" style="margin:0 auto 16px;width:56px;height:56px;border-radius:50%;background:var(--bg-card-subtle);display:flex;align-items:center;justify-content:center;color:var(--accent);border:1px solid var(--border-subtle);"><svg class="ui-icon-xl" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></div>'
          + '<div class="page-title" style="text-align:center;">Department Role Required</div>'
          + '<div class="page-subtitle" style="text-align:center;margin-bottom:10px;">Access Restricted</div>'
          + '<div style="font-size:13px;color:var(--text-secondary);margin-bottom:24px;max-width:440px;margin-left:auto;margin-right:auto;line-height:1.5;">You are currently logged in, but your account has not been assigned a Department role. Only members and NCOs assigned to a department by an Administrator can access Projects & Tasks. Please contact an Officer to assign your Department in the Admin Console.</div>'
          + '<button class="submit-btn gold" onclick="switchTaskSectionView(\'parade\')"><svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg> Back to Calendar</button>';
      }
      if (board) board.style.display = 'none';
      if (typeof showToast === 'function') {
        showToast('Department Role Required: Only members assigned a Department role can access Projects & Tasks.', 'warning');
      }
    } else {
      if (gate) gate.style.display = 'none';
      if (board) board.style.display = 'block';
      renderTasksBoard(_currentDeptFilter);
    }
  }
}

/**
 * Verifies logged-in member access and controls visibility of the Projects & Tasks tab.
 * Members and NCOs without a department role assigned in the Admin Console cannot see
 * or access the Projects & Tasks tab.
 */
async function checkTasksAccess() {
  if (typeof document === 'undefined') return;
  if (typeof fetchRemoteMemberPresence === 'function') {
    fetchRemoteMemberPresence().catch(function() {});
  } else if (typeof window !== 'undefined' && typeof window.fetchRemoteMemberPresence === 'function') {
    window.fetchRemoteMemberPresence().catch(function() {});
  }
  var ic = (typeof sessionGet === 'function') ? (sessionGet('ic') || sessionGet('email')) : '';
  var nd = document.getElementById('tasks-no-dept');
  var gate = document.getElementById('tasks-gate');
  var board = document.getElementById('tasks-board');
  var boardPill = document.querySelector('.tasks-nav-pill[data-task-view="board"]');
  if (!boardPill) {
    var allPills = document.querySelectorAll('.tasks-nav-pill');
    for (var pi = 0; pi < allPills.length; pi++) {
      if (allPills[pi].getAttribute && allPills[pi].getAttribute('data-task-view') === 'board') {
        boardPill = allPills[pi];
        break;
      }
    }
  }

  // Ensure Weekly Parade schedule on #page-parade stays visible
  if (nd) nd.style.display = 'block';

  if (!ic) {
    if (boardPill) boardPill.style.display = 'none';
    if (gate) gate.style.display = 'block';
    if (board) board.style.display = 'none';
    syncTasksBoardViewportLock();
    return;
  }

  // Use the current grant while refreshing the member record.
  var fastAllowed = hasDepartmentRole();
  if (boardPill) boardPill.style.display = fastAllowed ? 'inline-flex' : 'none';
  if (gate) gate.style.display = fastAllowed ? 'none' : 'block';
  if (board) board.style.display = fastAllowed ? 'block' : 'none';
  if (fastAllowed) {
    setTasksViewMode(_tasksViewMode || 'projects');
    fetchDepartmentMembers().catch(function() {});
  } else {
    syncTasksBoardViewportLock();
  }
  if (typeof window !== 'undefined' && typeof window.syncSidebarAccess === 'function') {
    window.syncSidebarAccess();
  }

  var client = getSupaClient();
  if (!client) {
    if (gate) gate.style.display = 'block';
    if (board) board.style.display = 'none';
    return;
  }

  try {
    if (typeof client.get !== 'function') return;
    var data = await client.get('bb_members?ic=eq.' + encodeURIComponent(ic) + '&select=name,department,rank,section,att_section,squad');
    if ((sessionGet('ic') || sessionGet('email')) !== ic) return;
    var m    = data && data[0];
    var dept = m && m.department;
    var rank = (m && m.rank) || (typeof sessionGet === 'function' ? sessionGet('rank') : '');
    var sec  = (m && (m.att_section || m.section)) || (typeof sessionGet === 'function' ? sessionGet('section') : '');

    if (typeof sessionSet === 'function') {
      if (sessionGet('department') !== (dept || '')) sessionSet('department', dept || '', { localOnly: true });
      if (rank && sessionGet('rank') !== rank) sessionSet('rank', rank, { localOnly: true });
      if (sec && sessionGet('section') !== sec) sessionSet('section', sec, { localOnly: true });
    }

    var isAllowed = hasDepartmentRole();

    if (!isAllowed) {
      if (boardPill) boardPill.style.display = 'none';
      if (gate) {
        gate.style.display = 'block';
        var gateBtn = gate.querySelector('.submit-btn');
        if (gateBtn) {
          gateBtn.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg> ' + (ic ? 'View Member Profile' : 'Login / Register');
        }
      }
      if (board) board.style.display = 'none';
      var pTasks = document.getElementById('page-tasks');
      if (pTasks && pTasks.classList.contains('active') && typeof switchTabNav === 'function') {
        switchTabNav('home');
      }
      if (typeof window !== 'undefined' && typeof window.syncSidebarAccess === 'function') {
        window.syncSidebarAccess();
      }
      return;
    }

    // Member has department role: reveal Projects & Tasks
    if (boardPill) boardPill.style.display = 'inline-flex';

    var cleanDeptKey = taskDepartmentKey(dept);

    if (!cleanDeptKey || !DEPT_CONFIG[cleanDeptKey]) {
      if (boardPill) boardPill.style.display = 'none';
      if (gate) {
        gate.style.display = 'block';
        var gateBtn2 = gate.querySelector('.submit-btn');
        if (gateBtn2) {
          gateBtn2.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg> ' + (ic ? 'View Member Profile' : 'Login / Register');
        }
      }
      if (board) board.style.display = 'none';
      return;
    }

    var hasActiveProject = !!(_activeProject && _activeProject.toLowerCase() !== 'all tasks' && _activeProject.toLowerCase() !== 'all');
    var dt  = document.getElementById('tasks-dept-title');
    var sep = document.querySelector('.task-breadcrumb-sep');
    if (dt) {
      if (_tasksViewMode === 'board' && hasActiveProject) {
        dt.textContent = _activeProject;
        dt.style.display = 'inline';
        if (sep) sep.style.display = 'inline';
      } else {
        dt.textContent = '';
        dt.style.display = 'none';
        if (sep) sep.style.display = 'none';
      }
    }
    _currentDeptFilter = cleanDeptKey;

    if (gate) gate.style.display = 'none';
    if (board) board.style.display = 'block';
    var hasActiveDeepLink = typeof window !== 'undefined' && window._deepLinkTaskGuard && Date.now() < window._deepLinkTaskGuard.expiresAt;
    if (!hasActiveDeepLink && !_activeDetailTaskId && _tasksViewMode !== 'board' && _tasksViewMode !== 'mytasks') {
      setTasksViewMode('projects');
    }
  } catch (e) {
    console.error('checkTasksAccess error:', e);
  }
}

/**
 * Preview board demo allows visitors to explore the Kanban UI/UX
 */
function previewTasksBoardDemo() {
  if (typeof document === 'undefined') return;
  var gate = document.getElementById('tasks-gate');
  var board = document.getElementById('tasks-board');
  if (gate) gate.style.display = 'none';
  if (board) board.style.display = 'block';
  setTasksViewMode('projects');
}

/**
 * Preserves smooth horizontal touchpad swiping across vertically scrollable Kanban columns.
 * Pure horizontal (dy === 0), pure vertical (dx === 0), vertical-dominant scrolls, and
 * Shift+wheel remain 100% native compositor-driven; this only prevents Chromium from
 * latching onto a scrollable column's vertical axis when a diagonal horizontal touchpad
 * swipe has slight unintentional vertical drift (|dx| > |dy|).
 * @param {WheelEvent} e
 */
function handleTasksBoardHorizontalWheel(e) {
  if (!e || e.defaultPrevented || e.ctrlKey) return;
  if (typeof document === 'undefined' || !document.body || !document.body.classList) return;
  if (!document.body.classList.contains('tasks-board-viewport-lock')) return;
  var target = e.target && typeof e.target.closest === 'function' ? e.target : null;
  if (!target) return;
  if (target.closest('.task-detail-modal, .task-create-modal, [role="dialog"]')) return;
  var track = target.closest('.tasks-board-columns');
  if (!track || track.scrollWidth <= track.clientWidth) return;

  var dx = Number(e.deltaX) || 0;
  var dy = Number(e.deltaY) || 0;
  if (e.deltaMode === 1) {
    dx *= 16;
    dy *= 16;
  } else if (e.deltaMode === 2) {
    dx *= track.clientWidth || 320;
    dy *= track.clientHeight || 320;
  }

  var colBody = target.closest('.task-col-body');
  if (colBody && dx !== 0 && dy !== 0 && Math.abs(dx) > Math.abs(dy) && colBody.scrollHeight > colBody.clientHeight) {
    if (typeof e.preventDefault === 'function') e.preventDefault();
    track.scrollLeft += dx;
  }
}

function initTasksBoardTouchpadScroll() {
  if (typeof document === 'undefined') return;
  var boardEl = document.getElementById('tasks-board');
  if (!boardEl || boardEl._touchpadWheelBound || typeof boardEl.addEventListener !== 'function') return;
  boardEl._touchpadWheelBound = true;
  boardEl.addEventListener('wheel', handleTasksBoardHorizontalWheel, { passive: false });
}

/**
 * Synchronizes viewport-locked scrolling on document.body for Tasks views.
 * - Board View (`tasks-board-viewport-lock`): locks whole-page vertical scroll for independent per-column scroll and bottom horizontal bar.
 * - List View (`tasks-list-viewport-lock`): locks whole-page vertical scroll so page header, search bar, Filter, summary chips, and sticky table headers stay pinned while only the task table scrolls vertically.
 * @returns {boolean} Whether Kanban board viewport lock is currently active
 */
function syncTasksBoardViewportLock() {
  if (typeof document === 'undefined' || !document.body || !document.body.classList) return false;
  var pageTasks = document.getElementById('page-tasks');
  var tasksBoard = document.getElementById('tasks-board');
  var isPageActive = Boolean(pageTasks && pageTasks.classList && pageTasks.classList.contains('active'));
  var isBoardVisible = Boolean(tasksBoard && tasksBoard.style && tasksBoard.style.display !== 'none');
  var hasActiveProject = Boolean(_activeProject && _activeProject.toLowerCase() !== 'all tasks' && _activeProject.toLowerCase() !== 'all');
  var isProjectBoard = _tasksViewMode === 'board' && _projectDisplayMode === 'board' && hasActiveProject;
  var isMyTasksBoard = _tasksViewMode === 'mytasks' && _myTasksDisplayMode === 'board';
  var isProjectList = _tasksViewMode === 'board' && _projectDisplayMode === 'list' && hasActiveProject;
  var isMyTasksList = _tasksViewMode === 'mytasks' && _myTasksDisplayMode === 'list';
  var adminOverlay = document.getElementById('admin-overlay');
  var isAdminOpen = Boolean(adminOverlay && adminOverlay.style && adminOverlay.style.display && adminOverlay.style.display !== 'none');
  var shouldLockBoard = isPageActive && isBoardVisible && !isAdminOpen && (isProjectBoard || isMyTasksBoard);
  var shouldLockList = isPageActive && isBoardVisible && !isAdminOpen && (isProjectList || isMyTasksList);
  var wasLocked = document.body.classList.contains('tasks-board-viewport-lock') || document.body.classList.contains('tasks-list-viewport-lock');
  document.body.classList.toggle('tasks-board-viewport-lock', shouldLockBoard);
  document.body.classList.toggle('tasks-list-viewport-lock', shouldLockList);
  if (shouldLockBoard) {
    initTasksBoardTouchpadScroll();
  }
  if ((shouldLockBoard || shouldLockList) && !wasLocked && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, 0);
  }
  return shouldLockBoard;
}

/**
 * Toggles view mode between Kanban Board ('board') and My Tasks Table ('mytasks')
 * @param {string} mode ('board' | 'mytasks')
 */
function setTasksViewMode(mode, options) {
  var prevMode = _tasksViewMode;
  _tasksViewMode = mode || 'projects';
  if (options?.updateRoute && _tasksViewMode !== 'board') {
    // Projects and Tasks share a URL. Record the outgoing view for Back navigation.
    if (prevMode !== _tasksViewMode && typeof window !== 'undefined' &&
        window.location.hash === '#tasks' && ['projects', 'mytasks'].includes(prevMode)) {
      writeTasksRoute('#tasks', prevMode, true);
    }
    writeTasksRoute('#tasks', _tasksViewMode);
  }
  if (prevMode !== _tasksViewMode && typeof resetTasksFiltersToDefault === 'function') {
    resetTasksFiltersToDefault();
  }
  if (typeof document === 'undefined') return;

  var boardCol = document.getElementById('tasks-columns');
  var colTabs  = document.getElementById('task-col-tabs');
  var myTasks  = document.querySelector('.my-tasks-container');
  var projContainer = document.querySelector('.projects-container');
  var noProjEl = document.querySelector('.tasks-no-project-placeholder');
  var addBtn = document.querySelector('.task-primary-btn');
  var projectTools = document.getElementById('project-board-tools');
  var hasActiveProject = !!(_activeProject && _activeProject.toLowerCase() !== 'all tasks' && _activeProject.toLowerCase() !== 'all');
  if (projectTools) projectTools.hidden = _tasksViewMode !== 'board' || !hasActiveProject;
  var deptSelect = document.querySelector('.task-dept-select');
  if (deptSelect) deptSelect.style.display = 'none';

  // Toggle active button in toolbar
  document.querySelectorAll('.task-view-toggle .view-toggle-btn').forEach(function(btn) {
    var vmode = btn.getAttribute('data-vmode');
    btn.classList.toggle('active', vmode === _tasksViewMode);
  });

  var sep = document.querySelector('.task-breadcrumb-sep');
  var cur = document.getElementById('tasks-dept-title');
  var listView   = document.querySelector('.tasks-board-list-view');
  var calView    = document.querySelector('.tasks-board-calendar-view');
  if (typeof closeTaskCalendarDayPopover === 'function') closeTaskCalendarDayPopover();

  if (_tasksViewMode === 'projects') {
    if (boardCol) {
      boardCol.style.display = 'none';
      boardCol.classList.add('hidden');
    }
    if (colTabs) colTabs.style.display = 'none';
    if (listView) setElementDisplayNone(listView);
    if (calView) setElementDisplayNone(calView);
    if (noProjEl) noProjEl.style.display = 'none';
    if (myTasks) myTasks.style.display = 'none';
    if (projContainer) projContainer.style.display = 'block';
    if (addBtn) {
      addBtn.style.display = 'none';
    }
    if (sep) sep.style.display = 'none';
    if (cur) cur.style.display = 'none';
    renderProjectsView();
  } else if (_tasksViewMode === 'board') {
    if (hasActiveProject) {
      syncProjectViewToggleButtons();
      if (_projectDisplayMode === 'list') {
        if (boardCol) setElementDisplayNone(boardCol);
        if (colTabs) setElementDisplayNone(colTabs);
        if (calView) setElementDisplayNone(calView);
        if (listView) showElementDisplay(listView, 'block');
      } else if (_projectDisplayMode === 'calendar') {
        if (boardCol) setElementDisplayNone(boardCol);
        if (colTabs) setElementDisplayNone(colTabs);
        if (listView) setElementDisplayNone(listView);
        if (calView) showElementDisplay(calView, 'block');
      } else {
        if (listView) setElementDisplayNone(listView);
        if (calView) setElementDisplayNone(calView);
        if (boardCol) showElementDisplay(boardCol, 'flex');
        if (colTabs) showElementDisplay(colTabs, (typeof window !== 'undefined' && window.innerWidth <= 768) ? 'flex' : 'none');
      }
      if (noProjEl) noProjEl.style.display = 'none';
      if (myTasks) myTasks.style.display = 'none';
      if (projContainer) projContainer.style.display = 'none';
      if (addBtn) {
        addBtn.style.display = 'inline-flex';
        addBtn.innerHTML = '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> <span>Add Task</span>';
        addBtn.setAttribute('onclick', 'openCreateTaskModal()');
      }
      if (sep) sep.style.display = 'inline';
      if (cur) {
        cur.style.display = 'inline';
        cur.textContent = _activeProject;
      }
      renderTasksBoard(_activeProject, options);
    } else {
      // No project selected
      if (boardCol) {
        boardCol.style.display = 'none';
        boardCol.classList.add('hidden');
      }
      if (colTabs) colTabs.style.display = 'none';
      if (listView) setElementDisplayNone(listView);
      if (calView) setElementDisplayNone(calView);
      if (noProjEl) noProjEl.style.display = 'block';
      if (myTasks) myTasks.style.display = 'none';
      if (projContainer) projContainer.style.display = 'none';
      if (addBtn) addBtn.style.display = 'none';
      if (sep) sep.style.display = 'none';
      if (cur) cur.style.display = 'none';
    }
  } else if (_tasksViewMode === 'mytasks') {
    if (boardCol) {
      boardCol.style.display = 'none';
      boardCol.classList.add('hidden');
    }
    if (colTabs) colTabs.style.display = 'none';
    if (listView) setElementDisplayNone(listView);
    if (calView) setElementDisplayNone(calView);
    if (noProjEl) noProjEl.style.display = 'none';
    if (myTasks) myTasks.style.display = 'block';
    if (projContainer) projContainer.style.display = 'none';
    if (addBtn) addBtn.style.display = 'none';
    if (sep) sep.style.display = 'none';
    if (cur) cur.style.display = 'none';
    renderMyTasksView();
  }
  if (_tasksViewMode === 'mytasks' || _tasksViewMode === 'board') void loadLinkedSubtasks();
  syncLinkedSubtaskControls();
  syncTasksBoardViewportLock();
}

/**
 * Opens a specific project's Kanban board directly
 */
function openProjectBoard(projectName, options) {
  if (!options?.preserveRoute && typeof window !== 'undefined' && window.location.hash === '#tasks' &&
      typeof history !== 'undefined' && _tasksViewMode !== 'board') {
    history.replaceState({ tab: 'tasks', taskView: _tasksViewMode }, '', '#tasks');
  }
  if (projectName !== _activeProject) _includeProjectSubtasks = false;
  _activeProject = projectName || 'General Project';
  _projectDisplayMode = 'board';
  if (typeof window !== 'undefined') window._projectDisplayMode = 'board';
  resetTaskCalendarToToday();
  setTasksViewMode('board', options);
  if (!options?.preserveRoute) writeTasksRoute(getTaskProjectHash(_activeProject), 'board');
}

/**
 * Renders the Projects Overview list (Image 3)
 */
function paintProjectsList(container) {
  if (!container) return;
  var projectNamesMap = {};
  _allLoadedTasks.forEach(function(t) {
    var p = getTaskProjectName(t);
    if (p && !p.toLowerCase().includes('sprint') && p !== 'General Project') {
      projectNamesMap[p] = true;
    }
  });

  _companyProjects.forEach(function(p) {
    if (p && !p.toLowerCase().includes('sprint') && p !== 'General Project') projectNamesMap[p] = true;
  });

  var projectList = Object.keys(projectNamesMap);

  // Collect unique assignees across all tasks for the member filter
  var assigneesMapAll = {};
  _allLoadedTasks.forEach(function(t) {
    if (t.assignee_name && t.assignee_name.trim()) {
      assigneesMapAll[t.assignee_name.trim()] = true;
    }
  });
  var allProjectAssignees = Object.keys(assigneesMapAll).sort();

  // Filter projects by search query, progress, and assigned members
  var filteredProjects = projectList.filter(function(pName) {
    if (_projectSearchQuery) {
      if (pName.toLowerCase().indexOf(_projectSearchQuery.toLowerCase()) === -1) return false;
    }
    var pTasks = _allLoadedTasks.filter(function(t) {
      return getTaskProjectName(t).toLowerCase() === pName.toLowerCase();
    });
    var completedCount = pTasks.filter(function(t) {
      return isTaskCompleted(t, pName);
    }).length;
    var pct = pTasks.length ? Math.round((completedCount / pTasks.length) * 100) : 0;

    // Progress filter (25%, 50%, 75%, 100%)
    if (_projectProgressFilter !== 'all') {
      if (_projectProgressFilter === '25' && pct > 25) return false;
      if (_projectProgressFilter === '50' && (pct <= 25 || pct > 50)) return false;
      if (_projectProgressFilter === '75' && (pct <= 50 || pct > 75)) return false;
      if (_projectProgressFilter === '100' && pct !== 100) return false;
    }

    // Member filter
    if (_projectMemberFilter !== 'all') {
      var hasMember = pTasks.some(function(t) {
        var aName = (t.assignee_name || '').toLowerCase();
        var qMember = _projectMemberFilter.toLowerCase();
        return aName === qMember || aName.indexOf(qMember) !== -1;
      });
      if (!hasMember) return false;
    }

    return true;
  });

  var hasActiveProjFilter = (_projectProgressFilter !== 'all' || _projectMemberFilter !== 'all');

  var html = '<div class="projects-overview-header">'
    + '<div>'
    +   '<h2 class="projects-overview-title">Projects</h2>'
    +   '<p class="projects-overview-sub">Every project in your workspace. Select a project to view its board.</p>'
    + '</div>'
    + '<button type="button" class="task-primary-btn" onclick="openAddProjectModal()">'
    +   '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
    +   '<span>Add Project</span>'
    + '</button>'
    + '</div>'
    + '<div class="projects-search-bar" style="display:flex;align-items:center;gap:10px;position:relative;flex-wrap:wrap;">'
    +   '<div class="task-search-box" style="width:100%;max-width:320px;">'
    +     '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>'
    +     '<input type="search" class="task-search-input" style="width:100%;" placeholder="Search projects..." value="' + (typeof escapeHtml === 'function' ? escapeHtml(_projectSearchQuery) : _projectSearchQuery) + '" oninput="handleProjectsSearchInput(this.value)" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" name="project_search_query" />'
    +   '</div>'
    +   '<div class="filter-dropdown-wrapper" style="position:relative;">'
    +     '<button type="button" class="project-filter-btn' + (hasActiveProjFilter ? ' active' : '') + '" onclick="toggleProjectFilterMenu(event)" title="Filter Projects">'
    +       '<svg class="ui-icon-xs" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>'
    +       '<span>Filter</span>'
    +       (hasActiveProjFilter ? '<span class="filter-active-dot"></span>' : '')
    +     '</button>'
    +     '<div class="project-filter-dropdown" style="display:none;" onclick="event.stopPropagation()">'
    +       '<div class="filter-menu-header">'
    +         '<span class="filter-menu-title">Filter Projects</span>'
    +         (hasActiveProjFilter ? '<button type="button" class="filter-reset-link" onclick="resetProjectFilters()">Reset</button>' : '')
    +       '</div>'
    +       '<div class="filter-section">'
    +         '<span class="filter-section-label">Progress</span>'
    +         '<div class="filter-chip-group">'
    +           '<button type="button" class="filter-chip-option' + (_projectProgressFilter === 'all' ? ' active' : '') + '" onclick="setProjectProgressFilter(\'all\')">All</button>'
    +           '<button type="button" class="filter-chip-option' + (_projectProgressFilter === '25' ? ' active' : '') + '" onclick="setProjectProgressFilter(\'25\')">25%</button>'
    +           '<button type="button" class="filter-chip-option' + (_projectProgressFilter === '50' ? ' active' : '') + '" onclick="setProjectProgressFilter(\'50\')">50%</button>'
    +           '<button type="button" class="filter-chip-option' + (_projectProgressFilter === '75' ? ' active' : '') + '" onclick="setProjectProgressFilter(\'75\')">75%</button>'
    +           '<button type="button" class="filter-chip-option' + (_projectProgressFilter === '100' ? ' active' : '') + '" onclick="setProjectProgressFilter(\'100\')">100%</button>'
    +         '</div>'
    +       '</div>'
    +       '<div class="filter-section" style="margin-top:10px;">'
    +         '<span class="filter-section-label">Assigned Member</span>'
    +         '<select class="filter-select-input" onchange="setProjectMemberFilter(this.value)">'
    +           '<option value="all"' + (_projectMemberFilter === 'all' ? ' selected' : '') + '>All Members</option>'
    +           allProjectAssignees.map(function(m) {
                  return '<option value="' + (typeof escapeHtml === 'function' ? escapeHtml(m) : m) + '"' + (_projectMemberFilter === m ? ' selected' : '') + '>' + (typeof escapeHtml === 'function' ? escapeHtml(m) : m) + '</option>';
                }).join('')
    +         '</select>'
    +       '</div>'
    +     '</div>'
    +   '</div>'
    + '</div>'
    + '<div class="projects-table-card">';

  if (!filteredProjects.length) {
    html += '<div style="padding:48px 20px;text-align:center;color:var(--text-muted);">'
      + '<svg class="ui-icon-xl" style="margin:0 auto 12px;opacity:0.4;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>'
      + '<div style="font-size:16px;font-weight:600;color:var(--text-primary);margin-bottom:4px;">No matching projects found</div>'
      + '<div style="font-size:13px;margin-bottom:16px;">Try adjusting your search query, progress, or member filters.</div>'
      + (hasActiveProjFilter ? '<button type="button" class="task-secondary-btn" onclick="resetProjectFilters()" style="margin-right:8px;">Reset Filters</button>' : '')
      + '<button type="button" class="task-primary-btn" onclick="openAddProjectModal()"><svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Add Project</button>'
      + '</div>';
  } else {
    filteredProjects.forEach(function(pName) {
      var pTasks = _allLoadedTasks.filter(function(t) {
        return getTaskProjectName(t).toLowerCase() === pName.toLowerCase();
      });
      var completedCount = pTasks.filter(function(t) {
        return isTaskCompleted(t, pName);
      }).length;
      var pct = pTasks.length ? Math.round((completedCount / pTasks.length) * 100) : 0;

      // Unique assignee initials/avatars stack
      var assigneesMap = {};
      pTasks.forEach(function(t) {
        if (t.assignee_name && t.assignee_name.trim()) {
          var aName = t.assignee_name.trim();
          var aIc = (t.assignee_ic || '').trim();
          if (!aIc && typeof isPortalCreator === 'function' && isPortalCreator(aName, aIc)) {
            aIc = 'jeshuakoh2008@gmail.com';
          }
          if (!assigneesMap[aName] || (assigneesMap[aName].indexOf('@') === -1 && aIc)) {
            assigneesMap[aName] = aIc || assigneesMap[aName] || '';
          }
        }
      });
      var assigneesList = Object.keys(assigneesMap);
      var avatarStackHtml = '<div class="project-assignees-stack">';
      assigneesList.slice(0, 4).forEach(function(name) {
        avatarStackHtml += getAssigneeAvatarHtml(name, assigneesMap[name], 20);
      });
      avatarStackHtml += '</div>';

      html += '<div class="project-row" data-project-name="' + escapeHtml(pName) + '" onclick="openProjectBoard(this.dataset.projectName)">'
        + '<div class="project-name-cell">'
        +   '<svg class="project-folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>'
        +   '<span class="project-row-name">' + (typeof escapeHtml === 'function' ? escapeHtml(pName) : pName) + '</span>'
        + '</div>'
        + avatarStackHtml
        + '<div class="project-progress-cell">'
        +   '<div class="project-progress-bar"><div class="project-progress-fill" style="width:' + pct + '%;"></div></div>'
        +   '<span class="project-progress-pct">' + pct + '%</span>'
        + '</div>'
        + '<div class="project-actions-cell">'
        +   '<button type="button" class="project-delete-btn" onclick="event.stopPropagation(); deleteProject(this.closest(\'.project-row\').dataset.projectName)" title="Delete Project" aria-label="Delete Project">'
        +     '<svg class="ui-icon-xs" width="12" height="12" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>'
        +   '</button>'
        + '</div>'
        + '</div>';
    });
  }

  html += '</div>';
  container.innerHTML = html;
}

/**
 * Renders the Projects Overview list (Image 3)
 */
async function renderProjectsView() {
  if (typeof document === 'undefined') return;
  var container = document.querySelector('.projects-container');
  if (!container) return;

  var boardCol = document.getElementById('tasks-columns');
  if (boardCol) {
    boardCol.style.display = 'none';
    boardCol.classList.add('hidden');
  }
  var colTabs = document.getElementById('task-col-tabs');
  if (colTabs) colTabs.style.display = 'none';
  var listView = document.querySelector('.tasks-board-list-view');
  if (listView) setElementDisplayNone(listView);
  var calView = document.querySelector('.tasks-board-calendar-view');
  if (calView) setElementDisplayNone(calView);
  if (typeof closeTaskCalendarDayPopover === 'function') closeTaskCalendarDayPopover();
  var noProjEl = document.querySelector('.tasks-no-project-placeholder');
  if (noProjEl) noProjEl.style.display = 'none';
  var myTasks = document.querySelector('.my-tasks-container');
  if (myTasks) myTasks.style.display = 'none';
  container.style.display = 'block';

  // Render immediately with in-memory state (< 1ms)
  paintProjectsList(container);

  // Background fetch latest tasks and catalog in parallel
  var client = getSupaClient();
  var reqSeq = ++_fetchAllRemoteTasksSeq;
  var reqOwner = (typeof sessionGet === 'function') ? String(sessionGet('ic') || sessionGet('email') || '') : '';
  var fetchTasksPromise = (client && typeof client.get === 'function') ? client.get('bb_tasks?order=created_at.asc') : Promise.resolve([]);
  var fetchCatalogPromise = loadProjectsCatalog();

  try {
    var res = await Promise.all([fetchTasksPromise, fetchCatalogPromise]);
    if (reqSeq !== _fetchAllRemoteTasksSeq) return;
    if (typeof sessionGet === 'function' && String(sessionGet('ic') || sessionGet('email') || '') !== reqOwner) return;
    var tasks = res[0];
    if (Array.isArray(tasks)) {
      tasks = tasks.filter(function(t) { return t && !_deletedTaskIds[String(t.id)]; });
      var pendingTemp = _allLoadedTasks.filter(function(t) {
        if (!t || !String(t.id).startsWith('temp_') || _deletedTaskIds[String(t.id)]) return false;
        var tKey = String(t.title || '').trim().toLowerCase();
        var tProj = (t.project_name || getTaskProjectName(t) || '').trim().toLowerCase();
        return !tasks.some(function(r) {
          if (!r || !r.title) return false;
          var rKey = String(r.title).trim().toLowerCase();
          var rProj = (r.project_name || getTaskProjectName(r) || '').trim().toLowerCase();
          return rKey === tKey && (!tProj || !rProj || rProj === tProj);
        });
      });
      _allLoadedTasks = deduplicateTasks(tasks.concat(pendingTemp));
      _taskMap = Object.fromEntries(syncLinkedSubtaskOwner() ? [..._linkedSubtasks, ..._legacySubtasks] : []);
      _allLoadedTasks.forEach(function(t) {
        _taskMap[t.id] = t;
        var p = getTaskProjectName(t);
        if (p && p !== 'General Project' && !p.toLowerCase().includes('sprint') && _companyProjects.indexOf(p) === -1) {
          _companyProjects.push(p);
        }
      });
      if (typeof window !== 'undefined') window._taskMap = _taskMap;
      if (!_taskBriefServiceEnabled) hydrateLegacySubtasksFromChecklists();
      paintProjectsList(container);
    }
  } catch (err) {
    console.warn('renderProjectsView fetch error:', err);
  }
}

/**
 * Deletes a project from the catalog and all its associated tasks
 * @param {string} projectName
 */
async function deleteProject(projectName) {
  if (!projectName || !hasDepartmentRole()) return;
  var client = getSupaClient();
  if (!client) return;
  var confirmFn = (typeof showConfirmModal === 'function')
    ? showConfirmModal
    : async function() { return false; };
  var result;
  try {
    var projectTasks = await client.rpc('rpc_get_project_tasks', { p_project_name: projectName });
    if (!Array.isArray(projectTasks)) throw new Error('Project tasks could not be loaded');
    var canDeleteProject = function() {
      return hasDepartmentRole() &&
        (projectTasks.length || hasTaskAdminSession() || isTaskOfficer(currentTaskUser())) &&
        projectTasks.every(function(task) { return canManageTaskDepartment(task.department); });
    };
    if (!canDeleteProject()) return;
    var confirmed = await confirmFn(
      'Are you sure you want to delete project "' + projectName + '" and all its tasks? This action cannot be undone.',
      'Delete Project'
    );
    if (!confirmed || !canDeleteProject()) return;
    result = await requestProtectedTaskWrite('task_project_delete', { projectName: projectName, expectedTasks: projectTasks });
    result ||= await client.rpc('rpc_delete_task_project', {
      p_project_name: projectName,
      p_expected_tasks: projectTasks
    }, { maxRetries: 0 });
    if (!result || !Array.isArray(result.tasks) || !Array.isArray(result.projects)) throw new Error('Project deletion was not confirmed');
  } catch (_) {
    if (typeof showToast === 'function') showToast('Project deletion was not confirmed. Refresh the board before retrying.', 'warning');
    await fetchAllRemoteTasks(true, { cache: false });
    return;
  }
  var lower = projectName.trim().toLowerCase();
  result.tasks.forEach(function(task) { _deletedTaskIds[String(task.id)] = true; });
  _companyProjects = result.projects;
  _projectStatusesMap = result.statuses || {};
  client.recordConfigSnapshot?.('bb_projects', _companyProjects);
  client.recordConfigSnapshot?.('bb_project_statuses', _projectStatusesMap);
  try {
    localStorage.setItem('bb_company_projects', JSON.stringify(_companyProjects));
    localStorage.setItem('bb_project_statuses', JSON.stringify(_projectStatusesMap));
  } catch (_) {}
  _allLoadedTasks = _allLoadedTasks.filter(function(task) {
    if (!_deletedTaskIds[String(task.id)]) return true;
    delete _taskMap[task.id];
    if (typeof window !== 'undefined' && window._taskMap) delete window._taskMap[task.id];
    return false;
  });
  if (typeof window !== 'undefined') window._projectStatusesMap = _projectStatusesMap;
  if (typeof window !== 'undefined' && typeof window.PortalRealtime?.broadcast === 'function') {
    window.PortalRealtime.broadcast('projects', 'update');
    result.tasks.forEach(function(task) {
      window.PortalRealtime.broadcast('tasks', 'delete', { id: task.id });
    });
  }
  if (typeof logAuditEvent === 'function') {
    logAuditEvent({ action: 'project.delete', targetType: 'project', targetId: projectName, details: { taskCount: result.tasks.length } });
  }
  if ((_activeProject || '').toLowerCase() === lower) _activeProject = '';
  setTasksViewMode('projects');
  if (typeof showToast === 'function') showToast('Project "' + projectName + '" deleted.', 'success');
}

/**
 * Filter projects list in real-time
 */
function handleProjectsSearchInput(query) {
  _projectSearchQuery = query || '';
  filterProjectsList(_projectSearchQuery);
}

function filterProjectsList(query) {
  _projectSearchQuery = query || '';
  var q = (_projectSearchQuery || '').toLowerCase().trim();
  var rows = document.querySelectorAll('.project-row');
  var visibleCount = 0;
  rows.forEach(function(row) {
    var name = row.querySelector('.project-row-name');
    var txt = name ? name.textContent.toLowerCase() : '';
    var matches = (!q || txt.indexOf(q) !== -1);
    row.style.display = matches ? 'flex' : 'none';
    if (matches) visibleCount++;
  });
  var card = document.querySelector('.projects-table-card');
  if (card) {
    var emptyEl = card.querySelector('.projects-empty-search');
    if (visibleCount === 0 && q) {
      if (!emptyEl) {
        emptyEl = document.createElement('div');
        emptyEl.className = 'projects-empty-search';
        emptyEl.style.cssText = 'padding:32px 16px;text-align:center;color:var(--text-muted);font-size:13px;';
        card.appendChild(emptyEl);
      }
      emptyEl.textContent = 'No projects match "' + query + '"';
      emptyEl.style.display = 'block';
    } else if (emptyEl) {
      emptyEl.style.display = 'none';
    }
  }
}

function toggleProjectFilterMenu(e) {
  if (e) e.stopPropagation();
  var menu = document.querySelector('.project-filter-dropdown');
  if (!menu) return;
  var isVisible = menu.style.display === 'flex' || menu.style.display === 'block';
  var other = document.querySelector('.my-tasks-filter-dropdown');
  if (other) other.style.display = 'none';
  menu.style.display = isVisible ? 'none' : 'flex';
}

function setProjectProgressFilter(val) {
  _projectProgressFilter = val || 'all';
  var container = document.querySelector('.projects-container');
  if (container) paintProjectsList(container);
}

function setProjectMemberFilter(val) {
  _projectMemberFilter = val || 'all';
  var container = document.querySelector('.projects-container');
  if (container) paintProjectsList(container);
}

function resetProjectFilters() {
  _projectProgressFilter = 'all';
  _projectMemberFilter = 'all';
  _projectSearchQuery = '';
  var container = document.querySelector('.projects-container');
  if (container) paintProjectsList(container);
}

/**
 * Opens prompt / modal to create a new project
 */
async function openAddProjectModal() {
  if (!hasDepartmentRole()) return;
  var name = null;
  if (typeof showPromptModal === 'function') {
    name = await showPromptModal('Create New Project', 'e.g. Officers, Band, Quartermaster', '', {
      confirmText: 'Create Project',
      cancelText: 'Cancel',
      subtitle: 'Enter a name for the new project in your workspace.'
    });
  }
  if (!name || !name.trim() || !hasDepartmentRole()) return;
  var cleanName = (typeof sanitizeText === 'function') ? sanitizeText(name.trim(), 80) : name.trim();
  if (Array.isArray(_allLoadedTasks)) {
    _allLoadedTasks.forEach(function(t) {
      var p = getTaskProjectName(t);
      if (p && p !== 'General Project' && !p.toLowerCase().includes('sprint') && _companyProjects.indexOf(p) === -1) {
        _companyProjects.push(p);
      }
    });
  }
  if (_companyProjects.indexOf(cleanName) === -1) {
    _companyProjects.push(cleanName);
    await saveProjectsCatalog();
  }
  var pKey = cleanName.toLowerCase().trim();
  if (!_projectStatusesMap[pKey]) {
    _projectStatusesMap[pKey] = getDefaultProjectStatuses();
    await saveProjectStatusesCatalog();
  }
  openProjectBoard(cleanName);
  if (typeof showToast === 'function') {
    showToast('Project created: ' + cleanName, 'success');
  }
}

/**
 * Inline Status Management (CRUD) for Project-Specific Workflows (Images 1, 2, 3, 4, 5)
 */

function getOrCreateMoveTasksModal() {
  if (typeof document === 'undefined') return null;
  var existing = document.getElementById('move-tasks-status-modal');
  if (existing) return existing;
  var modal = document.createElement('div');
  modal.id = 'move-tasks-status-modal';
  modal.className = 'task-modal-backdrop';
  modal.style.cssText = 'display:none;position:fixed;inset:0;z-index:1001;align-items:center;justify-content:center;background:rgba(0,0,0,0.55);padding:16px;box-sizing:border-box;';
  modal.innerHTML = '<div class="move-tasks-modal-card" style="background:var(--bg-card);border:1px solid var(--border-card);border-radius:var(--radius-lg);width:100%;max-width:440px;padding:24px;box-shadow:var(--shadow-xl);box-sizing:border-box;">'
    + '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">'
    +   '<h3 class="move-tasks-modal-title" style="margin:0;font-size:16px;font-weight:700;color:var(--text-primary);">Delete Status</h3>'
    +   '<button type="button" class="move-tasks-modal-close-btn" onclick="closeMoveTasksModal()" style="background:transparent;border:none;cursor:pointer;color:var(--text-muted);padding:4px;" title="Close" aria-label="Close">'
    +     '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
    +   '</button>'
    + '</div>'
    + '<p class="move-tasks-modal-desc" style="font-size:13px;color:var(--text-secondary);line-height:1.5;margin:0 0 16px;">This status contains tasks. Select a status to move these tasks to before deleting:</p>'
    + '<div style="margin-bottom:20px;">'
    +   '<label for="move-tasks-dest-select" style="display:block;font-size:12px;font-weight:600;color:var(--text-primary);margin-bottom:6px;">Move tasks to:</label>'
    +   '<select id="move-tasks-dest-select" class="task-form-select" style="width:100%;height:38px;padding:0 12px;border:1px solid var(--border-card);border-radius:6px;background:var(--bg-card-subtle);color:var(--text-primary);font-size:13px;outline:none;"></select>'
    + '</div>'
    + '<div style="display:flex;justify-content:flex-end;gap:10px;">'
    +   '<button type="button" class="task-secondary-btn" onclick="closeMoveTasksModal()" style="padding:7px 14px;border-radius:6px;border:1px solid var(--border-card);background:transparent;color:var(--text-secondary);cursor:pointer;font-size:13px;font-weight:500;">Cancel</button>'
    +   '<button type="button" id="move-tasks-confirm-btn" class="task-danger-btn" style="padding:7px 16px;border-radius:6px;border:none;background:var(--danger, #ef4444);color:#fff;cursor:pointer;font-size:13px;font-weight:600;">Move Tasks & Delete</button>'
    + '</div>'
    + '</div>';
  document.body.appendChild(modal);
  return modal;
}

function openMoveTasksAndDeleteStatusModal(statusObj, affectedTasks, statuses) {
  var modal = getOrCreateMoveTasksModal();
  if (!modal) return;
  var titleEl = modal.querySelector('.move-tasks-modal-title');
  if (titleEl) titleEl.textContent = 'Delete Status: ' + statusObj.label;
  var descEl = modal.querySelector('.move-tasks-modal-desc');
  if (descEl) {
    descEl.innerHTML = 'This status contains <strong>' + affectedTasks.length + ' task(s)</strong>. Select another status to move these tasks to before deleting:';
  }
  var selectEl = modal.querySelector('#move-tasks-dest-select');
  if (selectEl) {
    var otherStatuses = statuses.filter(function(s) {
      return s.id.toLowerCase() !== statusObj.id.toLowerCase();
    });
    selectEl.innerHTML = otherStatuses.map(function(s) {
      return '<option value="' + s.id + '">' + (typeof escapeHtml === 'function' ? escapeHtml(s.label) : s.label) + '</option>';
    }).join('');
  }
  var confirmBtn = modal.querySelector('#move-tasks-confirm-btn');
  if (confirmBtn) {
    confirmBtn.onclick = function() {
      var destId = selectEl ? selectEl.value : null;
      if (!destId) return;
      confirmMoveTasksAndDeleteStatus(statusObj.id, destId);
    };
  }
  modal.style.display = 'flex';
}

function closeMoveTasksModal() {
  if (typeof document === 'undefined') return;
  var modal = document.getElementById('move-tasks-status-modal');
  if (modal && modal.style) modal.style.display = 'none';
}

async function getTasksInProjectStatus(project, status) {
  if (typeof window !== 'undefined' && window.PortalWebPush?.taskBriefsAvailable && !_taskBriefServiceDisabled) {
    var loaded = await loadLinkedSubtasks(true);
    if (!_taskBriefServiceDisabled && !loaded) return null;
  }
  return _allLoadedTasks.concat(availableLinkedSubtasks()).filter(function(task) {
    return task && !_deletedTaskIds[String(task.id)] &&
      getTaskProjectName(task).toLowerCase() === project.toLowerCase() && taskMatchesStatus(task, status, project);
  });
}

async function confirmMoveTasksAndDeleteStatus(sourceStatusId, destStatusId) {
  var pName = _activeProject;
  if (!pName) return;
  var pKey = pName.toLowerCase().trim();

  if (!sourceStatusId || !destStatusId) {
    var modal = typeof document !== 'undefined' ? document.getElementById('move-tasks-status-modal') : null;
    if (modal) {
      sourceStatusId = sourceStatusId || (modal.dataset && modal.dataset.statusId);
      var select = modal.querySelector('#move-tasks-dest-status');
      destStatusId = destStatusId || (select ? select.value : '');
    }
  }

  if (!sourceStatusId || !destStatusId) return;
  var srcLower = String(sourceStatusId).toLowerCase().trim();
  var destLower = String(destStatusId).toLowerCase().trim();

  var statuses = getProjectStatuses(pName);
  var srcObj = statuses.find(function(s) { return s && s.id && s.id.toLowerCase() === srcLower; });
  var destObj = statuses.find(function(s) { return s && s.id && s.id.toLowerCase() === destLower; });
  if (!srcObj || !destObj) return;

  var affectedTasks = await getTasksInProjectStatus(pName, srcObj);
  if (_activeProject !== pName) return;
  if (!affectedTasks) {
    if (typeof showToast === 'function') showToast('Could not check tasks in this status. Try again.', 'warning');
    return;
  }
  for (var child of affectedTasks.filter(function(task) { return task.parent_task_id; })) {
    if (!await saveLinkedSubtaskFields(child, { status: destObj.id })) return;
  }

  var parentTasks = affectedTasks.filter(function(task) { return !task.parent_task_id; });
  parentTasks.forEach(function(t) {
    t.status = destObj.id;
    if (_taskMap[t.id]) _taskMap[t.id].status = destObj.id;
  });

  var client = getSupaClient();
  if (client) {
    var remoteTasks = parentTasks.filter(function(t) { return !String(t.id).startsWith('temp_'); });
    if (remoteTasks.length > 0) {
      await Promise.allSettled(remoteTasks.map(function(t) {
        return patchTaskInDatabase(client, t.id, { status: destObj.id });
      }));
    }
  }

  _projectStatusesMap[pKey] = statuses.filter(function(s) { return s.id.toLowerCase() !== sourceStatusId.toLowerCase(); });
  await saveProjectStatusesCatalog();

  closeMoveTasksModal();
  renderActiveProjectSubView();

  if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') {
    window.PortalRealtime.broadcast('tasks', 'update');
    window.PortalRealtime.broadcast('projects', 'update');
  }

  if (typeof showToast === 'function') {
    showToast('Moved ' + affectedTasks.length + ' task(s) to "' + destObj.label + '" and deleted "' + srcObj.label + '".', 'success');
  }
}

async function deleteProjectStatus(statusId) {
  if (!statusId || !hasDepartmentRole()) return;
  var pName = _activeProject;
  if (!pName || pName.toLowerCase() === 'all' || pName.toLowerCase() === 'all tasks') {
    if (typeof showToast === 'function') showToast('Please select a project first.', 'warning');
    return;
  }
  var pKey = pName.toLowerCase().trim();
  var statuses = getProjectStatuses(pName);
  var statusObj = statuses.find(function(s) { return s.id.toLowerCase() === statusId.toLowerCase(); });
  if (!statusObj) return;

  if (statuses.length <= 1) {
    if (typeof showToast === 'function') showToast('A project must have at least one status column.', 'warning');
    return;
  }

  var affectedTasks = await getTasksInProjectStatus(pName, statusObj);
  if (_activeProject !== pName) return;
  if (!affectedTasks) {
    if (typeof showToast === 'function') showToast('Could not check tasks in this status. Try again.', 'warning');
    return;
  }

  if (affectedTasks.length === 0) {
    var confirmFn = (typeof showConfirmModal === 'function') ? showConfirmModal : async function() { return false; };
    var ok = await confirmFn(
      'Are you sure you want to delete status "' + statusObj.label + '"?',
      'Delete Status'
    );
    if (!ok) return;

    _projectStatusesMap[pKey] = statuses.filter(function(s) { return s.id.toLowerCase() !== statusId.toLowerCase(); });
    await saveProjectStatusesCatalog();
    renderActiveProjectSubView();
    if (typeof showToast === 'function') showToast('Status "' + statusObj.label + '" deleted.', 'success');
    return;
  }

  openMoveTasksAndDeleteStatusModal(statusObj, affectedTasks, statuses);
}

function openEditStatusTitle(e, statusId) {
  if (e) {
    e.stopPropagation();
    e.preventDefault();
  }
  if (!hasDepartmentRole()) return;
  var col = getColElement(statusId);
  if (!col) return;
  var titleEl = col.querySelector('.task-col-title');
  if (!titleEl) return;

  var pName = _activeProject;
  var statuses = getProjectStatuses(pName);
  var statusObj = statuses.find(function(s) { return s.id.toLowerCase() === statusId.toLowerCase(); });
  if (!statusObj) return;

  var currentLabel = statusObj.label;
  titleEl.innerHTML = '<form class="task-col-title-edit-form" onsubmit="event.preventDefault(); saveEditStatusTitle(\'' + statusId + '\', this);" onclick="event.stopPropagation();">'
    + '<input type="text" class="task-col-title-input" value="' + (typeof escapeHtml === 'function' ? escapeHtml(currentLabel) : currentLabel) + '" maxlength="40" onkeydown="handleEditStatusKeyDown(event, \'' + statusId + '\', this)" />'
    + '<button type="submit" class="task-col-title-save-btn" title="Save" aria-label="Save">'
    +   '<svg class="ui-icon-xs" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>'
    + '</button>'
    + '<button type="button" class="task-col-title-cancel-btn" onclick="cancelEditStatusTitle(event, \'' + statusId + '\')" title="Cancel" aria-label="Cancel">'
    +   '<svg class="ui-icon-xs" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
    + '</button>'
    + '</form>';

  var inp = titleEl.querySelector('.task-col-title-input');
  if (inp) {
    inp.focus();
    inp.select();
  }
}

function handleEditStatusKeyDown(e, statusId, _inputEl) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    cancelEditStatusTitle(e, statusId);
  }
}

function cancelEditStatusTitle(e, statusId) {
  if (e) {
    e.stopPropagation();
    e.preventDefault();
  }
  var col = getColElement(statusId);
  if (!col) return;
  var titleEl = col.querySelector('.task-col-title');
  if (!titleEl) return;
  var statuses = getProjectStatuses(_activeProject);
  var statusObj = statuses.find(function(s) { return s.id.toLowerCase() === statusId.toLowerCase(); });
  if (statusObj) {
    titleEl.textContent = statusObj.label;
  }
}

async function saveEditStatusTitle(statusId, form) {
  if (!form) return;
  var input = form.querySelector('.task-col-title-input');
  if (!input) return;
  var newLabel = input.value.trim();
  if (!newLabel) {
    if (typeof showToast === 'function') showToast('Status name cannot be empty.', 'warning');
    return;
  }
  var pName = _activeProject;
  var pKey = pName.toLowerCase().trim();
  var statuses = getProjectStatuses(pName).slice();
  var statusObj = statuses.find(function(s) { return s.id.toLowerCase() === statusId.toLowerCase(); });
  if (!statusObj) return;

  var oldId = statusObj.id;
  var oldLabel = statusObj.label;
  if (oldLabel === newLabel) {
    cancelEditStatusTitle(null, statusId);
    return;
  }
  if (statuses.some(function(s) { return s !== statusObj && compactTaskStatus(s.label) === compactTaskStatus(newLabel); })) {
    if (typeof showToast === 'function') showToast('A status named "' + newLabel + '" already exists in this project.', 'warning');
    return;
  }

  var newSlug = newLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  var previousStatuses = statuses.map(function(s) { return Object.assign({}, s); });
  if (statusObj.isCustom && newSlug && !statuses.some(function(s) { return s !== statusObj && s.id === newSlug; })) {
    statusObj.id = newSlug;
  }
  statusObj.label = newLabel;
  _projectStatusesMap[pKey] = statuses;
  await saveProjectStatusesCatalog();

  var tasksToUpdate = _allLoadedTasks.filter(function(t) {
    if (!t || _deletedTaskIds[String(t.id)]) return false;
    var taskProj = (t.project_name && t.project_name.trim()) ? t.project_name.trim() : getTaskProjectName(t);
    if (!taskProj || taskProj.toLowerCase() !== pKey) return false;
    return findProjectTaskStatus(t.status, previousStatuses)?.id === oldId && t.status !== statusObj.id;
  });
  if (tasksToUpdate.length > 0) {
    tasksToUpdate.forEach(function(t) {
      t.status = statusObj.id;
      if (_taskMap[t.id]) _taskMap[t.id].status = statusObj.id;
    });
    var client = getSupaClient();
    if (client) {
      var remoteTasks = tasksToUpdate.filter(function(t) { return !String(t.id).startsWith('temp_'); });
      if (remoteTasks.length > 0) {
        await Promise.allSettled(remoteTasks.map(function(t) {
          return patchTaskInDatabase(client, t.id, { status: statusObj.id });
        }));
      }
    }
  }

  renderActiveProjectSubView();
  if (typeof showToast === 'function') {
    showToast('Status renamed to "' + newLabel + '".', 'success');
  }
}

function openAddStatusInline(btn) {
  var card = btn ? btn.closest('.task-add-status-card') : document.querySelector('.task-add-status-card');
  if (!card) return;
  card.innerHTML = '<div class="task-add-status-inline-form">'
    + '<input type="text" class="task-add-status-input" placeholder="Status name..." maxlength="40" onkeydown="handleAddStatusKeyDown(event, this)" autofocus />'
    + '<div class="task-add-status-actions">'
    +   '<button type="button" class="task-add-status-confirm-btn" onclick="confirmAddStatus(this)" title="Create Status">Add</button>'
    +   '<button type="button" class="task-add-status-cancel-btn" onclick="cancelAddStatus(this)" title="Cancel">Cancel</button>'
    + '</div>'
    + '</div>';
  var inp = card.querySelector('.task-add-status-input');
  if (inp) inp.focus();
}

function cancelAddStatus(btn) {
  var card = btn ? btn.closest('.task-add-status-card') : document.querySelector('.task-add-status-card');
  if (!card) return;
  card.innerHTML = '<button type="button" class="task-add-status-btn" onclick="openAddStatusInline(this)">'
    + '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
    + '<span>Status</span>'
    + '</button>';
}

function handleAddStatusKeyDown(e, inputEl) {
  if (e.key === 'Enter') {
    e.preventDefault();
    confirmAddStatus(inputEl);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    cancelAddStatus(inputEl);
  }
}

async function confirmAddStatus(btnOrInput) {
  var card = null;
  if (btnOrInput) {
    if (typeof btnOrInput.closest === 'function') {
      card = btnOrInput.closest('.task-add-status-card');
    } else {
      card = btnOrInput;
    }
  }
  if (!card && typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    card = document.querySelector('.task-add-status-card');
  }
  if (!card) return;
  var input = card.querySelector('.task-add-status-input');
  if (!input) return;
  var val = input.value.trim();
  if (!val) {
    if (typeof showToast === 'function') showToast('Please enter a status name.', 'warning');
    input.focus();
    return;
  }
  var pName = _activeProject;
  if (!pName || pName.toLowerCase() === 'all' || pName.toLowerCase() === 'all tasks') {
    if (typeof showToast === 'function') showToast('Please select a project first.', 'warning');
    return;
  }
  var pKey = pName.toLowerCase().trim();
  var statuses = getProjectStatuses(pName).slice();

  var exists = statuses.some(function(s) {
    return s.label.toLowerCase() === val.toLowerCase();
  });
  if (exists) {
    if (typeof showToast === 'function') showToast('A status named "' + val + '" already exists in this project.', 'warning');
    input.focus();
    return;
  }

  var slug = val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug || statuses.some(function(s) { return s.id.toLowerCase() === slug; })) {
    slug = (slug || 'status') + '-' + Date.now().toString(36).slice(-4);
  }

  var newStatus = {
    id: slug,
    label: val,
    isCustom: true
  };
  statuses.push(newStatus);
  _projectStatusesMap[pKey] = statuses;
  await saveProjectStatusesCatalog();

  renderActiveProjectSubView();
  if (typeof showToast === 'function') {
    showToast('Status "' + val + '" created.', 'success');
  }
}

async function reorderProjectStatuses(fromIndex, toIndex) {
  var pName = _activeProject;
  if (!pName || pName.toLowerCase() === 'all' || pName.toLowerCase() === 'all tasks') return;
  var pKey = pName.toLowerCase().trim();
  var statuses = getProjectStatuses(pName).slice();
  if (fromIndex < 0 || fromIndex >= statuses.length || toIndex < 0 || toIndex >= statuses.length) return;
  var moved = statuses.splice(fromIndex, 1)[0];
  statuses.splice(toIndex, 0, moved);
  _projectStatusesMap[pKey] = statuses;
  await saveProjectStatusesCatalog();
  renderActiveProjectSubView();
}

/**
 * Updates the department filter from toolbar select
 * @param {string} dept
 */
function changeTaskDeptFilter(dept) {
  _currentDeptFilter = dept || 'all';
  var hasActiveProject = !!(_activeProject && _activeProject.toLowerCase() !== 'all tasks' && _activeProject.toLowerCase() !== 'all');
  var titleEl = document.getElementById('tasks-dept-title');
  if (titleEl && _tasksViewMode === 'board' && hasActiveProject) {
    titleEl.textContent = _activeProject;
  }
  if (_tasksViewMode === 'mytasks') {
    renderMyTasksView();
  } else if (_tasksViewMode === 'board' && hasActiveProject) {
    renderTasksBoard(_activeProject);
  } else {
    renderProjectsView();
  }
}

/**
 * Live search filtering across tasks
 * @param {string} query
 */
function filterProjectTasks(query) {
  _taskSearchQuery = (query || '').toLowerCase().trim();
  if (_tasksViewMode === 'mytasks') {
    renderMyTasksView(true);
  } else if (_tasksViewMode === 'board') {
    renderActiveProjectSubView();
  } else {
    renderTasksBoard(_currentDeptFilter);
  }
}

/**
 * Generates formatted Task ID (e.g. LOG-101, )
 * @param {Object} t
 * @param {number} idx
 * @returns {string}
 */
function formatTaskId(t, idx) {
  if (!t) return 'PRJ-1';
  if (t.code && String(t.code).indexOf('-') !== -1) return String(t.code).toUpperCase();
  if (t.parent_task_id) return 'SUB-' + String(t.id).slice(0, 8).toUpperCase();

  var projectName = getTaskProjectName(t) || _activeProject || 'PRJ';
  var lettersOnly = projectName.replace(/[^a-zA-Z]/g, '');
  var prefix = (lettersOnly.length >= 3
    ? lettersOnly.slice(0, 3)
    : (projectName.replace(/[^a-zA-Z0-9]/g, '') + 'PRJ').slice(0, 3)
  ).toUpperCase();

  var projectTasks = _allLoadedTasks
    .filter(function(x) {
      var xProj = getTaskProjectName(x) || 'PRJ';
      return xProj.toLowerCase() === projectName.toLowerCase();
    })
    .sort(function(a, b) {
      var timeA = new Date(a.created_at || 0).getTime() || (typeof a.id === 'number' ? a.id : 0);
      var timeB = new Date(b.created_at || 0).getTime() || (typeof b.id === 'number' ? b.id : 0);
      if (timeA !== timeB) return timeA - timeB;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });

  var pos = projectTasks.findIndex(function(x) { return String(x.id) === String(t.id); });
  var seqNum = pos !== -1 ? (pos + 1) : ((idx || 0) + 1);

  return prefix + '-' + seqNum;
}

function parseTaskBriefHash(hash) {
  var match = /^#?tasks\/[a-z0-9-]{1,80}\/[a-z0-9-]{1,40}(\/[a-z0-9-]{1,40})?\?task=([a-z0-9_-]{1,123})$/i.exec(String(hash || ''));
  if (!match) return null;
  var child = Boolean(match[1]);
  if (child && legacySubtaskRoute(match[2])) return { id: match[2], child: true };
  var id = match[2].toLowerCase();
  if (child ? !isLinkedSubtaskId(id) :
    !/^[1-9]\d{0,18}$/.test(id) || (id.length === 19 && id > '9223372036854775807')) return null;
  return { id: id, child: child };
}

function isLinkedSubtaskId(id) {
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
}

function parseTaskProjectHash(hash) {
  var match = /^#?tasks\/([^/?#]{1,1200})$/i.exec(String(hash || ''));
  if (!match) return null;
  try {
    var project = decodeURIComponent(match[1]).trim();
    return project && project.length <= 200 && !/[\u0000-\u001f\u007f]/.test(project) ? project : null;
  } catch (_) {
    return null;
  }
}

function getTaskProjectHash(project) {
  try {
    var hash = '#tasks/' + encodeURIComponent(String(project || '').trim());
    return parseTaskProjectHash(hash) ? hash : '';
  } catch (_) {
    return '';
  }
}

function writeTasksRoute(hash, view, replace) {
  if (!hash || typeof window === 'undefined' || typeof history === 'undefined' ||
      typeof document === 'undefined' || !document.getElementById('page-tasks')?.classList.contains('active')) return;
  var state = { tab: 'tasks', taskView: view, taskDetail: Boolean(parseTaskBriefHash(hash)) };
  var switchingViews = hash === '#tasks' && history.state?.taskView && history.state.taskView !== view;
  if (replace || (window.location.hash === hash && !switchingViews)) history.replaceState(state, '', hash);
  else history.pushState(state, '', hash);
}

function getTasksViewHash() {
  return (_tasksViewMode === 'board' && getTaskProjectHash(_activeProject)) || '#tasks';
}

async function openSharedTaskProject(name, hash) {
  var owner = syncLinkedSubtaskOwner();
  if (!owner) return;
  var match = function() {
    return _companyProjects.concat(_allLoadedTasks.map(getTaskProjectName)).find(function(project) {
      return project && project.toLowerCase() === name.toLowerCase();
    });
  };
  var project = match();
  if (!project) {
    await Promise.all([loadProjectsCatalog(), fetchAllRemoteTasks(false)]);
    project = match();
  }
  if (window.location.hash !== hash || syncLinkedSubtaskOwner() !== owner) return;
  if (_activeDetailTaskId != null) closeTaskDetail(true);
  if (!project) {
    setTasksViewMode('projects');
    writeTasksRoute('#tasks', 'projects', true);
    if (typeof showToast === 'function') showToast('This project is unavailable.', 'warning');
    return;
  }
  if (_activeProject !== project || _tasksViewMode !== 'board') openProjectBoard(project, { preserveRoute: true });
  writeTasksRoute(getTaskProjectHash(project), 'board', true);
}

function buildTaskBriefHash(project, code, id, childCode) {
  var slug = String(project || '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'project';
  var safeCode = String(code || 'TASK').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40) || 'TASK';
  var subPath = childCode ? '/' + (String(childCode).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40) || 'SUBTASK') : '';
  var hash = '#tasks/' + slug + '/' + safeCode + subPath + '?task=' + id;
  return parseTaskBriefHash(hash) ? hash : '';
}

function getTaskBriefHash(task) {
  if (!task?.id) return '';
  var parent = task.parent_task_id && _taskMap[task.parent_task_id];
  if (task.parent_task_id) {
    return buildTaskBriefHash(getTaskProjectName(task), parent ? formatTaskId(parent, 0) : 'TASK',
      task.id, formatTaskId(task, 0));
  }
  return buildTaskBriefHash(getTaskProjectName(task), formatTaskId(task, 0), task.id);
}

var _openingTaskBriefHash = '';
var _linkedSubtasks = new Map();
var _legacySubtasks = new Map();
var _linkedSubtaskOwner = '';
var _linkedSubtaskRead = null;
var _linkedSubtaskFetchedAt = 0;
var _linkedSubtaskRevision = 0;
var _includeProjectSubtasks = false;
var _taskBriefServiceEnabled = false;
var _taskBriefServiceDisabled = false;
var _addingLinkedSubtask = false;

function syncLinkedSubtaskOwner() {
  var owner = typeof sessionGet === 'function' && hasDepartmentRole() ? String(sessionGet('ic') || '') : '';
  if (_linkedSubtaskOwner !== owner) {
    _linkedSubtasks.forEach(function(task) { delete _taskMap[task.id]; });
    _linkedSubtasks.clear();
    _legacySubtasks.forEach(function(task) { delete _taskMap[task.id]; });
    _legacySubtasks.clear();
    _linkedSubtaskOwner = owner;
    _linkedSubtaskRead = null;
    _linkedSubtaskFetchedAt = 0;
    _linkedSubtaskRevision++;
    _taskBriefServiceEnabled = false;
    _taskBriefServiceDisabled = false;
    _includeProjectSubtasks = false;
  }
  return owner;
}

function legacySubtaskRoute(id) {
  var route = /^legacy-([1-9]\d{0,18})-([A-Za-z0-9_-]{1,96})$/.exec(String(id));
  return route && (route[1].length < 19 || route[1] <= '9223372036854775807') ? route : null;
}

function findSubtask(id) {
  return _legacySubtasks.get(String(id)) || _linkedSubtasks.get(String(id));
}

function legacySubtaskFromChecklist(parent, item, index) {
  var id = 'legacy-' + parent.id + '-' + item?.id;
  if (!item?.id || !legacySubtaskRoute(id)) return null;
  var brief = item.brief || {};
  var project = getTaskProjectName(parent);
  var status = normalizeTaskStatus(brief.status, project);
  if (item.completed) {
    status = isTaskCompleted({ status: status }, project) ? status :
      (getProjectStatuses(project).find(function(column) { return isTaskCompleted({ status: column.id }, project); })?.id || 'completed');
  } else if (isTaskCompleted({ status: status }, project)) status = 'todo';
  return { id: id, legacy_id: item.id, parent_task_id: String(parent.id), code: formatTaskId(parent, 0) + '-' + (index + 1),
    department: parent.department, project_name: project, title: item.text || 'Subtask', status: status,
    description: brief.description ?? null, priority: brief.priority || 'medium', due_date: brief.due_date || null,
    estimate: brief.estimate || null, assignee_ic: brief.assignee_ic || null, assignee_name: brief.assignee_name || null,
    created_at: item.created_at, completed_at: item.completed ? brief.completed_at || null : null,
    links: Array.isArray(brief.links) ? brief.links : [], attachments: Array.isArray(brief.attachments) ? brief.attachments : [],
    comments: Array.isArray(brief.comments) ? brief.comments : [] };
}

function getTaskParentTitle(task) {
  if (!task || !task.parent_task_id) return '';
  var parent = _taskMap[task.parent_task_id] ||
    _allLoadedTasks.find(function(row) { return row && String(row.id) === String(task.parent_task_id); });
  return parent && parent.title ? String(parent.title).trim() : '';
}

function rememberLegacySubtask(task) {
  var current = Object.assign(_legacySubtasks.get(task.id) || {}, task);
  _legacySubtasks.set(task.id, current);
  _taskMap[task.id] = current;
  if (typeof window !== 'undefined') {
    window._taskMap = window._taskMap || {};
    window._taskMap[task.id] = current;
  }
  return current;
}

function removeSubtasksForParent(parentId) {
  var pid = String(parentId || '');
  if (!pid) return;
  _linkedSubtasks.forEach(function(child, id) {
    if (String(child.parent_task_id) === pid) {
      _linkedSubtasks.delete(id);
      delete _taskMap[id];
      if (typeof window !== 'undefined' && window._taskMap) delete window._taskMap[id];
    }
  });
  _legacySubtasks.forEach(function(child, id) {
    if (String(child.parent_task_id) === pid) {
      _legacySubtasks.delete(id);
      delete _taskMap[id];
      if (typeof window !== 'undefined' && window._taskMap) delete window._taskMap[id];
    }
  });
  delete _taskSubtasksMap[pid];
  if (typeof window !== 'undefined' && window._taskSubtasksMap) delete window._taskSubtasksMap[pid];
}

function syncLegacySubtasksForParent(parentId, items) {
  if (!syncLinkedSubtaskOwner()) return false;
  var pid = String(parentId || '');
  if (!pid || !Array.isArray(items)) return false;
  var parent = _taskMap[pid] || _allLoadedTasks.find(function(row) { return row && String(row.id) === pid; });
  if (!parent || parent.parent_task_id || _deletedTaskIds[pid]) {
    _legacySubtasks.forEach(function(child, id) {
      if (String(child.parent_task_id) === pid) {
        _legacySubtasks.delete(id);
        delete _taskMap[id];
        if (typeof window !== 'undefined' && window._taskMap) delete window._taskMap[id];
      }
    });
    return false;
  }
  var nextIds = new Set();
  items.forEach(function(item, index) {
    var child = legacySubtaskFromChecklist(parent, item, index);
    if (!child) return;
    nextIds.add(child.id);
    rememberLegacySubtask(child);
  });
  _legacySubtasks.forEach(function(child, id) {
    if (String(child.parent_task_id) === pid && !nextIds.has(id)) {
      _legacySubtasks.delete(id);
      delete _taskMap[id];
      if (typeof window !== 'undefined' && window._taskMap) delete window._taskMap[id];
    }
  });
  return true;
}

function hydrateLegacySubtasksFromChecklists() {
  if (!syncLinkedSubtaskOwner()) return false;
  var validParentIds = new Set();
  _allLoadedTasks.forEach(function(parent) {
    if (!parent || !parent.id || parent.parent_task_id || _deletedTaskIds[String(parent.id)]) return;
    var pid = String(parent.id);
    validParentIds.add(pid);
    var items = getTaskSubtasks(pid);
    if (Array.isArray(items) && items.length) {
      syncLegacySubtasksForParent(pid, items);
    } else if (Array.isArray(_taskSubtasksMap[pid])) {
      syncLegacySubtasksForParent(pid, _taskSubtasksMap[pid]);
    }
  });
  _legacySubtasks.forEach(function(child, id) {
    var pid = String(child.parent_task_id || '');
    if (!pid || _deletedTaskIds[pid] || (validParentIds.size > 0 && !validParentIds.has(pid) && String(_activeDetailTaskId) !== id)) {
      _legacySubtasks.delete(id);
      delete _taskMap[id];
      if (typeof window !== 'undefined' && window._taskMap) delete window._taskMap[id];
    }
  });
  return true;
}

async function readTaskChecklist(client, id) {
  var rows = await client.get('bb_config?key=eq.bb_task_subtasks_' + encodeURIComponent(id) + '&select=value', { cache: false });
  if (!Array.isArray(rows)) throw new Error('Subtask list unavailable');
  var value = rows[0]?.value;
  var items = typeof value === 'string' ? JSON.parse(value) : value;
  if (items != null && !Array.isArray(items)) throw new Error('Invalid subtask list');
  return items || [];
}

async function patchLegacySubtask(task, patch, expected) {
  var owner = syncLinkedSubtaskOwner();
  var parent = _taskMap[task.parent_task_id];
  if (!owner || !parent || !findManagedTask(task.id) || !findManagedTask(parent.id)) throw new Error('Subtask is unavailable');
  var result;
  var saved = await getSupaClient().safeConfigUpdate('bb_task_subtasks_' + parent.id, function(items) {
    if (syncLinkedSubtaskOwner() !== owner || !Array.isArray(items)) throw new Error('Subtask list unavailable');
    var index = items.findIndex(function(item) { return item?.id === task.legacy_id; });
    if (index < 0) throw new Error('Subtask was deleted');
    var original = items[index];
    var current = legacySubtaskFromChecklist(parent, original, index);
    result = { task: current, saved: false };
    if (Object.keys(expected || {}).some(function(field) {
      return JSON.stringify(current[field] ?? null) !== JSON.stringify(expected[field] ?? null) &&
        JSON.stringify(current[field] ?? null) !== JSON.stringify(patch?.[field] ?? null);
    })) return items;
    var next = items.slice();
    if (!patch) {
      next.splice(index, 1);
    } else {
      var updated = { ...original, brief: { ...original.brief, ...patch } };
      if (Object.hasOwn(patch, 'title')) {
        updated.text = patch.title;
        delete updated.brief.title;
      }
      if (Object.hasOwn(patch, 'status')) {
        updated.completed = isTaskCompleted({ status: patch.status }, current.project_name);
        updated.brief.completed_at = updated.completed ? current.completed_at || new Date().toISOString() : null;
      }
      next[index] = updated;
      result.task = legacySubtaskFromChecklist(parent, updated, index);
    }
    result.saved = true;
    return next;
  }, { requireRemoteRead: true });
  if (!Array.isArray(saved) || !result || syncLinkedSubtaskOwner() !== owner) throw new Error('Subtask save could not be confirmed');
  rememberTaskChecklist(String(parent.id), saved);
  return result;
}

function rememberLinkedSubtask(task) {
  var previous = _linkedSubtasks.get(task.id);
  var current = Object.assign(previous || {}, task);
  _linkedSubtasks.set(task.id, current);
  _taskMap[task.id] = current;
  if (typeof window !== 'undefined') {
    window._taskMap = window._taskMap || {};
    window._taskMap[task.id] = current;
  }
  return current;
}

function availableLinkedSubtasks() {
  if (!syncLinkedSubtaskOwner()) return [];
  var source = _taskBriefServiceEnabled ? _linkedSubtasks : _legacySubtasks;
  return Array.from(source.values()).filter(function(task) {
    return task && !_deletedTaskIds[String(task.id)] && !_deletedTaskIds[String(task.parent_task_id)];
  });
}

function projectTaskRows() {
  return _includeProjectSubtasks ? _allLoadedTasks.concat(availableLinkedSubtasks()) : _allLoadedTasks;
}

function syncLinkedSubtaskControls() {
  if (typeof document === 'undefined') return;
  var filter = document.querySelector('.project-subtasks-filter');
  if (filter) {
    var hasProjectSubtasks = _taskBriefServiceEnabled || Boolean(_activeProject && availableLinkedSubtasks().some(function(task) {
      return getTaskProjectName(task).toLowerCase() === String(_activeProject).toLowerCase();
    }));
    filter.hidden = !hasProjectSubtasks || _tasksViewMode !== 'board' || !_activeProject;
    filter.setAttribute('aria-pressed', String(_includeProjectSubtasks));
    if (filter.classList) filter.classList.toggle('active', Boolean(_includeProjectSubtasks));
    filter.title = _includeProjectSubtasks
      ? 'Subtasks shown on this project view (click to hide)'
      : 'Subtasks hidden on this project view (click to show)';
    var stateEl = typeof filter.querySelector === 'function' ? filter.querySelector('.project-subtasks-state') : null;
    if (stateEl) stateEl.textContent = _includeProjectSubtasks ? 'On' : 'Off';
  }
}

function paintLinkedSubtaskLists() {
  syncLinkedSubtaskControls();
  if (_tasksViewMode === 'mytasks') {
    var searchFocused = typeof document !== 'undefined' &&
      document.activeElement &&
      document.activeElement.classList &&
      document.activeElement.classList.contains('my-tasks-search-input');
    var filterMenu = typeof document !== 'undefined' ? document.querySelector('.my-tasks-filter-dropdown') : null;
    var filterOpen = Boolean(filterMenu && (filterMenu.style.display === 'flex' || filterMenu.style.display === 'block'));
    renderMyTasksView(Boolean(searchFocused || filterOpen));
  }
  if (_tasksViewMode === 'board' && _includeProjectSubtasks) renderActiveProjectSubView();
  if (_activeDetailTaskId && !_taskMap[_activeDetailTaskId]?.parent_task_id) renderTaskSubtasks(_activeDetailTaskId);
  if (typeof syncTaskNotifications === 'function') syncTaskNotifications(_allLoadedTasks, true);
}

function loadLegacySubtasks(force) {
  var owner = syncLinkedSubtaskOwner();
  if (!owner) return Promise.resolve(false);
  hydrateLegacySubtasksFromChecklists();
  var stale = force || !_lastFetchRemoteTaskDetailsTime || (Date.now() - _lastFetchRemoteTaskDetailsTime >= 30000);
  if (stale && typeof fetchAllRemoteTaskDetails === 'function') {
    return fetchAllRemoteTaskDetails(Boolean(force)).then(function() {
      if (syncLinkedSubtaskOwner() !== owner) return false;
      hydrateLegacySubtasksFromChecklists();
      paintLinkedSubtaskLists();
      return true;
    }).catch(function() {
      if (syncLinkedSubtaskOwner() !== owner) return false;
      paintLinkedSubtaskLists();
      return true;
    });
  }
  paintLinkedSubtaskLists();
  return Promise.resolve(true);
}

function loadLinkedSubtasks(force) {
  var owner = syncLinkedSubtaskOwner();
  var api = typeof window !== 'undefined' && window.PortalWebPush;
  if (!owner) return Promise.resolve(false);
  if (!api?.taskRequest || _taskBriefServiceDisabled) return loadLegacySubtasks(force);
  if (_linkedSubtaskRead) return _linkedSubtaskRead;
  if (!force && Date.now() - _linkedSubtaskFetchedAt < 30000) return Promise.resolve(_taskBriefServiceEnabled);
  var revision = _linkedSubtaskRevision;
  var pending = (async function() {
    _linkedSubtaskFetchedAt = Date.now();
    try {
      var enabled = await api.taskBriefsAvailable();
      if (syncLinkedSubtaskOwner() !== owner) return false;
      if (enabled !== true) {
        if (enabled === false) {
          _taskBriefServiceDisabled = true;
          await loadLegacySubtasks(force);
        }
        return false;
      }
      _taskBriefServiceEnabled = true;
      var tasks = [];
      var result;
      do {
        result = await api.taskRequest('task_children', { offset: tasks.length });
        if (syncLinkedSubtaskOwner() !== owner || revision !== _linkedSubtaskRevision) return false;
        if (!Array.isArray(result?.tasks) || (result.hasMore && !result.tasks.length)) return false;
        tasks.push(...result.tasks);
      } while (result.hasMore);
      var ids = new Set(tasks.map(function(task) { return task.id; }));
      _linkedSubtasks.forEach(function(task, id) {
        if (!ids.has(id)) {
          _linkedSubtasks.delete(id);
          delete _taskMap[id];
        }
      });
      tasks.forEach(rememberLinkedSubtask);
      paintLinkedSubtaskLists();
      return true;
    } catch (error) {
      if (syncLinkedSubtaskOwner() !== owner) return false;
      if (_taskBriefServiceEnabled && _activeDetailTaskId) renderTaskSubtasks(_activeDetailTaskId);
      return false;
    }
  })();
  _linkedSubtaskRead = pending;
  return pending.finally(function() {
    if (_linkedSubtaskRead === pending) _linkedSubtaskRead = null;
  });
}

function refreshLinkedSubtasks() {
  return loadLinkedSubtasks(true);
}

function toggleProjectSubtasks() {
  _includeProjectSubtasks = !_includeProjectSubtasks;
  syncLinkedSubtaskControls();
  renderActiveProjectSubView();
  if (_includeProjectSubtasks) void loadLinkedSubtasks();
}

async function patchLinkedSubtask(id, patch, expected) {
  var legacy = _legacySubtasks.get(String(id));
  if (legacy) return patchLegacySubtask(legacy, patch, expected);
  var owner = syncLinkedSubtaskOwner();
  var result = await window.PortalWebPush.taskRequest('task_child_patch', { id: String(id), patch: patch, expected: expected });
  if (syncLinkedSubtaskOwner() !== owner || !owner || String(result?.task?.id) !== String(id)) {
    throw new Error('Subtask save could not be confirmed.');
  }
  _linkedSubtaskRevision++;
  return result;
}

async function saveLinkedSubtaskFields(task, patch) {
  try {
    var result = await patchLinkedSubtask(task.id, patch);
    if (!result.saved) return false;
    if (legacySubtaskRoute(result.task.id)) rememberLegacySubtask(result.task);
    else rememberLinkedSubtask(result.task);
    refreshCurrentTasksView(task.id);
    paintLinkedSubtaskLists();
    broadcastTaskBriefSaved(task.id);
    if (Object.hasOwn(patch, 'due_date')) notifyTaskDueUrgency(result.task);
    return true;
  } catch (_) {
    if (typeof showToast === 'function') showToast('Could not save the subtask. Try again.', 'error');
    return false;
  }
}

async function saveSubtaskAssignee(task, ic, name) {
  var patch = { assignee_ic: ic };
  if (legacySubtaskRoute(task.id)) patch.assignee_name = name;
  if (!await saveLinkedSubtaskFields(task, patch)) return false;
  if (ic || name) {
    var latest = findSubtask(task.id) || task;
    publishTaskAssignment(Object.assign({}, latest, {
      assignee_ic: ic || latest.assignee_ic || null,
      assignee_name: name || latest.assignee_name || null
    }));
  }
  return true;
}

async function saveLinkedSubtaskContent(task, section, items, expected) {
  var owner = syncLinkedSubtaskOwner();
  try {
    if (!owner || !findManagedTask(task.id) || !Array.isArray(task[section])) return null;
    var result = legacySubtaskRoute(task.id) ? await patchLegacySubtask(task, { [section]: items }, { [section]: expected || task[section] }) : await window.PortalWebPush.taskRequest('task_child_content', {
      id: task.id, section: section, items: items, expected: expected || task[section]
    });
    if (syncLinkedSubtaskOwner() !== owner) return null;
    if (result?.task?.id !== task.id || !Array.isArray(result.task[section])) throw new Error('Subtask save could not be confirmed');
    _linkedSubtaskRevision++;
    if (legacySubtaskRoute(task.id)) rememberLegacySubtask(result.task);
    else rememberLinkedSubtask(result.task);
    if (String(_activeDetailTaskId) === task.id) {
      if (section === 'attachments') renderTaskAttachments(task.id);
      else if (section === 'links') renderTaskLinks(task.id);
      else renderTaskComments(task.id);
    }
    if (result.saved) {
      broadcastTaskBriefSaved(task.id);
      return result.task[section];
    }
    if (typeof showToast === 'function') showToast('The subtask changed while you were editing. Try again.', 'warning');
  } catch (_) {
    if (syncLinkedSubtaskOwner() === owner && typeof showToast === 'function') {
      showToast('Could not save the subtask change. Try again.', 'warning');
    }
  }
  return null;
}

var _parentCompletions = new Set();

function confirmOpenSubtaskCompletion(count) {
  var label = count + (count === 1 ? ' subtask' : ' subtasks');
  return showConfirmModal(
    'This task has ' + count + (count === 1 ? ' open subtask. ' : ' open subtasks. ') +
    'Completing it completes the open subtasks too. Reopening the main task keeps them complete.',
    'Complete this task and its subtasks?',
    { cancelText: 'Keep open', confirmText: 'Complete task and ' + label }
  );
}

function incompleteChecklistItems(items) {
  return items.filter(function(item) { return item?.id && !item.completed; });
}

async function completeLegacyTaskChecklist(id, owner) {
  var key = 'bb_task_subtasks_' + id;
  var client = getSupaClient();
  var items = await readTaskChecklist(client, id);
  if (syncLinkedSubtaskOwner() !== owner) return false;
  var open = incompleteChecklistItems(items);
  if (!open.length) return true;
  if (!await confirmOpenSubtaskCompletion(open.length) || syncLinkedSubtaskOwner() !== owner) return false;

  var approved = JSON.stringify(open);
  var saved = await client.safeConfigUpdate(key, function(current) {
    if (syncLinkedSubtaskOwner() !== owner || !Array.isArray(current) ||
        JSON.stringify(incompleteChecklistItems(current)) !== approved) {
      throw new Error('Subtasks changed while the confirmation was open');
    }
    return current.map(function(item) { return item?.id && !item.completed ? { ...item, completed: true } : item; });
  }, { requireRemoteRead: true, maxRetries: 1 });
  if (!Array.isArray(saved)) throw new Error('Subtask completion was not confirmed');
  if (syncLinkedSubtaskOwner() !== owner) return false;
  rememberTaskChecklist(id, saved);
  return true;
}

// null sends the caller through its normal parent status save.
async function completeParentWithSubtasks(task, status) {
  var api = typeof window !== 'undefined' && window.PortalWebPush;
  if (!task || task.parent_task_id || !getTaskBriefHash(task) || !api?.taskBriefsAvailable) return null;
  var project = getTaskProjectName(task);
  status = normalizeTaskStatus(status, project);
  if (!isTaskCompleted({ status: status }, project) || isTaskCompleted(task, project)) return null;
  var id = String(task.id);
  if (_parentCompletions.has(id)) return false;
  _parentCompletions.add(id);
  var owner = syncLinkedSubtaskOwner();
  try {
    var enabled = _taskBriefServiceEnabled || (!_taskBriefServiceDisabled && await api.taskBriefsAvailable());
    if (!owner || syncLinkedSubtaskOwner() !== owner) return false;
    if (enabled === false) return await completeLegacyTaskChecklist(id, owner) ? null : false;
    if (enabled !== true) throw new Error('Task service is unavailable');

    var result = await api.taskRequest('task_parent_complete', { id: id, status: status });
    while (Number.isSafeInteger(result?.openCount) && result.openCount > 0 && result.confirmation) {
      if (syncLinkedSubtaskOwner() !== owner) return false;
      var confirmed = await confirmOpenSubtaskCompletion(result.openCount);
      if (!confirmed || syncLinkedSubtaskOwner() !== owner) return false;
      result = await api.taskRequest('task_parent_complete', { id: id, status: status, confirmation: result.confirmation });
    }
    if (syncLinkedSubtaskOwner() !== owner) return false;
    if (result?.task?.id !== id || !isTaskCompleted(result.task, project)) throw new Error('Task status could not be verified');
    applyTaskBriefRow({ id: id, status: result.task.status, completed_at: result.task.completed_at, updated_at: result.task.updated_at });
    Object.assign(task, { status: result.task.status, completed_at: result.task.completed_at });
    _linkedSubtaskRevision++;
    var pending = _linkedSubtaskRead;
    if (pending) await pending;
    if (syncLinkedSubtaskOwner() === owner) {
      void loadLinkedSubtasks(true);
      broadcastTaskBriefSaved(id);
    }
    if (typeof logAuditEvent === 'function') {
      logAuditEvent({
        action: 'task.status_update', targetType: 'task', targetId: id,
        details: { status: result.task.status, department: task.department, completedSubtasks: result.completedSubtasks }
      });
    }
    return true;
  } catch (error) {
    if (typeof showToast === 'function' && syncLinkedSubtaskOwner() === owner) {
      showToast(error.status === 401 ? 'Sign in again to complete this task.' : 'Could not confirm the task completion. Refresh Tasks before retrying.', 'warning');
    }
    return false;
  } finally {
    _parentCompletions.delete(id);
  }
}

async function openSharedTaskBrief(hash) {
  var route = parseTaskBriefHash(hash);
  if (_openingTaskBriefHash === hash || (route && String(_activeDetailTaskId) === route.id)) return;
  _openingTaskBriefHash = hash;
  var owner = syncLinkedSubtaskOwner();
  try {
    if (!route || !owner) throw new Error('Invalid task link');
    var api = window.PortalWebPush;
    var enabled = _taskBriefServiceEnabled || await api?.taskBriefsAvailable?.();
    if (window.location.hash !== hash || syncLinkedSubtaskOwner() !== owner) return;
    var result;
    if (enabled === true) {
      result = await api.taskRequest('task_brief', { id: route.id });
    } else if (!route.child || (enabled === false && legacySubtaskRoute(route.id))) {
      var legacy = legacySubtaskRoute(route.id);
      var parentId = legacy ? legacy[1] : route.id;
      var client = getSupaClient();
      var rows = await client?.get('bb_tasks?id=eq.' + parentId + '&select=*,task_id_text:id::text&limit=1', { cache: false });
      var row = rows?.[0];
      if (String(row?.task_id_text ?? row?.id) === parentId) {
        var parent = { ...row, id: parentId };
        delete parent.task_id_text;
        if (legacy) {
          var items = await readTaskChecklist(client, parentId);
          var index = items.findIndex(function(item) { return String(item?.id) === legacy[2]; });
          if (index >= 0) result = { task: legacySubtaskFromChecklist(parent, items[index], index), parent: parent };
          _taskBriefServiceDisabled = true;
        } else result = { task: parent };
      }
    }
    if (window.location.hash !== hash || syncLinkedSubtaskOwner() !== owner) return;
    if (String(result?.task?.id) !== route.id || Boolean(result.task.parent_task_id) !== route.child) {
      throw new Error('Invalid task response');
    }
    var task = result.task;
    if (result.parent?.id) _taskMap[result.parent.id] = result.parent;
    if (legacySubtaskRoute(task.id)) rememberLegacySubtask(task);
    else if (task.parent_task_id) rememberLinkedSubtask(task);
    else _taskMap[route.id] = task;
    if (enabled === true) {
      if (!_taskBriefServiceEnabled) _linkedSubtaskFetchedAt = 0;
      _taskBriefServiceDisabled = false;
      _taskBriefServiceEnabled = true;
    }
    window._taskMap = _taskMap;
    var project = getTaskProjectName(task);
    if (project && _tasksViewMode !== 'mytasks' && (_tasksViewMode !== 'board' || project !== _activeProject)) {
      openProjectBoard(project, { skipRemoteFetch: true, preserveRoute: true });
    }
    openTaskDetail(route.id, { preserveRoute: true });
    var canonical = getTaskBriefHash(task);
    writeTasksRoute(canonical, _tasksViewMode, true);
  } catch (error) {
    if (window.location.hash !== hash || String(sessionGet('ic') || '') !== owner) return;
    if (_activeDetailTaskId != null) closeTaskDetail(true);
    if (typeof showToast === 'function') {
      var message = error.status === 401 ? 'Sign in again to open this shared task.' :
        'This task is unavailable or you don’t have access.';
      showToast(message, 'warning');
    }
  } finally {
    if (_openingTaskBriefHash === hash) _openingTaskBriefHash = '';
  }
}

/**
 * Renders the member Kanban columns (To Do, In Progress, Done) with drag-and-drop
 * @param {string} dept
 */
/**
 * Calculates due date badge CSS class:
 * - 'due-overdue' if past due (red)
 * - 'due-near' if within 2 days (yellow)
 * - 'due-normal' if on time (default)
 * @param {string|Date} dueDate
 * @returns {string}
 */
function getTaskDueBadgeClass(dueDate) {
  var diffDays = getTaskDaysUntilDue(dueDate);
  if (diffDays === null) return 'due-normal';
  if (diffDays < 0) return 'due-overdue';
  if (diffDays <= 2) return 'due-near';
  return 'due-normal';
}

var TASK_DAY_MS = 86400000;
var TASK_MY_OFFSET_MS = 8 * 3600000;

function getTaskMalaysiaDay(timestamp) {
  return new Date(timestamp + TASK_MY_OFFSET_MS).toISOString().slice(0, 10);
}

function getTaskDueDay(dueDate) {
  var day = dueDate instanceof Date && Number.isFinite(dueDate.getTime())
    ? getTaskMalaysiaDay(dueDate.getTime())
    : String(dueDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  var date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

function getTaskDaysUntilDue(dueDate, now = Date.now()) {
  var day = getTaskDueDay(dueDate);
  if (!day) return null;
  return (Date.parse(day) - Date.parse(getTaskMalaysiaDay(now))) / TASK_DAY_MS;
}

function getOverdueTaskReminder(task, now = Date.now()) {
  if (!task || !task.id || String(task.id).startsWith('temp_') || isTaskCompleted(task, getTaskProjectName(task) || 'General Project')) return null;
  var due = getTaskDaysUntilDue(task.due_date, now);
  return due !== null && due < 0 ? 'notif-task-overdue-' + task.id + '-' + getTaskMalaysiaDay(now) : null;
}

function getDueSoonTaskReminder(task, now = Date.now()) {
  if (!task || !task.id || String(task.id).startsWith('temp_') || isTaskCompleted(task, getTaskProjectName(task) || 'General Project')) return null;
  var due = getTaskDaysUntilDue(task.due_date, now);
  var dueDay = getTaskDueDay(task.due_date);
  return due !== null && due >= 0 && due <= 2 && dueDay ? 'notif-task-due-' + task.id + '-' + dueDay : null;
}

function getTaskAssigneeKeys(task) {
  return [task.assignee_ic, task.assignee_email].flatMap(function(value) {
    return String(value || '').split(',').map(function(key) { return key.trim().toLowerCase(); }).filter(Boolean);
  });
}

function formatTaskTiming(ms, late) {
  var minutes = Math.floor(Math.abs(ms) / 60000);
  if (minutes === 0) return late ? 'Under 1 min late' : 'On time';
  var amount = minutes >= 1440 ? Math.floor(minutes / 1440)
    : minutes >= 60 ? Math.floor(minutes / 60) : minutes;
  var unit = minutes >= 1440 ? 'day' : minutes >= 60 ? 'hour' : 'min';
  return amount + ' ' + unit + (amount === 1 || unit === 'min' ? '' : 's') + (late ? ' late' : ' early');
}

function getTaskDueDisplay(task, projectName) {
  var day = getTaskDueDay(task.due_date);
  if (!day) return null;
  var dateText = formatTaskDueDateStr(day);
  if (!isTaskCompleted(task, projectName || getTaskProjectName(task) || 'General Project')) {
    var badgeClass = getTaskDueBadgeClass(day);
    return { label: (badgeClass === 'due-overdue' ? 'Overdue: ' : '') + dateText, badgeClass: badgeClass };
  }
  var completed = Date.parse(task.completed_at);
  var label = 'Completed: ' + dateText;
  if (!Number.isFinite(completed)) return { label: label, badgeClass: 'due-normal' };
  // The deadline is exclusive. All of 23:59 Malaysia time belongs to the due day.
  var remaining = Date.parse(day) + TASK_DAY_MS - TASK_MY_OFFSET_MS - completed;
  var late = remaining <= 0;
  return {
    label: label,
    badgeClass: late ? 'due-late' : 'due-completed',
    timing: formatTaskTiming(remaining, late)
  };
}


/**
 * Renders the circular avatar HTML for a task assignee.
 * Supports custom uploaded photos, creator snowing animation with 'J',
 * deterministic palette colors with 1-letter initials, and unassigned 'U'.
 * @param {string} [name]
 * @param {string} [ic]
 * @param {number} [size=24]
 * @param {string} [extraStyle='']
 * @returns {string}
 */
function getAssigneeAvatarHtml(name, ic, size, extraStyle) {
  var sz = size || 24;
  var fs = Math.max(9, Math.round(sz * 0.45));
  var styleAttr = extraStyle ? (' ' + extraStyle) : '';

  if (!name || name === 'Unassigned') {
    return '<span class="task-card-avatar task-avatar-unassigned" style="width:' + sz + 'px;height:' + sz + 'px;flex-shrink:0;' + styleAttr + '" role="img" title="Unassigned" aria-label="Unassigned">' + TASK_UNASSIGNED_ICON + '</span>';
  }

  // Cross-resolve member identity so name or IC or email resolves canonically
  var cleanName = String(name || '').trim();
  var cleanIc = String(ic || '').trim();
  if (cleanName.toLowerCase() === 'jeshua koh' || cleanIc.toLowerCase().startsWith('archived_')) {
    if (typeof isPortalCreator === 'function' && isPortalCreator(cleanName, cleanIc)) {
      cleanIc = 'jeshuakoh2008@gmail.com';
    }
  }
  if (cleanName && (!cleanIc || cleanIc.indexOf('@') === -1)) {
    if (typeof isPortalCreator === 'function' && isPortalCreator(cleanName, cleanIc)) {
      cleanIc = 'jeshuakoh2008@gmail.com';
    } else {
      var resolver = (typeof resolveMemberDirectoryInfo === 'function')
        ? resolveMemberDirectoryInfo
        : (typeof window !== 'undefined' && typeof window.resolveMemberDirectoryInfo === 'function' ? window.resolveMemberDirectoryInfo : null);
      if (resolver) {
        var dirMember = resolver(cleanName || cleanIc);
        if (dirMember && (typeof isDeletedOrTestAccount !== 'function' || !isDeletedOrTestAccount(dirMember))) {
          if (!cleanName && dirMember.name) cleanName = dirMember.name;
          if (!cleanIc && (dirMember.email || dirMember.ic)) cleanIc = dirMember.email || dirMember.ic;
        }
      }
    }
  }

  var isCreator = (typeof isPortalCreator === 'function') ? isPortalCreator(cleanName, cleanIc) : /jeshua\s+koh/i.test(cleanName);
  var safeName = (typeof escapeHtml === 'function') ? escapeHtml(cleanName) : cleanName;
  var tooltip = safeName + (isCreator ? ' (Portal Creator)' : '');
  var photoUrl = (typeof getMemberAvatarUrl === 'function') ? getMemberAvatarUrl(cleanName, cleanIc) : null;
  if (typeof getMemberAvatarUrl !== 'function') {
    var pMap = (typeof _memberPfpsMap !== 'undefined' && _memberPfpsMap)
      ? _memberPfpsMap
      : ((typeof window !== 'undefined' && window._memberPfpsMap)
        ? window._memberPfpsMap
        : ((typeof global !== 'undefined' && global._memberPfpsMap)
          ? global._memberPfpsMap
          : null));
    if (pMap) {
      if (cleanIc && pMap[cleanIc.toLowerCase()]) photoUrl = pMap[cleanIc.toLowerCase()];
      else if (cleanName && pMap[cleanName.toLowerCase()]) photoUrl = pMap[cleanName.toLowerCase()];
    }
  }

  var outlineInfo = (typeof getMemberAvatarOutline === 'function')
    ? getMemberAvatarOutline(cleanIc || cleanName, cleanName)
    : (isCreator ? { style: 'rgb', config: { className: 'avatar-outline-rgb' } } : null);
  if (!outlineInfo) {
    outlineInfo = isCreator ? { style: 'rgb', config: { className: 'avatar-outline-rgb' } } : { style: 'none' };
  }

  var outlineHtml = '';
  var hasOutlineCls = '';
  if (outlineInfo && outlineInfo.style && outlineInfo.style !== 'none' && outlineInfo.config && outlineInfo.config.className) {
    hasOutlineCls = ' has-custom-outline avatar-outline-container';
    outlineHtml = '<span class="avatar-outline-overlay ' + outlineInfo.config.className + '" style="position:absolute;inset:0;border-radius:9999px;pointer-events:none;z-index:2;box-sizing:border-box;" aria-hidden="true"></span>';
  }

  var cosmeticInfo = (typeof getMemberCosmetic === 'function')
    ? getMemberCosmetic(cleanIc || cleanName, cleanName)
    : null;
  var cosmeticHtml = '';
  if (cosmeticInfo && cosmeticInfo.id && cosmeticInfo.id !== 'none' && cosmeticInfo.svg) {
    var isHeadwear = (cosmeticInfo.category === 'headwear' || (cosmeticInfo.config && cosmeticInfo.config.category === 'headwear'));
    var headwearCls = isHeadwear ? ' is-headwear' : '';
    var cosCls = sz >= 40 ? 'cosmetic-lg' : (sz >= 28 ? 'cosmetic-md' : (sz >= 22 ? 'cosmetic-sm' : 'cosmetic-xs'));
    cosmeticHtml = '<span class="avatar-cosmetic-badge ' + cosCls + headwearCls + '" data-cosmetic-id="' + (typeof escapeHtml === 'function' ? escapeHtml(cosmeticInfo.id) : cosmeticInfo.id) + '" title="' + (typeof escapeHtml === 'function' ? escapeHtml(cosmeticInfo.name || '') : (cosmeticInfo.name || '')) + '" aria-hidden="true">' + cosmeticInfo.svg + '</span>';
  }

  // 4. Live Presence Status Dot
  var pInfo = null;
  if (typeof getMemberPresenceStatus === 'function') {
    pInfo = getMemberPresenceStatus({ name: cleanName, email: cleanIc, ic: cleanIc });
  } else if (typeof window !== 'undefined' && typeof window.getMemberPresenceStatus === 'function') {
    pInfo = window.getMemberPresenceStatus({ name: cleanName, email: cleanIc, ic: cleanIc });
  } else {
    pInfo = { status: 'offline', label: 'Offline', color: '#6b7280' };
  }
  var dotColor = (pInfo && pInfo.color) ? pInfo.color : '#6b7280';
  var dotLabel = (pInfo && pInfo.label) ? pInfo.label : 'Offline';
  var pStatus = (pInfo && pInfo.status) ? pInfo.status : 'offline';
  var dotTitle = safeName + ' (' + dotLabel + ')';
  var dotSz = Math.max(8, Math.round(sz * 0.32));
  var presId = (cleanIc && cleanIc.indexOf('@') !== -1) ? cleanIc : (cleanIc || cleanName);
  var dotHtml = '<span class="nav-avatar-status-dot avatar-status-dot status-' + pStatus + '" data-presence-id="' + (typeof escapeHtml === 'function' ? escapeHtml(presId) : presId) + '" data-presence-name="' + (typeof escapeHtml === 'function' ? escapeHtml(cleanName) : cleanName) + '" style="position:absolute;bottom:-1px;right:-1px;width:' + dotSz + 'px;height:' + dotSz + 'px;border-radius:9999px;background:' + dotColor + ';border:1.5px solid var(--bg-card,#1e293b);z-index:99;box-sizing:border-box;" title="' + (typeof escapeHtml === 'function' ? escapeHtml(dotTitle) : dotTitle) + '" aria-label="' + (typeof escapeHtml === 'function' ? escapeHtml(dotLabel) : dotLabel) + '"></span>';

  var overflowRule = 'visible';

  if (photoUrl) {
    return '<span class="task-card-avatar' + hasOutlineCls + '" style="width:' + sz + 'px;height:' + sz + 'px;min-width:' + sz + 'px;min-height:' + sz + 'px;aspect-ratio:1/1;flex-shrink:0;padding:0;overflow:' + overflowRule + ';position:relative;cursor:pointer;line-height:1;display:inline-flex;align-items:center;justify-content:center;border-radius:9999px;box-sizing:border-box;' + styleAttr + '" title="' + tooltip + '" aria-label="' + tooltip + '"><img src="' + (typeof escapeHtml === 'function' ? escapeHtml(photoUrl) : photoUrl) + '" style="width:100%;height:100%;aspect-ratio:1/1;object-fit:cover;border-radius:9999px;display:block;" alt="' + safeName + '"/>' + outlineHtml + cosmeticHtml + dotHtml + '</span>';
  }

  if (isCreator) {
    var isRgb = (outlineInfo && outlineInfo.style === 'rgb');
    var creatorCls = isRgb ? ' creator-outline-avatar creator-rgb-avatar' : '';
    return '<span class="task-card-avatar' + creatorCls + hasOutlineCls + '" style="width:' + sz + 'px;height:' + sz + 'px;min-width:' + sz + 'px;min-height:' + sz + 'px;aspect-ratio:1/1;flex-shrink:0;font-size:' + fs + 'px;background:#083830;color:#ffffff;overflow:' + overflowRule + ';position:relative;cursor:pointer;line-height:1;display:inline-flex;align-items:center;justify-content:center;border-radius:9999px;box-sizing:border-box;' + styleAttr + '" title="' + tooltip + '" aria-label="' + tooltip + '">J' + outlineHtml + cosmeticHtml + dotHtml + '</span>';
  }

  var initial = (typeof getMemberAvatarInitial === 'function') ? getMemberAvatarInitial(cleanName) : (cleanName.trim().charAt(0).toUpperCase() || '?');
  var color = (typeof getMemberAvatarColor === 'function') ? getMemberAvatarColor(cleanName) : getAssigneeAvatarBg(cleanName);
  return '<span class="task-card-avatar' + hasOutlineCls + '" style="width:' + sz + 'px;height:' + sz + 'px;min-width:' + sz + 'px;min-height:' + sz + 'px;aspect-ratio:1/1;flex-shrink:0;font-size:' + fs + 'px;background:' + color + ';color:#ffffff;overflow:' + overflowRule + ';position:relative;cursor:pointer;line-height:1;display:inline-flex;align-items:center;justify-content:center;border-radius:9999px;box-sizing:border-box;' + styleAttr + '" title="' + tooltip + '" aria-label="' + tooltip + '">' + (typeof escapeHtml === 'function' ? escapeHtml(initial) : initial) + outlineHtml + cosmeticHtml + dotHtml + '</span>';
}

function getAssigneeAvatarBg(name) {
  if (typeof getMemberAvatarColor === 'function') {
    return getMemberAvatarColor(name);
  }
  if (!name || name === 'Unassigned') return 'var(--surface-tint-hover)';
  var palette = [
    '#047857', '#0284c7', '#7c3aed', '#c2410c',
    '#be185d', '#0f766e', '#4338ca', '#b91c1c'
  ];
  var hash = 0;
  for (var i = 0; i < name.length; i++) {
    hash = (hash << 5) - hash + name.charCodeAt(i);
    hash |= 0;
  }
  var idx = Math.abs(hash) % palette.length;
  return palette[idx];
}

function renderColumnsFromTasks(tasksList) {
  if (typeof document !== 'undefined') {
    if (_tasksViewMode === 'projects' || _projectDisplayMode === 'list' || _projectDisplayMode === 'calendar') {
      var bEl = document.getElementById('tasks-columns');
      if (bEl) setElementDisplayNone(bEl);
      var cTabs = document.getElementById('task-col-tabs');
      if (cTabs) setElementDisplayNone(cTabs);
      return;
    }
    var lView = document.querySelector('.tasks-board-list-view');
    if (lView) setElementDisplayNone(lView);
    var calView = document.querySelector('.tasks-board-calendar-view');
    if (calView) setElementDisplayNone(calView);
  }
  tasksList = deduplicateTasks(tasksList);
  var pName = _activeProject || '';
  var activeLower = pName ? pName.toLowerCase().trim() : '';
  var statuses = getProjectStatuses(pName);

  var boardEl = document.getElementById('tasks-columns');
  if (boardEl) {
    var existingCols = (boardEl.querySelectorAll ? boardEl.querySelectorAll('.task-col[data-col-status]') : []);
    var existingIds = Array.from(existingCols).map(function(c) { return c.getAttribute('data-col-status'); }).join(',');
    var targetIds = statuses.map(function(s) { return s.id; }).join(',');
    var existingLabels = Array.from(boardEl.querySelectorAll ? boardEl.querySelectorAll('.task-col-title') : []).map(function(t) { return t.textContent.trim(); }).join('|');
    var targetLabels = statuses.map(function(s) { return s.label.trim(); }).join('|');
    var hasAddBtn = !!(boardEl.querySelector && boardEl.querySelector('.task-add-status-card'));

    if (existingIds !== targetIds || existingLabels !== targetLabels || !hasAddBtn) {
      var columnsHtml = '';
      statuses.forEach(function(st, idx) {
        var isMobileActive = idx === 0;
        var colIdAttr = (st.id === 'todo') ? 'id="taskcol-todo" ' : ((st.id === 'inprogress') ? 'id="taskcol-inprogress" ' : ((st.id === 'completed') ? 'id="taskcol-done" ' : ('id="taskcol-' + st.id + '" ')));
        var bodyIdAttr = (st.id === 'todo') ? 'id="col-todo" ' : ((st.id === 'inprogress') ? 'id="col-inprogress" ' : ((st.id === 'completed') ? 'id="col-done" ' : ('id="col-' + st.id + '" ')));
        var countIdAttr = (st.id === 'todo') ? 'id="count-todo" ' : ((st.id === 'inprogress') ? 'id="count-inprogress" ' : ((st.id === 'completed') ? 'id="count-done" ' : ('id="count-' + st.id + '" ')));

        columnsHtml += '<div class="task-col' + (isMobileActive ? ' mobile-active' : '') + '" ' + colIdAttr + 'data-col-status="' + st.id + '">'
          + '<div class="task-col-header" data-header-status="' + st.id + '">'
          +   '<div class="task-col-title" ondblclick="openEditStatusTitle(event, \'' + st.id + '\')" title="Double click to rename status">' + (typeof escapeHtml === 'function' ? escapeHtml(st.label) : st.label) + '</div>'
          +   '<span class="task-col-count-badge' + (st.isCustom ? ' custom-status-badge' : '') + '" ' + countIdAttr + 'data-col-count="' + st.id + '">0</span>'
          +   '<button type="button" class="task-col-delete-btn" onclick="event.stopPropagation(); deleteProjectStatus(\'' + st.id + '\')" title="Delete status" aria-label="Delete status">'
          +     '<svg class="ui-icon-xs" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>'
          +   '</button>'
          +   '<button type="button" class="task-col-quick-add" onclick="openCreateTaskModal(\'' + st.id + '\')" title="Add task to ' + (typeof escapeHtml === 'function' ? escapeHtml(st.label) : st.label) + '">'
          +     '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
          +   '</button>'
          + '</div>'
          + '<div class="task-col-body" ' + bodyIdAttr + 'data-col-body="' + st.id + '"></div>'
          + '</div>';
      });

      columnsHtml += '<div class="task-col-add-status-wrapper">'
        + '<div class="task-add-status-card">'
        +   '<button type="button" class="task-add-status-btn" onclick="openAddStatusInline(this)" title="Add new status">'
        +     '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
        +     '<span>Status</span>'
        +   '</button>'
        + '</div>'
        + '</div>';

      boardEl.innerHTML = columnsHtml;
    } else {
      statuses.forEach(function(st) {
        var col = getColElement(st.id);
        if (col) {
          var header = col.querySelector('.task-col-header');
          if (header) {
            header.setAttribute('data-header-status', st.id);
            var titleEl = header.querySelector('.task-col-title');
            if (titleEl && !titleEl.querySelector('input')) {
              titleEl.textContent = st.label;
              titleEl.setAttribute('ondblclick', "openEditStatusTitle(event, '" + st.id + "')");
              titleEl.title = 'Double click to rename status';
            }
            if (!header.querySelector('.task-col-delete-btn')) {
              var delBtn = document.createElement('button');
              delBtn.type = 'button';
              delBtn.className = 'task-col-delete-btn';
              delBtn.setAttribute('onclick', "event.stopPropagation(); deleteProjectStatus('" + st.id + "')");
              delBtn.title = 'Delete status';
              delBtn.setAttribute('aria-label', 'Delete status');
              delBtn.innerHTML = '<svg class="ui-icon-xs" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
              var quickAdd = header.querySelector('.task-col-quick-add');
              if (quickAdd) header.insertBefore(delBtn, quickAdd);
              else header.appendChild(delBtn);
            }
          }
        }
      });
    }
  }

  var colTabs = document.getElementById('task-col-tabs');
  if (colTabs) {
    var existingTabs = colTabs.querySelectorAll('.task-col-tab[data-tab-status]');
    var existingTabIds = Array.from(existingTabs).map(function(t) { return t.getAttribute('data-tab-status'); }).join(',');
    var tabLabelsChanged = Array.from(existingTabs).some(function(tab, i) {
      return statuses[i] && tab.firstChild?.textContent.trim() !== statuses[i].label.trim();
    });
    var targetTabIds = statuses.map(function(s) { return s.id; }).join(',');
    if (existingTabIds !== targetTabIds || tabLabelsChanged) {
      var tabsHtml = '';
      statuses.forEach(function(st, idx) {
        var isTabActive = idx === 0;
        var tabCountId = (st.id === 'todo') ? 'id="tab-count-todo" ' : ((st.id === 'inprogress') ? 'id="tab-count-inprogress" ' : ((st.id === 'completed') ? 'id="tab-count-done" ' : ('id="tab-count-' + st.id + '" ')));
        tabsHtml += '<button class="task-col-tab' + (isTabActive ? ' mobile-active' : '') + '" data-tab-status="' + st.id + '" onclick="switchTaskTab(\'' + st.id + '\', this)">'
          + (typeof escapeHtml === 'function' ? escapeHtml(st.label) : st.label) + ' <span ' + tabCountId + 'data-tab-count="' + st.id + '"></span>'
          + '</button>';
      });
      colTabs.innerHTML = tabsHtml;
    }
  }

  var cols = {};
  var fallback = statuses.find(function(s) { return getTaskStatusKind(s.label) === 'todo'; })
    || statuses.find(function(s) { return getTaskStatusKind(s.label) !== 'completed'; })
    || statuses[0];
  statuses.forEach(function(st) {
    cols[st.id] = [];
  });
  (tasksList || []).forEach(function(t) {
    if (activeLower && activeLower !== 'all' && activeLower !== 'all tasks') {
      var taskProj = (t.project_name && t.project_name.trim()) ? t.project_name.trim().toLowerCase() : getTaskProjectName(t).toLowerCase();
      if (taskProj !== activeLower) return;
    }
    var match = findProjectTaskStatus(t.status, statuses);
    cols[(match || fallback).id].push(t);
  });

  if (typeof window !== 'undefined') {
    window._taskMap = window._taskMap || {};
  }
  statuses.forEach(function(st) {
    var el   = getColBody(st.id);
    var cnt  = getColCount(st.id);
    var tcnt = getTabCount(st.id);

    var itemsInCol = cols[st.id] || [];
    var statusItems = itemsInCol.filter(function(t) {
      if (!_taskSearchQuery) return true;
      var matchTitle = (t.title || '').toLowerCase().indexOf(_taskSearchQuery) !== -1;
      var matchDesc  = (t.description || '').toLowerCase().indexOf(_taskSearchQuery) !== -1;
      var matchAss   = (t.assignee_name || '').toLowerCase().indexOf(_taskSearchQuery) !== -1;
      var matchId    = String(t.id || '').toLowerCase().indexOf(_taskSearchQuery) !== -1;
      return matchTitle || matchDesc || matchAss || matchId;
    });

    if (cnt) {
      var kind = getTaskStatusKind(st.label);
      cnt.textContent = String(statusItems.length);
      cnt.setAttribute('data-status-kind', kind);
      cnt.classList.toggle('custom-status-badge', !kind);
    }
    if (tcnt) tcnt.textContent = statusItems.length ? String(statusItems.length) : '';
    if (!el) return;

    var cardsHtml = statusItems.map(function(t, idx) {
      if (!/^[\w-]+$/.test(t.id || '')) return '';
      _taskMap[t.id] = t;
      if (typeof window !== 'undefined') window._taskMap[t.id] = t;

      var taskId = formatTaskId(t, idx);
      var taskPName = getTaskProjectName(t) || (_activeProject && _activeProject !== 'All Tasks' ? _activeProject : '');
      var projectPillHtml = '';
      if (taskPName && taskPName.toLowerCase() !== 'all' && taskPName.toLowerCase() !== 'all tasks') {
        var safeProj = (typeof escapeHtml === 'function') ? escapeHtml(taskPName) : taskPName;
        projectPillHtml = '<span class="task-card-project-pill">' + safeProj + '</span>';
      }

      var priorityP = ['low', 'medium', 'high'].includes(t.priority) ? t.priority : 'medium';
      var chevronCls = priorityP === 'high' ? 'priority-high' : (priorityP === 'low' ? 'priority-low' : 'priority-medium');
      var priorityChevron = '<span class="task-card-priority-chevron ' + chevronCls + '" title="' + priorityP.toUpperCase() + ' Priority">'
        + getPriorityIconSvg(priorityP, 14)
        + '</span>';

      var avatarHtml = getAssigneeAvatarHtml(t.assignee_name, t.assignee_ic, 24);

      var dueBadge = '';
      var dueDisplay = getTaskDueDisplay(t, taskPName);
      if (dueDisplay) {
        dueBadge = '<span class="task-due-pill ' + dueDisplay.badgeClass + '">'
          + '<svg class="ui-icon-xs" width="12" height="12" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
          + dueDisplay.label
          + '</span>';
      }

      var metaRowHtml = '';
      if (projectPillHtml || dueBadge) {
        metaRowHtml = '<div class="task-card-meta-row">' + projectPillHtml + dueBadge + '</div>';
      }

      var taskEst = getTaskEstimate(t);
      var estimateHtml = '';
      if (taskEst) {
        var safeEst = (typeof escapeHtml === 'function') ? escapeHtml(taskEst) : taskEst;
        estimateHtml = '<span class="task-card-estimate-pill" title="Estimated time">'
          + '<svg class="ui-icon-xs" width="11" height="11" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'
          + '<span>' + safeEst + '</span>'
          + '</span>';
      }
      var timingHtml = dueDisplay && dueDisplay.timing
        ? '<span class="task-due-pill task-completion-timing ' + dueDisplay.badgeClass + '">' + dueDisplay.timing + '</span>'
        : '';

      var isSubtaskCard = Boolean(t.parent_task_id);
      var parentTitleCard = isSubtaskCard ? getTaskParentTitle(t) : '';
      var safeParentCard = parentTitleCard ? (typeof escapeHtml === 'function' ? escapeHtml(parentTitleCard) : parentTitleCard) : '';
      var cardIdRowHtml = isSubtaskCard
        ? '<div class="task-card-id-row"><div class="task-card-id-tag">' + taskId + '</div><span class="task-subtask-pill">Subtask</span></div>'
        : '<div class="task-card-id-tag">' + taskId + '</div>';
      var cardParentHtml = safeParentCard
        ? '<div class="task-subtask-parent" title="Parent task: ' + safeParentCard + '"><span class="task-subtask-parent-arrow" aria-hidden="true">↳</span><span>' + safeParentCard + '</span></div>'
        : '';
      return '<div class="task-card' + (isSubtaskCard ? ' task-card-subtask' : '') + '" draggable="' + (!t.parent_task_id && canManageTaskDepartment(t.department || getTaskProjectName(t))) + '" data-task-id="' + t.id + '" onclick="openTaskDetail(\'' + t.id + '\')">'
        + cardIdRowHtml
        + '<div class="task-card-title">' + (typeof escapeHtml === 'function' ? escapeHtml(t.title) : t.title) + '</div>'
        + cardParentHtml
        + metaRowHtml
        + '<div class="task-card-footer">'
        +   '<div class="task-card-footer-left">' + estimateHtml + timingHtml + '</div>'
        +   '<div class="task-card-footer-right">' + priorityChevron + avatarHtml + '</div>'
        + '</div>'
        + '</div>';
    }).join('');

    var bottomAddBtn = '<button type="button" class="task-col-add-bottom-btn" onclick="openCreateTaskModal(\'' + st.id + '\')">'
      + '<svg class="ui-icon-xs" width="12" height="12" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
      + '<span>Add Task</span>'
      + '</button>';

    if (!statusItems.length) {
      cardsHtml = '<div class="task-col-empty"><div class="task-col-empty-text">No tasks</div></div>';
    }
    el.innerHTML = cardsHtml + bottomAddBtn;
  });

  setupKanbanDragAndDrop();
}

/**
 * Synchronizes active class & aria-pressed on the 3-way Project view mode toggle (Board / List / Calendar)
 */
function syncProjectViewToggleButtons() {
  if (typeof document === 'undefined') return;
  var modes = ['board', 'list', 'calendar'];
  modes.forEach(function(m) {
    var btn = document.querySelector('.project-view-btn[data-proj-vmode="' + m + '"]');
    if (btn) {
      var isActive = (_projectDisplayMode === m);
      btn.classList.toggle('active', isActive);
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('aria-pressed', String(isActive));
      }
    }
  });
}

/**
 * Re-renders whichever sub-view (board, list, or calendar) is active for the current project
 */
function renderActiveProjectSubView() {
  if (_projectDisplayMode === 'list') {
    renderTasksListView(_activeProject);
  } else if (_projectDisplayMode === 'calendar') {
    renderTasksCalendarView(_activeProject);
  } else {
    renderColumnsFromTasks(projectTaskRows());
  }
}

/**
 * Switches between Kanban Board View, Project List View, and Project Calendar View
 * @param {"board"|"list"|"calendar"} mode
 */
function setProjectDisplayMode(mode) {
  var prevDisplayMode = _projectDisplayMode;
  _projectDisplayMode = (mode === 'list' || mode === 'calendar') ? mode : 'board';
  if (typeof window !== 'undefined') window._projectDisplayMode = _projectDisplayMode;
  if (prevDisplayMode !== _projectDisplayMode || _projectDisplayMode !== 'calendar') {
    resetTaskCalendarToToday();
  }

  if (typeof document === 'undefined') return;
  if (typeof closeTaskCalendarDayPopover === 'function') closeTaskCalendarDayPopover();

  syncProjectViewToggleButtons();

  var boardCol = document.getElementById('tasks-columns');
  var colTabs  = document.getElementById('task-col-tabs');
  var listView = document.querySelector('.tasks-board-list-view');
  var calView  = document.querySelector('.tasks-board-calendar-view');

  if (_tasksViewMode === 'projects' || _tasksViewMode === 'mytasks') {
    if (boardCol) setElementDisplayNone(boardCol);
    if (colTabs) setElementDisplayNone(colTabs);
    if (listView) setElementDisplayNone(listView);
    if (calView) setElementDisplayNone(calView);
    return;
  }

  if (_projectDisplayMode === 'list') {
    if (boardCol) setElementDisplayNone(boardCol);
    if (colTabs) setElementDisplayNone(colTabs);
    if (calView) setElementDisplayNone(calView);
    if (listView) showElementDisplay(listView, 'block');
    renderTasksListView(_activeProject);
  } else if (_projectDisplayMode === 'calendar') {
    if (boardCol) setElementDisplayNone(boardCol);
    if (colTabs) setElementDisplayNone(colTabs);
    if (listView) setElementDisplayNone(listView);
    if (calView) showElementDisplay(calView, 'block');
    renderTasksCalendarView(_activeProject);
  } else {
    if (listView) setElementDisplayNone(listView);
    if (calView) setElementDisplayNone(calView);
    if (boardCol) showElementDisplay(boardCol, 'flex');
    if (colTabs) showElementDisplay(colTabs, (typeof window !== 'undefined' && window.innerWidth <= 768) ? 'flex' : 'none');
    renderColumnsFromTasks(projectTaskRows());
  }
  syncTasksBoardViewportLock();
}

/**
 * Renders structured Project List View with status groupings matching Image 2
 * @param {string} [projectName]
 */
function renderTasksListView(projectName) {
  if (typeof document === 'undefined') return;
  var listView = document.querySelector('.tasks-board-list-view');
  if (!listView) return;

  if (_tasksViewMode === 'projects' || _tasksViewMode === 'mytasks') {
    setElementDisplayNone(listView);
    return;
  }

  // Ensure board columns, column tabs, and calendar view are strictly hidden when in list view
  var boardCol = document.getElementById('tasks-columns');
  if (boardCol) setElementDisplayNone(boardCol);
  var colTabs = document.getElementById('task-col-tabs');
  if (colTabs) setElementDisplayNone(colTabs);
  var calView = document.querySelector('.tasks-board-calendar-view');
  if (calView) setElementDisplayNone(calView);
  showElementDisplay(listView, 'block');

  var pName = projectName || _activeProject;
  if (!pName || pName.toLowerCase() === 'all tasks' || pName.toLowerCase() === 'all') {
    listView.innerHTML = '<div class="tasks-no-project-placeholder" style="padding:48px 20px;text-align:center;color:var(--text-muted);background:var(--bg-card-subtle);border:1px dashed var(--border-card);border-radius:var(--radius-lg);">Please select a project to view tasks list.</div>';
    return;
  }

  var tasks = projectTaskRows().filter(function(t) {
    if (!t || _deletedTaskIds[String(t.id)]) return false;
    var taskProj = (t.project_name && t.project_name.trim()) ? t.project_name.trim() : getTaskProjectName(t);
    return taskProj && taskProj.toLowerCase() === pName.toLowerCase();
  });

  if (_taskSearchQuery) {
    var q = _taskSearchQuery.toLowerCase();
    tasks = tasks.filter(function(t) {
      var titleMatch = t.title && t.title.toLowerCase().indexOf(q) !== -1;
      var assMatch = t.assignee_name && t.assignee_name.toLowerCase().indexOf(q) !== -1;
      var deptMatch = t.department && t.department.toLowerCase().indexOf(q) !== -1;
      var idMatch = t.id && String(t.id).toLowerCase().indexOf(q) !== -1;
      return titleMatch || assMatch || deptMatch || idMatch;
    });
  }

  var pStatuses = getProjectStatuses(pName);
  var sections = pStatuses.map(function(st) {
    return {
      id: st.id,
      key: st.id,
      label: st.label,
      isCustom: !!st.isCustom,
      color: st.color || (st.isCustom ? 'var(--text-secondary, #94a3b8)' : '#64748b'),
      dotBg: st.color || (st.isCustom ? 'var(--text-secondary, #94a3b8)' : '#64748b')
    };
  });

  var sectionTaskMap = {};
  var fallback = sections.find(function(s) { return getTaskStatusKind(s.label) === 'todo'; })
    || sections.find(function(s) { return getTaskStatusKind(s.label) !== 'completed'; })
    || sections[0];
  sections.forEach(function(sec) {
    sectionTaskMap[sec.id] = [];
  });

  (tasks || []).forEach(function(t) {
    var match = findProjectTaskStatus(t.status, sections);
    sectionTaskMap[(match || fallback).id].push(t);
  });

  var html = '<div class="proj-list-wrapper">' +
    '<p class="proj-list-sort-status task-sort-sr-only" role="status"></p>';

  sections.forEach(function(sec, secIdx) {
    var secTasksRaw = sectionTaskMap[sec.id] || [];
    var secTaskEntries = sortTaskEntriesForList(secTasksRaw, _projListSortBy, _projListSortDir);
    var projTableId = 'proj-list-table-' + secIdx;

    html += '<div class="proj-list-group" data-group-status="' + sec.key + '">' +
      '<div class="proj-list-group-header">' +
        '<div class="proj-list-group-title">' +
          '<svg class="ui-icon-xs proj-list-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>' +
          '<span class="proj-list-group-dot" style="background:' + sec.dotBg + ';"></span>' +
          '<span class="proj-list-group-name">' + escapeHtml(sec.label.toUpperCase()) + '</span>' +
          '<span class="proj-list-group-count">' + secTasksRaw.length + '</span>' +
        '</div>' +
        '<button type="button" class="proj-list-quick-add-btn" onclick="openCreateTaskModal(\'' + sec.key + '\')" title="Add task to ' + sec.label + ' via Quick Add">' +
          '<svg class="ui-icon-xs" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>' +
        '</button>' +
      '</div>';

    html += '<div class="proj-list-table-container">' +
      '<table class="proj-list-table" id="' + projTableId + '" role="table">' +
        '<caption class="task-sort-sr-only">' + escapeHtml(sec.label) + ' tasks</caption>' +
        '<thead>' +
          '<tr>' +
            '<th scope="col" class="col-name" style="width:38%;">Task Name</th>' +
            '<th scope="col" class="col-status" style="width:14%;">Status</th>' +
            buildTaskSortHeaderHtml('col-priority', 'priority', 'Priority', _projListSortBy, _projListSortDir, projTableId, ' style="width:12%;"') +
            '<th scope="col" class="col-assignee" style="width:18%;">Assignee</th>' +
            buildTaskSortHeaderHtml('col-due', 'due', 'Due Date', _projListSortBy, _projListSortDir, projTableId, ' style="width:10%;"') +
            '<th scope="col" class="col-estimate" style="width:8%;">Estimate</th>' +
          '</tr>' +
        '</thead>' +
        '<tbody>';

    if (secTaskEntries.length === 0) {
      html += '<tr class="proj-list-empty-row"><td colspan="6" style="padding:10px 14px;color:var(--text-muted);font-size:12px;font-style:italic;">No tasks in ' + sec.label + '</td></tr>';
    } else {
      secTaskEntries.forEach(function(entry) {
        var t = entry.task;
        var idx = entry.defaultIdx;
        if (!/^[\w-]+$/.test(t.id || '')) return;
        _taskMap[t.id] = t;
        if (typeof window !== 'undefined') {
          window._taskMap = window._taskMap || {};
          window._taskMap[t.id] = t;
        }
        var tidFormatted = formatTaskId(t, idx);
        var prioIcon = getPriorityIconSvg(t.priority || 'medium', 13);
        var safeTitle = (typeof escapeHtml === 'function') ? escapeHtml(t.title || '') : (t.title || '');
        var safeAssignee = (typeof escapeHtml === 'function') ? escapeHtml(t.assignee_name || 'Unassigned') : (t.assignee_name || 'Unassigned');
        var assigneeAvatar = getAssigneeAvatarHtml(t.assignee_name, t.assignee_ic, 22);

        var dueDisplay = getTaskDueDisplay(t, pName);
        var prioRank = getTaskPriorityRank(t.priority);
        var dueTs = getTaskDueTimestamp(t);

        var est = t.estimate || '';
        if (!est && t.description) {
          var estMatch = t.description.match(/\[Estimate:\s*([^\]|]+)/i);
          if (estMatch && estMatch[1]) est = estMatch[1].trim();
        }

        var pillCls = 'proj-list-status-pill status-' + (typeof escapeHtml === 'function' ? escapeHtml(sec.key) : sec.key);
        if (sec.key === 'complete' || sec.key === 'done') pillCls += ' status-completed';
        var customStyle = '';
        if (sec.isCustom && !['planning', 'todo', 'inprogress', 'inreview', 'completed', 'complete', 'done'].includes(sec.key)) {
          customStyle = ' style="background:rgba(148, 163, 184, 0.15);color:var(--text-secondary, #94a3b8);border:1px solid rgba(148, 163, 184, 0.3);"';
        }

        var isListSubtask = Boolean(t.parent_task_id);
        var listParentTitle = isListSubtask ? getTaskParentTitle(t) : '';
        var safeListParent = listParentTitle ? (typeof escapeHtml === 'function' ? escapeHtml(listParentTitle) : listParentTitle) : '';
        html += '<tr class="proj-list-row' + (isListSubtask ? ' is-subtask' : '') + '" data-task-id="' + escapeHtml(t.id) + '" data-sort-index="' + idx + '" data-sort-priority="' + prioRank + '" data-sort-due="' + (dueTs === null ? '' : String(dueTs)) + '" onclick="openTaskDetail(\'' + t.id + '\')" role="button" tabindex="0">' +
          '<td class="col-name">' +
            '<div class="proj-list-cell-name">' +
              '<span class="proj-task-id-badge">' + tidFormatted + '</span>' +
              '<span class="proj-task-title-text">' + safeTitle + '</span>' +
              (isListSubtask ? '<span class="task-subtask-pill">Subtask</span>' : '') +
            '</div>' +
            (safeListParent ? '<div class="task-subtask-parent" title="Parent task: ' + safeListParent + '"><span class="task-subtask-parent-arrow" aria-hidden="true">↳</span><span>' + safeListParent + '</span></div>' : '') +
          '</td>' +
          '<td class="col-status">' +
            '<span class="' + pillCls + '"' + customStyle + '>' + escapeHtml(sec.label) + '</span>' +
          '</td>' +
          '<td class="col-priority">' +
            '<span class="proj-list-priority-badge prio-' + (t.priority || 'medium') + '">' +
              prioIcon +
              '<span>' + ((t.priority || 'medium').charAt(0).toUpperCase() + (t.priority || 'medium').slice(1)) + '</span>' +
            '</span>' +
          '</td>' +
          '<td class="col-assignee">' +
            '<div class="proj-list-assignee-cell">' +
              assigneeAvatar +
              '<span class="proj-list-assignee-name">' + safeAssignee + '</span>' +
            '</div>' +
          '</td>' +
          '<td class="col-due">' +
            (dueDisplay ? ('<span class="proj-list-due-pill task-due-pill ' + dueDisplay.badgeClass + '" title="' + escapeHtml(dueDisplay.timing ? (dueDisplay.label + ' • ' + dueDisplay.timing) : dueDisplay.label) + '">' + escapeHtml(dueDisplay.label) + (dueDisplay.timing ? (' · ' + escapeHtml(dueDisplay.timing)) : '') + '</span>') : '<span style="color:var(--text-muted);">-</span>') +
          '</td>' +
          '<td class="col-estimate">' +
            (est ? ('<span class="proj-list-estimate-pill">' + escapeHtml(est) + '</span>') : '<span style="color:var(--text-muted);">-</span>') +
          '</td>' +
        '</tr>';
      });
    }

    html += '</tbody></table>' +
      '<button type="button" class="proj-list-add-bottom-btn" onclick="openCreateTaskModal(\'' + sec.key + '\')">' +
        '<svg class="ui-icon-xs" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>' +
        '<span>Add task</span>' +
      '</button>' +
    '</div></div>';
  });

  html += '</div>';

  listView.innerHTML = html;
  wireTaskTableSorting(listView, 'project');
}

var TASK_CAL_MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
var TASK_CAL_MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];
var TASK_CAL_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
var TASK_CAL_WEEKDAYS_MINI = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/**
 * Location-agnostic YYYY-MM-DD calendar date parser.
 * Uses Temporal.PlainDate when available natively, with pure integer calendar validation fallback.
 * @param {string} dateStr
 * @returns {{ year: number, month: number, day: number, iso: string }|null}
 */
function parseTaskPlainDate(dateStr) {
  var iso = getTaskDueDay(dateStr);
  if (!iso) return null;
  if (typeof globalThis !== 'undefined' && globalThis.Temporal && globalThis.Temporal.PlainDate) {
    try {
      var pd = globalThis.Temporal.PlainDate.from(iso);
      return { year: pd.year, month: pd.month, day: pd.day, iso: pd.toString() };
    } catch (_) {}
  }
  var parts = iso.split('-');
  return {
    year: parseInt(parts[0], 10),
    month: parseInt(parts[1], 10),
    day: parseInt(parts[2], 10),
    iso: iso
  };
}

function formatTaskCalIso(year, month1Based, day) {
  var y = String(year).padStart(4, '0');
  var m = String(month1Based).padStart(2, '0');
  var d = String(day).padStart(2, '0');
  return y + '-' + m + '-' + d;
}

/**
 * Computes the calendar visual status & color classification for a task:
 * - red: overdue (uncompleted past due date)
 * - orange-red: completed late (completed_at after due date midnight MYT)
 * - yellow: uncompleted and nearing due date (0..2 days remaining)
 * - green: completed on time / early (or completed without late timestamp)
 * - gray: uncompleted and not near due date (> 2 days left or undated)
 * @param {Object} task
 * @param {string} [projectName]
 * @param {number} [now]
 * @returns {{ key: string, color: string, cls: string, dotCls: string, dueBadgeClass: string, label: string, priority: number }}
 */
function getTaskCalendarColorState(task, projectName, now) {
  var refNow = typeof now === 'number' ? now : Date.now();
  var pName = projectName || getTaskProjectName(task) || _activeProject || 'General Project';
  var completed = isTaskCompleted(task, pName);
  var day = getTaskDueDay(task && task.due_date);

  if (completed) {
    var completedTs = task && task.completed_at ? Date.parse(task.completed_at) : NaN;
    if (day && Number.isFinite(completedTs)) {
      var remaining = Date.parse(day) + TASK_DAY_MS - TASK_MY_OFFSET_MS - completedTs;
      if (remaining <= 0) {
        return {
          key: 'late',
          color: 'orange-red',
          cls: 'task-cal-pill-late',
          dotCls: 'dot-late',
          dueBadgeClass: 'due-late',
          label: 'Completed late',
          priority: 1
        };
      }
      return {
        key: 'completed',
        color: 'green',
        cls: 'task-cal-pill-green',
        dotCls: 'dot-green',
        dueBadgeClass: 'due-completed',
        label: 'Completed on time',
        priority: 4
      };
    }
    return {
      key: 'completed',
      color: 'green',
      cls: 'task-cal-pill-green',
      dotCls: 'dot-green',
      dueBadgeClass: 'due-completed',
      label: 'Completed',
      priority: 4
    };
  }

  var diffDays = getTaskDaysUntilDue(day, refNow);
  if (diffDays !== null && diffDays < 0) {
    return {
      key: 'overdue',
      color: 'red',
      cls: 'task-cal-pill-red',
      dotCls: 'dot-red',
      dueBadgeClass: 'due-overdue',
      label: 'Overdue',
      priority: 0
    };
  }
  if (diffDays !== null && diffDays >= 0 && diffDays <= 2) {
    var nearLabel = diffDays === 0 ? 'Due today' : (diffDays === 1 ? 'Due tomorrow' : 'Due in 2 days');
    return {
      key: 'near',
      color: 'yellow',
      cls: 'task-cal-pill-yellow',
      dotCls: 'dot-yellow',
      dueBadgeClass: 'due-near',
      label: nearLabel,
      priority: 2
    };
  }
  return {
    key: 'normal',
    color: 'gray',
    cls: 'task-cal-pill-gray',
    dotCls: 'dot-gray',
    dueBadgeClass: 'due-normal',
    label: 'Scheduled',
    priority: 3
  };
}

/**
 * Generates Sunday-Saturday month matrix cells with overflow days and Malaysia today highlight.
 * @param {number} year
 * @param {number} month0Based (0..11)
 * @param {number} [now]
 * @returns {Array<{ iso: string, year: number, month: number, day: number, inMonth: boolean, isWeekend: boolean, isToday: boolean }>}
 */
function getTaskCalendarMonthGrid(year, month0Based, now) {
  var refNow = typeof now === 'number' ? now : Date.now();
  var todayIso = getTaskMalaysiaDay(refNow);
  var firstDow = new Date(Date.UTC(year, month0Based, 1)).getUTCDay();
  var daysInMonth = new Date(Date.UTC(year, month0Based + 1, 0)).getUTCDate();
  var prevMonthYear = month0Based === 0 ? year - 1 : year;
  var prevMonthIdx = month0Based === 0 ? 11 : month0Based - 1;
  var daysInPrevMonth = new Date(Date.UTC(prevMonthYear, prevMonthIdx + 1, 0)).getUTCDate();
  var nextMonthYear = month0Based === 11 ? year + 1 : year;
  var nextMonthIdx = month0Based === 11 ? 0 : month0Based + 1;

  var totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7;
  var cells = [];
  for (var idx = 0; idx < totalCells; idx++) {
    var cYear, cMonth, cDay, inMonth;
    if (idx < firstDow) {
      cYear = prevMonthYear;
      cMonth = prevMonthIdx;
      cDay = daysInPrevMonth - firstDow + idx + 1;
      inMonth = false;
    } else if (idx >= firstDow + daysInMonth) {
      cYear = nextMonthYear;
      cMonth = nextMonthIdx;
      cDay = idx - (firstDow + daysInMonth) + 1;
      inMonth = false;
    } else {
      cYear = year;
      cMonth = month0Based;
      cDay = idx - firstDow + 1;
      inMonth = true;
    }
    var iso = formatTaskCalIso(cYear, cMonth + 1, cDay);
    var col = idx % 7;
    cells.push({
      iso: iso,
      year: cYear,
      month: cMonth,
      day: cDay,
      inMonth: inMonth,
      isWeekend: col === 0 || col === 6,
      isToday: iso === todayIso
    });
  }
  return cells;
}

/**
 * Formats an ISO calendar date string for popover heading (e.g. "27 Dec" or "27 Dec 2027")
 * @param {string} isoDate
 * @param {number} [now]
 * @returns {string}
 */
function formatTaskCalendarDayHeading(isoDate, now) {
  var parsed = parseTaskPlainDate(isoDate);
  if (!parsed) return isoDate || '';
  var currentYear = parseInt(getTaskMalaysiaDay(typeof now === 'number' ? now : Date.now()).slice(0, 4), 10);
  var base = parsed.day + ' ' + TASK_CAL_MONTH_SHORT[parsed.month - 1];
  return parsed.year !== currentYear ? (base + ' ' + parsed.year) : base;
}

function wireTaskCalendarToolbarKeys(rootEl) {
  if (!rootEl || typeof HTMLElement === 'undefined' || ('focusGroup' in HTMLElement.prototype)) return;
  var bar = rootEl.querySelector('.task-cal-controls[role="toolbar"]');
  if (!bar || bar._rovingBound) return;
  bar._rovingBound = true;
  var items = Array.from(bar.querySelectorAll('button'));
  if (!items.length) return;
  items.forEach(function(btn, i) { btn.tabIndex = i === 0 ? 0 : -1; });
  bar.addEventListener('focusin', function(e) {
    if (items.indexOf(e.target) !== -1) {
      items.forEach(function(btn) { btn.tabIndex = btn === e.target ? 0 : -1; });
    }
  });
  bar.addEventListener('keydown', function(e) {
    var curIdx = items.indexOf(document.activeElement);
    if (curIdx === -1) return;
    var nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (curIdx + 1) % items.length;
    else if (e.key === 'ArrowLeft') nextIdx = (curIdx - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    if (nextIdx !== -1) {
      e.preventDefault();
      items[nextIdx].focus();
    }
  });
}

/**
 * Builds the Month or Year Task Calendar HTML for either a single Project or the All-Tasks overview.
 * @param {Array<Object>} tasksList
 * @param {{ context?: 'project'|'mytasks', projectName?: string, showProjectTag?: boolean, now?: number }} [options]
 * @returns {string}
 */
function buildTaskCalendarHtml(tasksList, options) {
  var opts = options || {};
  var context = opts.context === 'mytasks' ? 'mytasks' : 'project';
  var isAllTasks = context === 'mytasks';
  var showProjectTag = Boolean(opts.showProjectTag);
  var refNow = typeof opts.now === 'number' ? opts.now : Date.now();
  var todayIso = getTaskMalaysiaDay(refNow);
  var esc = typeof escapeHtml === 'function' ? escapeHtml : function(s) { return String(s || ''); };

  var tasksByDate = Object.create(null);
  var undatedTasks = [];

  (tasksList || []).forEach(function(t) {
    if (!t || !/^[\w-]+$/.test(String(t.id || '')) || _deletedTaskIds[String(t.id)]) return;
    _taskMap[t.id] = t;
    if (typeof window !== 'undefined') {
      window._taskMap = window._taskMap || {};
      window._taskMap[t.id] = t;
    }
    var pName = opts.projectName || getTaskProjectName(t) || 'General Project';
    var state = getTaskCalendarColorState(t, pName, refNow);
    var entry = { task: t, projectName: pName, state: state };
    var dueIso = getTaskDueDay(t.due_date);
    if (dueIso) {
      if (!tasksByDate[dueIso]) tasksByDate[dueIso] = [];
      tasksByDate[dueIso].push(entry);
    } else {
      undatedTasks.push(entry);
    }
  });

  Object.keys(tasksByDate).forEach(function(iso) {
    tasksByDate[iso].sort(function(a, b) {
      if (a.state.priority !== b.state.priority) return a.state.priority - b.state.priority;
      return String(a.task.title || '').localeCompare(String(b.task.title || ''));
    });
  });

  var isYearMode = _taskCalSubMode === 'year';
  var periodTitle = isYearMode
    ? String(_taskCalYear)
    : (TASK_CAL_MONTH_NAMES[_taskCalMonth] + ' ' + _taskCalYear);
  var prevAria = isYearMode ? 'Previous year' : 'Previous month';
  var nextAria = isYearMode ? 'Next year' : 'Next month';

  var html = '<div class="task-cal-shell" data-cal-context="' + context + '" data-cal-mode="' + (isYearMode ? 'year' : 'month') + '">'
    + '<div class="task-cal-header">'
    +   '<div class="task-cal-title-block">'
    +     '<h3 class="task-cal-period-title">' + esc(periodTitle) + '</h3>'
    +     '<div class="task-cal-legend" aria-label="Task due status color legend">'
    +       '<span class="task-cal-legend-item"><span class="task-cal-legend-swatch swatch-red" aria-hidden="true"></span><span>Overdue</span></span>'
    +       '<span class="task-cal-legend-item"><span class="task-cal-legend-swatch swatch-late" aria-hidden="true"></span><span>Completed Late</span></span>'
    +       '<span class="task-cal-legend-item"><span class="task-cal-legend-swatch swatch-yellow" aria-hidden="true"></span><span>Due Soon (≤2d)</span></span>'
    +       '<span class="task-cal-legend-item"><span class="task-cal-legend-swatch swatch-green" aria-hidden="true"></span><span>Completed</span></span>'
    +       '<span class="task-cal-legend-item"><span class="task-cal-legend-swatch swatch-gray" aria-hidden="true"></span><span>Upcoming</span></span>'
    +     '</div>'
    +   '</div>'
    +   '<div class="task-cal-controls" role="toolbar" focusgroup="toolbar wrap" aria-label="Calendar controls">'
    +     '<div class="task-cal-mode-switch" role="group" aria-label="Calendar view">'
    +       '<button type="button" class="task-cal-mode-btn' + (!isYearMode ? ' active' : '') + '" data-cal-submode="month" aria-pressed="' + String(!isYearMode) + '" onclick="setTaskCalendarSubMode(\'month\')">Month</button>'
    +       '<button type="button" class="task-cal-mode-btn' + (isYearMode ? ' active' : '') + '" data-cal-submode="year" aria-pressed="' + String(isYearMode) + '" onclick="setTaskCalendarSubMode(\'year\')">Year</button>'
    +     '</div>'
    +     '<span class="task-cal-toolbar-sep" role="separator" aria-orientation="vertical"></span>'
    +     '<div class="task-cal-nav-group" role="group" aria-label="Calendar navigation">'
    +       '<button type="button" class="task-cal-nav-btn" onclick="navigateTaskCalendar(-1)" aria-label="' + prevAria + '" title="' + prevAria + '">'
    +         '<svg class="ui-icon-xs" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>'
    +       '</button>'
    +       '<button type="button" class="task-cal-today-btn" onclick="jumpTaskCalendarToday()" title="Jump to today (' + todayIso + ')">Today</button>'
    +       '<button type="button" class="task-cal-nav-btn" onclick="navigateTaskCalendar(1)" aria-label="' + nextAria + '" title="' + nextAria + '">'
    +         '<svg class="ui-icon-xs" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>'
    +       '</button>'
    +     '</div>'
    +   '</div>'
    + '</div>';

  if (!isYearMode) {
    var cells = getTaskCalendarMonthGrid(_taskCalYear, _taskCalMonth, refNow);
    html += '<div class="task-cal-month-frame">'
      + '<div class="task-cal-weekdays" role="row">';
    TASK_CAL_WEEKDAYS.forEach(function(wd) {
      html += '<div class="task-cal-weekday" role="columnheader">' + wd + '</div>';
    });
    html += '</div><div class="task-cal-month-grid" role="grid" aria-label="' + esc(periodTitle) + ' task calendar">';

    cells.forEach(function(cell) {
      var dayEntries = tasksByDate[cell.iso] || [];
      var cellCls = 'task-cal-cell'
        + (cell.inMonth ? '' : ' is-outside')
        + (cell.isWeekend ? ' is-weekend' : '')
        + (cell.isToday ? ' is-today' : '');
      var dayPad = String(cell.day).padStart(2, '0');
      var maxVisible = 3;
      var visibleEntries = dayEntries.slice(0, maxVisible);
      var extraCount = dayEntries.length - visibleEntries.length;

      html += '<div class="' + cellCls + '" data-cal-date="' + cell.iso + '" role="gridcell" tabindex="0"'
        + (cell.isToday ? ' aria-current="date"' : '')
        + ' aria-label="' + esc(formatTaskCalendarDayHeading(cell.iso, refNow) + (cell.isToday ? ' (Today)' : '') + (dayEntries.length ? (', ' + dayEntries.length + ' task' + (dayEntries.length === 1 ? '' : 's')) : '')) + '"'
        + ' onclick="openTaskCalendarDayPopover(\'' + cell.iso + '\', \'' + context + '\', this, event)"'
        + ' onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openTaskCalendarDayPopover(\'' + cell.iso + '\', \'' + context + '\', this, event);}">'
        + '<div class="task-cal-cell-top">'
        +   '<div class="task-cal-day-wrap">'
        +     '<span class="task-cal-day-num' + (cell.isToday ? ' is-today' : '') + '">' + dayPad + '</span>'
        +     (cell.isToday ? '<span class="task-cal-today-chip">Today</span>' : '')
        +   '</div>'
        +   '<button type="button" class="task-cal-cell-add-btn" onclick="event.stopPropagation(); openCreateTaskFromCalendar(\'' + cell.iso + '\', ' + String(isAllTasks) + ')" title="Add task for ' + esc(formatTaskCalendarDayHeading(cell.iso, refNow)) + '" aria-label="Add task for ' + esc(formatTaskCalendarDayHeading(cell.iso, refNow)) + '">'
        +     '<svg class="ui-icon-xs" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
        +   '</button>'
        + '</div>'
        + '<div class="task-cal-pills">';

      visibleEntries.forEach(function(item) {
        var t = item.task;
        var st = item.state;
        var avatar = getAssigneeAvatarHtml(t.assignee_name, t.assignee_ic, 18);
        var safeTitle = esc(t.title || 'Untitled Task');
        var safeProj = esc(item.projectName || '');
        var safeAssignee = esc(t.assignee_name || 'Unassigned');
        var isCalSubtask = Boolean(t.parent_task_id);
        var calParentTitle = isCalSubtask ? esc(getTaskParentTitle(t)) : '';
        var pillTooltip = (isCalSubtask ? 'Subtask: ' : '') + (showProjectTag && safeProj ? ('[' + safeProj + '] ') : '') + safeTitle + (calParentTitle ? (' (From: ' + calParentTitle + ')') : '') + ' • ' + safeAssignee + ' • ' + st.label;

        html += '<button type="button" class="task-cal-pill ' + st.cls + (isCalSubtask ? ' is-subtask' : '') + '" data-task-id="' + esc(t.id) + '" data-cal-status="' + st.key + '" title="' + pillTooltip + '" aria-label="' + pillTooltip + '" onclick="event.stopPropagation(); openTaskDetail(this.getAttribute(\'data-task-id\'))">'
          +   '<span class="task-cal-pill-avatar">' + avatar + '</span>'
          +   '<span class="task-cal-pill-content">'
          +     '<span class="task-cal-pill-title">' + safeTitle + '</span>'
          +     (isCalSubtask ? '<span class="task-cal-subtask-tag">Subtask</span>' : '')
          +     (showProjectTag && safeProj ? ('<span class="task-cal-pill-proj">' + safeProj + '</span>') : '')
          +   '</span>'
          + '</button>';
      });

      if (extraCount > 0) {
        html += '<button type="button" class="task-cal-more-btn" onclick="event.stopPropagation(); openTaskCalendarDayPopover(\'' + cell.iso + '\', \'' + context + '\', this.closest(\'.task-cal-cell\'), event)">+' + extraCount + ' more</button>';
      }

      html += '</div></div>';
    });

    html += '</div></div>';
  } else {
    // Year View: 12 interactive mini-months with today highlight & status color dots
    html += '<div class="task-cal-year-grid">';
    for (var mIdx = 0; mIdx < 12; mIdx++) {
      var mCells = getTaskCalendarMonthGrid(_taskCalYear, mIdx, refNow);
      var monthPrefix = formatTaskCalIso(_taskCalYear, mIdx + 1, 1).slice(0, 7);
      var monthCount = 0;
      var hasRed = false;
      var hasLate = false;
      var hasYellow = false;
      var hasGreen = false;
      Object.keys(tasksByDate).forEach(function(iso) {
        if (iso.slice(0, 7) === monthPrefix) {
          var arr = tasksByDate[iso];
          monthCount += arr.length;
          arr.forEach(function(e) {
            if (e.state.key === 'overdue') hasRed = true;
            else if (e.state.key === 'late') hasLate = true;
            else if (e.state.key === 'near') hasYellow = true;
            else if (e.state.key === 'completed') hasGreen = true;
          });
        }
      });

      html += '<div class="task-cal-year-card" data-cal-year-month="' + monthPrefix + '">'
        + '<div class="task-cal-year-card-header">'
        +   '<button type="button" class="task-cal-year-month-btn" onclick="openTaskCalendarMonth(' + _taskCalYear + ', ' + mIdx + ')" title="Open ' + TASK_CAL_MONTH_NAMES[mIdx] + ' ' + _taskCalYear + '">'
        +     TASK_CAL_MONTH_NAMES[mIdx]
        +   '</button>'
        +   (monthCount > 0
          ? ('<span class="task-cal-year-count">'
              + (hasRed ? '<span class="task-cal-dot dot-red" aria-hidden="true"></span>' : '')
              + (hasLate ? '<span class="task-cal-dot dot-late" aria-hidden="true"></span>' : '')
              + (hasYellow ? '<span class="task-cal-dot dot-yellow" aria-hidden="true"></span>' : '')
              + (hasGreen ? '<span class="task-cal-dot dot-green" aria-hidden="true"></span>' : '')
              + '<span>' + monthCount + '</span></span>')
          : '')
        + '</div>'
        + '<div class="task-cal-year-weekdays">';
      TASK_CAL_WEEKDAYS_MINI.forEach(function(w) {
        html += '<span>' + w + '</span>';
      });
      html += '</div><div class="task-cal-year-days">';

      mCells.forEach(function(c) {
        var cEntries = tasksByDate[c.iso] || [];
        var uniqueColors = [];
        cEntries.forEach(function(e) {
          if (uniqueColors.indexOf(e.state.dotCls) === -1 && uniqueColors.length < 3) {
            uniqueColors.push(e.state.dotCls);
          }
        });
        var dCls = 'task-cal-year-day'
          + (c.inMonth ? '' : ' is-outside')
          + (c.isToday ? ' is-today' : '')
          + (cEntries.length ? ' has-tasks' : '');
        var dotsHtml = uniqueColors.length
          ? ('<span class="task-cal-year-dots">' + uniqueColors.map(function(dc) { return '<span class="task-cal-dot ' + dc + '" aria-hidden="true"></span>'; }).join('') + '</span>')
          : '';
        html += '<button type="button" class="' + dCls + '" data-cal-date="' + c.iso + '"'
          + (c.isToday ? ' aria-current="date"' : '')
          + ' aria-label="' + esc(formatTaskCalendarDayHeading(c.iso, refNow) + (c.isToday ? ' (Today)' : '') + (cEntries.length ? (', ' + cEntries.length + ' task' + (cEntries.length === 1 ? '' : 's')) : '')) + '"'
          + ' onclick="openTaskCalendarDayPopover(\'' + c.iso + '\', \'' + context + '\', this, event)">'
          +   '<span class="task-cal-year-day-num">' + c.day + '</span>'
          +   dotsHtml
          + '</button>';
      });

      html += '</div></div>';
    }
    html += '</div>';
  }

  if (undatedTasks.length > 0) {
    html += '<details class="task-cal-undated-strip">'
      + '<summary class="task-cal-undated-summary">'
      +   '<span>Unscheduled tasks (no due date)</span>'
      +   '<span class="task-cal-undated-count">' + undatedTasks.length + '</span>'
      + '</summary>'
      + '<div class="task-cal-undated-list">';
    undatedTasks.forEach(function(item) {
      var ut = item.task;
      var ust = item.state;
      var uAvatar = getAssigneeAvatarHtml(ut.assignee_name, ut.assignee_ic, 18);
      var uTitle = esc(ut.title || 'Untitled Task');
      var uProj = esc(item.projectName || '');
      var uIsSub = Boolean(ut.parent_task_id);
      var uParent = uIsSub ? esc(getTaskParentTitle(ut)) : '';
      html += '<button type="button" class="task-cal-pill ' + ust.cls + ' task-cal-undated-pill' + (uIsSub ? ' is-subtask' : '') + '" data-task-id="' + esc(ut.id) + '" data-cal-status="' + ust.key + '"' + (uParent ? (' title="Subtask of ' + uParent + '"') : '') + ' onclick="openTaskDetail(this.getAttribute(\'data-task-id\'))">'
        +   '<span class="task-cal-pill-avatar">' + uAvatar + '</span>'
        +   '<span class="task-cal-pill-content">'
        +     '<span class="task-cal-pill-title">' + uTitle + '</span>'
        +     (uIsSub ? '<span class="task-cal-subtask-tag">Subtask</span>' : '')
        +     (showProjectTag && uProj ? ('<span class="task-cal-pill-proj">' + uProj + '</span>') : '')
        +   '</span>'
        + '</button>';
    });
    html += '</div></details>';
  }

  html += '</div>';
  return html;
}

/**
 * Renders the Project Calendar View inside .tasks-board-calendar-view
 * @param {string} [projectName]
 */
function renderTasksCalendarView(projectName) {
  if (typeof document === 'undefined') return;
  var calView = document.querySelector('.tasks-board-calendar-view');
  if (!calView) return;

  if (_tasksViewMode === 'projects' || _tasksViewMode === 'mytasks' || _projectDisplayMode !== 'calendar') {
    setElementDisplayNone(calView);
    return;
  }

  var boardCol = document.getElementById('tasks-columns');
  if (boardCol) setElementDisplayNone(boardCol);
  var colTabs = document.getElementById('task-col-tabs');
  if (colTabs) setElementDisplayNone(colTabs);
  var listView = document.querySelector('.tasks-board-list-view');
  if (listView) setElementDisplayNone(listView);
  showElementDisplay(calView, 'block');

  var pName = projectName || _activeProject;
  if (!pName || pName.toLowerCase() === 'all tasks' || pName.toLowerCase() === 'all') {
    calView.innerHTML = '<div class="tasks-no-project-placeholder" style="padding:48px 20px;text-align:center;color:var(--text-muted);background:var(--bg-card-subtle);border:1px dashed var(--border-card);border-radius:var(--radius-lg);">Please select a project to view its calendar.</div>';
    return;
  }

  var tasks = deduplicateTasks(projectTaskRows()).filter(function(t) {
    if (!t || _deletedTaskIds[String(t.id)]) return false;
    var taskProj = (t.project_name && t.project_name.trim()) ? t.project_name.trim() : getTaskProjectName(t);
    return taskProj && taskProj.toLowerCase() === pName.toLowerCase();
  });

  if (_taskSearchQuery) {
    var q = _taskSearchQuery.toLowerCase();
    tasks = tasks.filter(function(t) {
      var titleMatch = t.title && t.title.toLowerCase().indexOf(q) !== -1;
      var assMatch = t.assignee_name && t.assignee_name.toLowerCase().indexOf(q) !== -1;
      var deptMatch = t.department && t.department.toLowerCase().indexOf(q) !== -1;
      var idMatch = t.id && String(t.id).toLowerCase().indexOf(q) !== -1;
      return titleMatch || assMatch || deptMatch || idMatch;
    });
  }

  calView.innerHTML = buildTaskCalendarHtml(tasks, {
    context: 'project',
    projectName: pName,
    showProjectTag: false
  });
  wireTaskCalendarToolbarKeys(calView);
}

function rerenderActiveTaskCalendar() {
  var pTasks = (typeof document !== 'undefined') ? document.getElementById('page-tasks') : null;
  var isTasksActive = !pTasks || pTasks.classList.contains('active') || (pTasks.style && pTasks.style.display !== 'none');
  if (!isTasksActive) return;
  if (_tasksViewMode === 'mytasks' && _myTasksDisplayMode === 'calendar') {
    renderMyTasksView(true);
  } else if (_tasksViewMode === 'board' && _projectDisplayMode === 'calendar') {
    renderTasksCalendarView(_activeProject);
  }
}

function setTaskCalendarSubMode(subMode) {
  _taskCalSubMode = (subMode === 'year') ? 'year' : 'month';
  closeTaskCalendarDayPopover();
  rerenderActiveTaskCalendar();
}

function navigateTaskCalendar(delta) {
  var step = Number(delta) || 0;
  if (!step) return;
  if (_taskCalSubMode === 'year') {
    _taskCalYear += step;
  } else {
    var total = (_taskCalYear * 12 + _taskCalMonth) + step;
    _taskCalYear = Math.floor(total / 12);
    _taskCalMonth = ((total % 12) + 12) % 12;
  }
  closeTaskCalendarDayPopover();
  rerenderActiveTaskCalendar();
}

function jumpTaskCalendarToday() {
  var todayIso = getTaskMalaysiaDay(Date.now());
  _taskCalYear = parseInt(todayIso.slice(0, 4), 10);
  _taskCalMonth = parseInt(todayIso.slice(5, 7), 10) - 1;
  closeTaskCalendarDayPopover();
  rerenderActiveTaskCalendar();
}

function openTaskCalendarMonth(year, month0Based) {
  var y = parseInt(year, 10);
  var m = parseInt(month0Based, 10);
  if (!isNaN(y)) _taskCalYear = y;
  if (!isNaN(m) && m >= 0 && m <= 11) _taskCalMonth = m;
  _taskCalSubMode = 'month';
  closeTaskCalendarDayPopover();
  rerenderActiveTaskCalendar();
}

function getCalendarPopoverTasksForDate(isoDate, context) {
  var list = [];
  if (context === 'mytasks') {
    list = getFilteredMyTasks().filtered;
  } else {
    var pName = _activeProject || '';
    list = deduplicateTasks(projectTaskRows()).filter(function(t) {
      if (!t || _deletedTaskIds[String(t.id)]) return false;
      var tp = (t.project_name && t.project_name.trim()) ? t.project_name.trim() : getTaskProjectName(t);
      return !pName || (tp && tp.toLowerCase() === pName.toLowerCase());
    });
    if (_taskSearchQuery) {
      var q = _taskSearchQuery.toLowerCase();
      list = list.filter(function(t) {
        return (t.title || '').toLowerCase().indexOf(q) !== -1
          || (t.assignee_name || '').toLowerCase().indexOf(q) !== -1
          || String(t.id || '').toLowerCase().indexOf(q) !== -1;
      });
    }
  }
  return list.filter(function(t) {
    return getTaskDueDay(t && t.due_date) === isoDate;
  }).map(function(t) {
    var pName = getTaskProjectName(t) || _activeProject || 'General Project';
    return {
      task: t,
      projectName: pName,
      state: getTaskCalendarColorState(t, pName)
    };
  }).sort(function(a, b) {
    if (a.state.priority !== b.state.priority) return a.state.priority - b.state.priority;
    return String(a.task.title || '').localeCompare(String(b.task.title || ''));
  });
}

function openTaskCalendarDayPopover(isoDate, context, anchorEl, evt) {
  if (evt && typeof evt.stopPropagation === 'function') evt.stopPropagation();
  if (typeof document === 'undefined' || !isoDate) return;
  var pop = document.querySelector('.task-cal-day-popover');
  if (!pop) return;

  var ctx = context === 'mytasks' ? 'mytasks' : 'project';
  var isAllTasks = ctx === 'mytasks';
  _taskCalPopoverDate = isoDate;
  _taskCalPopoverContext = ctx;
  _taskCalLastTrigger = anchorEl || null;

  var esc = typeof escapeHtml === 'function' ? escapeHtml : function(s) { return String(s || ''); };
  var todayIso = getTaskMalaysiaDay(Date.now());
  var isToday = isoDate === todayIso;
  var heading = formatTaskCalendarDayHeading(isoDate);
  var dayEntries = getCalendarPopoverTasksForDate(isoDate, ctx);

  var itemsHtml = '';
  if (dayEntries.length > 0) {
    itemsHtml = '<div class="task-cal-popover-list">';
    dayEntries.forEach(function(item) {
      var t = item.task;
      var st = item.state;
      var avatar = getAssigneeAvatarHtml(t.assignee_name, t.assignee_ic, 24);
      var safeTitle = esc(t.title || 'Untitled Task');
      var safeAssignee = esc(t.assignee_name || 'Unassigned');
      var safeProj = esc(item.projectName || '');
      var isPopSubtask = Boolean(t.parent_task_id);
      var popParentTitle = isPopSubtask ? esc(getTaskParentTitle(t)) : '';
      itemsHtml += '<button type="button" class="task-cal-popover-task ' + st.cls + (isPopSubtask ? ' is-subtask' : '') + '" data-task-id="' + esc(t.id) + '" data-cal-status="' + st.key + '" onclick="closeTaskCalendarDayPopover(); openTaskDetail(this.getAttribute(\'data-task-id\'))">'
        +   '<span class="task-cal-popover-avatar">' + avatar + '</span>'
        +   '<span class="task-cal-popover-task-info">'
        +     '<span class="task-cal-popover-task-title">' + safeTitle + (isPopSubtask ? ' <span class="task-subtask-pill task-subtask-pill-compact">Subtask</span>' : '') + '</span>'
        +     '<span class="task-cal-popover-task-meta">'
        +       '<span>' + safeAssignee + '</span>'
        +       (popParentTitle ? ('<span>·</span><span>↳ ' + popParentTitle + '</span>') : '')
        +       (isAllTasks && safeProj ? ('<span>·</span><span class="task-cal-popover-proj">' + safeProj + '</span>') : '')
        +       '<span>·</span>'
        +       '<span class="task-cal-popover-status">' + esc(st.label) + '</span>'
        +     '</span>'
        +   '</span>'
        + '</button>';
    });
    itemsHtml += '</div>';
  }

  pop.innerHTML = '<div class="task-cal-popover-header">'
    +   '<div class="task-cal-popover-date-wrap">'
    +     '<h4 class="task-cal-popover-date">' + esc(heading) + '</h4>'
    +     (isToday ? '<span class="task-cal-today-chip">Today</span>' : '')
    +   '</div>'
    +   '<button type="button" class="task-cal-popover-close" onclick="closeTaskCalendarDayPopover(true)" aria-label="Close day popover" title="Close (Esc)">'
    +     '<svg class="ui-icon-sm" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'
    +   '</button>'
    + '</div>'
    + itemsHtml
    + '<div class="task-cal-popover-footer">'
    +   '<button type="button" class="task-cal-popover-new-btn" onclick="openCreateTaskFromCalendar(\'' + esc(isoDate) + '\', ' + String(isAllTasks) + ')">'
    +     '<svg class="ui-icon-sm" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
    +     '<span>New task</span>'
    +   '</button>'
    + '</div>';

  pop.setAttribute('aria-label', 'Tasks for ' + heading);
  pop.style.display = 'block';

  // Position smoothly inside viewport near clicked cell (centered sheet on narrow mobile)
  var vw = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 1280;
  var vh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800;
  if (vw <= 640 || !anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') {
    pop.classList.add('is-centered');
    pop.style.top = '';
    pop.style.left = '';
  } else {
    pop.classList.remove('is-centered');
    var rect = anchorEl.getBoundingClientRect();
    var popRect = typeof pop.getBoundingClientRect === 'function' ? pop.getBoundingClientRect() : { width: 320, height: 180 };
    var popW = Math.min(popRect.width || 320, vw - 24);
    var popH = popRect.height || 180;
    var left = rect.left + (rect.width / 2) - (popW / 2);
    left = Math.max(12, Math.min(left, vw - popW - 12));
    var top = rect.top + 28;
    if (top + popH > vh - 16) {
      top = Math.max(12, rect.bottom - popH - 8);
    }
    if (top + popH > vh - 16) {
      top = Math.max(12, vh - popH - 16);
    }
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }

  var focusTarget = pop.querySelector('.task-cal-popover-new-btn') || pop.querySelector('.task-cal-popover-close');
  if (focusTarget && typeof focusTarget.focus === 'function') {
    focusTarget.focus({ preventScroll: true });
  }
}

function closeTaskCalendarDayPopover(restoreFocus) {
  if (typeof document === 'undefined') return;
  var pop = document.querySelector('.task-cal-day-popover');
  if (pop) {
    pop.style.display = 'none';
    pop.classList.remove('is-centered');
  }
  _taskCalPopoverDate = null;
  if (restoreFocus && _taskCalLastTrigger && typeof _taskCalLastTrigger.focus === 'function') {
    try { _taskCalLastTrigger.focus(); } catch (_) {}
  }
  _taskCalLastTrigger = null;
}

function openCreateTaskFromCalendar(isoDate, fromTasksView) {
  closeTaskCalendarDayPopover();
  openCreateTaskModal('todo', Boolean(fromTasksView), isoDate);
}

async function renderTasksBoard(deptOrProject, options) {
  if (typeof document === 'undefined') return;

  if (deptOrProject && deptOrProject !== 'all' && deptOrProject !== 'all tasks') {
    if (DEPT_CONFIG[deptOrProject]) {
      _activeProject = DEPT_CONFIG[deptOrProject].label;
    } else {
      _activeProject = deptOrProject;
    }
    _tasksViewMode = 'board';
  }

  if (_tasksViewMode === 'projects') {
    var boardColEl = document.getElementById('tasks-columns');
    if (boardColEl) {
      boardColEl.style.display = 'none';
      boardColEl.classList.add('hidden');
    }
    var calElP = document.querySelector('.tasks-board-calendar-view');
    if (calElP) setElementDisplayNone(calElP);
    syncTasksBoardViewportLock();
    return;
  }

  var boardCol   = document.getElementById('tasks-columns');
  var colTabs    = document.getElementById('task-col-tabs');
  var noProjEl   = document.querySelector('.tasks-no-project-placeholder');
  var projectTools = document.getElementById('project-board-tools');
  var listView   = document.querySelector('.tasks-board-list-view');
  var calView    = document.querySelector('.tasks-board-calendar-view');

  var hasActiveProject = !!(_activeProject && _activeProject.toLowerCase() !== 'all tasks' && _activeProject.toLowerCase() !== 'all');
  if (projectTools) projectTools.hidden = _tasksViewMode !== 'board' || !hasActiveProject;
  if (!hasActiveProject) {
    if (boardCol) {
      boardCol.style.display = 'none';
      boardCol.classList.add('hidden');
    }
    if (colTabs) colTabs.style.display = 'none';
    if (listView) setElementDisplayNone(listView);
    if (calView) setElementDisplayNone(calView);
    if (noProjEl) noProjEl.style.display = 'block';
    syncTasksBoardViewportLock();
    return;
  }

  syncProjectViewToggleButtons();

  if (_projectDisplayMode === 'list') {
    if (boardCol) setElementDisplayNone(boardCol);
    if (colTabs) setElementDisplayNone(colTabs);
    if (calView) setElementDisplayNone(calView);
    if (listView) showElementDisplay(listView, 'block');
  } else if (_projectDisplayMode === 'calendar') {
    if (boardCol) setElementDisplayNone(boardCol);
    if (colTabs) setElementDisplayNone(colTabs);
    if (listView) setElementDisplayNone(listView);
    if (calView) showElementDisplay(calView, 'block');
  } else {
    if (listView) setElementDisplayNone(listView);
    if (calView) setElementDisplayNone(calView);
    if (boardCol) showElementDisplay(boardCol, 'flex');
    if (colTabs) showElementDisplay(colTabs, (typeof window !== 'undefined' && window.innerWidth <= 768) ? 'flex' : 'none');
  }
  if (noProjEl) noProjEl.style.display = 'none';

  var breadcrumbCur = document.getElementById('tasks-dept-title');
  if (breadcrumbCur) {
    breadcrumbCur.textContent = _activeProject;
  }

  // 1. Instant synchronous render from local cache (< 2ms)
  renderActiveProjectSubView();
  syncTasksBoardViewportLock();

  // 2. Background fetch and refresh
  if (!(options && options.skipRemoteFetch)) {
    await fetchAllRemoteTasks(true);
  }
}

/**
 * Live re-renders the current Projects & Tasks view in real-time (Google Docs style)
 * @param {string} [affectedTaskId]
 */
function refreshCurrentTasksView(affectedTaskId) {
  if (typeof document === 'undefined') return;
  var pTasks = document.getElementById('page-tasks');
  var isTasksActive = pTasks && (pTasks.classList.contains('active') || (pTasks.style && pTasks.style.display !== 'none'));
  if (isTasksActive) {
    if (_tasksViewMode === 'mytasks') {
      var prContainerM = document.querySelector('.projects-container');
      if (prContainerM) setElementDisplayNone(prContainerM);
      if (typeof renderMyTasksView === 'function') renderMyTasksView();
    } else if (_tasksViewMode === 'board') {
      var prContainerB = document.querySelector('.projects-container');
      if (prContainerB) setElementDisplayNone(prContainerB);
      var bCol = document.getElementById('tasks-columns');
      var lView = document.querySelector('.tasks-board-list-view');
      var calV = document.querySelector('.tasks-board-calendar-view');
      var cTabs = document.getElementById('task-col-tabs');
      syncProjectViewToggleButtons();
      if (_projectDisplayMode === 'list') {
        if (bCol) setElementDisplayNone(bCol);
        if (cTabs) setElementDisplayNone(cTabs);
        if (calV) setElementDisplayNone(calV);
        if (lView) showElementDisplay(lView, 'block');
        if (typeof renderTasksListView === 'function') {
          renderTasksListView(_activeProject);
        }
      } else if (_projectDisplayMode === 'calendar') {
        if (bCol) setElementDisplayNone(bCol);
        if (cTabs) setElementDisplayNone(cTabs);
        if (lView) setElementDisplayNone(lView);
        if (calV) showElementDisplay(calV, 'block');
        if (typeof renderTasksCalendarView === 'function') {
          renderTasksCalendarView(_activeProject);
        }
      } else {
        if (lView) setElementDisplayNone(lView);
        if (calV) setElementDisplayNone(calV);
        if (bCol) showElementDisplay(bCol, 'flex');
        if (cTabs) showElementDisplay(cTabs, (typeof window !== 'undefined' && window.innerWidth <= 768) ? 'flex' : 'none');
        if (typeof renderColumnsFromTasks === 'function') {
          renderColumnsFromTasks(projectTaskRows());
        }
      }
    } else if (_tasksViewMode === 'projects') {
      var prContainer = document.querySelector('.projects-container');
      if (prContainer) showElementDisplay(prContainer, 'block');
      if (prContainer && typeof paintProjectsList === 'function') paintProjectsList(prContainer);
      var bColP = document.getElementById('tasks-columns');
      if (bColP) setElementDisplayNone(bColP);
      var lViewP = document.querySelector('.tasks-board-list-view');
      if (lViewP) setElementDisplayNone(lViewP);
      var calVP = document.querySelector('.tasks-board-calendar-view');
      if (calVP) setElementDisplayNone(calVP);
      var cTabsP = document.getElementById('task-col-tabs');
      if (cTabsP) setElementDisplayNone(cTabsP);
    }
    syncTasksBoardViewportLock();
  }

  var admOverlay = document.getElementById('admin-overlay');
  var admPanel = document.getElementById('admin-panel');
  var isAdmOpen = (admOverlay && admOverlay.style.display !== 'none') || (admPanel && admPanel.style.display !== 'none');
  var admTasksRenderer = (typeof window !== 'undefined' && typeof window.renderAdminTasks === 'function')
    ? window.renderAdminTasks
    : (typeof renderAdminTasks === 'function' ? renderAdminTasks : null);
  if (isAdmOpen && admTasksRenderer) {
    try { admTasksRenderer(_adminTaskFilter); } catch (_) {}
  }

  // Update open task detail modal in-place if viewing the affected task
  var activeModalId = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
  if (activeModalId && (!affectedTaskId || String(activeModalId) === String(affectedTaskId))) {
    var curT = (typeof window !== 'undefined' && window._taskMap && window._taskMap[activeModalId]) || _taskMap[activeModalId];
    if (!curT) curT = _allLoadedTasks.find(function(t) { return String(t.id) === String(activeModalId); });
    if (curT) {
      paintTaskBriefEditors(curT, false);
      paintTaskBriefProperties(curT);
    } else if (_deletedTaskIds[String(activeModalId)] || (_allLoadedTasks && _allLoadedTasks.length > 0)) {
      if (typeof closeTaskDetail === 'function') closeTaskDetail();
      if (typeof showToast === 'function') showToast('This task is no longer available.', 'info');
    }
  }
}

var TASK_BRIEF_FIELDS = ['title', 'description', 'status', 'priority', 'due_date', 'estimate', 'project_name',
  'assignee_name', 'assignee_ic', 'assignee_email', 'completed_at', 'updated_at', 'attachments', 'links', 'comments'];

function applyTaskBriefRow(row, baseline) {
  var id = row.id;
  var task = _taskMap[id] || _linkedSubtasks.get(String(id)) || _allLoadedTasks.find(function(t) { return String(t.id) === String(id); });
  if (!task) return false;
  var patch = {};
  TASK_BRIEF_FIELDS.forEach(function(field) {
    var equal = Array.isArray(row[field]) ? JSON.stringify(row[field]) === JSON.stringify(task[field]) : row[field] === task[field];
    if (Object.hasOwn(row, field) && !equal && (!baseline || baseline[field] === task[field])) {
      patch[field] = row[field];
    }
  });
  if (Object.hasOwn(patch, 'description') && !Object.hasOwn(row, 'estimate')) {
    patch.estimate = getTaskEstimate({ description: patch.description });
  }
  if (Object.hasOwn(patch, 'description') && !Object.hasOwn(row, 'project_name')) {
    patch.project_name = getTaskProjectName({ description: patch.description, department: task.department });
  }
  if (!Object.keys(patch).length) return true;
  Object.assign(task, patch);
  if (_taskMap[id]) Object.assign(_taskMap[id], patch);
  if (typeof window !== 'undefined' && window._taskMap && window._taskMap[id]) Object.assign(window._taskMap[id], patch);
  var loaded = _allLoadedTasks.find(function(t) { return String(t.id) === String(id); });
  if (loaded) Object.assign(loaded, patch);
  try { localStorage.setItem('bb_cached_tasks', JSON.stringify(_allLoadedTasks)); } catch (_) {}
  refreshCurrentTasksView(id);
  if (task.parent_task_id && String(_activeDetailTaskId) === String(id)) {
    if (Object.hasOwn(patch, 'attachments')) renderTaskAttachments(id);
    if (Object.hasOwn(patch, 'links')) renderTaskLinks(id);
    if (Object.hasOwn(patch, 'comments')) renderTaskComments(id);
  }
  if (typeof syncTaskNotifications === 'function' && Object.keys(patch).some(function(field) { return field !== 'updated_at'; })) {
    syncTaskNotifications(_allLoadedTasks);
  }
  return true;
}

function refreshTaskBriefRow(id, followup) {
  var task = _taskMap[id] || _linkedSubtasks.get(String(id)) || _allLoadedTasks.find(function(t) { return String(t.id) === String(id); });
  var client = getSupaClient();
  if (!task || String(id).startsWith('temp_') || !client || typeof client.get !== 'function') return Promise.resolve();
  var key = String(id);
  var pending = _taskBriefReads.get(key);
  if (pending) {
    pending.again ||= !!followup;
    return pending.promise;
  }
  var read = { again: false };
  var baseline = Object.assign({}, task);
  var owner = task.parent_task_id ? syncLinkedSubtaskOwner() : null;
  read.promise = Promise.resolve().then(function() {
    if (legacySubtaskRoute(id)) {
      return readTaskChecklist(client, task.parent_task_id).then(function(items) {
        if (!owner || syncLinkedSubtaskOwner() !== owner) return [];
        var parent = _taskMap[task.parent_task_id];
        var index = items.findIndex(function(item) { return item?.id === task.legacy_id; });
        if (!parent || index < 0) throw Object.assign(new Error('Subtask unavailable'), { status: 404 });
        return [legacySubtaskFromChecklist(parent, items[index], index)];
      });
    }
    if (task.parent_task_id) {
      return window.PortalWebPush.taskRequest('task_brief', { id: String(id) }).then(function(result) {
        if (!owner || syncLinkedSubtaskOwner() !== owner || String(result?.task?.id) !== String(id)) return [];
        if (result.parent?.id) _taskMap[result.parent.id] = result.parent;
        return [result.task];
      });
    }
    return client.get('bb_tasks?id=eq.' + encodeURIComponent(id) + '&limit=1', { cache: false });
  }).then(function(rows) {
    if (Array.isArray(rows) && rows[0]) applyTaskBriefRow(rows[0], baseline);
  }).catch(function(error) {
    if (owner && syncLinkedSubtaskOwner() === owner && [401, 403, 404].includes(error.status)) {
      _linkedSubtasks.delete(String(id));
      _legacySubtasks.delete(String(id));
      delete _taskMap[id];
      if (String(_activeDetailTaskId) === key) {
        closeTaskDetail();
        if (typeof showToast === 'function') showToast('This task is no longer available.', 'info');
      }
      paintLinkedSubtaskLists();
    }
  }).finally(function() {
    _taskBriefReads.delete(key);
    if (read.again) refreshTaskBriefRow(id);
  });
  _taskBriefReads.set(key, read);
  return read.promise;
}

function refreshTaskBriefSections(id) {
  var taskId = String(id || '');
  if (_taskMap[taskId]?.parent_task_id) return Promise.resolve();
  var client = getSupaClient();
  if (!taskId || taskId.startsWith('temp_') || !client || typeof client.get !== 'function') return Promise.resolve();
  var pending = _taskBriefSectionReads.get(taskId);
  if (pending) return pending;

  var sections = [
    ['comments', _taskCommentsMap, fetchRemoteTaskComments],
    ['attachments', _taskAttachmentsMap, fetchRemoteTaskAttachments],
    ['subtasks', _taskSubtasksMap, fetchRemoteTaskSubtasks],
    ['links', _taskLinksMap, fetchRemoteTaskLinks]
  ].map(function([section, cache, apply]) {
    return { key: 'bb_task_' + section + '_' + taskId, cache: cache, original: cache[taskId], apply: apply };
  });
  var keys = sections.map(function(section) { return encodeURIComponent(section.key); }).join(',');
  var read = Promise.resolve().then(function() {
    return client.get('bb_config?key=in.(' + keys + ')&select=key,value', { cache: false });
  }).then(function(rows) {
    if (!Array.isArray(rows)) return;
    var byKey = new Map(rows.map(function(row) { return [row.key, row]; }));
    return Promise.all(sections.map(function(section) {
      if (section.cache[taskId] !== section.original || !byKey.has(section.key)) return;
      return section.apply(taskId, [byKey.get(section.key)]);
    }));
  }).catch(function() {}).finally(function() { _taskBriefSectionReads.delete(taskId); });
  _taskBriefSectionReads.set(taskId, read);
  return read;
}

var _lastTaskBriefPollAt = 0;

function refreshVisibleTaskBrief(fromPoll) {
  var id = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
  if (!id || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
  if (fromPoll === true) {
    var wsLive = Boolean(typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.isConnected === 'function' && window.PortalRealtime.isConnected());
    if (wsLive && (Date.now() - _lastTaskBriefPollAt < 20000)) return;
  }
  _lastTaskBriefPollAt = Date.now();
  return Promise.all([refreshTaskBriefRow(id), refreshTaskBriefSections(id)]);
}

/**
 * Fetches all tasks from Supabase and synchronizes in-memory collection
 * @param {boolean} [andRerender]
 */
var _fetchAllRemoteTasksSeq = 0;

async function fetchAllRemoteTasks(andRerender, options) {
  var client = getSupaClient();
  if (!client) return _allLoadedTasks;
  var reqSeq = ++_fetchAllRemoteTasksSeq;
  var reqOwner = (typeof sessionGet === 'function') ? String(sessionGet('ic') || sessionGet('email') || '') : '';
  try {
    var reqOpts = (options && options.cache === false) ? { cache: false } : undefined;
    var tasks = [];
    var pageSize = 1000;
    var offset = 0;
    var prevSignature = '';
    while (true) {
      var page = await client.get('bb_tasks?order=created_at.asc&limit=' + pageSize + '&offset=' + offset, reqOpts);
      if (!Array.isArray(page)) {
        tasks = page;
        break;
      }
      if (!page.length) break;
      var sig = page.map(function(t) { return t && (t.id || ''); }).join(',');
      if (offset > 0 && sig && sig === prevSignature) break;
      prevSignature = sig;
      tasks = tasks.concat(page);
      if (page.length < pageSize) break;
      offset += pageSize;
    }
    if (reqSeq !== _fetchAllRemoteTasksSeq) return _allLoadedTasks;
    if (typeof sessionGet === 'function' && String(sessionGet('ic') || sessionGet('email') || '') !== reqOwner) return _allLoadedTasks;
    if (Array.isArray(tasks)) {
      tasks = tasks.filter(function(t) { return t && !_deletedTaskIds[String(t.id)]; });
      var protectedId = (typeof window !== 'undefined' && window._deepLinkTaskGuard && window._deepLinkTaskGuard.expiresAt > Date.now())
        ? String(window._deepLinkTaskGuard.id || '')
        : '';
      if (protectedId && !_deletedTaskIds[protectedId] && !tasks.some(function(r) { return r && String(r.id) === protectedId; })) {
        var preserved = (typeof window !== 'undefined' && window._taskMap && window._taskMap[protectedId])
          || _taskMap[protectedId]
          || _allLoadedTasks.find(function(t) { return t && String(t.id) === protectedId; });
        if (preserved) tasks.push(preserved);
      }
      var pendingTemp = _allLoadedTasks.filter(function(t) {
        if (!t || !String(t.id).startsWith('temp_') || _deletedTaskIds[String(t.id)]) return false;
        var tKey = String(t.title || '').trim().toLowerCase();
        var tProj = (t.project_name || getTaskProjectName(t) || '').trim().toLowerCase();
        return !tasks.some(function(r) {
          if (!r || !r.title) return false;
          var rKey = String(r.title).trim().toLowerCase();
          var rProj = (r.project_name || getTaskProjectName(r) || '').trim().toLowerCase();
          return rKey === tKey && (!tProj || !rProj || rProj === tProj);
        });
      });
      _allLoadedTasks = deduplicateTasks(tasks.concat(pendingTemp));
      _taskMap = Object.fromEntries(syncLinkedSubtaskOwner() ? [..._linkedSubtasks, ..._legacySubtasks] : []);
      _allLoadedTasks.forEach(function(t) {
        _taskMap[t.id] = t;
        if (!t.estimate) {
          t.estimate = getTaskEstimate(t);
        }
        if (!t.creator_name) {
          t.creator_name = getTaskCreatorName(t);
        }
        var p = getTaskProjectName(t);
        if (p && p !== 'General Project' && !p.toLowerCase().includes('sprint') && _companyProjects.indexOf(p) === -1) {
          _companyProjects.push(p);
        }
      });
      if (typeof window !== 'undefined') window._taskMap = _taskMap;
      try { if (typeof localStorage !== 'undefined') localStorage.setItem('bb_cached_tasks', JSON.stringify(_allLoadedTasks)); } catch (_) {}
      if (!_taskBriefServiceEnabled) hydrateLegacySubtasksFromChecklists();

      // Batch prefetch of task details (attachments, subtasks, links, comments)
      fetchAllRemoteTaskDetails().catch(function() {});

      if (andRerender && typeof document !== 'undefined') {
        refreshCurrentTasksView();
      }
      fetchDepartmentMembers().catch(function() {});
      if (typeof syncTaskNotifications === 'function') {
        syncTaskNotifications(_allLoadedTasks, options?.notificationSilent);
      } else if (typeof window !== 'undefined' && typeof window.syncTaskNotifications === 'function') {
        window.syncTaskNotifications(_allLoadedTasks, options?.notificationSilent);
      }
    }
  } catch (e) {
    console.warn('fetchAllRemoteTasks error:', e);
  }
  return _allLoadedTasks;
}

/**
 * Initializes HTML5 Drag and Drop across Kanban task cards and columns
 */
function setupKanbanDragAndDrop() {
  if (typeof document === 'undefined') return;

  var cards = document.querySelectorAll('.task-card[draggable="true"]');
  cards.forEach(function(card) {
    if (card._dragBound) return;
    card._dragBound = true;
    card.addEventListener('dragstart', function(e) {
      var tid = card.getAttribute('data-task-id') || card.getAttribute('data-drag-tid');
      _draggedTaskId = tid;
      if (e.dataTransfer) {
        e.dataTransfer.setData('text/plain', tid);
        e.dataTransfer.effectAllowed = 'move';
      }
      card.classList.add('dragging');
    });

    card.addEventListener('dragend', function() {
      card.classList.remove('dragging');
      _justDragged = true;
      _draggedTaskId = null;
      setTimeout(function() { _justDragged = false; }, 150);
      document.querySelectorAll('.task-col').forEach(function(col) {
        col.classList.remove('drag-over');
      });
    });
  });

  var columns = document.querySelectorAll('.task-col[data-col-status]');
  columns.forEach(function(col) {
    if (col._dragBound) return;
    col._dragBound = true;

    col.addEventListener('dragover', function(e) {
      if (!_draggedTaskId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      col.classList.add('drag-over');
    });

    col.addEventListener('dragleave', function(e) {
      if (e.relatedTarget && col.contains(e.relatedTarget)) return;
      col.classList.remove('drag-over');
    });

    col.addEventListener('drop', function(e) {
      e.preventDefault();
      col.classList.remove('drag-over');
      var tid = _draggedTaskId;
      if (!tid) return;

      var targetStatus = col.getAttribute('data-col-status');
      memberUpdateTaskStatus(tid, targetStatus, _currentDeptFilter);
    });
  });

  var headers = document.querySelectorAll('.task-col-header[data-header-status]');
  headers.forEach(function(header) {
    if (header._hdrDragBound) return;
    header._hdrDragBound = true;
    header.setAttribute('draggable', 'true');
    header.addEventListener('dragstart', function(e) {
      var sId = header.getAttribute('data-header-status');
      if (e.dataTransfer) {
        e.dataTransfer.setData('text/status-id', sId);
        e.dataTransfer.effectAllowed = 'move';
      }
    });
    header.addEventListener('dragover', function(e) {
      if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).indexOf('text/status-id') !== -1) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      }
    });
    header.addEventListener('drop', function(e) {
      var srcId = e.dataTransfer ? e.dataTransfer.getData('text/status-id') : null;
      if (!srcId) return;
      e.preventDefault();
      var targetId = header.getAttribute('data-header-status');
      if (!targetId || srcId === targetId) return;
      var statuses = getProjectStatuses(_activeProject);
      var fromIdx = statuses.findIndex(function(s) { return s.id.toLowerCase() === srcId.toLowerCase(); });
      var toIdx = statuses.findIndex(function(s) { return s.id.toLowerCase() === targetId.toLowerCase(); });
      if (fromIdx !== -1 && toIdx !== -1) {
        reorderProjectStatuses(fromIdx, toIdx);
      }
    });
  });
}

/**
 * Computes filtered tasks, project/assignee catalogs, and overview metrics for the all-projects Tasks section.
 * @returns {{ filtered: Array<Object>, taskProjectsMap: Object, assigneesList: Array<string>, stats: { total: number, overdue: number, near: number, completed: number } }}
 */
function getFilteredMyTasks() {
  var myIc = (typeof sessionGet === 'function') ? (sessionGet('ic') || '') : '';
  var myName = (typeof sessionGet === 'function') ? (sessionGet('name') || '') : '';
  if (!myName && typeof document !== 'undefined') {
    var sbName = document.getElementById('sidebar-user-name');
    if (sbName && sbName.textContent && sbName.textContent.trim() !== 'Member' && sbName.textContent.trim() !== 'Guest Member') {
      myName = sbName.textContent.trim();
    }
  }
  if (!myName && typeof localStorage !== 'undefined') {
    try {
      var sess = JSON.parse(localStorage.getItem('bb_session') || '{}');
      if (sess && sess.name) myName = sess.name;
    } catch (_) {}
  }
  var myEmail = (typeof sessionGet === 'function') ? (sessionGet('email') || '') : '';

  function isAssignedToUser(t) {
    var aName = (t.assignee_name || '').trim().toLowerCase();
    var aIc = (t.assignee_ic || '').trim().toLowerCase();
    var sName = myName.trim().toLowerCase();
    var sIc = myIc.trim().toLowerCase();
    var sEmail = myEmail.trim().toLowerCase();

    if (aName && sName) {
      if (aName === sName || aName.indexOf(sName) !== -1 || sName.indexOf(aName) !== -1) return true;
    }
    if (aIc && sIc && aIc === sIc) return true;
    if (aIc && sEmail && aIc === sEmail) return true;
    return false;
  }

  var allClean = deduplicateTasks(_allLoadedTasks).concat(availableLinkedSubtasks()).filter(function(t) {
    return t && !_deletedTaskIds[String(t.id)] && (!t.parent_task_id || !_deletedTaskIds[String(t.parent_task_id)]);
  });

  var taskProjectsMap = { 'all': 'All Projects' };
  var assigneesSet = Object.create(null);
  allClean.forEach(function(t) {
    var p = getTaskProjectName(t);
    if (p && !p.toLowerCase().includes('sprint') && p !== 'General Project') {
      taskProjectsMap[p] = p;
    }
    if (t.assignee_name && t.assignee_name.trim()) {
      assigneesSet[t.assignee_name.trim()] = true;
    }
  });
  _companyProjects.forEach(function(p) {
    if (p && !p.toLowerCase().includes('sprint') && p !== 'General Project') {
      taskProjectsMap[p] = p;
    }
  });
  var assigneesList = Object.keys(assigneesSet).sort();

  var filtered = allClean.filter(function(t) {
    var proj = getTaskProjectName(t) || 'General Project';

    // 1. Assignment Scope filter
    if (_myTasksScopeFilter === 'me') {
      if (!isAssignedToUser(t)) return false;
    }

    // 2. Assignee filter
    if (_myTasksAssigneeFilter && _myTasksAssigneeFilter !== 'all') {
      var aName = (t.assignee_name || '').trim().toLowerCase();
      var aIc = (t.assignee_ic || '').trim().toLowerCase();
      if (_myTasksAssigneeFilter === '__unassigned__') {
        if (aName || aIc) return false;
      } else if (aName !== _myTasksAssigneeFilter.toLowerCase()) {
        return false;
      }
    }

    // 3. Status filter ('open' | 'completed' | 'overdue' | 'late' | 'near' | 'all')
    var isDone = isTaskCompleted(t, proj);
    if (_myTasksStatusFilter === 'open' && isDone) return false;
    if (_myTasksStatusFilter === 'completed' && !isDone) return false;
    if (_myTasksStatusFilter === 'overdue') {
      var calOver = getTaskCalendarColorState(t, proj);
      if (calOver.key !== 'overdue') return false;
    }
    if (_myTasksStatusFilter === 'late') {
      var calLate = getTaskCalendarColorState(t, proj);
      if (calLate.key !== 'late') return false;
    }
    if (_myTasksStatusFilter === 'near') {
      var calNear = getTaskCalendarColorState(t, proj);
      if (calNear.key !== 'near') return false;
    }

    // 4. Project filter
    if (_myTasksProjectFilter && _myTasksProjectFilter !== 'all') {
      if (proj.toLowerCase() !== _myTasksProjectFilter.toLowerCase()) return false;
    }

    // 5. Search query
    if (_taskSearchQuery) {
      var q = _taskSearchQuery.toLowerCase();
      var matchTitle  = (t.title || '').toLowerCase().indexOf(q) !== -1;
      var matchDesc   = (t.description || '').toLowerCase().indexOf(q) !== -1;
      var matchId     = String(t.id || '').toLowerCase().indexOf(q) !== -1 || formatTaskId(t, 0).toLowerCase().indexOf(q) !== -1;
      var matchProj   = proj.toLowerCase().indexOf(q) !== -1;
      var matchAsg    = (t.assignee_name || '').toLowerCase().indexOf(q) !== -1;
      var matchSub    = Boolean(t.parent_task_id) && ('subtask'.indexOf(q) !== -1 || getTaskParentTitle(t).toLowerCase().indexOf(q) !== -1);
      if (!matchTitle && !matchDesc && !matchId && !matchProj && !matchAsg && !matchSub) return false;
    }

    return true;
  });

  var stats = { total: filtered.length, overdue: 0, late: 0, near: 0, completed: 0 };
  filtered.forEach(function(t) {
    var proj = getTaskProjectName(t) || 'General Project';
    var cs = getTaskCalendarColorState(t, proj);
    if (cs.key === 'overdue') stats.overdue++;
    else if (cs.key === 'late') stats.late++;
    else if (cs.key === 'near') stats.near++;
    else if (cs.key === 'completed') stats.completed++;
  });

  return {
    filtered: filtered,
    taskProjectsMap: taskProjectsMap,
    assigneesList: assigneesList,
    stats: stats
  };
}

function handleMyTasksSearchInput(val) {
  _taskSearchQuery = val || '';
  filterMyTasksList(_taskSearchQuery);
}

function filterMyTasksList(query) {
  _taskSearchQuery = query || '';
  var q = (_taskSearchQuery || '').toLowerCase().trim();
  if (_myTasksDisplayMode !== 'list') {
    var bodyOnlyTarget = document.querySelector('.my-tasks-view-body');
    if (bodyOnlyTarget) {
      renderMyTasksView(true);
      return;
    }
    renderMyTasksView();
    return;
  }
  var rows = document.querySelectorAll('.my-tasks-table-row');
  var card = document.querySelector('.my-tasks-table-card');
  if (rows.length && card) {
    var visibleCount = 0;
    rows.forEach(function(row) {
      var txt = row.textContent.toLowerCase();
      var matches = (!q || txt.indexOf(q) !== -1);
      row.style.display = matches ? '' : 'none';
      if (matches) visibleCount++;
    });
    var emptyEl = card.querySelector('.my-tasks-empty-search');
    var tableContainer = card.querySelector('.my-tasks-table-container');
    if (visibleCount === 0 && q) {
      if (!emptyEl) {
        emptyEl = document.createElement('div');
        emptyEl.className = 'my-tasks-empty-search';
        emptyEl.style.cssText = 'padding:36px 16px;text-align:center;color:var(--text-muted);font-size:13px;';
        card.appendChild(emptyEl);
      }
      emptyEl.textContent = 'No tasks match "' + query + '"';
      emptyEl.style.display = 'block';
      if (tableContainer) tableContainer.style.display = 'none';
    } else {
      if (emptyEl) emptyEl.style.display = 'none';
      if (tableContainer) tableContainer.style.display = 'block';
    }
  } else {
    renderMyTasksView();
  }
}

/**
 * Switches the all-projects Tasks section between Board View, List View, and Calendar View.
 * @param {"board"|"list"|"calendar"} mode
 */
function setMyTasksDisplayMode(mode) {
  var prevDisplayMode = _myTasksDisplayMode;
  _myTasksDisplayMode = (mode === 'board' || mode === 'calendar') ? mode : 'list';
  if (prevDisplayMode !== _myTasksDisplayMode || _myTasksDisplayMode !== 'calendar') {
    resetTaskCalendarToToday();
  }
  closeTaskCalendarDayPopover();
  renderMyTasksView();
}

/**
 * Numeric rank for task priorities (higher number = higher priority).
 * @param {string} priority
 * @returns {number}
 */
function getTaskPriorityRank(priority) {
  var p = String(priority || 'medium').trim().toLowerCase();
  if (p === 'urgent') return 4;
  if (p === 'high') return 3;
  if (p === 'low') return 1;
  return 2;
}

/**
 * UTC midnight timestamp (ms) for a task's YYYY-MM-DD due date, or null if undated.
 * @param {Object} task
 * @returns {number|null}
 */
function getTaskDueTimestamp(task) {
  var day = getTaskDueDay(task && task.due_date);
  if (!day) return null;
  var ts = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(ts) ? ts : null;
}

/**
 * Computes the next 3-state sort cycle for Priority or Due Date headers.
 * - Priority: default (null) -> highest first ('desc', ^) -> lowest first ('asc', v) -> default (null)
 * - Due Date: default (null) -> closest/most upcoming first ('asc', ^) -> latest/furthest first ('desc', v) -> default (null)
 * @param {string|null} currentBy
 * @param {string|null} currentDir
 * @param {string} targetField
 * @returns {{ sortBy: string|null, sortDir: string|null }}
 */
function getNextTaskListSortState(currentBy, currentDir, targetField) {
  if (targetField === 'priority') {
    if (currentBy !== 'priority' || !currentDir) {
      return { sortBy: 'priority', sortDir: 'desc' };
    }
    if (currentDir === 'desc') {
      return { sortBy: 'priority', sortDir: 'asc' };
    }
    return { sortBy: null, sortDir: null };
  }
  if (targetField === 'due') {
    if (currentBy !== 'due' || !currentDir) {
      return { sortBy: 'due', sortDir: 'asc' };
    }
    if (currentDir === 'asc') {
      return { sortBy: 'due', sortDir: 'desc' };
    }
    return { sortBy: null, sortDir: null };
  }
  return { sortBy: null, sortDir: null };
}

/**
 * Comparator used for both task entries and live table rows.
 * Undated tasks always remain at the bottom when sorting by due date.
 * @param {{ defaultIdx: number, prioRank: number, dueTs: number|null }} a
 * @param {{ defaultIdx: number, prioRank: number, dueTs: number|null }} b
 * @param {string|null} sortBy
 * @param {string|null} sortDir
 * @returns {number}
 */
function compareTaskSortKeys(a, b, sortBy, sortDir) {
  if (!sortBy || !sortDir) {
    return a.defaultIdx - b.defaultIdx;
  }
  if (sortBy === 'priority') {
    if (a.prioRank !== b.prioRank) {
      return sortDir === 'desc' ? (b.prioRank - a.prioRank) : (a.prioRank - b.prioRank);
    }
    return a.defaultIdx - b.defaultIdx;
  }
  if (sortBy === 'due') {
    var aHasDue = a.dueTs !== null;
    var bHasDue = b.dueTs !== null;
    if (!aHasDue && !bHasDue) return a.defaultIdx - b.defaultIdx;
    if (!aHasDue) return 1;
    if (!bHasDue) return -1;
    if (a.dueTs !== b.dueTs) {
      return sortDir === 'asc' ? (a.dueTs - b.dueTs) : (b.dueTs - a.dueTs);
    }
    return a.defaultIdx - b.defaultIdx;
  }
  return a.defaultIdx - b.defaultIdx;
}

/**
 * Returns task entries paired with their original default index, sorted by the active column.
 * @param {Array<Object>} tasks
 * @param {string|null} sortBy
 * @param {string|null} sortDir
 * @returns {Array<{ task: Object, defaultIdx: number, prioRank: number, dueTs: number|null }>}
 */
function sortTaskEntriesForList(tasks, sortBy, sortDir) {
  var entries = (tasks || []).map(function(t, idx) {
    return {
      task: t,
      defaultIdx: idx,
      prioRank: getTaskPriorityRank(t && t.priority),
      dueTs: getTaskDueTimestamp(t)
    };
  });
  if (!sortBy || !sortDir) return entries;
  return entries.sort(function(a, b) {
    return compareTaskSortKeys(a, b, sortBy, sortDir);
  });
}

/**
 * Pure helper returning a sorted shallow copy of tasks without mutating input.
 * @param {Array<Object>} tasks
 * @param {string|null} sortBy
 * @param {string|null} sortDir
 * @returns {Array<Object>}
 */
function sortTasksForList(tasks, sortBy, sortDir) {
  return sortTaskEntriesForList(tasks, sortBy, sortDir).map(function(entry) {
    return entry.task;
  });
}

/**
 * Builds an accessible sortable <th> containing a full-cell <button> wired via invoker commands.
 * Visual sort icons (↑↓ / ^ / v) are driven purely by th[aria-sort] in CSS.
 */
function buildTaskSortHeaderHtml(colClass, sortField, label, activeSortBy, activeSortDir, tableId, extraAttrs) {
  var esc = typeof escapeHtml === 'function' ? escapeHtml : function(s) { return String(s || ''); };
  var ariaSortAttr = '';
  if (activeSortBy === sortField && (activeSortDir === 'asc' || activeSortDir === 'desc')) {
    ariaSortAttr = ' aria-sort="' + (activeSortDir === 'asc' ? 'ascending' : 'descending') + '"';
  }
  var attrs = extraAttrs || '';
  return '<th scope="col" class="' + esc(colClass) + ' task-sortable-th" data-sort-field="' + esc(sortField) + '"' + ariaSortAttr + attrs + '>'
    + '<button type="button" class="task-sort-btn" data-no-debounce commandfor="' + esc(tableId) + '" command="--sort" data-sort-field="' + esc(sortField) + '" aria-description="Sortable">'
    +   '<span class="task-sort-label">' + esc(label) + '</span>'
    +   '<span class="task-sort-icon" aria-hidden="true">'
    +     '<svg class="task-sort-svg task-sort-icon-none" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13V3M5 3L2.5 5.5M5 3L7.5 5.5"/><path d="M11 3v10M11 13l-2.5-2.5M11 13l2.5-2.5"/></svg>'
    +     '<svg class="task-sort-svg task-sort-icon-up" width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 10 8 6 12 10"/></svg>'
    +     '<svg class="task-sort-svg task-sort-icon-down" width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 10 12 6"/></svg>'
    +   '</span>'
    + '</button>'
    + '</th>';
}

/**
 * Reorders existing <tr> elements in place inside <tbody> without rebuilding DOM nodes.
 * Uses moveBefore() when supported with append() fallback.
 */
function reorderTableRows(tbody, orderedRows) {
  if (!tbody || !orderedRows || !orderedRows.length) return;
  var useMoveBefore = typeof Element !== 'undefined' &&
    Element.prototype &&
    Object.hasOwn(Element.prototype, 'moveBefore') &&
    typeof tbody.moveBefore === 'function';
  orderedRows.forEach(function(row) {
    if (useMoveBefore) {
      tbody.moveBefore(row, null);
    } else if (typeof tbody.append === 'function') {
      tbody.append(row);
    } else if (typeof tbody.appendChild === 'function') {
      tbody.appendChild(row);
    }
  });
}

function getTaskSortStatusMessage(sortBy, sortDir, count) {
  var unit = count === 1 ? 'task' : 'tasks';
  if (!sortBy || !sortDir) {
    return 'Default task order restored, ' + count + ' ' + unit;
  }
  if (sortBy === 'priority') {
    return 'Sorted by Priority, ' + (sortDir === 'desc' ? 'highest to lowest' : 'lowest to highest') + ', ' + count + ' ' + unit;
  }
  if (sortBy === 'due') {
    return 'Sorted by Due Date, ' + (sortDir === 'asc' ? 'closest first' : 'furthest first') + ', ' + count + ' ' + unit;
  }
  return 'Default task order restored, ' + count + ' ' + unit;
}

/**
 * Applies sort state in-place to an existing task <table> (updating th[aria-sort] and moving <tr> nodes).
 * @param {HTMLTableElement} table
 * @param {string|null} sortBy
 * @param {string|null} sortDir
 * @returns {number} Number of sortable rows in the table
 */
function applyTaskTableDomSort(table, sortBy, sortDir) {
  if (!table || typeof table.querySelectorAll !== 'function') return 0;

  var headers = table.querySelectorAll('thead th.task-sortable-th');
  headers.forEach(function(th) {
    var field = th.getAttribute('data-sort-field');
    if (sortBy && sortDir && field === sortBy) {
      th.setAttribute('aria-sort', sortDir === 'asc' ? 'ascending' : 'descending');
    } else {
      th.removeAttribute('aria-sort');
    }
  });

  var tbody = (table.tBodies && table.tBodies[0]) || table.querySelector('tbody');
  if (!tbody) return 0;

  var rows = Array.prototype.slice.call(tbody.querySelectorAll('tr[data-sort-index]'));
  if (!rows.length) return 0;

  var keyed = rows.map(function(row) {
    var idxVal = parseInt(row.getAttribute('data-sort-index'), 10);
    var prioVal = parseInt(row.getAttribute('data-sort-priority'), 10);
    var dueRaw = row.getAttribute('data-sort-due');
    var dueVal = (dueRaw !== null && dueRaw !== '') ? Number(dueRaw) : null;
    return {
      row: row,
      defaultIdx: Number.isFinite(idxVal) ? idxVal : 0,
      prioRank: Number.isFinite(prioVal) ? prioVal : 2,
      dueTs: (dueVal !== null && Number.isFinite(dueVal)) ? dueVal : null
    };
  });

  keyed.sort(function(a, b) {
    return compareTaskSortKeys(a, b, sortBy, sortDir);
  });

  var sortedRows = keyed.map(function(item) { return item.row; });
  table._latestSortRows = sortedRows;
  var prefersReducedMotion = (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  if (!prefersReducedMotion && sortedRows.length > 1 && sortedRows.length <= 150 && typeof table.startViewTransition === 'function') {
    table.classList.add('is-sorting');
    try {
      var transition = table.startViewTransition(function() {
        reorderTableRows(tbody, table._latestSortRows || sortedRows);
      });
      table._activeSortTransition = transition;
      if (transition && transition.finished && typeof transition.finished.finally === 'function') {
        transition.finished.finally(function() {
          if (table._activeSortTransition === transition) {
            table.classList.remove('is-sorting');
            table._activeSortTransition = null;
          }
        });
      } else {
        table.classList.remove('is-sorting');
        table._activeSortTransition = null;
      }
    } catch (_) {
      table.classList.remove('is-sorting');
      table._activeSortTransition = null;
      reorderTableRows(tbody, table._latestSortRows || sortedRows);
    }
  } else {
    table._activeSortTransition = null;
    reorderTableRows(tbody, table._latestSortRows || sortedRows);
  }

  return sortedRows.length;
}

function handleMyTasksSortToggle(field, rootTable) {
  var next = getNextTaskListSortState(_myTasksSortBy, _myTasksSortDir, field);
  _myTasksSortBy = next.sortBy;
  _myTasksSortDir = next.sortDir;

  var table = rootTable || (typeof document !== 'undefined' ? document.getElementById('my-tasks-list-table') : null);
  if (!table) return next;

  var rowCount = applyTaskTableDomSort(table, _myTasksSortBy, _myTasksSortDir);
  var card = typeof table.closest === 'function' ? table.closest('.my-tasks-table-card') : null;
  var statusEl = card ? card.querySelector('.my-tasks-sort-status') : null;
  if (statusEl) {
    statusEl.textContent = getTaskSortStatusMessage(_myTasksSortBy, _myTasksSortDir, rowCount);
  }
  return next;
}

function handleProjectListSortToggle(field, rootContainer) {
  var next = getNextTaskListSortState(_projListSortBy, _projListSortDir, field);
  _projListSortBy = next.sortBy;
  _projListSortDir = next.sortDir;

  var wrapper = rootContainer || (typeof document !== 'undefined' ? document.querySelector('.proj-list-wrapper') : null);
  if (!wrapper || typeof wrapper.querySelectorAll !== 'function') return next;

  var tables = wrapper.querySelectorAll('.proj-list-table');
  var totalRows = 0;
  tables.forEach(function(tbl) {
    totalRows += applyTaskTableDomSort(tbl, _projListSortBy, _projListSortDir);
  });

  var statusEl = wrapper.querySelector('.proj-list-sort-status');
  if (statusEl) {
    statusEl.textContent = getTaskSortStatusMessage(_projListSortBy, _projListSortDir, totalRows);
  }
  return next;
}

/**
 * Wires invoker command listeners (with click fallback for older browsers) on sortable task tables.
 * @param {HTMLElement} root
 * @param {'mytasks'|'project'} context
 */
function wireTaskTableSorting(root, context) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  var selector = context === 'project' ? '.proj-list-table' : '.my-tasks-table';
  var tables = root.querySelectorAll(selector);
  if (!tables || !tables.length) return;

  var supportsInvokerCommands = (
    typeof HTMLButtonElement !== 'undefined' &&
    HTMLButtonElement.prototype &&
    ('commandForElement' in HTMLButtonElement.prototype)
  );

  tables.forEach(function(table) {
    if (!table || table._sortWired || typeof table.addEventListener !== 'function') return;
    table._sortWired = true;

    var activateSort = function(btn) {
      if (!btn || typeof btn.getAttribute !== 'function') return;
      var field = btn.getAttribute('data-sort-field');
      if (!field) return;
      if (context === 'project') {
        var wrapper = typeof table.closest === 'function' ? table.closest('.proj-list-wrapper') : root;
        handleProjectListSortToggle(field, wrapper);
      } else {
        handleMyTasksSortToggle(field, table);
      }
    };

    table.addEventListener('command', function(e) {
      if (e && e.command === '--sort' && e.source) {
        activateSort(e.source);
      }
    });

    if (!supportsInvokerCommands) {
      var btns = table.querySelectorAll('thead button[command="--sort"]');
      btns.forEach(function(btn) {
        btn.addEventListener('click', function() {
          activateSort(btn);
        });
      });
    }
  });
}

function buildMyTasksListHtml(filtered) {
  var esc = typeof escapeHtml === 'function' ? escapeHtml : function(s) { return String(s || ''); };
  var html = '<div class="projects-table-card my-tasks-card my-tasks-table-card">';

  if (!filtered.length) {
    html += '<div style="padding:48px 20px;text-align:center;color:var(--text-muted);">'
      + '<svg class="ui-icon-xl" style="margin:0 auto 12px;opacity:0.4;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
      + '<div style="font-size:16px;font-weight:600;color:var(--text-primary);margin-bottom:4px;">No tasks found</div>'
      + '<div style="font-size:13px;margin-bottom:16px;">' + (_myTasksScopeFilter === 'me' ? 'You have no matching tasks assigned to you. Try switching to "All Tasks" or creating a new task.' : 'Try adjusting your search query or filters, or create a new task.') + '</div>'
      + '<div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">'
      +   (_myTasksScopeFilter === 'me' ? '<button type="button" class="task-secondary-btn" onclick="setMyTasksScopeFilter(\'all\')">View All Tasks</button>' : '')
      +   '<button type="button" class="task-primary-btn" onclick="openCreateTaskModal(\'todo\', true)"><svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Add Task</button>'
      + '</div>'
      + '</div>';
  } else {
    var orderedEntries = sortTaskEntriesForList(filtered, _myTasksSortBy, _myTasksSortDir);
    html += '<div class="my-tasks-table-container" tabindex="0" role="region" aria-label="Tasks list">'
      + '<table class="my-tasks-table" id="my-tasks-list-table">'
      + '<caption class="task-sort-sr-only">Tasks list</caption>'
      + '<thead>'
      +   '<tr>'
      +     '<th scope="col" class="col-check" aria-label="Completion status"></th>'
      +     '<th scope="col" class="col-task">Task</th>'
      +     '<th scope="col" class="col-status">Status</th>'
      +     '<th scope="col" class="col-project">Project</th>'
      +     '<th scope="col" class="col-id">ID</th>'
      +     buildTaskSortHeaderHtml('col-priority', 'priority', 'Priority', _myTasksSortBy, _myTasksSortDir, 'my-tasks-list-table')
      +     '<th scope="col" class="col-assignee">Assignee</th>'
      +     buildTaskSortHeaderHtml('col-due', 'due', 'Due Date', _myTasksSortBy, _myTasksSortDir, 'my-tasks-list-table')
      +     '<th scope="col" class="col-estimate">Estimate</th>'
      +     '<th scope="col" class="col-actions" aria-label="Actions"></th>'
      +   '</tr>'
      + '</thead>'
      + '<tbody>';

    orderedEntries.forEach(function(entry) {
      var t = entry.task;
      var idx = entry.defaultIdx;
      if (!/^[\w-]+$/.test(String(t.id || ''))) return;
      _taskMap[t.id] = t;
      if (typeof window !== 'undefined') {
        window._taskMap = window._taskMap || {};
        window._taskMap[t.id] = t;
      }
      var project = getTaskProjectName(t) || 'General Project';
      var pStatuses = getProjectStatuses(project);
      var statusMatch = findProjectTaskStatus(t.status, pStatuses);
      var normStatus = statusMatch ? statusMatch.id : normalizeTaskStatus(t.status, project);
      var isDone = isTaskCompleted(t, project);
      var taskId = formatTaskId(t, idx);
      var assigneeName = t.assignee_name || 'Unassigned';
      var projName = getTaskProjectName(t) || 'General';

      var statusLabels = {
        'todo': 'To Do',
        'planning': 'Planning',
        'inprogress': 'In Progress',
        'in_progress': 'In Progress',
        'inreview': 'In Review',
        'in_review': 'In Review',
        'completed': 'Complete'
      };
      var statusLabel = (statusMatch && statusMatch.label) || statusLabels[normStatus] || (normStatus.charAt(0).toUpperCase() + normStatus.slice(1));
      var statusKind = getTaskStatusKind(statusLabel || normStatus);
      var statusPillClass = statusKind ? ('status-' + statusKind) : ('status-' + normStatus);

      var prioVal = (t.priority || 'medium').toLowerCase();
      var prioIcon = getPriorityIconSvg(prioVal, 12);
      var prioLabel = prioVal.charAt(0).toUpperCase() + prioVal.slice(1);

      var avatarHtml = getAssigneeAvatarHtml(assigneeName, t.assignee_ic, 20);

      var dueDisplay = getTaskDueDisplay(t, project);
      var dueCellHtml = '<span class="my-tasks-estimate-text is-empty">—</span>';
      if (dueDisplay) {
        var calSt = getTaskCalendarColorState(t, project);
        var duePillCls = calSt.dueBadgeClass || dueDisplay.badgeClass || 'due-normal';
        var dueTitle = dueDisplay.timing ? (dueDisplay.label + ' • ' + dueDisplay.timing) : dueDisplay.label;
        dueCellHtml = '<span class="task-due-pill ' + duePillCls + '" title="' + esc(dueTitle) + '">'
          + '<svg class="ui-icon-xs" width="11" height="11" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
          + '<span class="my-tasks-due-text">' + esc(dueDisplay.label) + (dueDisplay.timing ? (' · ' + esc(dueDisplay.timing)) : '') + '</span>'
          + '</span>';
      }

      var estStr = getTaskEstimate(t) || '—';

      var isSubtaskRow = Boolean(t.parent_task_id);
      var parentTitleRow = isSubtaskRow ? getTaskParentTitle(t) : '';
      var subtaskMarkerHtml = '<span class="my-tasks-subtask-marker" title="Subtask" aria-hidden="true"><svg class="ui-icon-xs" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/></svg></span>';
      html += '<tr class="my-tasks-table-row my-tasks-row' + (isSubtaskRow ? ' is-subtask' : '') + '" data-task-id="' + esc(t.id) + '" data-sort-index="' + idx + '" data-sort-priority="' + entry.prioRank + '" data-sort-due="' + (entry.dueTs === null ? '' : String(entry.dueTs)) + '" onclick="openTaskDetail(this.getAttribute(\'data-task-id\'))">'
        + '<td class="col-check" onclick="event.stopPropagation()">'
        +   (isSubtaskRow ? subtaskMarkerHtml : '<input type="checkbox" class="task-checkbox my-tasks-checkbox" ' + (isDone ? 'checked ' : '') + 'onclick="toggleTaskCheckbox(\'' + esc(t.id) + '\', event)" aria-label="Toggle task status" />')
        + '</td>'
        + '<td class="col-task">'
        +   '<div class="my-tasks-title-line">'
        +     '<span class="project-row-name ' + (isDone ? 'completed-task-title' : '') + '" title="' + esc(t.title) + '">' + esc(t.title) + '</span>'
        +     (isSubtaskRow ? '<span class="task-subtask-pill">Subtask</span>' : '')
        +     (parentTitleRow ? '<span class="task-subtask-parent" title="Parent task: ' + esc(parentTitleRow) + '"><span class="task-subtask-parent-arrow" aria-hidden="true">↳</span><span class="task-subtask-parent-text">' + esc(parentTitleRow) + '</span></span>' : '')
        +   '</div>'
        + '</td>'
        + '<td class="col-status">'
        +   '<span class="my-tasks-status-pill ' + statusPillClass + '" title="' + esc(statusLabel) + '">' + esc(statusLabel) + '</span>'
        + '</td>'
        + '<td class="col-project">'
        +   '<div class="my-tasks-project-cell" title="' + esc(projName) + '">'
        +     '<span class="my-tasks-project-name">' + esc(projName) + '</span>'
        +   '</div>'
        + '</td>'
        + '<td class="col-id">'
        +   '<span class="my-tasks-id-cell" title="' + esc(taskId) + '">'
        +     '<svg class="ui-icon-xs my-tasks-id-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>'
        +     '<span class="task-id-badge">' + esc(taskId) + '</span>'
        +   '</span>'
        + '</td>'
        + '<td class="col-priority">'
        +   '<div class="my-tasks-priority-indicator priority-' + prioVal + '" title="' + esc(prioLabel) + '">'
        +     prioIcon
        +     '<span>' + prioLabel + '</span>'
        +   '</div>'
        + '</td>'
        + '<td class="col-assignee">'
        +   '<div class="my-tasks-assignee-cell" title="' + esc(assigneeName) + '">'
        +     avatarHtml
        +     '<span class="my-tasks-assignee-name">' + esc(assigneeName) + '</span>'
        +   '</div>'
        + '</td>'
        + '<td class="col-due">'
        +   dueCellHtml
        + '</td>'
        + '<td class="col-estimate">'
        +   '<span class="my-tasks-estimate-text' + (estStr === '—' ? ' is-empty' : '') + '" title="' + esc(estStr) + '">' + esc(estStr) + '</span>'
        + '</td>'
        + '<td class="col-actions" onclick="event.stopPropagation()">'
        +   (t.parent_task_id ? '' : '<button type="button" class="project-delete-btn" onclick="deleteTask(\'' + esc(t.id) + '\')" title="Delete Task" aria-label="Delete Task">'
        +     '<svg class="ui-icon-xs" width="12" height="12" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>'
        +   '</button>')
        + '</td>'
        + '</tr>';
    });

    html += '</tbody></table></div>'
      + '<p class="my-tasks-sort-status task-sort-sr-only" role="status"></p>';
  }

  html += '</div>';
  return html;
}

function buildMyTasksBoardHtml(filtered) {
  var esc = typeof escapeHtml === 'function' ? escapeHtml : function(s) { return String(s || ''); };
  var columns = DEFAULT_PROJECT_STATUSES.map(function(s) {
    return { id: s.id, label: s.label, kind: getTaskStatusKind(s.label), items: [] };
  });
  var colById = Object.create(null);
  columns.forEach(function(c) { colById[c.id] = c; });
  var customByLabel = Object.create(null);

  (filtered || []).forEach(function(t) {
    if (!t || !/^[\w-]+$/.test(String(t.id || ''))) return;
    _taskMap[t.id] = t;
    if (typeof window !== 'undefined') {
      window._taskMap = window._taskMap || {};
      window._taskMap[t.id] = t;
    }
    var pName = getTaskProjectName(t) || 'General Project';
    var pStatuses = getProjectStatuses(pName);
    var match = findProjectTaskStatus(t.status, pStatuses);
    var kind = getTaskStatusKind((match && match.label) || t.status);
    if (kind && colById[kind]) {
      colById[kind].items.push(t);
    } else {
      var customLabel = (match && match.label) || String(t.status || 'To Do');
      var customKey = customLabel.toLowerCase().trim();
      if (!customByLabel[customKey]) {
        var customId = (match && match.id) || compactTaskStatus(customLabel) || 'custom';
        var newCol = { id: customId, label: customLabel, kind: '', isCustom: true, items: [] };
        customByLabel[customKey] = newCol;
        var completeIdx = columns.findIndex(function(c) { return c.kind === 'completed' || c.id === 'completed'; });
        if (completeIdx !== -1) columns.splice(completeIdx, 0, newCol);
        else columns.push(newCol);
      }
      customByLabel[customKey].items.push(t);
    }
  });

  var html = '<div class="my-tasks-board-card">'
    + '<div class="tasks-board-columns my-tasks-board-columns">';

  columns.forEach(function(col) {
    html += '<div class="task-col my-tasks-board-col" data-col-status="' + esc(col.id) + '">'
      + '<div class="task-col-header">'
      +   '<div class="task-col-title">' + esc(col.label) + '</div>'
      +   '<span class="task-col-count-badge' + (col.isCustom ? ' custom-status-badge' : '') + '" data-status-kind="' + esc(col.kind || '') + '">' + col.items.length + '</span>'
      +   '<button type="button" class="task-col-quick-add" onclick="openCreateTaskModal(\'' + esc(col.id) + '\', true)" title="Add task to ' + esc(col.label) + '" aria-label="Add task to ' + esc(col.label) + '">'
      +     '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
      +   '</button>'
      + '</div>'
      + '<div class="task-col-body">';

    if (!col.items.length) {
      html += '<div class="task-col-empty"><div class="task-col-empty-text">No tasks</div></div>';
    } else {
      col.items.forEach(function(t, idx) {
        var taskId = formatTaskId(t, idx);
        var taskPName = getTaskProjectName(t) || 'General Project';
        var projectPillHtml = '<span class="task-card-project-pill">' + esc(taskPName) + '</span>';

        var priorityP = ['low', 'medium', 'high'].includes(t.priority) ? t.priority : 'medium';
        var chevronCls = priorityP === 'high' ? 'priority-high' : (priorityP === 'low' ? 'priority-low' : 'priority-medium');
        var priorityChevron = '<span class="task-card-priority-chevron ' + chevronCls + '" title="' + priorityP.toUpperCase() + ' Priority">'
          + getPriorityIconSvg(priorityP, 14)
          + '</span>';

        var avatarHtml = getAssigneeAvatarHtml(t.assignee_name, t.assignee_ic, 24);
        var dueDisplay = getTaskDueDisplay(t, taskPName);
        var dueBadge = '';
        if (dueDisplay) {
          var calSt = getTaskCalendarColorState(t, taskPName);
          var badgeCls = calSt.dueBadgeClass || dueDisplay.badgeClass || 'due-normal';
          dueBadge = '<span class="task-due-pill ' + badgeCls + '">'
            + '<svg class="ui-icon-xs" width="12" height="12" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
            + esc(dueDisplay.label)
            + '</span>';
        }
        var taskEst = getTaskEstimate(t);
        var estimateHtml = taskEst
          ? ('<span class="task-card-estimate-pill" title="Estimated time"><svg class="ui-icon-xs" width="11" height="11" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg><span>' + esc(taskEst) + '</span></span>')
          : '';
        var timingHtml = dueDisplay && dueDisplay.timing
          ? '<span class="task-due-pill task-completion-timing ' + dueDisplay.badgeClass + '">' + esc(dueDisplay.timing) + '</span>'
          : '';

        var isBoardSubtask = Boolean(t.parent_task_id);
        var boardParentTitle = isBoardSubtask ? getTaskParentTitle(t) : '';
        html += '<div class="task-card' + (isBoardSubtask ? ' task-card-subtask' : '') + '" draggable="' + (!t.parent_task_id && canManageTaskDepartment(t.department || taskPName)) + '" data-task-id="' + esc(t.id) + '" onclick="openTaskDetail(this.getAttribute(\'data-task-id\'))">'
          + (isBoardSubtask
            ? '<div class="task-card-id-row"><div class="task-card-id-tag">' + esc(taskId) + '</div><span class="task-subtask-pill">Subtask</span></div>'
            : '<div class="task-card-id-tag">' + esc(taskId) + '</div>')
          + '<div class="task-card-title">' + esc(t.title) + '</div>'
          + (boardParentTitle ? '<div class="task-subtask-parent" title="Parent task: ' + esc(boardParentTitle) + '"><span class="task-subtask-parent-arrow" aria-hidden="true">↳</span><span>' + esc(boardParentTitle) + '</span></div>' : '')
          + '<div class="task-card-meta-row">' + projectPillHtml + dueBadge + '</div>'
          + '<div class="task-card-footer">'
          +   '<div class="task-card-footer-left">' + estimateHtml + timingHtml + '</div>'
          +   '<div class="task-card-footer-right">' + priorityChevron + avatarHtml + '</div>'
          + '</div>'
          + '</div>';
      });
    }

    html += '<button type="button" class="task-col-add-bottom-btn" onclick="openCreateTaskModal(\'' + esc(col.id) + '\', true)">'
      + '<svg class="ui-icon-xs" width="12" height="12" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
      + '<span>Add Task</span>'
      + '</button>'
      + '</div></div>';
  });

  html += '</div></div>';
  return html;
}

/**
 * Renders the all-projects Tasks overview section with 3 view modes: Board View, List View, and Calendar View.
 * @param {boolean} [bodyOnly] - When true, re-renders only .my-tasks-view-body to keep search input focus intact
 */
function renderMyTasksView(bodyOnly) {
  if (typeof document === 'undefined') return;
  var container = document.querySelector('.my-tasks-container');
  if (!container) return;

  var esc = typeof escapeHtml === 'function' ? escapeHtml : function(s) { return String(s || ''); };
  var data = getFilteredMyTasks();
  var filtered = data.filtered;
  var taskProjectsMap = data.taskProjectsMap;
  var assigneesList = data.assigneesList;
  var stats = data.stats;

  var bodyHtml = '';
  if (_myTasksDisplayMode === 'board') {
    bodyHtml = buildMyTasksBoardHtml(filtered);
  } else if (_myTasksDisplayMode === 'calendar') {
    bodyHtml = '<div class="my-tasks-calendar-card">'
      + buildTaskCalendarHtml(filtered, { context: 'mytasks', showProjectTag: true })
      + '</div>';
  } else {
    bodyHtml = buildMyTasksListHtml(filtered);
  }

  if (bodyOnly === true && typeof container.querySelector === 'function') {
    var existingBody = container.querySelector('.my-tasks-view-body');
    if (existingBody) {
      existingBody.innerHTML = bodyHtml;
      var summaryStrip = container.querySelector('.my-tasks-summary-strip');
      if (summaryStrip) {
        summaryStrip.innerHTML = buildMyTasksSummaryHtml(stats);
      }
      if (_myTasksDisplayMode === 'board') setupKanbanDragAndDrop();
      if (_myTasksDisplayMode === 'calendar') wireTaskCalendarToolbarKeys(existingBody);
      if (_myTasksDisplayMode === 'list') wireTaskTableSorting(existingBody, 'mytasks');
      syncTasksBoardViewportLock();
      return;
    }
  }

  var hasNonDefaultTaskFilters = (_myTasksScopeFilter !== 'me' || _myTasksStatusFilter !== 'open' || _myTasksProjectFilter !== 'all' || _myTasksAssigneeFilter !== 'all');

  var html = '<div class="projects-overview-header">'
    + '<div>'
    +   '<h2 class="projects-overview-title">Tasks <span class="sr-only" style="display:none;">My Tasks</span></h2>'
    +   '<p class="projects-overview-sub">View and track tasks across all projects, assignees, and due dates.</p>'
    + '</div>'
    + '<button type="button" class="task-primary-btn" onclick="openCreateTaskModal(\'todo\', true)">'
    +   '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
    +   '<span>Add Task</span>'
    + '</button>'
    + '</div>'
    + '<div class="my-tasks-controls-row">'
    +   '<div class="projects-search-bar my-tasks-search-bar">'
    +     '<div class="task-search-box">'
    +       '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>'
    +       '<input type="search" class="task-search-input my-tasks-search-input" style="width:100%;" placeholder="Search tasks, projects, assignees..." value="' + esc(_taskSearchQuery) + '" oninput="handleMyTasksSearchInput(this.value)" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" name="task_search_query" />'
    +     '</div>'
    +     '<div class="filter-dropdown-wrapper" style="position:relative;">'
    +       '<button type="button" class="my-tasks-filter-btn' + (hasNonDefaultTaskFilters ? ' active' : '') + '" onclick="toggleMyTasksFilterMenu(event)" title="Filter Tasks">'
    +         '<svg class="ui-icon-xs" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>'
    +         '<span>Filter</span>'
    +         (hasNonDefaultTaskFilters ? '<span class="filter-active-dot"></span>' : '')
    +       '</button>'
    +       '<div class="my-tasks-filter-dropdown" style="display:none;" onclick="event.stopPropagation()">'
    +         '<div class="filter-menu-header">'
    +           '<span class="filter-menu-title">Filter Tasks</span>'
    +           '<button type="button" class="filter-reset-link" onclick="resetMyTasksFilters()">Reset to Defaults</button>'
    +         '</div>'
    +         '<div class="filter-section">'
    +           '<span class="filter-section-label">Assignment</span>'
    +           '<div class="filter-chip-group">'
    +             '<button type="button" class="filter-chip-option' + (_myTasksScopeFilter === 'me' ? ' active' : '') + '" onclick="setMyTasksScopeFilter(\'me\')">Assigned to me</button>'
    +             '<button type="button" class="filter-chip-option' + (_myTasksScopeFilter === 'all' ? ' active' : '') + '" onclick="setMyTasksScopeFilter(\'all\')">All Tasks</button>'
    +           '</div>'
    +         '</div>'
    +         '<div class="filter-section" style="margin-top:10px;">'
    +           '<span class="filter-section-label">Status &amp; Schedule</span>'
    +           '<div class="filter-chip-group">'
    +             '<button type="button" class="filter-chip-option' + (_myTasksStatusFilter === 'open' ? ' active' : '') + '" onclick="setMyTasksStatusFilter(\'open\')">Open</button>'
    +             '<button type="button" class="filter-chip-option' + (_myTasksStatusFilter === 'completed' ? ' active' : '') + '" onclick="setMyTasksStatusFilter(\'completed\')">Completed</button>'
    +             '<button type="button" class="filter-chip-option' + (_myTasksStatusFilter === 'overdue' ? ' active' : '') + '" onclick="setMyTasksStatusFilter(\'overdue\')">Overdue</button>'
    +             '<button type="button" class="filter-chip-option' + (_myTasksStatusFilter === 'late' ? ' active' : '') + '" onclick="setMyTasksStatusFilter(\'late\')">Completed Late</button>'
    +             '<button type="button" class="filter-chip-option' + (_myTasksStatusFilter === 'near' ? ' active' : '') + '" onclick="setMyTasksStatusFilter(\'near\')">Due Soon</button>'
    +             '<button type="button" class="filter-chip-option' + (_myTasksStatusFilter === 'all' ? ' active' : '') + '" onclick="setMyTasksStatusFilter(\'all\')">All</button>'
    +           '</div>'
    +         '</div>'
    +         '<div class="filter-section" style="margin-top:10px;">'
    +           '<span class="filter-section-label">Project</span>'
    +           '<select class="filter-select-input" onchange="setMyTasksProjectFilter(this.value)">'
    +             Object.keys(taskProjectsMap).map(function(pk) {
                    return '<option value="' + esc(pk) + '"' + (_myTasksProjectFilter === pk ? ' selected' : '') + '>' + esc(taskProjectsMap[pk]) + '</option>';
                  }).join('')
    +           '</select>'
    +         '</div>'
    +         '<div class="filter-section" style="margin-top:10px;">'
    +           '<span class="filter-section-label">Assignee</span>'
    +           '<select class="filter-select-input" onchange="setMyTasksAssigneeFilter(this.value)">'
    +             '<option value="all"' + (_myTasksAssigneeFilter === 'all' ? ' selected' : '') + '>All Assignees</option>'
    +             '<option value="__unassigned__"' + (_myTasksAssigneeFilter === '__unassigned__' ? ' selected' : '') + '>Unassigned</option>'
    +             assigneesList.map(function(name) {
                    return '<option value="' + esc(name) + '"' + (_myTasksAssigneeFilter === name ? ' selected' : '') + '>' + esc(name) + '</option>';
                  }).join('')
    +           '</select>'
    +         '</div>'
    +       '</div>'
    +     '</div>'
    +   '</div>'
    +   '<div class="my-tasks-summary-strip">' + buildMyTasksSummaryHtml(stats) + '</div>'
    +   '<div class="my-tasks-view-toggle" role="group" aria-label="Tasks overview view mode">'
    +     '<button type="button" class="my-tasks-view-btn' + (_myTasksDisplayMode === 'board' ? ' active' : '') + '" data-mytasks-vmode="board" aria-pressed="' + String(_myTasksDisplayMode === 'board') + '" onclick="setMyTasksDisplayMode(\'board\')" title="Board View">'
    +       '<svg class="ui-icon-xs" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><line x1="8.5" y1="8" x2="8.5" y2="16" stroke-width="2.4"/><line x1="12" y1="8" x2="12" y2="12" stroke-width="2.4"/><line x1="15.5" y1="8" x2="15.5" y2="16" stroke-width="2.4"/></svg>'
    +       '<span>Board</span>'
    +     '</button>'
    +     '<button type="button" class="my-tasks-view-btn' + (_myTasksDisplayMode === 'list' ? ' active' : '') + '" data-mytasks-vmode="list" aria-pressed="' + String(_myTasksDisplayMode === 'list') + '" onclick="setMyTasksDisplayMode(\'list\')" title="List View">'
    +       '<svg class="ui-icon-xs" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>'
    +       '<span>List</span>'
    +     '</button>'
    +     '<button type="button" class="my-tasks-view-btn' + (_myTasksDisplayMode === 'calendar' ? ' active' : '') + '" data-mytasks-vmode="calendar" aria-pressed="' + String(_myTasksDisplayMode === 'calendar') + '" onclick="setMyTasksDisplayMode(\'calendar\')" title="Calendar View">'
    +       '<svg class="ui-icon-xs" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="3"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>'
    +       '<span>Calendar</span>'
    +     '</button>'
    +   '</div>'
    + '</div>'
    + '<div class="my-tasks-view-body" data-mytasks-active-view="' + _myTasksDisplayMode + '">' + bodyHtml + '</div>';

  container.innerHTML = html;
  if (_myTasksDisplayMode === 'board') setupKanbanDragAndDrop();
  if (_myTasksDisplayMode === 'calendar') wireTaskCalendarToolbarKeys(container);
  if (_myTasksDisplayMode === 'list') wireTaskTableSorting(container, 'mytasks');
  syncTasksBoardViewportLock();
}

function buildMyTasksSummaryHtml(stats) {
  var s = stats || { total: 0, overdue: 0, late: 0, near: 0, completed: 0 };
  return '<span class="my-tasks-stat-chip"><strong>' + s.total + '</strong> Total</span>'
    + (s.overdue > 0 ? '<span class="my-tasks-stat-chip stat-red"><strong>' + s.overdue + '</strong> Overdue</span>' : '')
    + (s.late > 0 ? '<span class="my-tasks-stat-chip stat-late"><strong>' + s.late + '</strong> Completed Late</span>' : '')
    + (s.near > 0 ? '<span class="my-tasks-stat-chip stat-yellow"><strong>' + s.near + '</strong> Due Soon</span>' : '')
    + (s.completed > 0 ? '<span class="my-tasks-stat-chip stat-green"><strong>' + s.completed + '</strong> Completed</span>' : '');
}

function toggleMyTasksFilterMenu(e) {
  if (e) e.stopPropagation();
  var menu = document.querySelector('.my-tasks-filter-dropdown');
  if (!menu) return;
  var isVisible = menu.style.display === 'flex' || menu.style.display === 'block';
  var other = document.querySelector('.project-filter-dropdown');
  if (other) other.style.display = 'none';
  menu.style.display = isVisible ? 'none' : 'flex';
}

function setMyTasksScopeFilter(val) {
  _myTasksScopeFilter = val || 'me';
  renderMyTasksView();
}

function setMyTasksStatusFilter(val) {
  _myTasksStatusFilter = val || 'open';
  renderMyTasksView();
}

function setMyTasksProjectFilter(pKey) {
  _myTasksProjectFilter = pKey || 'all';
  renderMyTasksView();
}

function setMyTasksAssigneeFilter(assigneeKey) {
  _myTasksAssigneeFilter = assigneeKey || 'all';
  renderMyTasksView();
}

function resetMyTasksFilters() {
  var currentDisplayMode = _myTasksDisplayMode;
  var currentCalSubMode = _taskCalSubMode;
  var currentCalYear = _taskCalYear;
  var currentCalMonth = _taskCalMonth;
  resetTasksFiltersToDefault();
  _myTasksDisplayMode = currentDisplayMode;
  _taskCalSubMode = currentCalSubMode;
  _taskCalYear = currentCalYear;
  _taskCalMonth = currentCalMonth;
  renderMyTasksView();
}

function toggleMyTasksScope() {
  _myTasksScopeFilter = (_myTasksScopeFilter === 'me') ? 'all' : 'me';
  renderMyTasksView();
}

function toggleMyTasksStatus() {
  _myTasksStatusFilter = (_myTasksStatusFilter === 'open') ? 'all' : 'open';
  renderMyTasksView();
}

function toggleMyTasksProjectDropdown(e) {
  toggleMyTasksFilterMenu(e);
}

/**
 * Checkbox toggle on a task row in My Tasks view
 * @param {string} id
 * @param {Event} e
 */
function getTaskToggleStatus(project, complete) {
  var statuses = getProjectStatuses(project);
  var next = statuses.find(function(s) { return getTaskStatusKind(s.label) === (complete ? 'completed' : 'todo'); });
  if (!complete && !next) next = statuses.find(function(s) { return getTaskStatusKind(s.label) !== 'completed'; });
  if (!next) {
    if (typeof showToast === 'function') showToast('This project has no ' + (complete ? 'Complete' : 'open') + ' status.', 'warning');
  }
  return next;
}

async function toggleTaskCheckbox(id, e) {
  if (e) e.stopPropagation();
  var t = (typeof window !== 'undefined' && window._taskMap && window._taskMap[id]) || _taskMap[id];
  if (!t || t.parent_task_id) return;
  var project = getTaskProjectName(t) || 'General Project';
  var next = getTaskToggleStatus(project, !isTaskCompleted(t, project));
  if (!next) {
    if (e?.target) e.target.checked = isTaskCompleted(t, project);
    return;
  }
  var saved = await memberUpdateTaskStatus(id, next.id, _currentDeptFilter);
  if (!saved && e?.target) e.target.checked = isTaskCompleted(t, project);
  if (_tasksViewMode === 'mytasks') {
    renderMyTasksView();
  }
}

/**
 * Opens task detail/brief inspection modal (Image 3)
 * @param {string} id
 */
function openTaskDetail(id, options) {
  if (typeof document === 'undefined') return;
  if (typeof closeTaskCalendarDayPopover === 'function') closeTaskCalendarDayPopover();
  if (_justDragged) {
    _justDragged = false;
    return;
  }
  var t = (typeof window !== 'undefined' && window._taskMap && window._taskMap[id]) || _taskMap[id];
  if (t?.parent_task_id && (!syncLinkedSubtaskOwner() || !findSubtask(id))) return;
  if (!t && _allLoadedTasks && _allLoadedTasks.length) {
    t = _allLoadedTasks.find(function(x) { return String(x.id) === String(id); });
  }
  if (!t) {
    try {
      var cached = JSON.parse(localStorage.getItem('bb_cached_tasks') || '[]');
      if (Array.isArray(cached)) {
        t = cached.find(function(x) { return String(x.id) === String(id); });
      }
    } catch (_) {}
  }
  if (!t) t = {};

  if (_activeDetailTaskId != null && String(_activeDetailTaskId) !== String(id)) closeTaskDetail(true);
  var hash = getTaskBriefHash(t);
  if (!options?.preserveRoute) writeTasksRoute(hash, _tasksViewMode);
  _activeDetailTaskId = id;
  if (typeof window !== 'undefined') {
    window._activeDetailTaskId = id;
  }
  var toDismiss = ['notif-task-' + id, 'notif-task-desc-mention-' + id];
  var openComments = getTaskComments(id);
  if (Array.isArray(openComments)) {
    openComments.forEach(function(c) {
      if (c && c.id) toDismiss.push('notif-mention-' + c.id);
    });
  }
  if (t && t.id) {
    var dueReminderId = getDueSoonTaskReminder(t);
    if (dueReminderId) toDismiss.push(dueReminderId);
    var overdueReminderId = getOverdueTaskReminder(t);
    if (overdueReminderId) toDismiss.push(overdueReminderId);
  }
  if (typeof window !== 'undefined' && typeof window.dismissPortalNotificationsForTarget === 'function') {
    window.dismissPortalNotificationsForTarget('tasks', id, toDismiss);
  } else if (typeof setDismissedNotifId === 'function') {
    setDismissedNotifId(toDismiss);
    if (typeof renderNotifications === 'function') renderNotifications();
  }
  if (t && t.id) {
    _taskMap[t.id] = t;
    if (typeof window !== 'undefined') {
      window._taskMap = window._taskMap || {};
      window._taskMap[t.id] = t;
    }
  }

  paintTaskBriefProperties(t);
  ['tdm-title', 'tdm-desc'].forEach(function(fieldId) {
    var editor = document.getElementById(fieldId);
    if (editor) {
      editor._taskBriefComposing = false;
      if (typeof editor.setAttribute === 'function') editor.setAttribute('contenteditable', String(!!findManagedTask(id)));
    }
  });
  paintTaskBriefEditors(t, true);
  var modal = document.getElementById('task-detail-modal');
  if (modal) {
    _taskBriefReturnFocus = document.activeElement;
    modal.style.display = 'block';
    if (document.documentElement && document.documentElement.classList) document.documentElement.classList.add('task-brief-open');
    var closeButton = document.querySelector('.task-brief-close-btn');
    document.querySelectorAll('[data-main-task-section]').forEach(function(section) {
      section.hidden = Boolean(t.parent_task_id);
    });
    if (closeButton && typeof closeButton.focus === 'function') closeButton.focus({ preventScroll: true });
    var workspace = document.querySelector('.task-brief-modal-card');
    if (workspace) workspace.scrollTop = 0;
  }
  paintTaskBriefDraftStatus(id);
  refreshTaskBriefRow(id);
  var activeCommentEditor = document.querySelector('.tb-comment-edit-input');
  if (activeCommentEditor && activeCommentEditor.dataset.taskId !== String(id)) {
    hideMentionDropdown();
    activeCommentEditor.closest('.tb-comment-edit-wrap').remove();
  }
  renderTaskAttachments(id);
  renderTaskLinks(id);
  renderTaskComments(id);
  if (!t.parent_task_id) {
    renderTaskSubtasks(id);
    refreshTaskBriefSections(id);
    void loadLinkedSubtasks();
  }
  _lastTaskBriefPollAt = Date.now();
  clearInterval(_activeTaskPollTimer);
  _activeTaskPollTimer = setInterval(function() { refreshVisibleTaskBrief(true); }, 4000);
}

function paintTaskBriefProperties(t) {
  var set = function(elId, val) {
    var el = document.getElementById(elId);
    if (el) el.textContent = val;
  };

  // Breadcrumbs matching Image 2
  var projectName = getTaskProjectName(t) || _activeProject || 'General Project';
  var taskId = formatTaskId(t, 0);

  var deptBreadcrumb = document.querySelector('.task-brief-dept-name');
  if (deptBreadcrumb) {
    deptBreadcrumb.textContent = projectName;
    deptBreadcrumb.href = getTaskProjectHash(projectName) || '#tasks';
  }
  document.querySelectorAll('[data-subtask-content]').forEach(function(section) {
    section.hidden = Boolean(t.parent_task_id && !Array.isArray(t[section.dataset.subtaskContent]));
  });
  var idLabel = document.querySelector('.task-brief-id-label');
  if (idLabel) idLabel.textContent = taskId;
  var parentLink = document.querySelector('.task-brief-parent-link');
  var parentSeparator = document.querySelector('.task-brief-parent-separator');
  if (parentLink && parentSeparator) {
    var parent = _taskMap[t.parent_task_id] ||
      _allLoadedTasks.find(function(row) { return String(row.id) === String(t.parent_task_id); });
    var parentHash = parent && getTaskBriefHash(parent);
    parentLink.hidden = parentSeparator.hidden = !parentHash;
    if (parentHash) {
      parentLink.href = parentHash;
      parentLink.textContent = formatTaskId(parent, 0);
    }
  }

  // Status Pill matching Image 2
  var normStatus = normalizeTaskStatus(t.status, projectName);
  var pStatuses = getProjectStatuses(projectName);
  var sConf = pStatuses.find(function(s) { return s.id.toLowerCase() === normStatus.toLowerCase() || s.label.toLowerCase() === normStatus.toLowerCase(); }) || STATUS_CONFIG[normStatus] || { label: normStatus, color: '#3b82f6' };
  var statusDot = document.querySelector('.tdm-status-dot');
  if (statusDot) statusDot.style.background = sConf.color || (sConf.isCustom ? 'var(--text-secondary)' : '#3b82f6');
  var statusText = document.querySelector('.tdm-status-text');
  if (statusText) statusText.textContent = sConf.label;

  // Project Pill
  var pPillText = document.querySelector('.tdm-project-text');
  if (pPillText) pPillText.textContent = projectName;

  // Assignee Pill matching Image 2
  var aName = t.assignee_name || 'Unassigned';
  var aIc = t.assignee_ic || '';
  if (aName && (!aIc || aIc.indexOf('@') === -1)) {
    if (typeof isPortalCreator === 'function' && isPortalCreator(aName, aIc)) {
      aIc = 'jeshuakoh2008@gmail.com';
    } else {
      var aResolver = (typeof resolveMemberDirectoryInfo === 'function')
        ? resolveMemberDirectoryInfo
        : (typeof window !== 'undefined' && typeof window.resolveMemberDirectoryInfo === 'function' ? window.resolveMemberDirectoryInfo : null);
      if (aResolver) {
        var dirA = aResolver(aName || aIc);
        if (dirA) {
          if (!aName && dirA.name) aName = dirA.name;
          if (!aIc && (dirA.email || dirA.ic)) aIc = dirA.email || dirA.ic;
        }
      }
    }
  }
  var isCreator = (typeof isPortalCreator === 'function') ? isPortalCreator(aName, aIc) : /jeshua\s+koh/i.test(aName);
  var aAvatar = document.querySelector('.tdm-assignee-avatar');
  if (aAvatar) {
    aAvatar.classList.toggle('task-avatar-unassigned', aName === 'Unassigned');
    var photoUrl = (typeof getMemberAvatarUrl === 'function') ? getMemberAvatarUrl(aName, aIc) : null;
    var tooltip = aName + (isCreator ? ' (Portal Creator)' : '');
    aAvatar.title = tooltip;
    aAvatar.setAttribute('aria-label', tooltip);
    aAvatar.style.cursor = 'pointer';
    var outlineInfo = (typeof getMemberAvatarOutline === 'function')
      ? getMemberAvatarOutline(aIc || aName, aName)
      : (isCreator ? { style: 'rgb', config: { className: 'avatar-outline-rgb' } } : null);
    if (aName === 'Unassigned') {
      aAvatar.innerHTML = TASK_UNASSIGNED_ICON;
      aAvatar.classList.remove('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      aAvatar.style.removeProperty('background');
    } else if (photoUrl) {
      aAvatar.innerHTML = '<img src="' + (typeof escapeHtml === 'function' ? escapeHtml(photoUrl) : photoUrl) + '" style="width:100%;height:100%;object-fit:cover;border-radius:50%;display:block;" alt="' + (typeof escapeHtml === 'function' ? escapeHtml(aName) : aName) + '"/>';
      aAvatar.classList.remove('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      aAvatar.style.background = 'transparent';
    } else if (isCreator) {
      aAvatar.innerHTML = '';
      aAvatar.textContent = 'J';
      var isRgb = (outlineInfo && outlineInfo.style === 'rgb');
      if (isRgb) {
        aAvatar.classList.add('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      } else {
        aAvatar.classList.remove('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      }
      aAvatar.style.background = '#083830';
    } else {
      var initials = (typeof getMemberAvatarInitial === 'function') ? getMemberAvatarInitial(aName) : (aName === 'Unassigned' ? 'U' : (aName.trim().charAt(0).toUpperCase() || '?'));
      aAvatar.innerHTML = '';
      aAvatar.textContent = initials;
      aAvatar.classList.remove('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      aAvatar.style.background = (typeof getMemberAvatarColor === 'function') ? getMemberAvatarColor(aName) : getAssigneeAvatarBg(aName);
    }
    if (typeof applyAvatarOutlineElement === 'function') {
      applyAvatarOutlineElement(aAvatar, outlineInfo ? outlineInfo.style : (isCreator ? 'rgb' : 'none'));
    }
  }
  set('tdm-assignee', aName);

  // Priority Pill matching Image 2, 4, 5
  var priorityVal = (t.priority || 'medium').toLowerCase();
  var pLabel = priorityVal === 'high' ? 'High' : (priorityVal === 'low' ? 'Low' : 'Medium');
  var pCls = priorityVal === 'high' ? 'priority-high' : (priorityVal === 'low' ? 'priority-low' : 'priority-medium');
  var pIconEl = document.querySelector('.tdm-priority-icon');
  if (pIconEl) {
    pIconEl.innerHTML = getPriorityIconSvg(priorityVal, 14);
    pIconEl.className = 'tdm-priority-icon ' + pCls;
  }
  var pTextEl = document.querySelector('.tdm-priority-text');
  if (pTextEl) {
    pTextEl.textContent = pLabel;
    pTextEl.className = 'tdm-priority-text ' + pCls;
  }
  var pBtn = document.querySelector('.tdm-priority-btn');
  if (pBtn) {
    pBtn.className = 'task-prop-pill-btn tdm-priority-btn ' + pCls;
  }

  // Due Date Pill matching Image 2 & 4
  var dueStr = formatTaskDueDateStr(t.due_date);
  set('tdm-due', dueStr);
  var dueInput = document.querySelector('.tdm-due-input');
  if (dueInput && document.activeElement !== dueInput) {
    dueInput.value = (t.due_date && typeof t.due_date === 'string') ? t.due_date.split('T')[0] : '';
  }

  // Estimate Pill matching Image 2
  var estStr = getTaskEstimate(t) || 'Estimate';
  var estValEl = document.querySelector('.tdm-estimate-val');
  if (estValEl) estValEl.textContent = estStr;

}

function getTaskBriefBody(description) {
  return String(description || '').replace(/\s*\[(?:Project|Estimate|Creator):[^\]]*\]\s*$/i, '').trim();
}

function taskBriefDraftKey(id, field) {
  var user = typeof sessionGet === 'function' && (sessionGet('ic') || sessionGet('email'));
  return user && id ? 'bb_task_draft:' + JSON.stringify([user, String(id), field]) : '';
}

function readTaskBriefDraft(id, field) {
  var key = taskBriefDraftKey(id, field);
  if (!key) return null;
  if (!_taskBriefDrafts.has(key)) {
    try {
      var saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (saved && typeof saved.value === 'string' && (!saved.base || typeof saved.base === 'string')) {
        _taskBriefDrafts.set(key, { id: id, field: field, key: key, value: saved.value, base: saved.base, problem: 'retry' });
      }
    } catch (_) {}
  }
  return _taskBriefDrafts.get(key) || null;
}

function storeTaskBriefDraft(draft) {
  try { sessionStorage.setItem(draft.key, JSON.stringify({ base: draft.base, value: draft.value })); } catch (_) {}
}

function clearTaskBriefDraft(draft) {
  _taskBriefDrafts.delete(draft.key);
  try { sessionStorage.removeItem(draft.key); } catch (_) {}
}

function paintTaskBriefDraftStatus(id, saved) {
  if (String(id) !== String(_activeDetailTaskId) || typeof document === 'undefined') return;
  var drafts = ['title', 'description'].map(function(field) { return readTaskBriefDraft(id, field); }).filter(Boolean);
  var problem = drafts.find(function(draft) { return draft.problem; });
  var status = document.querySelector('.task-brief-save-status');
  if (status) {
    status.textContent = problem ? 'Draft unsaved' : drafts.length ? 'Saving…' : saved ? 'Saved' : '';
    var banner = document.querySelector('.task-brief-edit-recovery');
    banner.hidden = !problem;
    if (problem) {
      var field = problem.field === 'title' ? 'title' : 'brief';
      banner.querySelector('span').textContent = problem.problem === 'conflict'
        ? 'Someone else changed the ' + field + '. Your draft is still here.'
        : 'The ' + field + ' could not be saved. Your draft is still here.';
      banner.querySelector('.task-secondary-btn').hidden = problem.problem !== 'conflict';
      banner.querySelector('.task-primary-btn').textContent = problem.problem === 'conflict' ? 'Save my draft' : 'Retry save';
    }
  }
}

async function commitTaskBriefField(taskId, field, expected, value, metadata) {
  if (_taskMap[taskId]?.parent_task_id) {
    return patchLinkedSubtask(taskId, { [field]: value }, { [field]: expected ?? null });
  }
  var protectedSave = await requestProtectedTaskWrite('task_parent_patch', {
    id: String(taskId), patch: Object.assign({}, metadata, { [field]: value }), expected: { [field]: expected ?? null }
  });
  if (protectedSave) return protectedSave;
  var client = getSupaClient();
  if (!client || typeof client.rpc !== 'function') throw new Error('Task saving is unavailable.');
  var result = await client.rpc('rpc_save_task_brief_field', {
    p_task_id: String(taskId), p_field: field, p_expected: expected ?? null, p_value: value,
    p_metadata: metadata || {}
  });
  if (!result || !result.task) throw new Error('This task could not be saved.');
  if (result.saved && typeof client.invalidateCache === 'function') client.invalidateCache('bb_tasks');
  return result;
}

function broadcastTaskBriefSaved(id) {
  if (typeof window !== 'undefined' && typeof window.PortalRealtime?.broadcast === 'function') {
    window.PortalRealtime.broadcast('tasks', 'brief-saved', { id: id });
  }
}

function paintTaskBriefEditors(task, restoreDraft) {
  ['title', 'description'].forEach(function(field) {
    var el = document.getElementById(field === 'title' ? 'tdm-title' : 'tdm-desc');
    if (!el) return;
    var draft = readTaskBriefDraft(task.id || _activeDetailTaskId, field);
    if ((draft && !restoreDraft) || el._taskBriefComposing) return;
    var value = draft ? draft.value : task[field] || '';
    if (field === 'title') {
      if (el.textContent !== value) el.textContent = value;
    } else {
      var html = formatTaskDescriptionMentions(getTaskBriefBody(value), el.isContentEditable);
      var editorFocused = document.activeElement === el || el.contains?.(document.activeElement);
      var unchangedEditor = !restoreDraft && editorFocused && typeof sanitizeHtml === 'function'
        && sanitizeHtml(el.innerHTML || '').trim() === getTaskBriefBody(value);
      if (unchangedEditor) {
        el._taskBriefRenderedHtml = html;
      } else if (el._taskBriefRenderedHtml !== html || restoreDraft) {
        if (el.innerHTML !== html) el.innerHTML = html;
        el._taskBriefRenderedHtml = html;
      }
    }
  });
}

function queueTaskBriefEdit(el, field, event) {
  var id = _activeDetailTaskId;
  if (!id || !el) return;
  el._taskBriefComposing = !!(event && event.isComposing);
  if (el._taskBriefComposing) return;
  var task = findManagedTask(id);
  if (!task) return;
  var value = field === 'title' ? (el.textContent || '').trim()
    : (typeof sanitizeHtml === 'function' ? sanitizeHtml(el.innerHTML || '') : '');
  var existing = readTaskBriefDraft(id, field);
  var key = taskBriefDraftKey(id, field);
  if (!key || (field === 'title' && !value)) return;
  var base = task[field] ?? null;
  if (!existing && (field === 'title' ? base === value : getTaskBriefBody(base) === value)) return;
  var draft = existing || { id: id, key: key, field: field, base: base };
  draft.value = value;
  _taskBriefDrafts.set(key, draft);
  storeTaskBriefDraft(draft);
  if (!draft.timer && !draft.saving && !draft.problem) {
    draft.timer = setTimeout(function() { flushTaskBriefDraft(draft); }, TASK_BRIEF_SAVE_INTERVAL);
  }
  paintTaskBriefDraftStatus(id);
}

function dispatchTaskBriefMentions(id, title, text, previousText) {
  if (typeof resolveMentionTargets !== 'function' || typeof sendPortalPushNotification !== 'function' || !text?.includes('@')) return;
  var previous = resolveMentionTargets(previousText || '');
  var current = resolveMentionTargets(text);
  var session = typeof sessionGet === 'function' ? sessionGet : function() { return ''; };
  var authorKeys = [session('name'), session('email'), session('ic')].flatMap(taskAssigneeTokens);
  var priorKeys = (previous.targetUsers || []).flatMap(taskAssigneeTokens);
  var users = (current.targetUsers || []).filter(function(value) {
    var key = value.trim().toLowerCase();
    return !authorKeys.includes(key) && !priorKeys.includes(key);
  });
  var topics = (current.topics || []).filter(function(topic) { return !(previous.topics || []).includes(topic); });
  if (!users.length && !topics.length) return;
  sendPortalPushNotification({
    type: 'mention',
    title: (session('name') || 'A teammate') + ' mentioned you in a task brief',
    body: (title || 'Task Brief') + ': ' + (typeof cleanSnippet === 'function' ? cleanSnippet(text, 140) : text.slice(0, 140)),
    targetUsers: users,
    targetTopics: topics,
    tab: 'tasks',
    targetId: id
  }).catch(function() {});
}

async function flushTaskBriefDraft(draft) {
  if (!draft || draft.saving || draft.problem) return;
  clearTimeout(draft.timer);
  draft.timer = null;
  if (taskBriefDraftKey(draft.id, draft.field) !== draft.key) return;
  var task = findManagedTask(draft.id);
  if (!task) return;
  draft.saving = true;
  var value = draft.value;
  try {
    var id = await resolveRealTaskId(draft.id);
    if (String(id).startsWith('temp_')) throw new Error('Wait until the task is saved.');
    var field = draft.field;
    var base = draft.base;
    var next = field === 'description' && !task.parent_task_id ? buildTaskDescriptionWithMeta(task, value) : value;
    var result = await commitTaskBriefField(id, field, base, next);
    if (!task.parent_task_id && !result.saved && field === 'description' && getTaskBriefBody(result.task.description) === getTaskBriefBody(base)) {
      // Rebase a brief edit over a concurrent estimate or project change.
      next = buildTaskDescriptionWithMeta(result.task, value);
      result = await commitTaskBriefField(id, field, result.task.description, next);
    }
    var saved = result.saved || result.task[field] === next;
    if (saved) {
      draft.base = result.task[field];
      if (draft.value === value) clearTaskBriefDraft(draft);
      else storeTaskBriefDraft(draft);
      broadcastTaskBriefSaved(id);

      if (field === 'description' && result.saved && !task.parent_task_id) {
        dispatchTaskBriefMentions(id, result.task.title || task.title, value, getTaskBriefBody(base));
      }
    } else {
      draft.problem = 'conflict';
      draft.remote = result.task[field];
    }
    var patch = { id: id };
    patch[field] = result.task[field];
    if (field === 'description') {
      ['estimate', 'project_name'].forEach(function(key) {
        if (Object.hasOwn(result.task, key)) patch[key] = result.task[key];
      });
    }
    applyTaskBriefRow(patch);
  } catch (_) {
    draft.problem = 'retry';
  } finally {
    draft.saving = false;
    paintTaskBriefDraftStatus(draft.id, saved);
  }
  if (!draft.problem && _taskBriefDrafts.get(draft.key) === draft && !draft.timer) {
    draft.timer = setTimeout(function() { flushTaskBriefDraft(draft); }, TASK_BRIEF_SAVE_INTERVAL);
  }
}

function resolveTaskBriefDraft(keep) {
  var id = _activeDetailTaskId;
  var draft = ['title', 'description'].map(function(field) { return readTaskBriefDraft(id, field); })
    .find(function(entry) { return entry && entry.problem; });
  if (!draft) return;
  if (keep) {
    if (draft.problem === 'conflict') draft.base = draft.remote;
    draft.problem = null;
    storeTaskBriefDraft(draft);
    paintTaskBriefDraftStatus(id);
    flushTaskBriefDraft(draft);
  } else if (draft.problem === 'conflict') {
    clearTaskBriefDraft(draft);
    var task = findManagedTask(id);
    if (task) paintTaskBriefEditors(task, true);
    paintTaskBriefDraftStatus(id);
  }
}

function handleTaskBriefBeforeInput(event) {
  if (event.inputType !== 'insertText' || event.data !== ' ' || event.isComposing || !event.cancelable) return;
  var editor = event.currentTarget;
  var selection = window.getSelection();
  if (!selection || !selection.rangeCount || !selection.isCollapsed) return;
  var caret = selection.getRangeAt(0).cloneRange();
  var text = caret.startContainer;
  if (text.nodeType !== 3 || !editor.contains(text) || caret.startOffset !== text.length) return;
  var parent = text.parentElement;
  if (parent.closest('li, pre, code, .tb-checklist-row, [contenteditable="false"]')) return;
  var line = parent.closest('p, div');
  var marker = caret.cloneRange();
  marker.setStart(line, 0);
  var prefix = marker.toString();
  var listTag = prefix === '1.' ? 'ol' : (/^[-*•]$/.test(prefix) ? 'ul' : '');
  if (!listTag || marker.cloneContents().querySelector('br, img, hr, input')) return;

  var remaining = caret.cloneRange();
  remaining.setEnd(line, line.childNodes.length);
  if (remaining.toString() || remaining.cloneContents().querySelector('img, hr, input')) return;

  selection.removeAllRanges();
  selection.addRange(marker);
  // Use the native editing command so the caret, undo history and input-driven autosave stay in sync.
  if (document.execCommand('insertHTML', false, '<' + listTag + '><li><br></li></' + listTag + '>')) {
    event.preventDefault();
  } else {
    selection.removeAllRanges();
    selection.addRange(caret);
  }
}

function handleTaskBriefKeydown(event) {
  if (event.key !== 'Tab') return;
  var items = Array.from(event.currentTarget.querySelectorAll('button:not(:disabled), a[href], [contenteditable="true"], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)'))
    .filter(function(el) { return el.tabIndex >= 0 && el.getClientRects().length > 0; });
  var first = items[0];
  var last = items[items.length - 1];
  if (first && ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last))) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

function handleTaskTitleBlur() {
  flushTaskBriefDraft(readTaskBriefDraft(_activeDetailTaskId, 'title'));
}

function handleTaskDescBlur() {
  flushTaskBriefDraft(readTaskBriefDraft(_activeDetailTaskId, 'description'));
}

/**
 * Rich Text Editing Command Handler for Task Brief (Image 5)
 */
function formatTaskDesc(cmd, val, btnEl) {
  if (typeof document === 'undefined') return;
  if (typeof executeRichFormat === 'function') {
    executeRichFormat(cmd, val, btnEl || document.getElementById('tdm-desc'));
    return;
  }
  if (typeof document === 'undefined') return;
  document.execCommand(cmd, false, val || null);
  var descEl = document.getElementById('tdm-desc');
  if (descEl) descEl.focus();
}

/**
 * Inserts URL link into task brief description
 */
async function insertTaskDescLink() {
  if (typeof document === 'undefined') return;
  var url = null;
  if (typeof showPromptModal === 'function') {
    url = await showPromptModal('Insert Link', 'https://...', '', { confirmText: 'Insert', cancelText: 'Cancel' });
  }
  if (url == null) return;
  var link = typeof safeUrl === 'function' ? safeUrl(url, '') : '';
  if (link) formatTaskDesc('createLink', link);
  else if (typeof showToast === 'function') showToast('Enter a valid link.', 'warning');
}

var _taskSubtasksMap = {};
var _taskLinksMap = {};

/**
 * Retrieves subtasks array for a given task ID from memory, localStorage, or task object
 * @param {string|number} taskId
 * @returns {Array<Object>}
 */
function getTaskSubtasks(taskId) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid) return [];
  if (_taskSubtasksMap[tid] && Array.isArray(_taskSubtasksMap[tid])) {
    return _taskSubtasksMap[tid];
  }
  var t = (typeof window !== 'undefined' && window._taskMap && window._taskMap[tid]) || _taskMap[tid];
  if (t && Array.isArray(t.subtasks)) {
    _taskSubtasksMap[tid] = t.subtasks;
    return t.subtasks;
  }
  try {
    var raw = (typeof localStorage !== 'undefined') ? localStorage.getItem('bb_task_subtasks_' + tid) : null;
    if (raw) {
      var parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        _taskSubtasksMap[tid] = parsed;
        if (t) t.subtasks = parsed;
        return parsed;
      }
    }
  } catch (_) {}
  return [];
}

/**
 * Persists subtasks for a given task ID into memory, localStorage, and Supabase bb_config
 * @param {string|number} taskId
 * @param {Array<Object>} subtasks
 */
async function saveTaskSubtasks(taskId, subtasks) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid || !Array.isArray(subtasks)) return;
  _taskSubtasksMap[tid] = subtasks;
  if (typeof window !== 'undefined') {
    window._taskSubtasksMap = window._taskSubtasksMap || {};
    window._taskSubtasksMap[tid] = subtasks;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('bb_task_subtasks_' + tid, JSON.stringify(subtasks));
    }
  } catch (_) {}

  var t = findManagedTask(tid);
  if (t) t.subtasks = subtasks;

  var client = getSupaClient();
  if (client) {
    try {
      var subKey = 'bb_task_subtasks_' + tid;
      if (typeof client.safeConfigUpdate === 'function') {
        var mergedSubs = await client.safeConfigUpdate(subKey, subtasks, { idProp: 'id' });
        if (Array.isArray(mergedSubs)) {
          subtasks = mergedSubs;
          _taskSubtasksMap[tid] = subtasks;
          if (typeof window !== 'undefined') window._taskSubtasksMap[tid] = subtasks;
          if (t) t.subtasks = subtasks;
          try { if (typeof localStorage !== 'undefined') localStorage.setItem(subKey, JSON.stringify(subtasks)); } catch (_) {}
        }
      } else {
        var payload = {
          key: subKey,
          value: JSON.stringify(subtasks),
          updated_at: new Date().toISOString()
        };
        if (typeof client.upsert === 'function') {
          await client.upsert('bb_config', payload, 'key');
        } else {
          await client.req('POST', 'bb_config?on_conflict=key', payload, { Prefer: 'return=representation,resolution=merge-duplicates' });
        }
      }
    } catch (e) {
      console.warn('saveTaskSubtasks remote error:', e);
    }
  }

  if (!_taskBriefServiceEnabled) {
    syncLegacySubtasksForParent(tid, subtasks);
    paintLinkedSubtaskLists();
  }
  publishTaskSubtaskChanges(tid, subtasks);
}

function publishTaskSubtaskChanges(tid, subtasks) {
  var pr = (typeof window !== 'undefined' && window.PortalRealtime)
    ? window.PortalRealtime
    : ((typeof global !== 'undefined' && global.PortalRealtime) ? global.PortalRealtime : null);
  if (pr && typeof pr.broadcast === 'function') {
    try {
      pr.broadcast('task_subtasks', 'update', { taskId: tid, subtasks: subtasks });
    } catch (_) {}
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('bb_task_subtasks_changed', { detail: { taskId: tid, subtasks: subtasks } }));
    } catch (_) {}
  }
}

/**
 * Fetches persisted subtasks for a task ID from Supabase bb_config
 * @param {string|number} taskId
 */
async function fetchRemoteTaskSubtasks(taskId, prefetchedRows) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid) return [];
  var client = getSupaClient();
  if (client) {
    try {
      var rows = prefetchedRows || await client.get('bb_config?key=eq.bb_task_subtasks_' + encodeURIComponent(tid) + '&select=value', { cache: false });
      if (Array.isArray(rows) && rows.length && rows[0].value) {
        var parsed = JSON.parse(rows[0].value);
        if (Array.isArray(parsed)) {
          _taskSubtasksMap[tid] = parsed;
          if (typeof client.recordConfigSnapshot === 'function') client.recordConfigSnapshot('bb_task_subtasks_' + tid, parsed);
          if (typeof window !== 'undefined') {
            window._taskSubtasksMap = window._taskSubtasksMap || {};
            window._taskSubtasksMap[tid] = parsed;
          }
          try { localStorage.setItem('bb_task_subtasks_' + tid, JSON.stringify(parsed)); } catch (_) {}
          if (!_taskBriefServiceEnabled) {
            syncLegacySubtasksForParent(tid, parsed);
            paintLinkedSubtaskLists();
          }
          var curActiveId = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
          if (String(curActiveId) === tid && typeof renderTaskSubtasks === 'function') {
            renderTaskSubtasks(tid);
          }
          return parsed;
        }
      }
    } catch (e) {
      console.warn('fetchRemoteTaskSubtasks error:', e);
    }
  }
  return getTaskSubtasks(tid);
}

var TASK_UNASSIGNED_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="3.2"/><path d="M6.5 19v-1.5A3.5 3.5 0 0 1 10 14h4a3.5 3.5 0 0 1 3.5 3.5V19"/></svg>';

function paintSubtaskRow(row, task, editable) {
  var project = getTaskProjectName(task);
  var status = findProjectTaskStatus(task.status, getProjectStatuses(project));
  var statusLabel = status?.label || STATUS_CONFIG[task.status]?.label || task.status || 'To Do';
  var dateLabel = task.due_date ? formatTaskDueDateStr(task.due_date) : 'No due date';
  var priority = ['low', 'medium', 'high'].includes(task.priority) ? task.priority : 'medium';
  var priorityLabel = priority.charAt(0).toUpperCase() + priority.slice(1);
  var assignee = task.assignee_name || 'Unassigned';
  row.innerHTML = '<a class="tb-subtask-name" href="' + escapeHtml(getTaskBriefHash(task)) + '"><span class="tb-subtask-code">' + escapeHtml(formatTaskId(task, 0)) + '</span>'
    + '<span class="tb-subtask-title">' + escapeHtml(task.title) + '</span></a>'
    + '<button type="button" class="tb-subtask-control tb-subtask-assignee" data-subtask-field="assignee" title="' + escapeHtml(assignee) + '" aria-label="Change assignee (' + escapeHtml(assignee) + ')">' + getAssigneeAvatarHtml(task.assignee_name, task.assignee_ic, 24) + '</button>'
    + '<label class="tb-subtask-date"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4m8-4v4M4 10h16"/></svg>' + escapeHtml(dateLabel)
    + '<input type="date" data-subtask-field="due_date" aria-label="Change due date" value="' + escapeHtml(String(task.due_date || '').slice(0, 10)) + '"></label>'
    + '<button type="button" class="tb-subtask-control tb-subtask-priority priority-' + priority + '" data-subtask-field="priority" title="' + priorityLabel + ' priority" aria-label="Change priority (' + priorityLabel + ')">' + getPriorityIconSvg(priority, 15, true) + '</button>'
    + '<button type="button" class="tb-subtask-control tb-subtask-status" data-subtask-field="status" title="' + escapeHtml(statusLabel) + '" aria-label="Change status (' + escapeHtml(statusLabel) + ')"><span aria-hidden="true"></span>' + escapeHtml(statusLabel) + '</button>';
  var color = status?.color || STATUS_CONFIG[task.status]?.color;
  row.querySelector('.tb-subtask-status > span').style.backgroundColor = color === 'var(--text-secondary)' && task.status === 'todo'
    ? STATUS_CONFIG.inprogress.color : color || '';
  row.querySelectorAll('[data-subtask-field]').forEach(function(control) {
    control.disabled = !editable;
    var field = control.dataset.subtaskField;
    if (field === 'due_date') {
      control.addEventListener('click', function(event) {
        if (typeof control.showPicker !== 'function') return;
        try { control.showPicker(); event.preventDefault(); } catch (_) {}
      });
      control.addEventListener('change', async function() {
        if (!await saveTaskField(task.id, field, control.value || null)) control.value = String(task.due_date || '').slice(0, 10);
      });
    } else control.addEventListener('click', function() { void openSubtaskRowChoices(task.id, field, control); });
  });
}

async function openSubtaskRowChoices(id, field, opener) {
  var task = findManagedTask(id);
  if (!task || !opener.isConnected || document.querySelector('.tb-row-editor[open]')) return;
  var dialog = document.createElement('dialog');
  dialog.className = 'portal-modal-card tb-row-editor';
  var heading = document.createElement('h3');
  heading.textContent = field === 'assignee' ? 'Assign subtask' : field === 'priority' ? 'Set priority' : 'Set status';
  dialog.setAttribute('aria-label', heading.textContent);
  var list = document.createElement('div');
  var cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'portal-btn portal-btn-secondary';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', function() { dialog.close(); });
  dialog.append(heading, list, cancel);
  dialog.addEventListener('close', function() {
    dialog.remove();
    if (opener.isConnected) opener.focus();
  }, { once: true });

  var addOption = function(label, selected, save) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'task-prop-dropdown-item';
    button.textContent = label;
    button.setAttribute('aria-pressed', String(selected));
    button.addEventListener('click', function() {
      dialog.close();
      if (!selected && findManagedTask(id)) void save();
    });
    list.append(button);
  };
  if (field === 'priority') {
    ['low', 'medium', 'high'].forEach(function(priority) {
      addOption(priority.charAt(0).toUpperCase() + priority.slice(1), (task.priority || 'medium') === priority,
        function() { return saveTaskField(id, field, priority); });
    });
  } else if (field === 'status') {
    getProjectStatuses(getTaskProjectName(task)).forEach(function(status) {
      addOption(status.label, task.status === status.id, function() { return memberUpdateTaskStatus(id, status.id); });
    });
  } else {
    addOption('Unassigned', !task.assignee_ic, function() { return saveSubtaskAssignee(task, null, null); });
  }
  document.body.append(dialog);
  dialog.showModal();
  if (field !== 'assignee') return;

  var members = await fetchDepartmentMembers();
  if (!dialog.open) return;
  var seen = new Set();
  (members || []).forEach(function(member) {
    if (!member?.ic || !member.name || seen.has(member.ic)) return;
    seen.add(member.ic);
    addOption(member.name, task.assignee_ic === member.ic, function() { return saveSubtaskAssignee(task, member.ic, member.name); });
  });
  if (!seen.size) {
    var message = document.createElement('p');
    message.textContent = 'No eligible members were loaded.';
    list.append(message);
  }
}

/**
 * Renders the interactive subtasks list in the task brief modal
 * @param {string|number} taskId
 */
function renderTaskSubtasks(taskId) {
  if (typeof document === 'undefined') return;
  var list = document.querySelector('.tb-subtasks-list');
  if (!list) return;
  var tid = String(taskId || _activeDetailTaskId || '');
  var parent = _taskMap[tid];
  if (parent?.parent_task_id) return;
  var canEdit = Boolean(findManagedTask(tid));
  var add = document.querySelector('.tb-add-subtask');
  if (add) add.disabled = !canEdit;
  var tasks = [];
  if (_taskBriefServiceEnabled && getTaskBriefHash(parent)) {
    tasks = availableLinkedSubtasks().filter(function(task) { return String(task.parent_task_id) === tid; });
  } else if (parent && (_taskBriefServiceDisabled || !window.PortalWebPush?.taskBriefsAvailable)) {
    tasks = getTaskSubtasks(tid).map(function(item, index) {
      var task = legacySubtaskFromChecklist(parent, item, index);
      return task && rememberLegacySubtask(task);
    }).filter(Boolean);
  }
  var focus = list.contains(document.activeElement) ? document.activeElement : null;
  var focusedId = focus?.closest('[data-subtask-id]')?.dataset.subtaskId;
  list.replaceChildren();
  tasks.forEach(function(task) {
    var row = document.createElement('div');
    row.dataset.subtaskId = task.id;
    row.className = 'tb-subtask-item tb-linked-subtask';
    paintSubtaskRow(row, task, canEdit);
    list.append(row);
    if (task.id === focusedId) {
      var field = focus.dataset.subtaskField;
      var target = field ? Array.from(row.querySelectorAll('[data-subtask-field]')).find(function(control) {
        return control.dataset.subtaskField === field;
      }) : row.querySelector('a');
      target?.focus({ preventScroll: true });
    }
  });
}

async function commitTaskChecklist(tid, owner, change) {
  var canSave = function() {
    return owner && syncLinkedSubtaskOwner() === owner && String(_activeDetailTaskId) === tid &&
      !_taskBriefServiceEnabled && Boolean(findManagedTask(tid));
  };
  if (!canSave()) return;
  var key = 'bb_task_subtasks_' + tid;
  try {
    var saved = await getSupaClient().safeConfigUpdate(key, function(items) {
      if (!canSave() || (items !== null && !Array.isArray(items))) throw new Error('Subtask list unavailable');
      return change(items || []);
    }, { requireRemoteRead: true });
    if (!Array.isArray(saved) || syncLinkedSubtaskOwner() !== owner) return;
    rememberTaskChecklist(tid, saved);
    return saved;
  } catch (_) {
    if (syncLinkedSubtaskOwner() !== owner) return;
    if (typeof showToast === 'function') showToast('Could not save the subtask change. Reopen it and try again.', 'warning');
    void fetchRemoteTaskSubtasks(tid);
  }
}

function rememberTaskChecklist(tid, items) {
  _taskSubtasksMap[tid] = items;
  if (typeof window !== 'undefined') {
    window._taskSubtasksMap = window._taskSubtasksMap || {};
    window._taskSubtasksMap[tid] = items;
  }
  var task = _taskMap[tid];
  if (task) task.subtasks = items;
  syncLegacySubtasksForParent(tid, items);
  try { localStorage.setItem('bb_task_subtasks_' + tid, JSON.stringify(items)); } catch (_) {}
  publishTaskSubtaskChanges(tid, items);
  if (!_taskBriefServiceEnabled) paintLinkedSubtaskLists();
  else if (String(_activeDetailTaskId) === tid) renderTaskSubtasks(tid);
}

/**
 * Adds an interactive subtask item to the active task brief (Image 5)
 */
async function createLinkedSubtask(id, text) {
  if (_addingLinkedSubtask || !findManagedTask(id) || _taskMap[id]?.parent_task_id) return;
  var owner = syncLinkedSubtaskOwner();
  _addingLinkedSubtask = true;
  try {
    var title = typeof text === 'string' && text.trim() ? text.trim() :
      await showPromptModal('Add subtask', 'Subtask title', '', { confirmText: 'Add subtask' });
    if (!title?.trim() || syncLinkedSubtaskOwner() !== owner || !findManagedTask(id)) return;
    var subtaskId = crypto.randomUUID();
    var result = await window.PortalWebPush.taskRequest('task_child_create', {
      id: subtaskId, parentId: String(id), title: title.trim()
    });
    if (syncLinkedSubtaskOwner() !== owner) return;
    if (result?.task?.id !== subtaskId || String(result.task.parent_task_id) !== String(id)) {
      throw new Error('Subtask creation could not be confirmed.');
    }
    _linkedSubtaskRevision++;
    rememberLinkedSubtask(result.task);
    paintLinkedSubtaskLists();
    if (String(_activeDetailTaskId) === String(id)) openTaskDetail(subtaskId);
    broadcastTaskBriefSaved(subtaskId);
  } catch (error) {
    if (typeof showToast === 'function') {
      showToast(error.status === 401 ? 'Sign in again to add a subtask.' : 'Could not add the subtask. Try again.', 'error');
    }
  } finally {
    _addingLinkedSubtask = false;
  }
}

function addActiveTaskSubtask(text) {
  var tid = _activeDetailTaskId;
  if (!tid || _taskMap[tid]?.parent_task_id) return;
  var api = typeof window !== 'undefined' && window.PortalWebPush;
  var savedTask = getTaskBriefHash(_taskMap[tid]);
  if (savedTask && _taskBriefServiceEnabled) return createLinkedSubtask(tid, text);
  if (savedTask && api?.taskBriefsAvailable && !_taskBriefServiceDisabled) {
    var owner = syncLinkedSubtaskOwner();
    return api.taskBriefsAvailable().then(function(enabled) {
      if (String(_activeDetailTaskId) !== String(tid) || syncLinkedSubtaskOwner() !== owner) return;
      if (enabled) return createLinkedSubtask(tid, text);
      if (enabled === false) {
        _taskBriefServiceDisabled = true;
        return addLegacyTaskSubtask(tid, text);
      }
      if (typeof showToast === 'function') showToast('Could not check subtask availability. Try again.', 'warning');
    });
  }
  return addLegacyTaskSubtask(tid, text);
}

async function addLegacyTaskSubtask(tid, text) {
  var owner = syncLinkedSubtaskOwner();
  if (!owner || !findManagedTask(tid) || !getTaskBriefHash(_taskMap[tid])) return;
  var title = typeof text === 'string' && text.trim() ? text.trim() :
    await showPromptModal('Add subtask', 'Subtask title', '', { confirmText: 'Add subtask' });
  if (!title?.trim()) return;
  var item = { id: 'sub_' + crypto.randomUUID(), text: title.trim(), completed: false, created_at: new Date().toISOString() };
  var saved = await commitTaskChecklist(String(tid), owner, function(items) { return items.concat(item); });
  var child = saved && _legacySubtasks.get('legacy-' + tid + '-' + item.id);
  if (child && String(_activeDetailTaskId) === String(tid)) openTaskDetail(child.id);
}

/**
 * Retrieves related links array for a task ID from memory, localStorage, or task object
 * @param {string|number} taskId
 * @returns {Array<Object>}
 */
function getTaskLinks(taskId) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid) return [];
  var linked = findSubtask(tid);
  if (linked || isLinkedSubtaskId(tid) || legacySubtaskRoute(tid)) return Array.isArray(linked?.links) ? linked.links : [];
  if (_taskLinksMap[tid] && Array.isArray(_taskLinksMap[tid])) {
    return _taskLinksMap[tid];
  }
  var t = (typeof window !== 'undefined' && window._taskMap && window._taskMap[tid]) || _taskMap[tid];
  if (t && Array.isArray(t.links)) {
    _taskLinksMap[tid] = t.links;
    return t.links;
  }
  try {
    var raw = (typeof localStorage !== 'undefined') ? localStorage.getItem('bb_task_links_' + tid) : null;
    if (raw) {
      var parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        _taskLinksMap[tid] = parsed;
        if (t) t.links = parsed;
        return parsed;
      }
    }
  } catch (_) {}
  return [];
}

/**
 * Persists links for a given task ID into memory, localStorage, and Supabase bb_config
 * @param {string|number} taskId
 * @param {Array<Object>} links
 */
async function saveTaskLinks(taskId, links) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid || !Array.isArray(links)) return;
  var linked = findSubtask(tid);
  if (isLinkedSubtaskId(tid) || legacySubtaskRoute(tid)) return linked ? saveLinkedSubtaskContent(linked, 'links', links) : null;
  _taskLinksMap[tid] = links;
  if (typeof window !== 'undefined') {
    window._taskLinksMap = window._taskLinksMap || {};
    window._taskLinksMap[tid] = links;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('bb_task_links_' + tid, JSON.stringify(links));
    }
  } catch (_) {}

  var t = findManagedTask(tid);
  if (t) t.links = links;

  var client = getSupaClient();
  if (client) {
    try {
      var lnkKey = 'bb_task_links_' + tid;
      if (typeof client.safeConfigUpdate === 'function') {
        var mergedLinks = await client.safeConfigUpdate(lnkKey, links, { idProp: 'id' });
        if (Array.isArray(mergedLinks)) {
          links = mergedLinks;
          _taskLinksMap[tid] = links;
          if (typeof window !== 'undefined') window._taskLinksMap[tid] = links;
          if (t) t.links = links;
          try { if (typeof localStorage !== 'undefined') localStorage.setItem(lnkKey, JSON.stringify(links)); } catch (_) {}
        }
      } else {
        var payload = {
          key: lnkKey,
          value: JSON.stringify(links),
          updated_at: new Date().toISOString()
        };
        if (typeof client.upsert === 'function') {
          await client.upsert('bb_config', payload, 'key');
        } else {
          await client.req('POST', 'bb_config?on_conflict=key', payload, { Prefer: 'return=representation,resolution=merge-duplicates' });
        }
      }
    } catch (e) {
      console.warn('saveTaskLinks remote error:', e);
    }
  }

  var pr = (typeof window !== 'undefined' && window.PortalRealtime)
    ? window.PortalRealtime
    : ((typeof global !== 'undefined' && global.PortalRealtime) ? global.PortalRealtime : null);
  if (pr && typeof pr.broadcast === 'function') {
    try {
      pr.broadcast('task_links', 'update', { taskId: tid, links: links });
    } catch (_) {}
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('bb_task_links_changed', { detail: { taskId: tid, links: links } }));
    } catch (_) {}
  }
}

/**
 * Fetches persisted links for a task ID from Supabase bb_config
 * @param {string|number} taskId
 */
async function fetchRemoteTaskLinks(taskId, prefetchedRows) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid) return [];
  var client = getSupaClient();
  if (client) {
    try {
      var rows = prefetchedRows || await client.get('bb_config?key=eq.bb_task_links_' + encodeURIComponent(tid) + '&select=value', { cache: false });
      if (Array.isArray(rows) && rows.length && rows[0].value) {
        var parsed = JSON.parse(rows[0].value);
        if (Array.isArray(parsed)) {
          _taskLinksMap[tid] = parsed;
          if (typeof client.recordConfigSnapshot === 'function') client.recordConfigSnapshot('bb_task_links_' + tid, parsed);
          if (typeof window !== 'undefined') {
            window._taskLinksMap = window._taskLinksMap || {};
            window._taskLinksMap[tid] = parsed;
          }
          try { localStorage.setItem('bb_task_links_' + tid, JSON.stringify(parsed)); } catch (_) {}
          var curActiveId = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
          if (String(curActiveId) === tid && typeof renderTaskLinks === 'function') {
            renderTaskLinks(tid);
          }
          return parsed;
        }
      }
    } catch (e) {
      console.warn('fetchRemoteTaskLinks error:', e);
    }
  }
  return getTaskLinks(tid);
}

/**
 * Renders the links section in the task brief modal
 * @param {string|number} taskId
 */
function renderTaskLinks(taskId) {
  if (typeof document === 'undefined') return;
  var emptyNotice = document.querySelector('.tb-links-empty');
  if (!emptyNotice) return;
  var parentSection = emptyNotice.parentElement;
  if (!parentSection) return;

  var tid = String(taskId || _activeDetailTaskId || '');
  var links = getTaskLinks(tid);

  var list = parentSection.querySelector('.tb-links-list');
  if (!list) {
    list = document.createElement('div');
    list.className = 'tb-links-list';
    list.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;';
    parentSection.appendChild(list);
  }

  if (!links.length) {
    emptyNotice.style.display = 'block';
    list.innerHTML = '';
    return;
  }

  emptyNotice.style.display = 'none';
  var html = '';
  links.forEach(function(l) {
    if (!l || !/^[a-zA-Z0-9_-]{1,90}$/.test(String(l.id))) return;
    var rawUrl = (l.url || l.title || '').trim();
    var isHttp = /^https?:\/\//i.test(rawUrl);
    var safeTitle = (typeof escapeHtml === 'function') ? escapeHtml(l.title || rawUrl) : (l.title || rawUrl);
    var linkStyle = 'background:none;border:none;padding:0;font:inherit;color:var(--accent);text-decoration:underline;cursor:pointer;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    var linkButton = isHttp
      ? '<a href="' + escapeHtml(rawUrl) + '" target="_blank" rel="noopener noreferrer" style="' + linkStyle + '" title="' + safeTitle + '">' + safeTitle + '</a>'
      : '<button type="button" onclick="openTaskDetail(\'' + rawUrl.replace(/[^a-zA-Z0-9_-]/g, '') + '\')" style="' + linkStyle + '" title="' + safeTitle + '">' + safeTitle + '</button>';

    html += '<div class="tb-link-pill" data-link-id="' + l.id + '" style="display:inline-flex;align-items:center;gap:6px;background:var(--bg-card-subtle);border:1px solid var(--border-card);padding:4px 10px;border-radius:6px;font-size:12px;margin:2px 2px 2px 0;">'
      + '<svg class="ui-icon-xs" width="12" height="12" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>'
      + linkButton
      + '<button type="button" style="background:transparent;border:none;color:var(--text-muted);cursor:pointer;margin-left:4px;font-size:14px;line-height:1;" onclick="deleteTaskLink(\'' + tid + '\', \'' + l.id + '\')" title="Remove link" aria-label="Remove link">&times;</button>'
      + '</div>';
  });
  list.innerHTML = html;
}

/**
 * Links a related task or URL in the task brief (Image 5)
 */
async function addActiveTaskLink() {
  var tid = _activeDetailTaskId;
  if (!tid || !findManagedTask(tid)) return;
  var urlOrTitle = null;
  if (typeof showPromptModal === 'function') {
    urlOrTitle = await showPromptModal('Add Related Link', 'https://... or related task ID', '', { confirmText: 'Add Link', cancelText: 'Cancel' });
  }
  if (!urlOrTitle || !urlOrTitle.trim() || String(_activeDetailTaskId) !== String(tid) || !findManagedTask(tid)) return;
  var links = getTaskLinks(tid);
  var cleanVal = urlOrTitle.trim();
  var newLink = {
    id: 'lnk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    title: cleanVal,
    url: /^https?:\/\//i.test(cleanVal) ? cleanVal : '',
    created_at: new Date().toISOString()
  };
  var saved = await saveTaskLinks(tid, links.concat(newLink));
  if (saved === null || String(_activeDetailTaskId) !== String(tid)) return;
  renderTaskLinks(tid);
  if (typeof showToast === 'function') showToast('Link added', 'success', 1200);
}

/**
 * Deletes a related link from a task
 */
async function deleteTaskLink(taskId, linkId) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid || !findManagedTask(tid)) return;
  var links = getTaskLinks(tid);
  var filtered = links.filter(function(x) { return String(x.id) !== String(linkId); });
  var saved = await saveTaskLinks(tid, filtered);
  if (saved === null || String(_activeDetailTaskId) !== tid) return;
  renderTaskLinks(tid);
  if (typeof showToast === 'function') showToast('Link removed', 'info', 1000);
}

var _taskCommentsMap = {};

/**
 * Retrieves comments for a specific task
 */
function getTaskComments(taskId) {
  if (!taskId) return [];
  if (isLinkedSubtaskId(taskId) || legacySubtaskRoute(taskId)) return findSubtask(taskId)?.comments || [];
  if (_taskCommentsMap[taskId]) return _taskCommentsMap[taskId];
  try {
    var stored = localStorage.getItem('bb_task_comments_' + taskId);
    if (stored) {
      var parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) {
        _taskCommentsMap[taskId] = parsed;
        return parsed;
      }
    }
  } catch (_) {}
  return [];
}

/**
 * Persists comments for a specific task
 */
function saveTaskComments(taskId, comments, options) {
  if (!taskId || !Array.isArray(comments)) return;
  if (isLinkedSubtaskId(taskId) || legacySubtaskRoute(taskId)) return saveSubtaskComment(taskId, options);
  if (!options?.editedComment) cacheTaskComments(taskId, comments);
  var client = getSupaClient();
  if (!client || (typeof client.upsert !== 'function' && typeof client.req !== 'function')) return Promise.resolve(false);

  var doSave = async function() {
    var maxAttempts = (options && options.isAppend && options.newComment) ? 4 : 1;
    var finalComments = comments;
    for (var attempt = 0; attempt < maxAttempts; attempt++) {
      finalComments = comments;
      var currentRow;
      var previousComment;
      if (options?.editedComment) {
        var currentRows = await client.get('bb_config?key=eq.bb_task_comments_' + encodeURIComponent(taskId) + '&select=value,updated_at', { cache: false });
        currentRow = currentRows?.[0];
        var current = currentRow ? JSON.parse(currentRow.value) : comments;
        var edited = options.editedComment;
        if (!Array.isArray(current)) return false;
        previousComment = current.find(function(comment) { return comment.id === edited.id && ownsTaskComment(comment); });
        if (!previousComment) return false;
        finalComments = current.map(function(comment) {
          return comment.id === edited.id ? Object.assign({}, comment, { text: edited.text, edited_at: edited.edited_at }) : comment;
        });
      }
      if (options && options.isAppend && options.newComment) {
        try {
          var remoteRows = await client.get('bb_config?key=eq.bb_task_comments_' + encodeURIComponent(taskId) + '&select=value,updated_at', { cache: false });
          currentRow = Array.isArray(remoteRows) && remoteRows.length ? remoteRows[0] : undefined;
          if (currentRow && currentRow.value) {
            var remoteList = JSON.parse(currentRow.value);
            if (Array.isArray(remoteList) && remoteList.length) {
              var cMap = new Map();
              remoteList.forEach(function(c) { if (c && c.id) cMap.set(c.id, c); });
              comments.forEach(function(c) { if (c && c.id && !cMap.has(c.id)) cMap.set(c.id, c); });
              cMap.set(options.newComment.id, options.newComment);
              finalComments = Array.from(cMap.values()).sort(function(a, b) {
                return new Date(a.created_at || 0) - new Date(b.created_at || 0);
              });
              _taskCommentsMap[taskId] = finalComments;
              try { localStorage.setItem('bb_task_comments_' + taskId, JSON.stringify(finalComments)); } catch (_) {}
              var activeId = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
              if (activeId === taskId && typeof renderTaskComments === 'function') {
                renderTaskComments(taskId);
              }
            }
          }
        } catch (_) {}
      }

      var nextTs = new Date().toISOString();
      if (currentRow && currentRow.updated_at && nextTs === currentRow.updated_at) {
        nextTs = new Date(Date.now() + 1).toISOString();
      }
      var payload = {
        key: 'bb_task_comments_' + taskId,
        value: JSON.stringify(finalComments),
        updated_at: nextTs
      };
      if (currentRow && Object.hasOwn(currentRow, 'updated_at') && typeof client.req === 'function') {
        var version = currentRow.updated_at == null ? 'is.null' : 'eq.' + encodeURIComponent(currentRow.updated_at);
        var updated = await client.req('PATCH', 'bb_config?key=eq.' + encodeURIComponent(payload.key) + '&updated_at=' + version,
          { value: payload.value, updated_at: payload.updated_at }, { Prefer: 'return=representation' }, { maxRetries: 0 });
        if (!Array.isArray(updated) || updated.length !== 1) {
          if (attempt + 1 < maxAttempts) {
            await new Promise(function(r) { setTimeout(r, 40 * Math.pow(2, attempt) + Math.random() * 40); });
            continue;
          }
          return false;
        }
      } else if (typeof client.upsert === 'function') {
        await client.upsert('bb_config', payload, 'key');
      } else {
        await client.req('POST', 'bb_config?on_conflict=key', payload, { Prefer: 'return=representation,resolution=merge-duplicates' });
      }
      if (previousComment) {
        cacheTaskComments(taskId, finalComments);
        dispatchTaskCommentNotification(findManagedTask(taskId), options.editedComment, previousComment.text || '');
      }

      if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') {
        window.PortalRealtime.broadcast('comments', 'update', { taskId: taskId, comments: finalComments });
      }
      return true;
    }
    return false;
  };

  return doSave().catch(function() { return false; });
}

async function saveSubtaskComment(taskId, options) {
  var task = findManagedTask(taskId);
  if (!task || !Array.isArray(task.comments)) return false;
  var owner = syncLinkedSubtaskOwner();
  if (!legacySubtaskRoute(taskId)) {
    try {
      var result = await window.PortalWebPush.taskRequest('task_child_comment', {
        id: taskId, comment: options?.newComment || options?.editedComment || { id: options?.deletedCommentId },
        operation: options?.newComment ? 'add' : options?.editedComment ? 'edit' : 'delete'
      });
      if (syncLinkedSubtaskOwner() !== owner || !result?.saved || result.task?.id !== taskId) return false;
      rememberLinkedSubtask(result.task);
      broadcastTaskBriefSaved(taskId);
      return true;
    } catch (_) { return false; }
  }
  var current = task.comments;
  var next = current;
  if (options?.newComment) {
    if (current.length >= 200) return false;
    next = current.concat(options.newComment);
  }
  else if (options?.editedComment) {
    next = current.map(function(comment) {
      return comment.id === options.editedComment.id && ownsTaskComment(comment) ? { ...comment, ...options.editedComment } : comment;
    });
  } else if (options?.deletedCommentId) {
    next = current.filter(function(comment) {
      return comment.id !== options.deletedCommentId || (!ownsTaskComment(comment) && !hasTaskAdminSession());
    });
  } else return false;
  return Boolean(await saveLinkedSubtaskContent(task, 'comments', next, current));
}

function cacheTaskComments(taskId, comments) {
  _taskCommentsMap[taskId] = comments;
  try { localStorage.setItem('bb_task_comments_' + taskId, JSON.stringify(comments)); } catch (_) {}
}

/**
 * Fetches all persisted task comments from Supabase bb_config
 */
var _isFetchingRemoteTaskComments = false;
var _lastFetchRemoteTaskCommentsTime = 0;

/**
 * Fetches all persisted task comments from Supabase bb_config
 */
async function fetchAllRemoteTaskComments(force, isSilent) {
  var now = Date.now();
  if (!force && (_isFetchingRemoteTaskComments || (now - _lastFetchRemoteTaskCommentsTime < 5000))) return;
  _isFetchingRemoteTaskComments = true;
  _lastFetchRemoteTaskCommentsTime = now;
  var client = getSupaClient();
  if (!client) {
    _isFetchingRemoteTaskComments = false;
    return;
  }
  try {
    var rows = await client.get('bb_config?key=like.bb_task_comments_*&select=key,value', { cache: false });
    if (Array.isArray(rows) && rows.length) {
      rows.forEach(function(r) {
        if (!r.key || !r.value) return;
        var tid = r.key.replace('bb_task_comments_', '');
        try {
          var arr = JSON.parse(r.value);
          if (Array.isArray(arr)) {
            _taskCommentsMap[tid] = arr;
            try { localStorage.setItem(r.key, r.value); } catch (_) {}
          }
        } catch (_) {}
      });
    }
  } catch (_) {} finally {
    _isFetchingRemoteTaskComments = false;
  }
  if (typeof syncTaskNotifications === 'function') {
    syncTaskNotifications(null, isSilent);
  } else if (typeof window !== 'undefined' && typeof window.syncTaskNotifications === 'function') {
    window.syncTaskNotifications(null, isSilent);
  }
  if (typeof renderNotifications === 'function') {
    renderNotifications();
  } else if (typeof window !== 'undefined' && typeof window.renderNotifications === 'function') {
    window.renderNotifications();
  }
  var activeId = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
  if (activeId && typeof renderTaskComments === 'function') {
    renderTaskComments(activeId);
  }
}

/**
 * Fetches all persisted task attachments, subtasks, links, and comments from Supabase bb_config
 */
var _isFetchingRemoteTaskDetails = false;
var _lastFetchRemoteTaskDetailsTime = 0;
var _fetchRemoteTaskDetailsSeq = 0;

async function fetchAllRemoteTaskDetails(force) {
  var now = Date.now();
  if (!force && (_isFetchingRemoteTaskDetails || (now - _lastFetchRemoteTaskDetailsTime < 30000))) return;
  var reqSeq = ++_fetchRemoteTaskDetailsSeq;
  var reqOwner = (typeof sessionGet === 'function') ? String(sessionGet('ic') || sessionGet('email') || '') : '';
  _isFetchingRemoteTaskDetails = true;
  _lastFetchRemoteTaskDetailsTime = now;
  var client = getSupaClient();
  if (!client) {
    if (reqSeq === _fetchRemoteTaskDetailsSeq) _isFetchingRemoteTaskDetails = false;
    return;
  }
  try {
    var pAtts = client.get('bb_config?key=like.bb_task_attachments_*&select=key,value', { cache: false });
    var pSubs = client.get('bb_config?key=like.bb_task_subtasks_*&select=key,value', { cache: false });
    var pLnks = client.get('bb_config?key=like.bb_task_links_*&select=key,value', { cache: false });
    var pCmts = client.get('bb_config?key=like.bb_task_comments_*&select=key,value', { cache: false });

    var results = await Promise.allSettled([pAtts, pSubs, pLnks, pCmts]);
    if (reqSeq !== _fetchRemoteTaskDetailsSeq) return;
    if (typeof sessionGet === 'function' && String(sessionGet('ic') || sessionGet('email') || '') !== reqOwner) return;

    if (results[0].status === 'fulfilled' && Array.isArray(results[0].value)) {
      results[0].value.forEach(function(r) {
        if (!r.key || !r.value) return;
        var tid = r.key.replace('bb_task_attachments_', '');
        try {
          var arr = JSON.parse(r.value);
          if (Array.isArray(arr)) {
            _taskAttachmentsMap[tid] = arr;
            try { localStorage.setItem(r.key, r.value); } catch (_) {}
          }
        } catch (_) {}
      });
    }

    var legacySubtasksUpdated = false;
    if (results[1].status === 'fulfilled' && Array.isArray(results[1].value)) {
      results[1].value.forEach(function(r) {
        if (!r.key || !r.value) return;
        var tid = r.key.replace('bb_task_subtasks_', '');
        try {
          var arr = JSON.parse(r.value);
          if (Array.isArray(arr)) {
            _taskSubtasksMap[tid] = arr;
            if (typeof window !== 'undefined') {
              window._taskSubtasksMap = window._taskSubtasksMap || {};
              window._taskSubtasksMap[tid] = arr;
            }
            try { localStorage.setItem(r.key, r.value); } catch (_) {}
            if (!_taskBriefServiceEnabled && syncLegacySubtasksForParent(tid, arr)) {
              legacySubtasksUpdated = true;
            }
          }
        } catch (_) {}
      });
    }

    if (results[2].status === 'fulfilled' && Array.isArray(results[2].value)) {
      results[2].value.forEach(function(r) {
        if (!r.key || !r.value) return;
        var tid = r.key.replace('bb_task_links_', '');
        try {
          var arr = JSON.parse(r.value);
          if (Array.isArray(arr)) {
            _taskLinksMap[tid] = arr;
            try { localStorage.setItem(r.key, r.value); } catch (_) {}
          }
        } catch (_) {}
      });
    }

    if (results[3].status === 'fulfilled' && Array.isArray(results[3].value)) {
      results[3].value.forEach(function(r) {
        if (!r.key || !r.value) return;
        var tid = r.key.replace('bb_task_comments_', '');
        try {
          var arr = JSON.parse(r.value);
          if (Array.isArray(arr)) {
            _taskCommentsMap[tid] = arr;
            try { localStorage.setItem(r.key, r.value); } catch (_) {}
          }
        } catch (_) {}
      });
    }

    if (legacySubtasksUpdated && !_taskBriefServiceEnabled) {
      paintLinkedSubtaskLists();
    }
    var activeModalId = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
    if (activeModalId) {
      if (typeof renderTaskAttachments === 'function') renderTaskAttachments(activeModalId);
      if (typeof renderTaskSubtasks === 'function') renderTaskSubtasks(activeModalId);
      if (typeof renderTaskLinks === 'function') renderTaskLinks(activeModalId);
      if (typeof renderTaskComments === 'function') renderTaskComments(activeModalId);
    }
  } catch (_) {} finally {
    if (reqSeq === _fetchRemoteTaskDetailsSeq) _isFetchingRemoteTaskDetails = false;
  }
}

async function fetchRemoteTaskComments(taskId, prefetchedRows) {
  if (!taskId) return [];
  var client = getSupaClient();
  if (client) {
    try {
      var rows = prefetchedRows || await client.get('bb_config?key=eq.bb_task_comments_' + taskId + '&select=value', { cache: false });
      if (Array.isArray(rows) && rows.length && rows[0].value) {
        var parsed = JSON.parse(rows[0].value);
        if (Array.isArray(parsed)) {
          _taskCommentsMap[taskId] = parsed;
          try { localStorage.setItem('bb_task_comments_' + taskId, JSON.stringify(parsed)); } catch (_) {}
          if (typeof syncTaskNotifications === 'function') syncTaskNotifications();
          else if (typeof window !== 'undefined' && typeof window.syncTaskNotifications === 'function') window.syncTaskNotifications();
          if (typeof renderNotifications === 'function') renderNotifications();
          else if (typeof window !== 'undefined' && typeof window.renderNotifications === 'function') window.renderNotifications();
          var activeId = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
          if (String(activeId) === String(taskId) && typeof renderTaskComments === 'function') {
            renderTaskComments(taskId);
          }
          return parsed;
        }
      }
    } catch (_) {}
  }
  return getTaskComments(taskId);
}

/**
 * Renders comments in the task brief modal
 */
function renderTaskComments(taskId) {
  if (typeof document === 'undefined') return;
  if (document.querySelector('.tb-comment-edit-input')) return;
  var list = document.querySelector('.tb-comments-list');
  if (!list) return;

  var tid = taskId || _activeDetailTaskId;
  var comments = getTaskComments(tid);

  if (!comments.length) {
    list.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:8px 0;font-style:italic;">No comments yet. Be the first to leave a comment!</div>';
    return;
  }

  var myEmail = (typeof sessionGet === 'function' ? sessionGet('email') : '') || '';
  var canModerate = myEmail && hasTaskAdminSession();

  var html = '';
  comments.forEach(function(c) {
    if (!c || !/^[\w-]+$/.test(c.id || '')) return;
    var author = c.author_name || 'Member';
    var email = c.author_email || '';
    var avatarHtml = getAssigneeAvatarHtml(author, email, 30);
    var safeAuthor = (typeof escapeHtml === 'function') ? escapeHtml(author) : author;
    var timeStr = 'Just now';
    if (c.created_at) {
      try {
        var d = new Date(c.created_at);
        if (!isNaN(d.getTime())) {
          timeStr = d.toLocaleDateString('en-MY', { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit' });
        }
      } catch (_) {}
    }

    var isAuthor = ownsTaskComment(c);
    var canEdit = isAuthor;
    var canDelete = isAuthor || canModerate;

    var actionsHtml = '';
    if ((canEdit || canDelete) && /^[\w-]+$/.test(tid || '')) {
      actionsHtml = '<div class="tb-comment-actions">'
        + '<button type="button" class="tb-comment-more-btn" onclick="toggleTaskCommentMenu(\'' + c.id + '\', event)" title="Comment options" aria-label="Comment options">'
          + '<svg class="ui-icon-xs" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/></svg>'
        + '</button>'
        + '<div class="tb-comment-dropdown" data-comment-id="' + c.id + '" style="display:none;" role="menu">'
          + (canEdit ? ('<button type="button" class="tb-comment-dropdown-item" role="menuitem" onclick="startEditTaskComment(\'' + tid + '\', \'' + c.id + '\')"><svg class="ui-icon-xs" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg><span>Edit</span></button>') : '')
          + (canDelete ? ('<button type="button" class="tb-comment-dropdown-item tb-comment-dropdown-delete" role="menuitem" onclick="deleteTaskComment(\'' + tid + '\', \'' + c.id + '\')"><svg class="ui-icon-xs" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg><span>Delete</span></button>') : '')
        + '</div>'
      + '</div>';
    }

    var editedHtml = c.edited_at ? ' <span class="tb-comment-edited" title="Edited">(edited)</span>' : '';

    html += '<div class="tb-comment-item" id="tb-comment-' + c.id + '">'
      + avatarHtml
      + '<div class="tb-comment-content">'
        + '<div class="tb-comment-header">'
          + '<span class="tb-comment-author">' + safeAuthor + '</span>'
          + '<span class="tb-comment-time">' + timeStr + editedHtml + '</span>'
          + actionsHtml
        + '</div>'
        + '<div class="tb-comment-text" data-comment-id="' + _safeCommentMentionToken(c.id) + '">' + formatCommentMentions(c.text || '') + '</div>'
      + '</div>'
      + '</div>';
  });

  list.innerHTML = html;
}

function ownsTaskComment(comment) {
  if (comment?.author_ic) return typeof sessionGet === 'function' && String(sessionGet('ic') || '') === String(comment.author_ic);
  var email = typeof sessionGet === 'function' ? sessionGet('email') : '';
  return Boolean(email && comment && comment.author_email && email.toLowerCase() === comment.author_email.toLowerCase());
}

/**
 * Toggles the 3-dots action dropdown menu for a specific comment
 * @param {string} commentId
 * @param {Event} [event]
 */
function toggleTaskCommentMenu(commentId, event) {
  if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
  var allMenus = (typeof document !== 'undefined') ? document.querySelectorAll('.tb-comment-dropdown') : [];
  var targetMenu = (typeof document !== 'undefined') ? document.querySelector('.tb-comment-dropdown[data-comment-id="' + commentId + '"]') : null;
  if (!targetMenu) return;

  var isCurrentlyOpen = targetMenu.style.display !== 'none';
  allMenus.forEach(function(m) { m.style.display = 'none'; });

  if (!isCurrentlyOpen) {
    targetMenu.style.display = 'flex';
  }
}

/**
 * Activates inline editing for a task comment
 * @param {string} taskId
 * @param {string} commentId
 */
function startEditTaskComment(taskId, commentId) {
  var tid = taskId || _activeDetailTaskId;
  if (!tid || document.querySelector('.tb-comment-edit-input')) return;

  // Close all open menus
  var allMenus = (typeof document !== 'undefined') ? document.querySelectorAll('.tb-comment-dropdown') : [];
  allMenus.forEach(function(m) { m.style.display = 'none'; });

  var comments = getTaskComments(tid);
  var targetComment = comments.find(function(c) { return String(c.id) === String(commentId); });
  if (!ownsTaskComment(targetComment) || !/^[\w-]+$/.test(tid) || !/^[\w-]+$/.test(commentId)) return;

  var textContainer = (typeof document !== 'undefined') ? document.querySelector('.tb-comment-text[data-comment-id="' + commentId + '"]') : null;
  if (!textContainer) return;

  textContainer.innerHTML = '<div class="tb-comment-edit-wrap">'
    + '<div class="tb-comment-edit-input" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Edit comment"'
      + ' data-task-id="' + tid + '" data-edit-cid="' + commentId + '"'
      + ' oninput="handleTaskCommentInput(this)" onkeydown="handleTaskCommentKeyDown(event, this)" onpaste="handleTaskCommentPaste(event, this)"></div>'
    + '<div class="tb-comment-edit-actions">'
      + '<button type="button" class="tb-comment-btn-cancel">Cancel</button>'
      + '<button type="button" class="tb-comment-btn-save" data-no-debounce>Save</button>'
    + '</div>'
  + '</div>';

  var editor = ensureCommentInputValueProperty(textContainer.querySelector('.tb-comment-edit-input'));
  editor.value = targetComment.text || '';
  editor.querySelectorAll('.tb-mention-pill').forEach(function(pill) { pill.contentEditable = 'false'; });
  textContainer.querySelector('.tb-comment-btn-cancel').addEventListener('click', function() { cancelEditTaskComment(tid, commentId); });
  textContainer.querySelector('.tb-comment-btn-save').addEventListener('click', function() { saveEditTaskComment(tid, commentId); });
  editor.focus();
  placeCaretAtEnd(editor);
}

/**
 * Saves changes to an edited task comment
 * @param {string} taskId
 * @param {string} commentId
 */
async function saveEditTaskComment(taskId, commentId) {
  var tid = taskId || _activeDetailTaskId;
  if (!tid) return;

  var editor = document.querySelector('.tb-comment-edit-input');
  if (!editor || editor.dataset.editCid !== String(commentId) || editor.dataset.taskId !== String(tid) || !editor.isContentEditable) return;

  var updatedText = editor.innerText.replace(/\u00a0/g, ' ').trim();
  if (!updatedText) {
    if (typeof showToast === 'function') {
      showToast('Comment cannot be empty', 'warning');
    }
    return;
  }

  var comments = getTaskComments(tid);
  var targetComment = comments.find(function(c) { return String(c.id) === String(commentId); });
  if (!ownsTaskComment(targetComment)) return;
  if (updatedText.length > 2000) {
    showToast('Comment cannot exceed 2,000 characters', 'warning');
    return;
  }
  if (targetComment.text === updatedText) {
    cancelEditTaskComment(tid, commentId);
    return;
  }
  var wrap = editor.closest('.tb-comment-edit-wrap');
  var saveButton = wrap.querySelector('.tb-comment-btn-save');
  var cancelButton = wrap.querySelector('.tb-comment-btn-cancel');
  hideMentionDropdown();
  editor.contentEditable = 'false';
  cancelButton.disabled = true;
  try {
    await withSmartButtonLock(saveButton, async function() {
      var edited = { id: targetComment.id, text: updatedText, edited_at: new Date().toISOString() };
      var saved = await saveTaskComments(tid, comments, { editedComment: edited });
      if (!editor.isConnected) return;
      if (!saved) {
        showToast('Could not save the comment. Your edit is still here.', 'warning');
        return;
      }
      wrap.remove();
      renderTaskComments(tid);
      showToast('Comment updated', 'success', 1500);
    });
  } finally {
    if (editor.isConnected) {
      editor.contentEditable = 'true';
      cancelButton.disabled = false;
      editor.focus();
    }
  }
}

/**
 * Cancels editing a task comment and restores original text
 * @param {string} taskId
 * @param {string} commentId
 */
function cancelEditTaskComment(taskId, commentId) {
  var tid = taskId || _activeDetailTaskId;
  var editor = document.querySelector('.tb-comment-edit-input');
  if (!editor || !editor.isContentEditable || editor.dataset.taskId !== String(tid) || editor.dataset.editCid !== String(commentId)) return;
  hideMentionDropdown();
  editor.closest('.tb-comment-edit-wrap').remove();
  renderTaskComments(tid);
}

/**
 * Deletes a task comment with confirmation
 * @param {string} taskId
 * @param {string} commentId
 */
async function deleteTaskComment(taskId, commentId) {
  var tid = taskId || _activeDetailTaskId;
  if (!tid) return;
  var comment = getTaskComments(tid).find(function(c) { return String(c.id) === String(commentId); });
  if (!comment || (!ownsTaskComment(comment) && !hasTaskAdminSession())) return;

  // Close menus
  var allMenus = (typeof document !== 'undefined') ? document.querySelectorAll('.tb-comment-dropdown') : [];
  allMenus.forEach(function(m) { m.style.display = 'none'; });

  if (typeof showConfirmModal === 'function') {
    var confirmed = await showConfirmModal(
      'Are you sure you want to delete this comment? This action cannot be undone.',
      'Delete Comment',
      'Delete',
      'Cancel'
    );
    if (!confirmed || (!ownsTaskComment(comment) && !hasTaskAdminSession())) return;
  }

  var comments = getTaskComments(tid);
  var filtered = comments.filter(function(c) { return String(c.id) !== String(commentId); });
  if (_taskMap[tid]?.parent_task_id) {
    if (!await saveTaskComments(tid, filtered, { deletedCommentId: String(commentId) })) {
      if (typeof showToast === 'function') showToast('Could not delete the comment. Try again.', 'warning');
      return;
    }
  } else saveTaskComments(tid, filtered);
  renderTaskComments(tid);

  if (typeof showToast === 'function') {
    showToast('Comment deleted', 'info', 1500);
  }
}

/**
 * Evaluates whether text names the signed-in user or one of their mention groups.
 * @param {string} text
 * @param {string} authorEmail
 * @param {string} authorName
 * @param {string} myName
 * @param {string} myEmail
 * @param {string} [myDept]
 * @param {string} [myRank]
 * @returns {boolean}
 */
function isUserMentionedInComment(text, authorEmail, authorName, myName, myEmail, myDept, myRank, myPlatoon) {
  if (!text || !text.includes('@')) return false;

  var cleanText = String(text)
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ');
  var lower = cleanText.toLowerCase();

  // Rule 1: @all mentions all members (even author)
  if (hasPortalMention(lower, ['all', 'everyone', 'everybody'])) return true;

  // Rule 2: Individual mention by complete display name or email.
  if (hasPortalMention(cleanText, [myName, myEmail])) return true;

  // Rule 3: Department group mention (e.g. @Secretariat, @Logistics, @Media, @HQ, @Officers)
  if (myDept) {
    var cleanDept = myDept.toLowerCase().trim();
    if (cleanDept && hasPortalMention(lower, [cleanDept])) return true;
    if (cleanDept.indexOf('secretariat') !== -1 && hasPortalMention(lower, ['secretariat'])) return true;
    if (cleanDept.indexOf('logistics') !== -1 && hasPortalMention(lower, ['logistics'])) return true;
    if (cleanDept.indexOf('media') !== -1 && hasPortalMention(lower, ['media'])) return true;
    if (cleanDept.indexOf('hq') !== -1 && hasPortalMention(lower, ['hq'])) return true;
    if ((cleanDept === 'officers' || cleanDept === 'officer') && hasPortalMention(lower, ['officer', 'officers'])) return true;
  }

  // Rule 4: Platoon group mention (e.g. @Hotel, @Hotel Platoon, @Alpha, @Zulu, @Papa)
  var platoonStr = myPlatoon || '';
  if (!platoonStr && typeof sessionGet === 'function') platoonStr = sessionGet('platoon') || '';
  if (platoonStr) {
    var cleanPlatoon = platoonStr.toLowerCase().trim();
    if (cleanPlatoon && hasPortalMention(lower, [cleanPlatoon])) return true;
    var platoonParts = cleanPlatoon.split(/\s+/).filter(function(p) { return p !== 'platoon' && p.length >= 3; });
    for (var j = 0; j < platoonParts.length; j++) {
      if (hasPortalMention(lower, [platoonParts[j]])) return true;
    }
  }

  // Rule 5: Rank & NCO mentions
  if (myRank) {
    var cleanRank = myRank.toLowerCase().trim();
    if (cleanRank && hasPortalMention(lower, [cleanRank])) return true;
    var isNco = ['lance corporal', 'corporal', 'sergeant', 'staff sergeant'].some(function(r) { return cleanRank.indexOf(r) !== -1; });
    if (isNco && hasPortalMention(lower, ['nco', 'ncos'])) return true;
  }

  // Rule 6: @Officers mention (matching rank or department)
  var isOfficerRank = myRank && ['Officer', 'Lieutenant', 'Captain', 'Honarary Captain', 'Honorary Captain', 'Chaplain', 'Warrant Officer', 'Instructor', 'Staff Sergeant'].indexOf(myRank) !== -1;
  var isOfficerDept = myDept && (myDept.toLowerCase().trim() === 'officers' || myDept.toLowerCase().trim() === 'officer');
  if ((isOfficerRank || isOfficerDept) && hasPortalMention(lower, ['officer', 'officers'])) return true;

  // Rule 7: Admin & Super Admin mention
  var isAdminOrSuper = (typeof isAdmin === 'function' && isAdmin()) || (typeof isSuperAdmin === 'function' && isSuperAdmin()) || (typeof window !== 'undefined' && typeof window.isSuperAdmin === 'function' && window.isSuperAdmin());
  if (!isAdminOrSuper && typeof sessionGet === 'function') {
    var sRole = (sessionGet('role') || '').toLowerCase();
    if (sRole === 'admin' || sRole === 'superadmin') isAdminOrSuper = true;
  }
  if (isAdminOrSuper && hasPortalMention(lower, ['admin', 'admins', 'superadmin', 'superadmins'])) return true;

  // Rule 9: Creator mention
  var isCreator = (typeof isPortalCreator === 'function') ? isPortalCreator(myName, myEmail) : (/jeshua\s+koh/i.test(myName) || (myEmail && myEmail.toLowerCase().indexOf('jeshuakoh2008@gmail.com') !== -1));
  if (isCreator && hasPortalMention(lower, ['creator'])) return true;

  return false;
}

function dispatchTaskCommentNotification(task, comment, previousText) {
  if (!task || typeof sendPortalPushNotification !== 'function') return;
  var resolve = typeof resolveMentionTargets === 'function' ? resolveMentionTargets : function() { return {}; };
  var resolved = resolve(comment.text, undefined, true);
  var edited = previousText !== undefined;
  var previous = edited ? resolve(previousText, undefined, true) : {};
  var session = typeof sessionGet === 'function' ? sessionGet : function() { return ''; };
  var authorKeys = [session('ic'), session('email'), session('name')].map(taskCommentIdentity);
  var previousKeys = (previous.targetUsers || []).map(taskCommentIdentity);
  var mentioned = (resolved.targetUsers || []).filter(function(key) {
    return !previousKeys.includes(taskCommentIdentity(key));
  });
  var topics = (resolved.topics || []).filter(function(topic) { return !(previous.topics || []).includes(topic); });
  var recipients = edited ? mentioned : (comment.assignee_notification || []).concat(mentioned);
  var users = Array.from(new Set(recipients.map(taskCommentIdentity).filter(function(key) {
    return key && key !== 'unassigned' && !authorKeys.includes(key);
  })));
  if (!users.length && !topics.length) return;
  return sendPortalPushNotification({
    type: 'task_comment',
    title: (session('name') || 'A member') + (edited ? ' mentioned you in a task comment' : ' commented on a task'),
    body: formatTaskCommentPreview(comment.text, 140),
    targetUsers: users,
    targetTopics: topics,
    tab: 'tasks',
    targetId: task.id,
    eventId: 'notif-mention-' + comment.id,
    commentVersion: comment.edited_at || comment.created_at,
    onSignInRequired: function() {
      if (typeof showToast === 'function') {
        showToast('Comment saved. Sign out and sign back in to restore background comment alerts.', 'warning', 7000);
      }
    }
  }).catch(function() {});
}

function taskCommentIdentity(value) {
  var key = String(value || '').toLowerCase().trim().replace(/\s+/g, ' ');
  return /^\d[\d -]*\d$/.test(key) ? key.replace(/[ -]/g, '') : key;
}

function formatTaskCommentPreview(value, maxLength) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link]')
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, '[email]')
    .replace(/(?<![\p{L}\p{N}])\+?\d(?:[ .()-]*\d){7,}(?![\p{L}\p{N}])/gu, '[number]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

var _isSubmittingComment = false;

/**
 * Handles comment submit on task brief (Image 5)
 */
async function handleTaskCommentSubmit(input) {
  if (!input || _isSubmittingComment) return;
  if (typeof ensureCommentInputValueProperty === 'function') ensureCommentInputValueProperty(input);
  var commentText = '';
  if (input.tagName === 'INPUT' || input.tagName === 'TEXTAREA') {
    commentText = (input.value || '').trim();
  } else {
    var rawVal = (typeof input.value === 'string' && input.value) ? input.value : '';
    var textVal = (input.textContent || input.innerText || '').replace(/\u00A0/g, ' ');
    commentText = (rawVal || textVal).trim();
  }
  if (!commentText) return;
  if (commentText.length > 2000) {
    if (typeof showToast === 'function') {
      showToast('Comment is too long (maximum 2,000 characters).', 'warning');
    }
    return;
  }
  var tid = (input && input.dataset && input.dataset.taskId) || (typeof window !== 'undefined' && window._activeDetailTaskId) || (typeof global !== 'undefined' && global._activeDetailTaskId) || _activeDetailTaskId;
  var task = tid && findManagedTask(tid);
  if (!task) return;
  var authorName = (typeof sessionGet === 'function' ? sessionGet('name') : '') || 'Member';
  var authorEmail = (typeof sessionGet === 'function' ? sessionGet('email') : '') || '';
  if (!authorEmail) return;
  _isSubmittingComment = true;
  var button = input.nextElementSibling;
  var submit = async function() {
    input.value = '';
    if (input.tagName === 'DIV') input.innerHTML = '';

    var assigneeKeys = getTaskAssigneeKeys(task);
    var newComment = {
      assignee_notification: Array.from(new Set(
        (assigneeKeys.length ? assigneeKeys : taskAssigneeTokens(task.assignee_name || task.assignee))
          .map(taskCommentIdentity).filter(function(key) { return key && key !== 'unassigned'; })
      )),
      id: 'cmt_' + crypto.randomUUID(),
      task_id: tid,
      author_name: authorName,
      author_email: authorEmail,
      text: commentText,
      created_at: new Date().toISOString()
    };
    if (task.parent_task_id) newComment.author_ic = sessionGet('ic');

    var comments = getTaskComments(tid).concat(newComment);
    var saving = saveTaskComments(tid, comments, { newComment: newComment, isAppend: true });
    renderTaskComments(tid);
    var saved = await saving;
    if (task.parent_task_id && String(_activeDetailTaskId) === String(tid)) {
      renderTaskComments(tid);
      if (!saved && !input.value) input.value = commentText;
    }

    // Sync notifications across tasks, ensuring the author is NOT notified
    if (typeof syncTaskNotifications === 'function' && typeof _allLoadedTasks !== 'undefined') {
      syncTaskNotifications(_allLoadedTasks);
    } else if (typeof window !== 'undefined' && typeof window.syncTaskNotifications === 'function' && typeof window._allLoadedTasks !== 'undefined') {
      window.syncTaskNotifications(window._allLoadedTasks);
    }

    if (typeof showToast === 'function') {
      showToast(saved ? 'Comment posted successfully!' : task.parent_task_id ? 'Could not post the comment. Try again.' : 'Comment saved on this device. Sync failed.', saved ? 'success' : 'warning', 1500);
    }

    if (saved) dispatchTaskCommentNotification(task, newComment);
  };
  try {
    if (button && typeof withSmartButtonLock === 'function') await withSmartButtonLock(button, submit);
    else await submit();
  } finally {
    _isSubmittingComment = false;
  }
}

var _taskAttachmentsMap = {};

/**
 * Retrieves persisted attachments array for a given task ID
 * @param {string|number} taskId
 * @returns {Array<Object>}
 */
function getTaskAttachments(taskId) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid) return [];
  var linked = findSubtask(tid);
  if (isLinkedSubtaskId(tid) || legacySubtaskRoute(tid)) return Array.isArray(linked?.attachments) ? linked.attachments : [];
  if (_taskAttachmentsMap[tid] && Array.isArray(_taskAttachmentsMap[tid])) {
    return _taskAttachmentsMap[tid];
  }
  var t = (typeof window !== 'undefined' && window._taskMap && window._taskMap[tid]) || _taskMap[tid];
  if (t && Array.isArray(t.attachments)) {
    _taskAttachmentsMap[tid] = t.attachments;
    return t.attachments;
  }
  try {
    var raw = (typeof localStorage !== 'undefined') ? localStorage.getItem('bb_task_attachments_' + tid) : null;
    if (raw) {
      var arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        _taskAttachmentsMap[tid] = arr;
        if (t) t.attachments = arr;
        return arr;
      }
    }
  } catch (_) {}
  return [];
}

/**
 * Persists attachments array for a given task ID into memory, localStorage, and Supabase bb_config
 * @param {string|number} taskId
 * @param {Array<Object>} attachments
 */
async function saveTaskAttachments(taskId, attachments, expected) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid) return;
  var atts = Array.isArray(attachments) ? attachments : [];
  var linked = findSubtask(tid);
  if (isLinkedSubtaskId(tid) || legacySubtaskRoute(tid)) return linked ? saveLinkedSubtaskContent(linked, 'attachments', atts, expected) : null;
  _taskAttachmentsMap[tid] = atts;
  if (typeof window !== 'undefined') {
    window._taskAttachmentsMap = window._taskAttachmentsMap || {};
    window._taskAttachmentsMap[tid] = atts;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('bb_task_attachments_' + tid, JSON.stringify(atts));
    }
  } catch (_) {}

  var t = findManagedTask(tid);
  if (t) t.attachments = atts;

  var client = getSupaClient();
  var saved = false;
  if (client) {
    try {
      var attKey = 'bb_task_attachments_' + tid;
      if (typeof client.safeConfigUpdate === 'function') {
        var mergedAtts = await client.safeConfigUpdate(attKey, atts, { idProp: 'id' });
        if (Array.isArray(mergedAtts)) {
          atts = mergedAtts;
          _taskAttachmentsMap[tid] = atts;
          if (typeof window !== 'undefined') window._taskAttachmentsMap[tid] = atts;
          if (t) t.attachments = atts;
          try { if (typeof localStorage !== 'undefined') localStorage.setItem(attKey, JSON.stringify(atts)); } catch (_) {}
          saved = true;
        }
      } else {
        var payload = {
          key: attKey,
          value: JSON.stringify(atts),
          updated_at: new Date().toISOString()
        };
        if (typeof client.upsert === 'function') {
          await client.upsert('bb_config', payload, 'key');
        } else {
          await client.req('POST', 'bb_config?on_conflict=key', payload, { Prefer: 'return=representation,resolution=merge-duplicates' });
        }
        saved = true;
      }
    } catch (e) {
      console.warn('saveTaskAttachments remote error:', e);
    }
  }

  var pr = (typeof window !== 'undefined' && window.PortalRealtime)
    ? window.PortalRealtime
    : ((typeof global !== 'undefined' && global.PortalRealtime) ? global.PortalRealtime : null);
  if (pr && typeof pr.broadcast === 'function') {
    try {
      pr.broadcast('task_attachments', 'update', { taskId: tid, attachments: atts });
    } catch (_) {}
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('bb_task_attachments_changed', { detail: { taskId: tid, attachments: atts } }));
    } catch (_) {}
  }
  return saved ? atts : null;
}

/**
 * Fetches persisted attachments for a task ID from Supabase bb_config
 * @param {string|number} taskId
 */
async function fetchRemoteTaskAttachments(taskId, prefetchedRows) {
  var tid = String(taskId || _activeDetailTaskId || '');
  if (!tid) return [];
  var client = getSupaClient();
  if (client) {
    try {
      var rows = prefetchedRows || await client.get('bb_config?key=eq.bb_task_attachments_' + encodeURIComponent(tid) + '&select=value', { cache: false });
      if (Array.isArray(rows) && rows.length && rows[0].value) {
        var parsed = JSON.parse(rows[0].value);
        if (Array.isArray(parsed)) {
          _taskAttachmentsMap[tid] = parsed;
          if (typeof client.recordConfigSnapshot === 'function') client.recordConfigSnapshot('bb_task_attachments_' + tid, parsed);
          if (typeof window !== 'undefined') {
            window._taskAttachmentsMap = window._taskAttachmentsMap || {};
            window._taskAttachmentsMap[tid] = parsed;
          }
          try { localStorage.setItem('bb_task_attachments_' + tid, JSON.stringify(parsed)); } catch (_) {}
          var curActiveId = _activeDetailTaskId || (typeof window !== 'undefined' && window._activeDetailTaskId);
          if (String(curActiveId) === tid && typeof renderTaskAttachments === 'function') {
            renderTaskAttachments(tid);
          }
          return parsed;
        }
      }
    } catch (e) {
      console.warn('fetchRemoteTaskAttachments error:', e);
    }
  }
  return getTaskAttachments(tid);
}

/**
 * Renders the task attachments list inside the active task brief modal
 * @param {string} taskId
 */
function renderTaskAttachments(taskId) {
  if (typeof document === 'undefined') return;
  var list = document.querySelector('.tb-attachments-list');
  var countTitle = document.querySelector('.tb-attachments-count-title');
  if (!list) return;

  var tid = taskId || _activeDetailTaskId;
  var attachments = getTaskAttachments(tid);

  if (countTitle) {
    countTitle.textContent = attachments.length ? ('Attachments (' + attachments.length + ')') : 'Attachments';
  }

  if (!attachments.length) {
    list.innerHTML = '';
    return;
  }

  var html = '';
  attachments.forEach(function(att) {
    var safeName = (typeof escapeHtml === 'function') ? escapeHtml(att.name || 'Attachment') : (att.name || 'Attachment');
    var ext = (att.name || '').split('.').pop().toLowerCase();
    var iconCls = (ext === 'pdf') ? 'pdf' : ((ext === 'doc' || ext === 'docx') ? 'doc' : ((ext === 'xls' || ext === 'xlsx' || ext === 'csv') ? 'sheet' : ((ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'webp' || ext === 'gif') ? 'img' : 'file')));
    var iconColor = iconCls === 'pdf' ? '#ef4444' : (iconCls === 'doc' ? '#3b82f6' : (iconCls === 'sheet' ? '#10b981' : (iconCls === 'img' ? '#f59e0b' : 'var(--accent)')));

    var iconSvg = '<svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:' + iconColor + ';flex-shrink:0;"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';

    html += '<div class="tb-attachment-chip" data-att-id="' + att.id + '">'
      + '<span class="tb-attachment-icon">' + iconSvg + '</span>'
      + '<button type="button" class="tb-attachment-link" onclick="openTaskAttachment(\'' + tid + '\', \'' + att.id + '\')" title="Open and view ' + safeName + '" style="background:none;border:none;padding:0;font:inherit;color:inherit;text-decoration:underline;cursor:pointer;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:240px;">' + safeName + '</button>'
      + (att.size ? ('<span class="tb-attachment-size">' + (typeof escapeHtml === 'function' ? escapeHtml(att.size) : att.size) + '</span>') : '')
      + '<button type="button" class="tb-attachment-delete-btn" onclick="removeTaskAttachment(\'' + tid + '\', \'' + att.id + '\')" title="Remove file" aria-label="Remove attachment">'
      + '<svg class="ui-icon-xs" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'
      + '</button>'
      + '</div>';
  });

  list.innerHTML = html;
}

/**
 * Securely opens a task attachment, resolving Supabase storage paths to signed URLs without page reload
 * @param {string} taskId
 * @param {string} attachmentId
 */
async function openTaskAttachment(taskId, attachmentId) {
  var tid = taskId || _activeDetailTaskId;
  if (!tid) return;
  var attachments = getTaskAttachments(tid);
  var att = attachments.find(function(a) { return String(a.id) === String(attachmentId); });
  if (!att) {
    if (typeof showToast === 'function') showToast('Attachment not found.', 'warning');
    return;
  }

  var rawUrl = (att.url || '').trim();
  var remotePath = (att.path || '').trim();
  var bucket = att.bucket || 'resources';
  var client = getSupaClient();

  // If Supabase client is available, resolve a fresh signed URL for secure storage
  if (client && typeof client.createSignedUrl === 'function') {
    var pathToSign = remotePath;
    if (!pathToSign && rawUrl) {
      var match = rawUrl.match(/\/storage\/v1\/object\/(?:public|authenticated)\/([^/]+)\/(.+)$/);
      if (match && match[2]) {
        bucket = match[1];
        pathToSign = decodeURIComponent(match[2].split('?')[0]);
      } else if (rawUrl.startsWith('tasks/')) {
        pathToSign = rawUrl;
      }
    }
    if (pathToSign) {
      try {
        var signed = await client.createSignedUrl(bucket, pathToSign, 86400);
        if (signed && signed.signedUrl) {
          if (typeof window !== 'undefined' && window.open) {
            window.open(signed.signedUrl, '_blank', 'noopener,noreferrer');
          }
          return;
        }
      } catch (err) {
        console.warn('openTaskAttachment signedUrl fallback:', err);
      }
    }
  }

  // Safe raster image / PDF / text data URLs (works across all browsers and offline)
  if (/^data:(image\/(png|jpeg|jpg|gif|webp)|application\/pdf|text\/plain);base64,/i.test(rawUrl)) {
    if (typeof window !== 'undefined' && window.open) {
      window.open(rawUrl, '_blank', 'noopener,noreferrer');
    }
    return;
  }

  // Valid HTTP/HTTPS URLs (e.g. existing signed URLs or public URLs)
  if (/^https?:\/\//i.test(rawUrl)) {
    if (typeof window !== 'undefined' && window.open) {
      window.open(rawUrl, '_blank', 'noopener,noreferrer');
    }
    return;
  }

  // Blob URLs (scoped to session - check if accessible before attempting navigation)
  if (rawUrl.startsWith('blob:')) {
    var isLive = false;
    try {
      if (typeof fetch === 'function') {
        var chk = await fetch(rawUrl, { method: 'HEAD' }).catch(function() { return fetch(rawUrl); });
        if (chk && (chk.ok || chk.status === 200)) isLive = true;
      }
    } catch (_) {}
    if (isLive) {
      if (typeof window !== 'undefined' && window.open) {
        window.open(rawUrl, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    if (typeof showToast === 'function') {
      showToast('This attachment was saved locally in another session and is unavailable on this device. Please re-upload the file.', 'warning', 5000);
    }
    return;
  }

  // Protect against '#' navigation which duplicates the portal tab
  if (typeof showToast === 'function') {
    showToast('Attachment preview is unavailable for this document.', 'warning');
  }
}

/**
 * Handles uploading 1 or more task attachments with storage upload and cross-device fallback
 * @param {Event} event
 */
async function handleTaskAttachmentUpload(event) {
  if (!findManagedTask(_activeDetailTaskId)) return;
  var files = event && event.target && event.target.files;
  if (!files || !files.length) return;
  var tid = _activeDetailTaskId;
  if (!tid) return;

  var client = getSupaClient();
  var isSubtask = Boolean(findSubtask(tid));
  var baseAttachments = getTaskAttachments(tid);
  var attachments = isSubtask ? baseAttachments.slice() : baseAttachments;
  if (isSubtask && (!Array.isArray(findSubtask(tid)?.attachments) || attachments.length + files.length > 32)) {
    if (typeof showToast === 'function') showToast('Each subtask can have up to 32 attachments.', 'warning');
    event.target.value = '';
    return;
  }
  var addedCount = 0;

  for (var i = 0; i < files.length; i++) {
    var file = files[i];
    if (!file || !file.name) continue;

    // Security validation: enforce extension/MIME blocklist and byte-level magic header inspection
    if (typeof validateFileSecurity === 'function') {
      try {
        await validateFileSecurity(file, { allowPdf: true, allowImages: true, allowDocs: true, bucket: 'resources' });
      } catch (secErr) {
        if (typeof showToast === 'function') {
          showToast(secErr.message || 'File upload blocked by security policy.', 'warning');
        }
        continue;
      }
    } else if (/\.(svg|html|htm|xhtml|js|mjs|ts|php|sh|bat|cmd|exe|dll|vbs|wsf)$/i.test(file.name)) {
      if (typeof showToast === 'function') {
        showToast('This file type is blocked for security.', 'warning');
      }
      continue;
    }

    var sz = '';
    if (file.size) {
      sz = (file.size < 1024 * 1024)
        ? (file.size / 1024).toFixed(1) + ' KB'
        : (file.size / (1024 * 1024)).toFixed(1) + ' MB';
    }

    var remotePath = '';
    var fileUrl = '';
    var targetBucket = 'resources';
    var uploaded = false;

    if (client && typeof client.uploadFile === 'function') {
      try {
        var cleanFileName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        if (isSubtask) cleanFileName = crypto.randomUUID() + '_' + cleanFileName.slice(0, 240);
        remotePath = 'tasks/' + tid + '/' + Date.now() + '_' + cleanFileName;
        try {
          await client.uploadFile(targetBucket, remotePath, file);
        } catch (resErr) {
          // If resources bucket fails or policy restricted, fallback to gallery bucket
          console.warn('resources bucket upload fallback to gallery:', resErr);
          targetBucket = 'gallery';
          await client.uploadFile(targetBucket, remotePath, file);
        }
        uploaded = true;
        if (!isSubtask && typeof client.createSignedUrl === 'function') {
          var signed = await client.createSignedUrl(targetBucket, remotePath, 86400 * 365);
          if (signed && signed.signedUrl) {
            fileUrl = signed.signedUrl;
          }
        }
        if (!isSubtask && !fileUrl && typeof client.fileUrl === 'function') {
          fileUrl = client.fileUrl(targetBucket, remotePath);
        }
      } catch (uploadErr) {
        console.warn('Supabase storage upload error:', uploadErr);
      }
    }

    if (isSubtask && !uploaded) {
      if (typeof showToast === 'function') showToast('The subtask file could not be uploaded. Try again.', 'warning');
      continue;
    }
    // Cross-device fallback: small files (< 400KB) converted to data URL if cloud storage was unreachable
    if (!isSubtask && !fileUrl && file.size && file.size <= 400 * 1024 && typeof FileReader !== 'undefined') {
      try {
        fileUrl = await new Promise(function(resolve) {
          var reader = new FileReader();
          reader.onload = function(e) { resolve((e && e.target && e.target.result) || ''); };
          reader.onerror = function() { resolve(''); };
          reader.readAsDataURL(file);
        });
      } catch (_) {}
    }

    // Local in-session URL fallback
    if (!isSubtask && !fileUrl && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        fileUrl = URL.createObjectURL(file);
      } catch (_) {}
    }

    var newAtt = {
      id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      name: file.name,
      path: remotePath || '',
      bucket: targetBucket,
      size: sz,
      uploadedAt: new Date().toISOString()
    };
    if (!isSubtask) newAtt.url = fileUrl || '';

    attachments.push(newAtt);
    addedCount++;
  }

  if (event.target) event.target.value = '';
  if (!addedCount) return;
  var saved = await saveTaskAttachments(tid, attachments, isSubtask ? baseAttachments : undefined);
  if (isSubtask && !saved) return;
  if (String(_activeDetailTaskId) === String(tid)) renderTaskAttachments(tid);

  if (addedCount > 0 && typeof showToast === 'function') {
    showToast('✓ ' + addedCount + ' file(s) attached successfully!', 'success', 2000);
  }
}

function getTaskAttachmentStorage(taskId, attachment) {
  if (!attachment) return null;
  var bucket = attachment.bucket;
  var path = attachment.path || '';
  if (!path) {
    try {
      var origin = new URL(typeof SUPA_URL !== 'undefined' ? SUPA_URL : window.SUPA_URL).origin;
      var url = new URL(attachment.url);
      if (url.origin !== origin || url.username || url.password) return null;
      var match = decodeURIComponent(url.pathname).match(/^\/storage\/v1\/object\/(?:(?:public|sign|authenticated)\/)?([^/]+)\/(.+)$/);
      if (!match) return null;
      bucket = match[1];
      path = match[2];
    } catch (_) {
      return null;
    }
  }
  var prefix = 'tasks/' + taskId + '/';
  return ['resources', 'gallery'].includes(bucket) && typeof path === 'string' &&
    path.startsWith(prefix) && /^\d{13}_[a-zA-Z0-9._-]+$/.test(path.slice(prefix.length)) ? { bucket: bucket, path: path } : null;
}

/**
 * Removes an attachment from the active task brief
 * @param {string} taskId
 * @param {string} attachmentId
 */
async function removeTaskAttachment(taskId, attachmentId) {
  var tid = taskId || _activeDetailTaskId;
  if (!tid || !findManagedTask(tid)) return;
  var attachments = getTaskAttachments(tid);
  var removedAtt = attachments.find(function(a) { return a && String(a.id) === String(attachmentId); });
  if (!removedAtt) return;
  var filtered = attachments.filter(function(a) { return !a || String(a.id) !== String(attachmentId); });
  var saving = saveTaskAttachments(tid, filtered);
  renderTaskAttachments(tid);
  var saved = await saving;
  if (!saved || saved.some(function(a) { return a && String(a.id) === String(attachmentId); })) {
    if (typeof showToast === 'function') showToast('Attachment removal could not be confirmed on the server.', 'warning');
    return;
  }
  if (isLinkedSubtaskId(tid)) {
    if (typeof showToast === 'function') showToast('Attachment removed', 'info', 1500);
    return;
  }
  var target = getTaskAttachmentStorage(tid, removedAtt);
  var client = getSupaClient();
  var cleanupFailed = false;
  if (target && client && typeof client.deleteFile === 'function' && !saved.some(function(attachment) {
    var retained = getTaskAttachmentStorage(tid, attachment);
    return retained && retained.bucket === target.bucket && retained.path === target.path;
  })) {
    try {
      cleanupFailed = await client.deleteFile(target.bucket, target.path) === false;
    } catch (_) {
      cleanupFailed = true;
    }
  }
  if (typeof showToast === 'function') {
    showToast(cleanupFailed ? 'Attachment removed from the task. Storage cleanup failed.' : 'Attachment removed', cleanupFailed ? 'warning' : 'info', 1500);
  }
}

// ── Mentions Engine (@ Mentions for Department Members & Groups) ───────────
var _activeMentionIndex = 0;
var _currentMentionCandidates = [];

/**
 * Asynchronously pre-fetches and caches department members for mentions and assignees
 */
async function fetchDepartmentMembers() {
  var client = getSupaClient();
  if (!client) return _cachedDepartmentMembers;
  try {
    var members = await client.get('bb_members?select=ic,name,rank,department,email,section,att_section,squad&order=name.asc');
    if (Array.isArray(members) && members.length) {
      var eligible = members.filter(isMemberDepartmentRole);
      _cachedDepartmentMembers = eligible;
      if (typeof window !== 'undefined') window._cachedDepartmentMembers = eligible;
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('bb_cached_members', JSON.stringify(eligible));
        }
      } catch (_) {}
    }
  } catch (e) {
    console.warn('fetchDepartmentMembers error:', e);
  }
  return _cachedDepartmentMembers;
}

/**
 * Retrieves mention candidate list for department groups and members
 * @param {string} query
 * @returns {Array<Object>}
 */
function getDepartmentMentionCandidates(query) {
  var q = (query || '').toLowerCase().trim();
  var candidates = [];

  // Group mentions: @all, @Secretariat, @Logistics, @Media, @HQ, @Officers
  var groups = [
    { name: 'all', label: '@all', role: 'Group', desc: 'All department members' },
    { name: 'Secretariat', label: '@Secretariat', role: 'Group', desc: 'Secretariat Department' },
    { name: 'Logistics', label: '@Logistics', role: 'Group', desc: 'Logistics Department' },
    { name: 'Media', label: '@Media', role: 'Group', desc: 'Media Department' },
    { name: 'HQ', label: '@HQ', role: 'Group', desc: 'HQ Management' },
    { name: 'Officers', label: '@Officers', role: 'Group', desc: 'Company Officers' }
  ];

  groups.forEach(function(g) {
    if (!q || g.name.toLowerCase().indexOf(q) !== -1 || g.label.toLowerCase().indexOf(q) !== -1) {
      candidates.push(g);
    }
  });

  // Department members
  var memberMap = {};

  var addCandidateMember = function(m) {
    if (!m || !m.name) return;
    var safeName = String(m.name).trim();
    if (!safeName || safeName.toLowerCase() === 'unassigned') return;
    if (memberMap[safeName]) return;
    if (typeof isDeletedOrTestAccount === 'function' && isDeletedOrTestAccount(m)) return;

    if (isMemberDepartmentRole(m)) {
      var dTag = m.department ? (m.department.toLowerCase() === 'department nco' ? 'Department NCO' : m.department) : (m.rank || 'NCO');
      memberMap[safeName] = {
        name: safeName,
        label: '@' + safeName,
        role: dTag,
        email: m.email || m.ic || '',
        ic: m.ic || '',
        desc: (m.rank || 'NCO') + (m.department ? (' · ' + m.department) : '')
      };
    }
  };

  // Source A: In-memory cached department members
  if (Array.isArray(_cachedDepartmentMembers)) {
    _cachedDepartmentMembers.forEach(addCandidateMember);
  }

  // Source B: LocalStorage caches (bb_members_cache, bb_all_members, bb_cached_members)
  if (typeof localStorage !== 'undefined') {
    ['bb_members_cache', 'bb_all_members', 'bb_cached_members'].forEach(function(key) {
      try {
        var raw = localStorage.getItem(key);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            parsed.forEach(addCandidateMember);
          }
        }
      } catch (_) {}
    });
  }

  // Source C: Window global cached members if available
  if (typeof window !== 'undefined' && Array.isArray(window._cachedDepartmentMembers)) {
    window._cachedDepartmentMembers.forEach(addCandidateMember);
  }

  // Source D: Current user from session
  var myName = (typeof sessionGet === 'function' ? sessionGet('name') : '') || '';
  if (myName && !memberMap[myName]) {
    addCandidateMember({
      name: myName,
      department: (typeof sessionGet === 'function' ? sessionGet('department') : '') || 'HQ',
      rank: (typeof sessionGet === 'function' ? sessionGet('rank') : '') || 'Sergeant',
      email: (typeof sessionGet === 'function' ? sessionGet('email') : '') || '',
      ic: (typeof sessionGet === 'function' ? sessionGet('ic') : '') || ''
    });
  }

  // Source E: Authorized accounts (Creator and testing accounts)
  if (!memberMap['Jeshua Koh']) {
    addCandidateMember({
      name: 'Jeshua Koh',
      department: 'HQ',
      rank: 'Sergeant',
      email: 'jeshuakoh2008@gmail.com',
      ic: '080116-14-0615',
      section: 'Senior',
      att_section: 'Senior'
    });
  }
  if (!memberMap['Tester Account']) {
    addCandidateMember({
      name: 'Tester Account',
      department: 'Officers',
      rank: 'Lieutenant',
      email: 'jeshuakoh1601@gmail.com',
      ic: 'tester-sync@pjbb.org',
      section: 'Officer',
      att_section: 'Officer'
    });
  }

  Object.keys(memberMap).sort().forEach(function(k) {
    var m = memberMap[k];
    if (!q || m.name.toLowerCase().indexOf(q) !== -1 || m.label.toLowerCase().indexOf(q) !== -1 || (m.desc && m.desc.toLowerCase().indexOf(q) !== -1)) {
      candidates.push(m);
    }
  });

  return candidates;
}

/**
 * Handles typing in the comment box to reveal @ mention suggestions
 * @param {HTMLElement} inputEl
 */
var _activeMentionTarget = null;
var _mentionDropdownHome = null;
var _mentionScrollCard = null;
var _mentionDialog = null;

/**
 * Ensures a contenteditable element has a compatible .value getter/setter for tests and form submissions
 * @param {HTMLElement} el
 */
function ensureCommentInputValueProperty(el) {
  if (!el || el.tagName !== 'DIV') return el;
  if (!Object.prototype.hasOwnProperty.call(el, '_hasValueProp')) {
    var initialVal = el.value;
    el._hasValueProp = true;
    var rawText = (typeof initialVal === 'string') ? initialVal : '';
    try {
      Object.defineProperty(el, 'value', {
        get: function() {
          var clone = el.cloneNode(true);
          var pills = clone.querySelectorAll ? clone.querySelectorAll('.tb-mention-pill') : [];
          if (pills && pills.forEach) {
            pills.forEach(function(p) {
              p.replaceWith(document.createTextNode(p.textContent || ''));
            });
          }
          var text = (clone.textContent || clone.innerText || '').replace(/\u00A0/g, ' ');
          if (!text && rawText) return rawText;
          return text;
        },
        set: function(v) {
          rawText = v || '';
          if (!v) {
            el.innerHTML = '';
          } else {
            el.innerHTML = (typeof formatCommentMentions === 'function') ? formatCommentMentions(v) : v;
          }
        },
        configurable: true
      });
      if (typeof initialVal === 'string' && initialVal.length > 0) {
        el.value = initialVal;
      }
    } catch (_) {}
  }
  return el;
}

/**
 * Checks if the text preceding the caret is an exact mention candidate, and converts it to a styled mention pill badge
 * @param {HTMLElement} inputEl
 * @returns {boolean}
 */
function checkAndConvertCompletedMentionOnSpace(inputEl) {
  if (!inputEl) return false;
  var isContentEdit = inputEl.isContentEditable || inputEl.getAttribute('contenteditable') === 'true';
  if (!isContentEdit) return false;

  var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
  if (!sel || !sel.focusNode) return false;

  var node = sel.focusNode;
  if (node.nodeType !== 3) return false; // Must be a text node
  var text = node.textContent || '';
  var offset = sel.focusOffset || text.length;
  var before = text.slice(0, offset);

  var match = before.match(/@([a-zA-Z0-9_]+(?:\s+[a-zA-Z0-9_]+)*)$/);
  if (!match) return false;

  var queryName = match[1].trim().toLowerCase();
  if (!queryName) return false;

  var allCandidates = getDepartmentMentionCandidates(queryName);
  var exact = allCandidates.find(function(c) {
    return c.name.toLowerCase() === queryName || c.label.toLowerCase() === ('@' + queryName);
  });

  if (!exact) return false;

  var beforeMention = before.slice(0, before.length - match[0].length);
  var afterMention = text.slice(offset);

  node.textContent = beforeMention;

  var pill = document.createElement('span');
  pill.className = 'tb-mention-pill';
  pill.setAttribute('contenteditable', 'false');
  pill.textContent = '@' + exact.name;

  var spaceNode = document.createTextNode('\u00A0');
  var parent = node.parentNode;
  if (parent) {
    var next = node.nextSibling;
    parent.insertBefore(pill, next);
    parent.insertBefore(spaceNode, pill.nextSibling);
    if (afterMention) {
      var afterNode = document.createTextNode(afterMention);
      parent.insertBefore(afterNode, spaceNode.nextSibling);
    }
    try {
      var range = document.createRange();
      range.setStartAfter(spaceNode);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (_) {}
  }

  return true;
}

/**
 * Handles typing inside task brief contenteditable description fields (#tdm-desc, .new-task-desc-input)
 * @param {HTMLElement} el
 */
function handleTaskBriefDescInput(el) {
  if (!el) return;

  var text = '';
  var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
  if (sel && sel.focusNode) {
    if (sel.focusNode.nodeType !== 3 || !el.contains(sel.focusNode)) {
      hideMentionDropdown();
      return;
    }
    var nodeText = sel.focusNode.textContent || '';
    var offset = sel.focusOffset || 0;
    text = nodeText.slice(0, offset);
  } else {
    text = el.innerText || el.textContent || '';
  }

  var match = text.match(/@([a-zA-Z0-9_]+(?:\s+[a-zA-Z0-9_]+)*)$/);
  if (match) {
    var query = match[1];
    if (query.split(/\s+/).length <= 6) {
      var allCandidates = getDepartmentMentionCandidates(query);
      if (allCandidates.length > 0) {
        showMentionDropdown(el, query);
        return;
      }
    }
  }

  hideMentionDropdown();
}

function handleTaskCommentInput(inputEl) {
  if (!inputEl) return;
  ensureCommentInputValueProperty(inputEl);

  var text = '';
  var isContentEdit = inputEl.isContentEditable || inputEl.getAttribute('contenteditable') === 'true';
  if (isContentEdit) {
    var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
    if (sel && sel.focusNode) {
      var nodeText = sel.focusNode.textContent || '';
      var offset = sel.focusOffset || 0;
      text = nodeText.slice(0, offset);
    } else {
      text = inputEl.innerText || inputEl.textContent || '';
    }
  } else {
    var val = inputEl.value || '';
    var cursor = (typeof inputEl.selectionStart === 'number') ? inputEl.selectionStart : val.length;
    text = val.slice(0, cursor);
  }

  // Match @query ending at cursor
  var match = text.match(/@([a-zA-Z0-9_]+(?:\s+[a-zA-Z0-9_]+)*)$/);
  if (match) {
    var query = match[1];
    if (query.split(/\s+/).length <= 6) {
      var allCandidates = getDepartmentMentionCandidates(query);
      if (allCandidates.length > 0) {
        showMentionDropdown(inputEl, query);
        return;
      }
    }
  }

  hideMentionDropdown();
}

/**
 * Handles plain-text pasting into task comment box
 * @param {ClipboardEvent} e
 * @param {HTMLElement} inputEl
 */
function handleTaskCommentPaste(e, inputEl) {
  if (e && e.clipboardData) {
    e.preventDefault();
    var text = e.clipboardData.getData('text/plain') || '';
    if (!text) return;
    if (document.queryCommandSupported && document.queryCommandSupported('insertText')) {
      document.execCommand('insertText', false, text);
    } else {
      var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
      if (sel && sel.rangeCount) {
        var range = sel.getRangeAt(0);
        range.deleteContents();
        var textNode = document.createTextNode(text);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
    handleTaskCommentInput(inputEl);
  }
}

/**
 * Renders HTML items inside the mention dropdown
 * @param {HTMLElement} dropdown
 * @param {Array<Object>} candidates
 */
function renderMentionDropdownItems(dropdown, candidates) {
  if (!dropdown) return;
  var html = '';
  candidates.slice(0, 8).forEach(function(c, i) {
    var isGroup = c.role === 'Group';
    var iconHtml = isGroup
      ? '<span style="width:24px;height:24px;border-radius:6px;background:rgba(217,163,35,0.2);color:var(--brand-gold,#f5c542);display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;">#</span>'
      : getAssigneeAvatarHtml(c.name, c.email || c.ic, 24);

    html += '<div class="tb-mention-item' + (i === 0 ? ' active' : '') + '" data-idx="' + i + '" onpointerdown="selectMentionCandidate(' + i + ', event)" ontouchstart="selectMentionCandidate(' + i + ', event)" onmousedown="selectMentionCandidate(' + i + ', event)">'
      + iconHtml
      + '<div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;">'
        + '<div class="tb-mention-name">' + (typeof escapeHtml === 'function' ? escapeHtml(c.name) : c.name) + '</div>'
        + '<div style="font-size:10.5px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + (typeof escapeHtml === 'function' ? escapeHtml(c.desc || '') : (c.desc || '')) + '</div>'
      + '</div>'
      + '<span class="tb-mention-type">' + (isGroup ? 'Group' : (c.role || 'Member')) + '</span>'
      + '</div>';
  });

  dropdown.innerHTML = html;
  dropdown.style.display = 'block';
}

function mentionCaretRect(input) {
  var selection = window.getSelection();
  var node = selection?.focusNode;
  if (!node || !input.contains(node)) return null;
  var range = document.createRange();
  range.setStart(node, selection.focusOffset);
  range.collapse(true);
  var rect = range.getBoundingClientRect();
  if (rect.height || node.nodeType !== 3 || !selection.focusOffset) return rect;
  // Some browsers only report a rectangle for a selected character at an inline boundary.
  range.setStart(node, selection.focusOffset - 1);
  rect = range.getBoundingClientRect();
  return { left: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height };
}

function positionTaskBriefMentionDropdown() {
  var input = _activeMentionTarget;
  var dropdown = document.querySelector('.tb-mentions-dropdown');
  var card = _mentionScrollCard;
  var caret = input && mentionCaretRect(input);
  if (!dropdown?.classList.contains('tb-mentions-at-caret')) return;
  if (!caret?.height || !card) {
    dropdown.style.visibility = 'hidden';
    return;
  }

  var gap = 8;
  var viewport = window.visualViewport;
  var viewTop = viewport?.offsetTop || 0;
  var viewLeft = viewport?.offsetLeft || 0;
  var cardRect = card.getBoundingClientRect();
  var toolbar = input.id === 'tdm-desc' ? input.parentElement.querySelector('.task-brief-toolbar') : null;
  var topbar = card.querySelector('.task-brief-topbar');
  var top = Math.max(viewTop, cardRect.top, topbar?.getBoundingClientRect().bottom || 0, toolbar?.getBoundingClientRect().bottom || 0) + gap;
  var bottom = Math.min(viewTop + (viewport?.height || window.innerHeight), cardRect.bottom) - gap;
  var left = Math.max(viewLeft, cardRect.left) + gap;
  var right = Math.min(viewLeft + (viewport?.width || window.innerWidth), cardRect.right) - gap;
  var below = bottom - caret.bottom - gap;
  var above = caret.top - top - gap;
  if (caret.bottom < top - gap || caret.top > bottom || right <= left || Math.max(below, above) < 44) {
    dropdown.style.visibility = 'hidden';
    return;
  }

  var width = Math.min(360, right - left);
  dropdown.style.width = width + 'px';
  var desiredHeight = Math.min(240, dropdown.scrollHeight + 2);
  var useBelow = below >= desiredHeight || below >= above;
  dropdown.style.maxHeight = Math.min(240, useBelow ? below : above) + 'px';
  var x = Math.min(right - width, Math.max(left, caret.left));
  var y = useBelow ? caret.bottom + gap : caret.top - gap - dropdown.getBoundingClientRect().height;
  dropdown.style.left = x + 'px';
  dropdown.style.top = y + 'px';
  dropdown.style.visibility = '';
}

function resetTaskMentionPlacement(dropdown) {
  if (!_mentionDropdownHome) return;
  _mentionDropdownHome.appendChild(dropdown);
  _mentionDropdownHome = null;
  _mentionDialog?.removeAttribute('aria-owns');
  _mentionDialog = null;
  dropdown.removeAttribute('id');
  dropdown.classList.remove('tb-mentions-at-caret');
  ['width', 'max-height', 'top', 'left', 'visibility'].forEach(function (property) {
    dropdown.style.removeProperty(property);
  });
  _mentionScrollCard?.removeEventListener('scroll', positionTaskBriefMentionDropdown, true);
  _mentionScrollCard = null;
  window.removeEventListener('resize', positionTaskBriefMentionDropdown);
  window.visualViewport?.removeEventListener('scroll', positionTaskBriefMentionDropdown);
  window.visualViewport?.removeEventListener('resize', positionTaskBriefMentionDropdown);
}

/**
 * Renders the floating mention dropdown menu
 * @param {HTMLElement} inputEl
 * @param {string} query
 */
function showMentionDropdown(inputEl, query) {
  var dropdown = (typeof document !== 'undefined') ? document.querySelector('.tb-mentions-dropdown') : null;
  if (!dropdown) return;

  var qClean = (query || '').trim();
  var candidates = qClean ? getDepartmentMentionCandidates(qClean) : [];
  _currentMentionCandidates = candidates;
  _activeMentionIndex = 0;

  if (!candidates.length) {
    hideMentionDropdown();
    return;
  }

  _activeMentionTarget = inputEl;
  var host = inputEl?.matches?.('.task-editable-desc, .tb-comment-edit-input') && inputEl.closest('[role="dialog"]');
  if (host) {
    if (!_mentionDropdownHome) {
      _mentionDropdownHome = dropdown.parentElement;
      // Keep the picker out of the transformed task page and scrolling modal card.
      dropdown.id = 'task-brief-mentions-list';
      document.body.appendChild(dropdown);
      window.addEventListener('resize', positionTaskBriefMentionDropdown);
      window.visualViewport?.addEventListener('scroll', positionTaskBriefMentionDropdown);
      window.visualViewport?.addEventListener('resize', positionTaskBriefMentionDropdown);
    }
    if (_mentionDialog !== host) {
      _mentionDialog?.removeAttribute('aria-owns');
      _mentionDialog = host;
      host.setAttribute('aria-owns', dropdown.id);
    }
    var card = inputEl.closest('.task-brief-modal-card, .task-create-modal-card');
    if (card !== _mentionScrollCard) {
      _mentionScrollCard?.removeEventListener('scroll', positionTaskBriefMentionDropdown, true);
      _mentionScrollCard = card;
      _mentionScrollCard?.addEventListener('scroll', positionTaskBriefMentionDropdown, true);
    }
    dropdown.classList.add('tb-mentions-at-caret');
    dropdown.style.visibility = 'hidden';
  } else {
    resetTaskMentionPlacement(dropdown);
  }
  renderMentionDropdownItems(dropdown, candidates);
  if (host) positionTaskBriefMentionDropdown();
}

/**
 * Hides the mention dropdown
 */
function hideMentionDropdown() {
  var dropdown = (typeof document !== 'undefined') ? document.querySelector('.tb-mentions-dropdown') : null;
  if (dropdown) {
    dropdown.style.display = 'none';
    resetTaskMentionPlacement(dropdown);
  }
  _activeMentionTarget = null;
  _currentMentionCandidates = [];
  _activeMentionIndex = 0;
}

/**
 * Handles keyboard navigation for the active mention picker.
 * @param {KeyboardEvent} e
 * @param {HTMLElement} inputEl
 */
function handleTaskMentionKeyDown(e, inputEl) {
  var dropdown = (typeof document !== 'undefined') ? document.querySelector('.tb-mentions-dropdown') : null;
  if (_activeMentionTarget !== inputEl || !dropdown || dropdown.style.display === 'none' || !_currentMentionCandidates.length ||
      !['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) return false;
  if (dropdown.style.visibility === 'hidden' && e.key !== 'Escape') return false;
  e.preventDefault();
  e.stopPropagation?.();
  if (e.key === 'Escape') {
    hideMentionDropdown();
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    selectMentionCandidate(_activeMentionIndex);
  } else {
    var items = dropdown.querySelectorAll('.tb-mention-item');
    var step = e.key === 'ArrowDown' ? 1 : -1;
    _activeMentionIndex = (_activeMentionIndex + step + items.length) % items.length;
    updateActiveMentionItem(items);
  }
  return true;
}

function handleTaskCommentKeyDown(e, inputEl) {
  ensureCommentInputValueProperty(inputEl);
  if (handleTaskMentionKeyDown(e, inputEl)) return;

  // Spacebar handling: If user typed an exact complete candidate name, immediately turn into mention badge!
  if (e.key === ' ' || e.key === 'Spacebar') {
    var converted = checkAndConvertCompletedMentionOnSpace(inputEl);
    if (converted) {
      e.preventDefault();
      hideMentionDropdown();
      return;
    }
    hideMentionDropdown();
  }

  if (inputEl.dataset?.editCid) {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') cancelEditTaskComment(inputEl.dataset.taskId, inputEl.dataset.editCid);
      else saveEditTaskComment(inputEl.dataset.taskId, inputEl.dataset.editCid);
    }
    return;
  }

  // Enter or Ctrl+Enter submits comment (Shift+Enter inserts newline in multiline)
  if (e.key === 'Enter') {
    if ((e.ctrlKey || e.metaKey) || !e.shiftKey) {
      e.preventDefault();
      handleTaskCommentSubmit(inputEl);
    }
  }
}

function updateActiveMentionItem(items) {
  items.forEach(function(el, i) {
    el.classList.toggle('active', i === _activeMentionIndex);
    if (i === _activeMentionIndex && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  });
}

function placeCaretAtEnd(el) {
  if (!el || typeof window === 'undefined' || !window.getSelection) return;
  try {
    el.focus();
    var range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } catch (_) {}
}

/**
 * Inserts the chosen mention candidate into the comment input
 * @param {number} idx
 * @param {Event} [event]
 */
function selectMentionCandidate(idx, event) {
  if (event) {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
  }
  var candidate = _currentMentionCandidates[idx];
  if (!candidate) return;

  var input = _activeMentionTarget || ((typeof document !== 'undefined') ? document.querySelector('.tb-comment-input') : null);
  if (!input) return;
  var isBrief = input.matches?.('.task-editable-desc');

  ensureCommentInputValueProperty(input);

  if (input.isContentEditable || input.getAttribute('contenteditable') === 'true') {
    var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
    if (isBrief && (sel?.focusNode?.nodeType !== 3 || !input.contains(sel.focusNode))) {
      hideMentionDropdown();
      return;
    }
    if (sel && sel.focusNode) {
      var node = sel.focusNode;
      if (node.nodeType === 3) {
        var nodeText = node.textContent || '';
        var offset = sel.focusOffset;
        var beforeC = nodeText.slice(0, offset);
        var afterC = nodeText.slice(offset);
        var newBeforeC = beforeC.replace(/@([a-zA-Z0-9_\s]*)$/, '');
        if (isBrief && newBeforeC === beforeC) {
          hideMentionDropdown();
          return;
        }
        node.textContent = newBeforeC;

        var pill = document.createElement('span');
        pill.className = 'tb-mention-pill';
        pill.setAttribute('contenteditable', 'false');
        pill.textContent = '@' + candidate.name;

        var spaceNode = document.createTextNode('\u00A0');
        var parent = node.parentNode;
        if (parent) {
          var next = node.nextSibling;
          parent.insertBefore(pill, next);
          parent.insertBefore(spaceNode, pill.nextSibling);
          if (afterC) {
            var afterNode = document.createTextNode(afterC);
            parent.insertBefore(afterNode, spaceNode.nextSibling);
          }
          try {
            var range = document.createRange();
            range.setStartAfter(spaceNode);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
          } catch (_) {}
        }
      } else {
        var curText = (input.innerText || input.textContent || '').replace(/\u00A0/g, ' ');
        var replaced = curText.replace(/@([a-zA-Z0-9_\s]*)$/, '') + '@' + candidate.name + ' ';
        input.innerHTML = (typeof formatCommentMentions === 'function') ? formatCommentMentions(replaced) : replaced;
        if (typeof placeCaretAtEnd === 'function') placeCaretAtEnd(input);
      }
    } else {
      var curText2 = (input.innerText || input.textContent || '').replace(/\u00A0/g, ' ');
      var replaced2 = curText2.replace(/@([a-zA-Z0-9_\s]*)$/, '') + '@' + candidate.name + ' ';
      input.innerHTML = (typeof formatCommentMentions === 'function') ? formatCommentMentions(replaced2) : replaced2;
      if (typeof placeCaretAtEnd === 'function') placeCaretAtEnd(input);
    }
    input.focus();
  } else {
    var val = input.value || '';
    var cursor = (typeof input.selectionStart === 'number') ? input.selectionStart : val.length;
    var before = val.slice(0, cursor);
    var after = val.slice(cursor);

    var newBefore = before.replace(/@([a-zA-Z0-9_\s]*)$/, '@' + candidate.name + ' ');
    input.value = newBefore + after;
    var newCursor = newBefore.length;
    if (typeof input.setSelectionRange === 'function') {
      input.setSelectionRange(newCursor, newCursor);
    }
    input.focus();
  }

  hideMentionDropdown();
  if (isBrief) input.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Retrieves supported groups and member names from the current directory.
 * @returns {Array<string>}
 */
function getAllMentionCandidateNames() {
  var names = ['all', 'everyone', 'everybody', 'Secretariat', 'Logistics', 'Media', 'HQ', 'Officers', 'Officer',
    'NCO', 'NCOs', 'Hotel', 'Hotel Platoon', 'Papa', 'Alpha', 'Zulu', 'admin', 'admins', 'superadmin', 'superadmins',
    'creator', 'Jeshua Koh', 'Tester Account'];
  if (typeof sessionGet === 'function') names.push(sessionGet('name'));
  getMentionDirectoryMembers(_cachedDepartmentMembers).forEach(function(member) { names.push(member.name); });
  return names;
}

function _safeCommentMentionToken(str) {
  if (!str) return '';
  if (typeof escapeHtml === 'function') return escapeHtml(str);
  if (typeof window !== 'undefined' && typeof window.escapeHtml === 'function') return window.escapeHtml(str);
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Wraps @mentions in styled mention badges matching full member & group names
 * @param {string} text
 * @returns {string}
 */
function formatCommentMentions(text) {
  var safe = _safeCommentMentionToken(text);
  return safe.includes('@') ? highlightPortalMentions(safe, getAllMentionCandidateNames()) : safe;
}

function formatTaskDescriptionMentions(html, editableChecklist) {
  if (typeof sanitizeHtml !== 'function') return formatCommentMentions(html);
  var safe = sanitizeHtml(html, { editableChecklist: editableChecklist });
  if (typeof HTMLTemplateElement !== 'undefined' && typeof window !== 'undefined' && typeof window.linkifyTaskBriefUrls === 'function' &&
      /https?:\/\/|www\./i.test(safe)) {
    var template = document.createElement('template');
    template.innerHTML = safe;
    if (window.linkifyTaskBriefUrls(template.content)) safe = template.innerHTML;
  }
  return safe.includes('@') ? highlightPortalMentions(safe, getAllMentionCandidateNames()) : safe;
}


/**
 * Backward compatibility helpers
 */
function handleTaskDetailDescChange(val) {
  var descEl = document.getElementById('tdm-desc');
  if (descEl) descEl.textContent = val;
}

function saveActiveTaskBrief() {
  queueTaskBriefEdit(document.getElementById('tdm-desc'), 'description');
  handleTaskDescBlur();
}

/**
 * Resolves temporary optimistic task IDs to persisted database IDs before database queries
 * @param {string|number} id
 * @returns {Promise<string|number>}
 */
async function resolveRealTaskId(id) {
  if (!id) return id;
  var strId = String(id);
  if (!strId.startsWith('temp_')) return id;

  var t = findManagedTask(id);
  if (t) {
    if (t._realDbId && !String(t._realDbId).startsWith('temp_')) return t._realDbId;
    if (t.id && !String(t.id).startsWith('temp_')) return t.id;
    if (t._creationPromise) {
      try {
        var resolved = await t._creationPromise;
        if (resolved && !String(resolved).startsWith('temp_')) {
          t.id = resolved;
          t._realDbId = resolved;
          return resolved;
        }
      } catch (_) {}
    }
  }

  // Look in _allLoadedTasks for matching task title
  if (t && t.title) {
    var match = _allLoadedTasks.find(function(x) {
      return String(x.id) !== strId && !String(x.id).startsWith('temp_') && x.title === t.title;
    });
    if (match && match.id) {
      t.id = match.id;
      t._realDbId = match.id;
      return match.id;
    }
    // Query PostgREST
    var client = getSupaClient();
    if (client) {
      try {
        var rows = await client.get('bb_tasks?title=eq.' + encodeURIComponent(t.title) + '&order=created_at.desc&limit=1');
        if (Array.isArray(rows) && rows[0] && rows[0].id) {
          t.id = rows[0].id;
          t._realDbId = rows[0].id;
          delete _taskMap[strId];
          _taskMap[rows[0].id] = t;
          return rows[0].id;
        }
      } catch (_) {}
    }
  }

  return id;
}

/**
 * Saves a specific field on active task instantly with optimistic update
 */
async function saveTaskField(id, field, value) {
  var t = findManagedTask(id);
  if (!t) return;
  if (!['title', 'description', 'priority', 'due_date', 'estimate', 'project_name', 'attachments', 'subtasks', 'links', 'status', 'assignee_name', 'assignee_ic'].includes(field)) return;
  if (field === 'status') return memberUpdateTaskStatus(id, value);
  if (t.parent_task_id) return saveLinkedSubtaskFields(t, { [field]: value });
  if (field === 'attachments') return saveTaskAttachments(id, value);
  if (field === 'subtasks') return saveTaskSubtasks(id, value);
  if (field === 'links') return saveTaskLinks(id, value);
  if (field === 'assignee_name') return selectTaskDetailAssignee(value);

  var effectiveId = id;
  if (String(id).startsWith('temp_')) {
    effectiveId = await resolveRealTaskId(id);
  }

  if (field === 'estimate' || field === 'project_name') {
    var clientMeta = getSupaClient();
    if (!clientMeta || String(effectiveId).startsWith('temp_')) return;
    try {
      var baseMeta = t;
      var metadata = { [field]: value };
      for (var attempt = 0; attempt < 3; attempt++) {
        var nextMeta = buildTaskDescriptionWithMeta(baseMeta, baseMeta.description, metadata);
        var savedMeta = await commitTaskBriefField(effectiveId, 'description', baseMeta.description, nextMeta, metadata);
        if (savedMeta.saved) {
          applyTaskBriefRow({ id: effectiveId, description: savedMeta.task.description, [field]: value });
          broadcastTaskBriefSaved(effectiveId);
          return true;
        }
        baseMeta = savedMeta.task;
      }
      throw new Error('Task metadata changed while saving.');
    } catch (_) {
      if (typeof showToast === 'function') showToast('Could not save the task update. Please retry.', 'error');
      return false;
    }
  }

  var currentVal = t[field];
  if (currentVal === value) return;
  if (typeof currentVal === 'string' && typeof value === 'string' && currentVal.trim() === value.trim()) return;
  t[field] = value;
  _taskMap[id] = t;
  if (effectiveId !== id) _taskMap[effectiveId] = t;
  if (typeof window !== 'undefined') {
    window._taskMap = window._taskMap || {};
    window._taskMap[id] = t;
    if (effectiveId !== id) window._taskMap[effectiveId] = t;
  }
  var loaded = _allLoadedTasks.find(function(x) { return String(x.id) === String(id) || String(x.id) === String(effectiveId); });
  if (loaded) loaded[field] = value;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('bb_cached_tasks', JSON.stringify(_allLoadedTasks));
    }
  } catch (_) {}
  // Optimistic updates on board
  if (_tasksViewMode === 'board') {
    renderActiveProjectSubView();
  } else if (_tasksViewMode === 'mytasks') {
    renderMyTasksView();
  } else if (_tasksViewMode === 'projects') {
    renderProjectsView();
  }

  if (field === 'description' || field === 'due_date') {
    if (typeof syncTaskNotifications === 'function' && typeof _allLoadedTasks !== 'undefined') {
      syncTaskNotifications(_allLoadedTasks);
    } else if (typeof window !== 'undefined' && typeof window.syncTaskNotifications === 'function' && typeof window._allLoadedTasks !== 'undefined') {
      window.syncTaskNotifications(window._allLoadedTasks);
    }
    if (field === 'due_date') {
      notifyTaskDueUrgency(t);
    }
  }

  // Background async patch with graceful fallback
  var client = getSupaClient();
  if (client && !String(effectiveId).startsWith('temp_')) {
    var patch = {};
    patch[field] = value;
    try {
      await patchTaskInDatabase(client, effectiveId, patch);
      if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') {
        window.PortalRealtime.broadcast('tasks', 'update', { id: effectiveId, field: field, value: value });
      }
      if (typeof showToast === 'function') {
        showToast('Task updated', 'info', 1000);
      }
    } catch (err) {
      console.warn('Background patch error for field ' + field + ':', err);
      if (typeof showToast === 'function') {
        showToast('Failed to save task update.', 'error');
      }
    }
  } else if (typeof showToast === 'function') {
    showToast('Task updated', 'info', 1000);
  }
}

/**
 * Interactive Status Menu for Task Brief (Image 2)
 */
function toggleTaskDetailStatusMenu(e) {
  if (e) e.stopPropagation();
  var otherMenu = document.querySelector('.tdm-assignee-dropdown');
  if (otherMenu) otherMenu.style.display = 'none';
  var menu = document.querySelector('.tdm-status-dropdown');
  if (!menu) return;
  if (menu.style.display === 'block') {
    menu.style.display = 'none';
    return;
  }
  var task = findManagedTask(_activeDetailTaskId);
  var pName = task ? (getTaskProjectName(task) || _activeProject) : _activeProject;
  var pStatuses = getProjectStatuses(pName);
  var html = '';
  pStatuses.forEach(function(sObj) {
    var color = sObj.color || (sObj.isCustom ? 'var(--text-secondary)' : '#64748b');
    html += '<div class="task-prop-dropdown-item" onclick="selectTaskDetailStatus(\'' + sObj.id + '\')">'
      + '<span style="width:8px;height:8px;border-radius:50%;background:' + color + ';display:inline-block;"></span>'
      + '<span>' + (typeof escapeHtml === 'function' ? escapeHtml(sObj.label) : sObj.label) + '</span>'
      + '</div>';
  });
  menu.innerHTML = html;
  menu.style.display = 'block';
}

function selectTaskDetailStatus(status) {
  if (!_activeDetailTaskId) return;
  var task = findManagedTask(_activeDetailTaskId);
  if (!task) return;
  var pName = getTaskProjectName(task) || _activeProject;
  if (!isValidTaskStatus(status, pName)) return;
  var taskId = _activeDetailTaskId;
  memberUpdateTaskStatus(taskId, status).then(function(saved) {
    if (_activeDetailTaskId !== taskId || !saved) return;
    var pStatuses = getProjectStatuses(pName);
    var sConf = pStatuses.find(function(s) { return s.id.toLowerCase() === status.toLowerCase() || s.label.toLowerCase() === status.toLowerCase(); }) || STATUS_CONFIG[status] || { label: status, color: '#3b82f6' };
    var statusDot = document.querySelector('.tdm-status-dot');
    if (statusDot) statusDot.style.background = sConf.color || (sConf.isCustom ? 'var(--text-secondary)' : '#3b82f6');
    var statusText = document.querySelector('.tdm-status-text');
    if (statusText) statusText.textContent = sConf.label;
  });
  var menu = document.querySelector('.tdm-status-dropdown');
  if (menu) menu.style.display = 'none';
}

/**
 * Interactive Assignee Menu for Task Brief (Image 2)
 */
async function toggleTaskDetailAssigneeMenu(e) {
  if (e) e.stopPropagation();
  var otherMenu = document.querySelector('.tdm-status-dropdown');
  if (otherMenu) otherMenu.style.display = 'none';
  var menu = document.querySelector('.tdm-assignee-dropdown');
  if (!menu) return;
  if (menu.style.display === 'block') {
    menu.style.display = 'none';
    return;
  }

  // 1. GATHER ALL SYNCHRONOUS AVAILABLE MEMBERS IMMEDIATELY
  var membersMap = {};

  // Current session user
  var myName = (typeof sessionGet === 'function') ? sessionGet('name') : '';
  var myIc = (typeof sessionGet === 'function') ? sessionGet('ic') : '';
  var myRank = (typeof sessionGet === 'function') ? sessionGet('rank') : '';
  var myDept = (typeof sessionGet === 'function') ? sessionGet('department') : '';
  if (!myName && typeof document !== 'undefined') {
    var sbName = document.getElementById('sidebar-user-name');
    if (sbName && sbName.textContent && sbName.textContent.trim() !== 'Member') {
      myName = sbName.textContent.trim();
    }
  }
  if (myName) {
    membersMap[myName] = {
      name: myName,
      ic: myIc || '',
      rank: myRank || '',
      department: myDept || 'HQ'
    };
  }

  // Cached department members
  if (Array.isArray(_cachedDepartmentMembers)) {
    _cachedDepartmentMembers.forEach(function(m) {
      if (m && m.name && isMemberDepartmentRole(m)) membersMap[m.name] = m;
    });
  }

  // Existing task assignees from all loaded tasks
  _allLoadedTasks.forEach(function(t) {
    if (t.assignee_name && t.assignee_name !== 'Unassigned') {
      if (!membersMap[t.assignee_name]) {
        membersMap[t.assignee_name] = {
          name: t.assignee_name,
          ic: t.assignee_ic || '',
          department: t.department || 'Department NCO'
        };
      }
    }
  });

  var renderMenuHtml = function(map) {
    var list = Object.keys(map).map(function(k) { return map[k]; });
    var uAvatar = getAssigneeAvatarHtml('Unassigned', '', 20);
    var html = '<div class="task-prop-dropdown-item" onclick="selectTaskDetailAssignee(\'\', \'Unassigned\')">'
      + uAvatar
      + '<span style="font-weight:600;">Unassigned</span></div>';

    list.sort(function(a, b) { return a.name.localeCompare(b.name); });
    list.forEach(function(m) {
      if (!m.name) return;
      var safeName = (typeof escapeHtml === 'function') ? escapeHtml(m.name) : m.name;
      var safeIc = (typeof escapeHtml === 'function') ? escapeHtml(m.ic || '') : (m.ic || '');
      var dTag = m.department ? (m.department.toLowerCase() === 'department nco' ? 'Department NCO' : m.department) : (m.rank || 'NCO');
      var itemAvatar = getAssigneeAvatarHtml(m.name, m.ic, 20);
      html += '<div class="task-prop-dropdown-item" onclick="selectTaskDetailAssignee(\'' + safeIc + '\', \'' + safeName + '\')">'
        + itemAvatar
        + '<span style="flex:1;">' + safeName + '</span>'
        + '<span style="font-size:10px;color:var(--text-muted);background:var(--surface-tint);padding:2px 6px;border-radius:4px;">' + escapeHtml(dTag) + '</span>'
        + '</div>';
    });
    return html;
  };

  // Render immediately with 0ms delay!
  menu.innerHTML = renderMenuHtml(membersMap);
  menu.style.display = 'block';

  // 2. BACKGROUND REMOTE FETCH WITH 2.0s TIMEOUT RACE
  var client = getSupaClient();
  if (client) {
    var fetchPromise = client.get('bb_members?select=ic,email,name,rank,department&order=name.asc');
    var timeoutPromise = new Promise(function(resolve) { setTimeout(function() { resolve([]); }, 2000); });
    try {
      var members = await Promise.race([fetchPromise, timeoutPromise]);
      if (Array.isArray(members) && members.length) {
        var eligible = members.filter(isMemberDepartmentRole);
        _cachedDepartmentMembers = eligible;
        eligible.forEach(function(m) {
          if (m && m.name) membersMap[m.name] = m;
        });
        menu.innerHTML = renderMenuHtml(membersMap);
      }
    } catch (err) {
      console.warn('Failed to refresh members in background:', err);
    }
  }
}

function taskAssigneeTokens(value) {
  return String(value || '').split(',').map(function(item) { return item.trim().toLowerCase(); }).filter(Boolean);
}

function taskAssignmentChanged(before, after) {
  var keys = function(task) {
    var ids = getTaskAssigneeKeys(task);
    return Array.from(new Set(ids.length ? ids : taskAssigneeTokens(task.assignee_name))).sort().join(',');
  };
  return !before || keys(before) !== keys(after);
}

function publishTaskAssignment(task) {
  if (!task?.id || (!task.assignee_ic && !task.assignee_name)) return Promise.resolve(false);
  var session = typeof sessionGet === 'function' ? sessionGet : function() { return ''; };
  var event = {
    id: task.id,
    taskId: task.id,
    title: task.title,
    assignee_name: task.assignee_name,
    assignee_ic: task.assignee_ic,
    assignee_email: task.assignee_email,
    creator_name: session('name') || task.creator_name,
    creator_ic: session('ic') || task.creator_ic,
    creator_email: session('email') || task.creator_email,
    updated_at: new Date().toISOString()
  };
  if (typeof window !== 'undefined') {
    window.notifyPortalTaskAssignment?.(event, false, true);
    window.PortalRealtime?.broadcast?.('task_assigned', 'create', event);
  }

  var identities = getTaskAssigneeKeys(task);
  var recipients = identities.length ? identities : taskAssigneeTokens(task.assignee_name);
  var actor = [session('ic'), session('email'), session('name')].flatMap(taskAssigneeTokens);
  var targetUsers = Array.from(new Set(recipients.filter(function(value) {
    return value && value !== 'unassigned';
  })));
  var selfAssigned = targetUsers.length > 0 && targetUsers.every(function(value) {
    return actor.includes(value);
  });
  var dispatch = typeof sendPortalPushNotification === 'function'
    ? sendPortalPushNotification
    : (typeof window !== 'undefined' && typeof window.sendPortalPushNotification === 'function'
      ? window.sendPortalPushNotification
      : null);
  if (dispatch && targetUsers.length) {
    var titleText = task.title || 'Task Update';
    var bodyText = selfAssigned
      ? ('You assigned yourself a task: ' + titleText)
      : ((event.creator_name || 'A member') + ' assigned a task: ' + titleText);
    return Promise.resolve(dispatch({
      type: 'task_assigned',
      title: 'Task Assigned: ' + titleText,
      body: bodyText,
      targetUsers: targetUsers,
      tab: 'tasks',
      targetId: task.id,
      onSignInRequired: function() {
        if (typeof showToast === 'function') {
          showToast('Task assigned. Sign out and sign back in to restore mobile push alerts.', 'warning', 7000);
        }
      }
    })).catch(function() { return false; });
  }
  return Promise.resolve(false);
}

/**
 * Dispatches an immediate mobile push alert (FCM + Web Push) when a task's due date
 * is set/created within 2 days (due soon) or already overdue.
 * Deduplicated once per task + alert kind + day to avoid repeat pushes on edits.
 * @param {Object} task
 */
function notifyTaskDueUrgency(task) {
  if (!task || !task.id || String(task.id).startsWith('temp_') || !task.due_date) return false;
  if (!task.assignee_ic && !task.assignee_email && !task.assignee_name && !task.assignee) return false;
  var overdueId = getOverdueTaskReminder(task);
  var dueSoonId = overdueId ? null : getDueSoonTaskReminder(task);
  var reminderId = overdueId || dueSoonId;
  if (!reminderId) return false;

  var pushKey = reminderId + ':' + getTaskMalaysiaDay(Date.now());
  try {
    if (typeof localStorage !== 'undefined') {
      var sentList = JSON.parse(localStorage.getItem('bb_pushed_task_due_alerts') || '[]');
      if (Array.isArray(sentList) && sentList.indexOf(pushKey) !== -1) return false;
      sentList = Array.isArray(sentList) ? sentList : [];
      sentList.push(pushKey);
      if (sentList.length > 200) sentList = sentList.slice(-150);
      localStorage.setItem('bb_pushed_task_due_alerts', JSON.stringify(sentList));
    }
  } catch (_) {}

  var identities = getTaskAssigneeKeys(task);
  var recipients = identities.length ? identities : taskAssigneeTokens(task.assignee_name || task.assignee);
  var targetUsers = Array.from(new Set(recipients.filter(function(value) {
    return value && value !== 'unassigned';
  })));
  if (!targetUsers.length) return false;

  var dispatch = typeof sendPortalPushNotification === 'function'
    ? sendPortalPushNotification
    : (typeof window !== 'undefined' && typeof window.sendPortalPushNotification === 'function' ? window.sendPortalPushNotification : null);
  if (!dispatch) return false;

  var isOverdue = Boolean(overdueId);
  var diffDays = getTaskDaysUntilDue(task.due_date);
  var dueText = isOverdue
    ? ('Overdue since ' + formatTaskDueDateStr(task.due_date))
    : (diffDays === 0 ? 'Due today' : (diffDays === 1 ? 'Due tomorrow' : 'Due in 2 days'));
  var safeTitle = task.title || 'Assigned task';
  dispatch({
    type: isOverdue ? 'task_overdue' : 'task_due_soon',
    title: isOverdue ? ('Overdue task: ' + safeTitle) : ('Task due soon: ' + safeTitle),
    body: dueText + ' — open Projects & Tasks to review.',
    targetUsers: targetUsers,
    tab: 'tasks',
    targetId: task.id
  }).catch(function() {});
  return true;
}

async function selectTaskDetailAssignee(ic, name) {
  if (!findManagedTask(_activeDetailTaskId)) return;
  if (!_activeDetailTaskId) return;
  var tid = _activeDetailTaskId;
  var cleanName = name === 'Unassigned' ? '' : name;
  var cleanIc = ic || '';

  var t = findManagedTask(tid);
  var loaded = _allLoadedTasks.find(function(x) { return String(x.id) === String(tid); });
  var previous = { assignee_name: t.assignee_name, assignee_ic: t.assignee_ic, assignee_email: t.assignee_email };
  var assignment = { assignee_name: cleanName || null, assignee_ic: cleanIc || null, assignee_email: null };
  if (!taskAssignmentChanged(previous, assignment) || t._assignmentPending) {
    var dropdown = document.querySelector('.tdm-assignee-dropdown');
    if (dropdown) dropdown.style.display = 'none';
    return;
  }
  if (t.parent_task_id) {
    t._assignmentPending = true;
    try {
      if (await saveSubtaskAssignee(t, assignment.assignee_ic, assignment.assignee_name)) {
        var childMenu = document.querySelector('.tdm-assignee-dropdown');
        if (childMenu) childMenu.style.display = 'none';
      }
    } finally {
      delete t._assignmentPending;
    }
    return;
  }
  var affected = Array.from(new Set([t, loaded].filter(Boolean)));
  affected.forEach(function(task) {
    Object.assign(task, assignment);
    task._assignmentPending = true;
  });

  var aNameEl = document.getElementById('tdm-assignee');
  if (aNameEl) aNameEl.textContent = cleanName || 'Unassigned';
  var aAvatar = document.querySelector('.tdm-assignee-avatar');
  if (aAvatar) {
    if (cleanName && (!cleanIc || cleanIc.indexOf('@') === -1)) {
      if (typeof isPortalCreator === 'function' && isPortalCreator(cleanName, cleanIc)) {
        cleanIc = 'jeshuakoh2008@gmail.com';
      } else {
        var sResolver = (typeof resolveMemberDirectoryInfo === 'function')
          ? resolveMemberDirectoryInfo
          : (typeof window !== 'undefined' && typeof window.resolveMemberDirectoryInfo === 'function' ? window.resolveMemberDirectoryInfo : null);
        if (sResolver) {
          var dirS = sResolver(cleanName || cleanIc);
          if (dirS) {
            if (!cleanName && dirS.name) cleanName = dirS.name;
            if (!cleanIc && (dirS.email || dirS.ic)) cleanIc = dirS.email || dirS.ic;
          }
        }
      }
    }
    var isCreator = (typeof isPortalCreator === 'function') ? isPortalCreator(cleanName, cleanIc) : /jeshua\s+koh/i.test(cleanName);
    var photoUrl = (typeof getMemberAvatarUrl === 'function') ? getMemberAvatarUrl(cleanName, cleanIc) : null;
  if (typeof getMemberAvatarUrl !== 'function') {
    var pMap = (typeof _memberPfpsMap !== 'undefined' && _memberPfpsMap)
      ? _memberPfpsMap
      : ((typeof window !== 'undefined' && window._memberPfpsMap)
        ? window._memberPfpsMap
        : ((typeof global !== 'undefined' && global._memberPfpsMap)
          ? global._memberPfpsMap
          : null));
    if (pMap) {
      if (cleanIc && pMap[cleanIc.toLowerCase()]) photoUrl = pMap[cleanIc.toLowerCase()];
      else if (cleanName && pMap[cleanName.toLowerCase()]) photoUrl = pMap[cleanName.toLowerCase()];
    }
  }
    var tooltip = (cleanName || 'Unassigned') + (isCreator ? ' (Portal Creator)' : '');
    aAvatar.title = tooltip;
    aAvatar.setAttribute('aria-label', tooltip);
    aAvatar.style.cursor = 'pointer';
    var outlineInfo = (typeof getMemberAvatarOutline === 'function')
      ? getMemberAvatarOutline(cleanIc || cleanName, cleanName)
      : (isCreator ? { style: 'rgb', config: { className: 'avatar-outline-rgb' } } : null);
    aAvatar.classList.toggle('task-avatar-unassigned', !cleanName);
    if (!cleanName) {
      aAvatar.innerHTML = TASK_UNASSIGNED_ICON;
      aAvatar.classList.remove('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      aAvatar.style.removeProperty('background');
    } else if (photoUrl) {
      aAvatar.innerHTML = '<img src="' + (typeof escapeHtml === 'function' ? escapeHtml(photoUrl) : photoUrl) + '" style="width:100%;height:100%;object-fit:cover;border-radius:50%;display:block;" alt="' + (typeof escapeHtml === 'function' ? escapeHtml(cleanName) : cleanName) + '"/>';
      aAvatar.classList.remove('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      aAvatar.style.background = 'transparent';
    } else if (isCreator) {
      aAvatar.innerHTML = '';
      aAvatar.textContent = 'J';
      var isRgb = (outlineInfo && outlineInfo.style === 'rgb');
      if (isRgb) {
        aAvatar.classList.add('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      } else {
        aAvatar.classList.remove('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      }
      aAvatar.style.background = '#083830';
    } else {
      var inits = (typeof getMemberAvatarInitial === 'function') ? getMemberAvatarInitial(cleanName) : (!cleanName || cleanName === 'Unassigned' ? 'U' : (cleanName.trim().charAt(0).toUpperCase() || '?'));
      aAvatar.innerHTML = '';
      aAvatar.textContent = inits;
      aAvatar.classList.remove('creator-outline-avatar', 'creator-snow-avatar', 'creator-rgb-avatar');
      aAvatar.style.background = (typeof getMemberAvatarColor === 'function') ? getMemberAvatarColor(cleanName) : getAssigneeAvatarBg(cleanName);
    }
    if (typeof applyAvatarOutlineElement === 'function') {
      applyAvatarOutlineElement(aAvatar, outlineInfo ? outlineInfo.style : (isCreator ? 'rgb' : 'none'));
    }
  }
  var menu = document.querySelector('.tdm-assignee-dropdown');
  if (menu) menu.style.display = 'none';

  // Instant in-memory optimistic render
  if (_tasksViewMode === 'board') {
    renderActiveProjectSubView();
  } else if (_tasksViewMode === 'mytasks') {
    renderMyTasksView();
  }

  var effectiveTid;
  try {
    effectiveTid = await resolveRealTaskId(tid);
    var client = getSupaClient();
    if (!client || String(effectiveTid).startsWith('temp_')) throw new Error('Task is unavailable');
    var patch = { assignee_name: assignment.assignee_name, assignee_ic: assignment.assignee_ic };
    if (previous.assignee_email) patch.assignee_email = null;
    await patchTaskInDatabase(client, effectiveTid, patch);
  } catch (err) {
    affected.forEach(function(task) { Object.assign(task, previous); });
    refreshCurrentTasksView(tid);
    if (typeof showToast === 'function') showToast('Could not save the assignment. Try again.', 'warning');
    return;
  } finally {
    affected.forEach(function(task) { delete task._assignmentPending; });
  }
  if (cleanName) publishTaskAssignment(Object.assign({}, t, assignment, { id: effectiveTid }));
  if (typeof window !== 'undefined') {
    window.PortalRealtime?.broadcast?.('tasks', 'update', {
      id: effectiveTid,
      field: 'assignee_name',
      value: assignment.assignee_name,
      assignee_name: assignment.assignee_name,
      assignee_ic: assignment.assignee_ic,
      title: t.title
    });
  }
  if (typeof showToast === 'function') showToast('Assigned to ' + (cleanName || 'Unassigned'), 'info', 1000);
}

/**
 * Cycle Priority for Task Brief (Image 2)
 */
function cycleTaskDetailPriority(e) {
  if (e) e.stopPropagation();
  if (!_activeDetailTaskId) return;
  var t = (typeof window !== 'undefined' && window._taskMap && window._taskMap[_activeDetailTaskId]) || _taskMap[_activeDetailTaskId];
  if (!t && _allLoadedTasks && _allLoadedTasks.length) {
    t = _allLoadedTasks.find(function(x) { return String(x.id) === String(_activeDetailTaskId); });
  }
  if (!t) return;
  var order = ['low', 'medium', 'high'];
  var cur = (t.priority || 'medium').toLowerCase();
  var nextIdx = (order.indexOf(cur) + 1) % order.length;
  var next = order[nextIdx];
  saveTaskField(_activeDetailTaskId, 'priority', next);
  if (t.parent_task_id) return;

  var pLabel = next === 'high' ? 'High' : (next === 'low' ? 'Low' : 'Medium');
  var pCls = next === 'high' ? 'priority-high' : (next === 'low' ? 'priority-low' : 'priority-medium');
  var pIconEl = document.querySelector('.tdm-priority-icon');
  if (pIconEl) {
    pIconEl.innerHTML = getPriorityIconSvg(next, 14);
    pIconEl.className = 'tdm-priority-icon ' + pCls;
  }
  var pTextEl = document.querySelector('.tdm-priority-text');
  if (pTextEl) {
    pTextEl.textContent = pLabel;
    pTextEl.className = 'tdm-priority-text ' + pCls;
  }
  var pBtn = document.querySelector('.tdm-priority-btn');
  if (pBtn) {
    pBtn.className = 'task-prop-pill-btn tdm-priority-btn ' + pCls;
  }
}

/**
 * Due Date change for Task Brief (Image 2)
 */
function handleTaskDetailDueChange(val) {
  if (!_activeDetailTaskId) return;
  var id = _activeDetailTaskId;
  var task = _taskMap[id];
  var save = saveTaskField(id, 'due_date', val || null);
  if (task?.parent_task_id) {
    void save.then(function(saved) {
      if (saved || _activeDetailTaskId !== id) return;
      var input = document.querySelector('.tdm-due-input');
      if (input) input.value = task.due_date || '';
    });
    return;
  }
  var dueStr = formatTaskDueDateStr(val);
  var dueEl = document.getElementById('tdm-due');
  if (dueEl) dueEl.textContent = dueStr;
}

/**
 * Estimate editing for Task Brief (Image 2)
 */
async function editTaskDetailEstimate(e) {
  if (e) e.stopPropagation();
  if (!_activeDetailTaskId) return;
  var id = _activeDetailTaskId;
  var t = findManagedTask(id);
  if (!t) return;
  var currentEst = getTaskEstimate(t);
  var newEst = null;
  if (typeof showPromptModal === 'function') {
    newEst = await showPromptModal('Set Task Estimate', 'e.g. 2h, 1d, 30m', currentEst, {
      confirmText: 'Save Estimate',
      cancelText: 'Cancel',
      subtitle: 'Enter the estimated effort or duration for this task.'
    });
  }
  if (newEst !== null && _activeDetailTaskId === id) {
    var saved = await saveTaskField(id, 'estimate', newEst.trim());
    if (saved && typeof showToast === 'function') {
      showToast('Estimate updated', 'success');
    }
  }
}

/**
 * Closes task detail modal
 */
function closeTaskDetail(preserveRoute) {
  if (typeof document === 'undefined') return;
  hideMentionDropdown();
  document.querySelector('.tb-comment-edit-wrap')?.remove();
  handleTaskTitleBlur();
  handleTaskDescBlur();
  var m = document.getElementById('task-detail-modal');
  if (m) m.style.display = 'none';
  var sMenu = document.querySelector('.tdm-status-dropdown');
  if (sMenu) sMenu.style.display = 'none';
  var aMenu = document.querySelector('.tdm-assignee-dropdown');
  if (aMenu) aMenu.style.display = 'none';
  _activeDetailTaskId = null;
  if (typeof window !== 'undefined') {
    window._activeDetailTaskId = null;
  }
  if (typeof _activeTaskPollTimer !== 'undefined' && _activeTaskPollTimer) {
    clearInterval(_activeTaskPollTimer);
    _activeTaskPollTimer = null;
  }
  if (document.documentElement && document.documentElement.classList) document.documentElement.classList.remove('task-brief-open');
  if (_taskBriefReturnFocus && _taskBriefReturnFocus.isConnected && typeof _taskBriefReturnFocus.focus === 'function') {
    _taskBriefReturnFocus.focus({ preventScroll: true });
  }
  _taskBriefReturnFocus = null;
  if (!preserveRoute && typeof window !== 'undefined' && parseTaskBriefHash(window.location.hash)) {
    writeTasksRoute(getTasksViewHash(), _tasksViewMode, true);
  }
}

/**
 * Deletes the active task being viewed in the task brief modal
 */
async function deleteActiveTask() {
  if (!_activeDetailTaskId || _isDeletingTask || !findManagedTask(_activeDetailTaskId)) return;
  var taskId = _activeDetailTaskId;
  var activeTask = findManagedTask(taskId);
  _isDeletingTask = true;
  var confirmFn = (typeof showConfirmModal === 'function')
    ? showConfirmModal
    : async function() { return false; };

  var confirmed = await confirmFn(activeTask.parent_task_id
    ? 'Delete this subtask? This action cannot be undone.'
    : (_taskBriefServiceEnabled ? 'Delete this task and its subtasks? This action cannot be undone.' :
      'Are you sure you want to delete this task? This action cannot be undone.'),
  activeTask.parent_task_id ? 'Delete Subtask' : 'Delete Task');
  if (!confirmed || !findManagedTask(taskId)) {
    _isDeletingTask = false;
    return;
  }

  try {
    if (activeTask.parent_task_id) {
      var owner = syncLinkedSubtaskOwner();
      var legacy = legacySubtaskRoute(taskId);
      var result = legacy ? await patchLegacySubtask(activeTask, null) :
        await window.PortalWebPush.taskRequest('task_child_delete', { id: String(taskId) });
      if (!(legacy ? result?.saved : result?.deleted) || syncLinkedSubtaskOwner() !== owner) throw new Error('Subtask deletion was not confirmed');
      _linkedSubtaskRevision++;
      _linkedSubtasks.delete(String(taskId));
      _legacySubtasks.delete(String(taskId));
      delete _taskMap[taskId];
      if (String(taskId) === String(_activeDetailTaskId)) {
        closeTaskDetail();
        if (_taskMap[activeTask.parent_task_id]) openTaskDetail(activeTask.parent_task_id);
      }
      paintLinkedSubtaskLists();
      _isDeletingTask = false;
      if (legacy) {
        var client = getSupaClient();
        var files = (result.task.attachments || []).map(function(file) { return getTaskAttachmentStorage(taskId, file); }).filter(Boolean);
        var cleanup = await Promise.allSettled(files.map(async function(file) { return client.deleteFile(file.bucket, file.path); }));
        if (cleanup.some(function(outcome) { return outcome.status === 'rejected' || outcome.value === false; })) {
          if (typeof showToast === 'function') showToast('Subtask deleted. Some attached files could not be removed.', 'warning');
          return;
        }
      }
      broadcastTaskBriefSaved(taskId);
      return;
    }
    if (!String(taskId).startsWith('temp_')) {
      var task = findManagedTask(taskId);
      var path = 'bb_tasks?id=eq.' + encodeURIComponent(taskId) + '&department=' +
        (task.department == null ? 'is.null' : 'eq.' + encodeURIComponent(task.department));
      var rows = await deleteParentTaskInDatabase(getSupaClient(), taskId, path);
      if (!Array.isArray(rows) || rows.length !== 1 || String(rows[0].id) !== String(taskId)) {
        throw new Error('Task deletion was not confirmed');
      }
      if (typeof window !== 'undefined' && typeof window.PortalRealtime?.broadcast === 'function') {
        window.PortalRealtime.broadcast('tasks', 'delete', { id: taskId });
      }
    }
  } catch (_) {
    _isDeletingTask = false;
    if (typeof showToast === 'function') showToast('Task deletion was not confirmed. Refresh the board before retrying.', 'error');
    return;
  }

  // 1. Mark in session tombstone map so background queries never resurrect it
  _linkedSubtaskRevision++;
  removeSubtasksForParent(taskId);
  _deletedTaskIds[String(taskId)] = true;

  // 2. Remove from local memory collections
  _allLoadedTasks = _allLoadedTasks.filter(function(t) { return String(t.id) !== String(taskId); });
  delete _taskMap[taskId];
  if (typeof window !== 'undefined' && window._taskMap) {
    delete window._taskMap[taskId];
  }

  // 3. Close the detail only if it is still displaying the deleted task
  if (_activeDetailTaskId === taskId) closeTaskDetail();

  // 4. Remove the confirmed card from view
  var cardEls = document.querySelectorAll('.task-card[data-task-id="' + taskId + '"], .task-card[data-drag-tid="' + taskId + '"]');
  cardEls.forEach(function(el) { el.remove(); });

  // 5. Update UI view in-memory without racing server query
  if (_tasksViewMode === 'board') {
    renderActiveProjectSubView();
  } else if (_tasksViewMode === 'mytasks') {
    renderMyTasksView();
  } else {
    renderProjectsView();
  }

  if (typeof showToast === 'function') {
    showToast('Task deleted successfully', 'success');
  }

  _isDeletingTask = false;
}

/**
 * Updates task status from the member/NCO board
 * @param {string} id
 * @param {string} status
 * @param {string} dept
 */
async function memberUpdateTaskStatus(id, status, _dept) {
  var task = findManagedTask(id);
  if (!task) return false;
  var pName = getTaskProjectName(task) || _activeProject;
  status = normalizeTaskStatus(status, pName);
  if (!isValidTaskStatus(status, pName) || normalizeTaskStatus(task.status, pName) === status) return false;
  if (task.parent_task_id) return saveLinkedSubtaskFields(task, { status: status });
  var completionResult = await completeParentWithSubtasks(task, status);
  if (completionResult !== null) return completionResult;
  var effectiveId = id;
  if (String(id).startsWith('temp_')) {
    effectiveId = await resolveRealTaskId(id);
  }
  var client = getSupaClient();
  if (!client || _taskStatusWrites.has(id)) return;
  _taskStatusWrites.add(id);
  var paint = function() {
    if (_tasksViewMode === 'mytasks') renderMyTasksView();
    else if (_tasksViewMode === 'projects') renderProjectsView();
    else renderActiveProjectSubView();
  };
  var cachedTask = _allLoadedTasks.find(function(row) { return String(row.id) === String(id) || String(row.id) === String(effectiveId); });
  var snapshots = Array.from(new Set([task, cachedTask, _taskMap[id], _taskMap[effectiveId]].filter(Boolean)))
    .map(function(row) { return { row: row, status: row.status, completedAt: row.completed_at }; });
  var completedAt = isTaskCompleted({ status: status }, pName || 'General Project')
    ? (isTaskCompleted(task, pName) ? task.completed_at : new Date().toISOString())
    : null;
  var applyStatus = function(row) {
    row.status = status;
    row.completed_at = completedAt;
  };
  snapshots.forEach(function(snapshot) { applyStatus(snapshot.row); });
  try {
    paint();
    if (!String(effectiveId).startsWith('temp_')) {
      var rows = await patchTaskInDatabase(client, effectiveId, { status: status });
      var saved = Array.isArray(rows) && rows[0];
      if (saved && Object.hasOwn(saved, 'completed_at')) {
        completedAt = saved.completed_at;
        snapshots.forEach(function(snapshot) { applyStatus(snapshot.row); });
        paint();
      }
    }
  } catch (e) {
    snapshots.forEach(function(snapshot) {
      snapshot.row.status = snapshot.status;
      snapshot.row.completed_at = snapshot.completedAt;
    });
    paint();
    if (typeof showToast === 'function') {
      showToast('Failed to update task status.', 'error');
    }
    return false;
  } finally {
    _taskStatusWrites.delete(id);
  }
  var current = _allLoadedTasks.find(function(row) { return String(row.id) === String(id) || String(row.id) === String(effectiveId); });
  if (current && current !== cachedTask) {
    applyStatus(current);
    paint();
  }
  try { localStorage.setItem('bb_cached_tasks', JSON.stringify(_allLoadedTasks)); } catch (_) {}
  if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') {
    window.PortalRealtime.broadcast('tasks', 'update', { id: effectiveId, status: status, completed_at: completedAt ?? null });
  }
  if (typeof syncTaskNotifications === 'function') syncTaskNotifications(_allLoadedTasks, true);
  if (typeof logAuditEvent === 'function') {
    logAuditEvent({
      action: 'task.status_update', targetType: 'task', targetId: effectiveId,
      details: { status: status, department: task.department }
    });
  }
  return true;
}

/**
 * Opens Create Task modal
 * @param {string} [defaultStatus='todo']
 */
function getAvailableProjectsList() {
  var pMap = {};
  var list = [];
  if (Array.isArray(_companyProjects)) {
    _companyProjects.forEach(function(p) {
      if (p && !p.toLowerCase().includes('sprint') && p !== 'General Project' && !pMap[p]) {
        pMap[p] = true;
        list.push(p);
      }
    });
  }
  if (Array.isArray(_allLoadedTasks)) {
    _allLoadedTasks.forEach(function(t) {
      var p = getTaskProjectName(t);
      if (p && !p.toLowerCase().includes('sprint') && p !== 'General Project' && !pMap[p]) {
        pMap[p] = true;
        list.push(p);
      }
    });
  }
  if (_activeProject && !_activeProject.toLowerCase().includes('sprint') && _activeProject !== 'General Project' && _activeProject.toLowerCase() !== 'all' && _activeProject.toLowerCase() !== 'all tasks' && !pMap[_activeProject]) {
    pMap[_activeProject] = true;
    list.push(_activeProject);
  }
  if (!list.length) list = ['Media', 'Secretariat', 'HQ', 'Logistics'];
  return list;
}

function handleNewTaskProjectSelect(projectName) {
  var modal = document.querySelector('.task-create-modal');
  if (!modal) return;
  var projInput = modal.querySelector('.new-task-project-input');
  if (projInput) projInput.value = projectName;
  var deptInput = modal.querySelector('.new-task-dept-input');
  var targetDept = 'general';
  if (projectName) {
    var pLower = projectName.toLowerCase().trim();
    if (DEPT_CONFIG[pLower]) {
      targetDept = pLower;
    } else {
      Object.keys(DEPT_CONFIG).forEach(function(k) {
        if (DEPT_CONFIG[k].label.toLowerCase() === pLower) targetDept = k;
      });
    }
  }
  if (deptInput) deptInput.value = targetDept;
  loadNewTaskAssigneeOptions();
}

function openCreateTaskModal(defaultStatus, fromTasksView, prefillDueDate) {
  if (typeof document === 'undefined') return;

  var isFromTasks = fromTasksView === true || _tasksViewMode === 'mytasks';

  if (!isFromTasks && (!_activeProject || _activeProject.toLowerCase() === 'all' || _activeProject.toLowerCase() === 'all tasks')) {
    if (typeof showToast === 'function') {
      showToast('Please select or create a project first before creating tasks.', 'warning');
    }
    setTasksViewMode('projects');
    return;
  }

  var modal = document.querySelector('.task-create-modal');
  if (!modal) return;
  modal.style.display = 'flex';
  var targetProjStatuses = getProjectStatuses(_activeProject);
  var defStatus = defaultStatus || (targetProjStatuses[0] ? targetProjStatuses[0].id : 'todo');
  modal.setAttribute('data-target-status', defStatus);

  var dueEl = modal.querySelector('.new-task-due-input');
  var titleElCheck = modal.querySelector('.new-task-title-input');
  var cleanPrefillDate = getTaskDueDay(prefillDueDate);
  if (dueEl) {
    if (cleanPrefillDate) {
      dueEl.value = cleanPrefillDate;
      if (dueEl.dataset) dueEl.dataset.calPrefilled = 'true';
    } else if (prefillDueDate === '' || (dueEl.dataset && dueEl.dataset.calPrefilled === 'true' && (!titleElCheck || !titleElCheck.value.trim()))) {
      dueEl.value = '';
      if (dueEl.dataset) delete dueEl.dataset.calPrefilled;
    }
  }

  var projDisplay = modal.querySelector('.new-task-project-display');
  var projSelect = modal.querySelector('.new-task-project-select');
  var projInput = modal.querySelector('.new-task-project-input');
  var deptInput = modal.querySelector('.new-task-dept-input');

  if (isFromTasks) {
    if (projDisplay) projDisplay.style.display = 'none';
    if (projSelect) {
      var availableProjects = getAvailableProjectsList();
      projSelect.innerHTML = availableProjects.map(function(p) {
        return '<option value="' + (typeof escapeHtml === 'function' ? escapeHtml(p) : p) + '">' + (typeof escapeHtml === 'function' ? escapeHtml(p) : p) + '</option>';
      }).join('');
      projSelect.style.display = 'block';
      var initialProj = (_myTasksProjectFilter && _myTasksProjectFilter !== 'all' && availableProjects.indexOf(_myTasksProjectFilter) !== -1)
        ? _myTasksProjectFilter
        : (availableProjects[0] || 'Media');
      projSelect.value = initialProj;
      if (projInput) projInput.value = initialProj;
      handleNewTaskProjectSelect(initialProj);
    }
  } else {
    if (projSelect) projSelect.style.display = 'none';
    if (projDisplay) {
      projDisplay.style.display = 'flex';
      var projText = modal.querySelector('.new-task-project-name-text');
      if (projText) projText.textContent = _activeProject || 'General Project';
    }
    if (projInput) projInput.value = _activeProject || '';
    var targetDept = 'general';
    if (_activeProject) {
      var pLower = _activeProject.toLowerCase().trim();
      if (DEPT_CONFIG[pLower]) {
        targetDept = pLower;
      } else {
        Object.keys(DEPT_CONFIG).forEach(function(k) {
          if (DEPT_CONFIG[k].label.toLowerCase() === pLower) targetDept = k;
        });
      }
    }
    if (deptInput) deptInput.value = targetDept;
    loadNewTaskAssigneeOptions();
  }
}

/**
 * Closes Create Task modal
 */
function closeCreateTaskModal(clearDraft) {
  if (typeof document === 'undefined') return;
  hideMentionDropdown();
  var modal = document.querySelector('.task-create-modal');
  if (modal) {
    modal.style.display = 'none';
    if (clearDraft === true) {
      var dEl = modal.querySelector('.new-task-desc-input');
      if (dEl && dEl.isContentEditable) dEl.innerHTML = '';
      var titleEl = modal.querySelector('.new-task-title-input');
      if (titleEl) titleEl.value = '';
      var estEl = modal.querySelector('.new-task-estimate-input');
      if (estEl) estEl.value = '';
      var dueEl = modal.querySelector('.new-task-due-input');
      if (dueEl) dueEl.value = '';
      var assResetEl = modal.querySelector('.new-task-assignee-input');
      if (assResetEl) assResetEl.value = '';
      var projSelect = modal.querySelector('.new-task-project-select');
      if (projSelect) projSelect.style.display = 'none';
      var projDisplay = modal.querySelector('.new-task-project-display');
      if (projDisplay) projDisplay.style.display = 'flex';
    }
  }
}

/**
 * Loads department member options into Create Task modal assignee dropdown
 * @param {string} dept
 */
async function loadNewTaskAssigneeOptions() {
  if (typeof document === 'undefined') return;
  var modal = document.querySelector('.task-create-modal');
  if (!modal) return;
  var sel = modal.querySelector('.new-task-assignee-input');
  if (!sel) return;

  var membersMap = {};
  var myName = (typeof sessionGet === 'function') ? sessionGet('name') : '';
  if (!myName && typeof document !== 'undefined') {
    var sbName = document.getElementById('sidebar-user-name');
    if (sbName && sbName.textContent && sbName.textContent.trim() !== 'Member') {
      myName = sbName.textContent.trim();
    }
  }
  if (myName) {
    var myIcVal = (typeof sessionGet === 'function' ? (sessionGet('ic') || sessionGet('email')) : '') || '';
    var myEmailVal = (typeof sessionGet === 'function' ? sessionGet('email') : '') || '';
    if (typeof isPortalCreator === 'function' && isPortalCreator(myName, myIcVal)) {
      myIcVal = 'jeshuakoh2008@gmail.com';
      myEmailVal = myEmailVal || 'jeshuakoh2008@gmail.com';
    }
    membersMap[myName] = { name: myName, ic: myIcVal, email: myEmailVal };
  }
  if (Array.isArray(_cachedDepartmentMembers)) {
    _cachedDepartmentMembers.forEach(function(m) {
      if (m && m.name && isMemberDepartmentRole(m)) {
        if (typeof isDeletedOrTestAccount === 'function' && isDeletedOrTestAccount(m)) return;
        var entry = Object.assign({}, m);
        if (entry.name.toLowerCase() === 'jeshua koh') entry.ic = 'jeshuakoh2008@gmail.com';
        membersMap[entry.name] = entry;
      }
    });
  }
  _allLoadedTasks.forEach(function(t) {
    if (t.assignee_name && t.assignee_name !== 'Unassigned') {
      if (!membersMap[t.assignee_name]) {
        var aIc = t.assignee_ic || '';
        if (t.assignee_name.toLowerCase() === 'jeshua koh') aIc = 'jeshuakoh2008@gmail.com';
        membersMap[t.assignee_name] = { name: t.assignee_name, ic: aIc };
      }
    }
  });

  var renderSelect = function(map) {
    var prevVal = String(sel.value || '').trim();
    var prevOpt = (sel.selectedIndex >= 0 && sel.options) ? sel.options[sel.selectedIndex] : null;
    var prevName = prevOpt ? String(prevOpt.getAttribute('data-name') || prevOpt.textContent || '').trim() : '';
    if (prevName === 'Unassigned') prevName = '';
    sel.innerHTML = '<option value="">Unassigned</option>';
    Object.keys(map).sort().forEach(function(k) {
      var m = map[k];
      var opt = document.createElement('option');
      var optVal = m.ic || m.email || m.name;
      if (m.name && m.name.toLowerCase() === 'jeshua koh') optVal = 'jeshuakoh2008@gmail.com';
      opt.value = optVal;
      opt.setAttribute('data-name', m.name);
      opt.textContent = m.name;
      sel.appendChild(opt);
    });
    if (prevVal || prevName) {
      var prevValLower = prevVal.toLowerCase();
      var prevNameLower = prevName.toLowerCase();
      var restored = Array.from(sel.options || []).find(function(o) {
        if (!o || !o.value) return false;
        var oVal = String(o.value || '').trim().toLowerCase();
        var oName = String(o.getAttribute('data-name') || o.textContent || '').trim().toLowerCase();
        return (prevValLower && oVal === prevValLower) || (prevNameLower && oName === prevNameLower);
      });
      if (restored) sel.value = restored.value;
    }
  };

  renderSelect(membersMap);

  var client = getSupaClient();
  if (client) {
    try {
      var fetchPromise = client.get('bb_members?select=ic,email,name,rank,department&order=name.asc');
      var timeoutPromise = new Promise(function(resolve) { setTimeout(function() { resolve([]); }, 2000); });
      var members = await Promise.race([fetchPromise, timeoutPromise]);
      if (Array.isArray(members) && members.length) {
        var eligible = members.filter(function(m) {
          if (!m || !m.name) return false;
          if (typeof isDeletedOrTestAccount === 'function' && isDeletedOrTestAccount(m)) return false;
          return isMemberDepartmentRole(m);
        });
        _cachedDepartmentMembers = eligible;
        eligible.forEach(function(m) {
          if (!m || !m.name) return;
          if (membersMap[m.name] && String(m.ic || '').toLowerCase().startsWith('archived_')) return;
          var entry = Object.assign({}, m);
          if (entry.name.toLowerCase() === 'jeshua koh') entry.ic = 'jeshuakoh2008@gmail.com';
          membersMap[entry.name] = entry;
        });
        renderSelect(membersMap);
      }
    } catch (e) {
      console.warn('loadNewTaskAssigneeOptions error:', e);
    }
  }
}

async function requestProtectedTaskWrite(action, payload) {
  var api = typeof window !== 'undefined' && window.PortalWebPush;
  if (!api?.parentTaskWritesAvailable) return null;
  var available = await api.parentTaskWritesAvailable();
  if (available === false) return null;
  if (available !== true) throw new Error('Could not verify task editing access');
  return api.taskRequest(action, payload);
}

async function deleteParentTaskInDatabase(client, id, legacyPath) {
  var result = await requestProtectedTaskWrite('task_parent_delete', { id: String(id) });
  if (result) return result.deleted && result.id === String(id) ? [{ id: result.id }] : [];
  return client.delete(legacyPath || 'bb_tasks?id=eq.' + encodeURIComponent(id), { Prefer: 'return=representation' }, { maxRetries: 0 });
}

// Preserve schema compatibility when the legacy insert path is enabled.
async function persistTaskToDatabase(client, rawPayload) {
  if (!client) throw new Error('Supabase client unavailable');
  try {
    var protectedTask = await requestProtectedTaskWrite('task_parent_create', {
      requestId: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '',
      patch: rawPayload
    });
    if (protectedTask) {
      if (!protectedTask.task?.id) throw new Error('Task creation could not be confirmed');
      return [protectedTask.task];
    }
  } catch (error) {
    error.protectedTaskWrite = true;
    throw error;
  }
  var currentPayload = Object.assign({}, rawPayload);

  // Maximum retries equal to number of potentially optional columns + 2
  for (var attempt = 0; attempt < 8; attempt++) {
    try {
      return await client.post('bb_tasks', currentPayload);
    } catch (err) {
      var errStr = err ? (err.message || String(err)) : '';
      var errCode = err ? (err.code || '') : '';
      var isSchemaErr = /PGRST204|42703/i.test(errCode) ||
        /could not find the '([^']+)' column/i.test(errStr) ||
        /column ['"]([^'"]+)['"] of/i.test(errStr) ||
        /column ['"]([^'"]+)['"] does not exist/i.test(errStr) ||
        /schema cache/i.test(errStr);

      if (!isSchemaErr) {
        throw err;
      }

      // Try to identify the specific missing column from the error message
      var match = errStr.match(/could not find the '([^']+)' column/i) ||
                  errStr.match(/column ['"]([^'"]+)['"] does not exist/i) ||
                  errStr.match(/column ['"]([^'"]+)['"] of/i);
      var missingCol = match ? match[1] : null;

      if (missingCol && Object.prototype.hasOwnProperty.call(currentPayload, missingCol)) {
        if (missingCol === 'creator_name' && currentPayload.creator_name) {
          currentPayload.description = buildTaskDescriptionWithMeta(
            { creator_name: currentPayload.creator_name },
            currentPayload.description
          );
        } else if (missingCol === 'project_name' && currentPayload.project_name) {
          currentPayload.description = buildTaskDescriptionWithMeta(
            { project_name: currentPayload.project_name },
            currentPayload.description
          );
        } else if (missingCol === 'estimate' && currentPayload.estimate) {
          currentPayload.description = buildTaskDescriptionWithMeta(
            { estimate: currentPayload.estimate },
            currentPayload.description
          );
        }
        delete currentPayload[missingCol];
        continue;
      }

      // If specific column couldn't be parsed or was already deleted, progressively strip all optional columns
      var optionalCols = ['creator_name', 'creator_ic', 'project_name', 'estimate', 'assignee_ic'];
      var foundAny = false;
      for (var i = 0; i < optionalCols.length; i++) {
        var col = optionalCols[i];
        if (Object.prototype.hasOwnProperty.call(currentPayload, col)) {
          if (col === 'creator_name' && currentPayload.creator_name) {
            currentPayload.description = buildTaskDescriptionWithMeta(
              { creator_name: currentPayload.creator_name },
              currentPayload.description
            );
          } else if (col === 'project_name' && currentPayload.project_name) {
            currentPayload.description = buildTaskDescriptionWithMeta(
              { project_name: currentPayload.project_name },
              currentPayload.description
            );
          } else if (col === 'estimate' && currentPayload.estimate) {
            currentPayload.description = buildTaskDescriptionWithMeta(
              { estimate: currentPayload.estimate },
              currentPayload.description
            );
          }
          delete currentPayload[col];
          foundAny = true;
          break;
        }
      }

      if (!foundAny) {
        // If no optional columns remain, fall back strictly to guaranteed base schema
        var basePayload = {
          title: currentPayload.title,
          description: currentPayload.description,
          department: currentPayload.department || 'general',
          priority: currentPayload.priority || 'medium',
          due_date: currentPayload.due_date || null,
          assignee_name: currentPayload.assignee_name || null,
          status: currentPayload.status || 'todo',
          created_at: currentPayload.created_at || new Date().toISOString()
        };
        return await client.post('bb_tasks', basePayload);
      }
    }
  }

  var finalBasePayload = {
    title: rawPayload.title,
    description: rawPayload.description,
    department: rawPayload.department || 'general',
    priority: rawPayload.priority || 'medium',
    due_date: rawPayload.due_date || null,
    assignee_name: rawPayload.assignee_name || null,
    status: rawPayload.status || 'todo',
    created_at: rawPayload.created_at || new Date().toISOString()
  };
  return await client.post('bb_tasks', finalBasePayload);
}

/**
 * Patches a task in Supabase bb_tasks with dynamic schema adaptability.
 * If the remote PostgreSQL table lacks optional columns, strips them and retries.
 *
 * @param {Object} client Supabase client instance
 * @param {string|number} taskId Task ID to patch
 * @param {Object} patchPayload Fields to patch
 * @returns {Promise<any>}
 */
async function patchTaskInDatabase(client, taskId, patchPayload) {
  if (!client) throw new Error('Supabase client unavailable');
  var result = await requestProtectedTaskWrite('task_parent_patch', { id: String(taskId), patch: patchPayload });
  if (result) {
    if (!result.saved || result.task?.id !== String(taskId)) throw new Error('Task update could not be confirmed');
    return [result.task];
  }
  var currentPatch = Object.assign({}, patchPayload);

  for (var attempt = 0; attempt < 8; attempt++) {
    try {
      return await client.patch('bb_tasks?id=eq.' + encodeURIComponent(taskId), currentPatch);
    } catch (err) {
      var errStr = err ? (err.message || String(err)) : '';
      var errCode = err ? (err.code || '') : '';
      var isSchemaErr = /PGRST204|42703/i.test(errCode) ||
        /could not find the '([^']+)' column/i.test(errStr) ||
        /column ['"]([^'"]+)['"] of/i.test(errStr) ||
        /column ['"]([^'"]+)['"] does not exist/i.test(errStr) ||
        /schema cache/i.test(errStr);

      if (!isSchemaErr) throw err;

      var match = errStr.match(/could not find the '([^']+)' column/i) ||
                  errStr.match(/column ['"]([^'"]+)['"] does not exist/i) ||
                  errStr.match(/column ['"]([^'"]+)['"] of/i);
      var missingCol = match ? match[1] : null;

      if (missingCol && Object.prototype.hasOwnProperty.call(currentPatch, missingCol)) {
        delete currentPatch[missingCol];
        if (Object.keys(currentPatch).length === 0) return null;
        continue;
      }

      var optionalCols = ['creator_name', 'creator_ic', 'project_name', 'estimate', 'assignee_ic'];
      var foundAny = false;
      for (var i = 0; i < optionalCols.length; i++) {
        var col = optionalCols[i];
        if (Object.prototype.hasOwnProperty.call(currentPatch, col)) {
          delete currentPatch[col];
          foundAny = true;
          break;
        }
      }
      if (!foundAny || Object.keys(currentPatch).length === 0) {
        return null;
      }
    }
  }
}

/**
 * Handles Create Task form submission
 * @param {Event} e
 */
async function handleCreateTaskSubmit(e) {
  if (e) e.preventDefault();
  if (typeof document === 'undefined') return;
  if (_isSubmittingTask) return;

  var modal = document.querySelector('.task-create-modal');
  if (!modal) return;

  var submitBtn = modal.querySelector('button[type="submit"]');

  var titleEl    = modal.querySelector('.new-task-title-input');
  var assEl      = modal.querySelector('.new-task-assignee-input');
  var priorityEl = modal.querySelector('.new-task-priority-input');
  var dueEl      = modal.querySelector('.new-task-due-input');
  var estEl      = modal.querySelector('.new-task-estimate-input');
  var projEl     = modal.querySelector('.new-task-project-input');
  var descEl     = modal.querySelector('.new-task-desc-input');

  var rawTitle = titleEl ? titleEl.value.trim() : '';
  var title = (typeof sanitizeText === 'function') ? sanitizeText(rawTitle, 200) : rawTitle;
  if (!title) {
    if (typeof showToast === 'function') showToast('Please enter a task title.', 'warning');
    return;
  }

  var selectedAssOpt = (assEl && assEl.selectedIndex >= 0 && assEl.options) ? assEl.options[assEl.selectedIndex] : null;
  var assigneeIc = assEl ? String(assEl.value || '').trim() : '';
  var assigneeName = selectedAssOpt
    ? String(selectedAssOpt.getAttribute('data-name') || selectedAssOpt.text || '').trim()
    : '';
  if (assigneeName === 'Unassigned') assigneeName = '';
  if (assigneeName) {
    if (assigneeName.toLowerCase() === 'jeshua koh' || (typeof isPortalCreator === 'function' && isPortalCreator(assigneeName, ''))) {
      assigneeIc = 'jeshuakoh2008@gmail.com';
    }
  }

  var priority = priorityEl ? priorityEl.value : 'medium';
  var due = dueEl ? dueEl.value : null;
  var estimate = estEl ? estEl.value.trim() : '';
  var projSelEl = modal.querySelector('.new-task-project-select');
  var projectName = (projSelEl && projSelEl.style.display !== 'none' && projSelEl.value)
    ? projSelEl.value.trim()
    : (_activeProject || (projEl ? projEl.value.trim() : ''));
  var dept = taskDepartmentForProject(projectName);
  if (!canManageTaskDepartment(dept)) {
    if (typeof showToast === 'function') showToast('You can only add tasks to an authorized department.', 'warning');
    return;
  }
  if (!projectName || projectName.toLowerCase() === 'all' || projectName.toLowerCase() === 'all tasks') {
    if (typeof showToast === 'function') {
      showToast('Tasks must belong to a project. Please select or create a project first.', 'warning');
    }
    setTasksViewMode('projects');
    return;
  }
  var rawDesc = descEl ? (descEl.isContentEditable ? descEl.innerHTML.trim() : descEl.value.trim()) : '';
  var desc = (typeof sanitizeHtml === 'function') ? sanitizeHtml(rawDesc) : rawDesc;
  var targetStatus = normalizeTaskStatus(modal.getAttribute('data-target-status'), projectName);
  var fullDesc = buildTaskDescriptionWithMeta({ project_name: projectName, estimate: estimate }, desc);

  _isSubmittingTask = true;
  if (submitBtn) submitBtn.disabled = true;

  // 1. INSTANT OPTIMISTIC CREATION (< 10ms)
  var tempId = 'temp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  var myName = (typeof sessionGet === 'function') ? sessionGet('name') : '';
  var myIc = (typeof sessionGet === 'function') ? sessionGet('ic') : '';
  if (!myName && typeof sessionGet === 'function') {
    var sEmail = sessionGet('email');
    if (sEmail && sEmail.toLowerCase() === 'jeshuakoh2008@gmail.com') myName = 'Jeshua Koh';
  }
  var localTask = {
    id: tempId,
    title: title,
    description: fullDesc,
    department: dept,
    priority: priority,
    due_date: due || null,
    assignee_name: assigneeName || null,
    assignee_ic: assigneeIc || null,
    creator_name: myName || 'Jeshua Koh',
    creator_ic: myIc || '',
    estimate: estimate,
    project_name: projectName,
    status: targetStatus,
    created_at: new Date().toISOString()
  };

  _allLoadedTasks.push(localTask);
  _taskMap[tempId] = localTask;
  if (typeof window !== 'undefined' && window._taskMap) {
    window._taskMap[tempId] = localTask;
  }

  if (projectName && _companyProjects.indexOf(projectName) === -1) {
    _companyProjects.push(projectName);
    saveProjectsCatalog();
  }

  // Close modal and clear inputs immediately (< 15ms)
  closeCreateTaskModal(true);
  if (titleEl) titleEl.value = '';
  if (descEl) { if (descEl.isContentEditable) descEl.innerHTML = ''; else descEl.value = ''; }
  if (dueEl) dueEl.value = '';
  if (estEl) estEl.value = '';
  if (projEl) projEl.value = '';

  // Immediately render active view with zero network latency (< 25ms)
  if (_tasksViewMode === 'board') {
    renderActiveProjectSubView();
  } else if (_tasksViewMode === 'mytasks') {
    renderMyTasksView();
  } else {
    renderProjectsView();
  }

  if (typeof showToast === 'function') {
    showToast('Task created!', 'success', 1500);
  }

  // 2. BACKGROUND REMOTE ASYNC PERSISTENCE
  var client = getSupaClient();
  if (client) {
    localTask._creationPromise = (async function() {
      try {
        var payload = {
          title: title,
          description: fullDesc,
          department: dept,
          priority: priority,
          due_date: due || null,
          assignee_name: assigneeName || null,
          creator_name: localTask.creator_name || 'Jeshua Koh',
          status: targetStatus,
          created_at: localTask.created_at
        };
        if (localTask.creator_ic) payload.creator_ic = localTask.creator_ic;
        if (projectName) payload.project_name = projectName;
        if (estimate) payload.estimate = estimate;
        if (assigneeIc) payload.assignee_ic = assigneeIc;

        var inserted = await persistTaskToDatabase(client, payload);
        if (payload.description && payload.description !== localTask.description) {
          localTask.description = payload.description;
        }

        var saved = Array.isArray(inserted) && inserted[0] ? inserted[0] : (inserted && inserted.id ? inserted : null);
        if (!saved || !saved.id) {
          try {
            var fetched = await client.get('bb_tasks?title=eq.' + encodeURIComponent(title) + '&order=created_at.desc&limit=1');
            if (Array.isArray(fetched) && fetched.length > 0 && fetched[0].id) {
              saved = fetched[0];
            }
          } catch (_) {}
        }

        if (saved && saved.id) {
          localTask.id = saved.id;
          localTask._realDbId = saved.id;
          if (saved.assignee_ic && !localTask.assignee_ic) localTask.assignee_ic = saved.assignee_ic;
          if (saved.assignee_name && !localTask.assignee_name) localTask.assignee_name = saved.assignee_name;
          delete _taskMap[tempId];
          _taskMap[saved.id] = localTask;
          if (typeof window !== 'undefined' && window._taskMap) {
            delete window._taskMap[tempId];
            window._taskMap[saved.id] = localTask;
          }
          if (typeof document !== 'undefined') {
            var tempNodes = document.querySelectorAll('[data-task-id="' + tempId + '"]');
            tempNodes.forEach(function(el) { el.setAttribute('data-task-id', String(saved.id)); });
          }
          try {
            if (typeof localStorage !== 'undefined') {
              localStorage.setItem('bb_cached_tasks', JSON.stringify(_allLoadedTasks));
            }
          } catch (_) {}
          if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') {
            window.PortalRealtime.broadcast('tasks', 'create', localTask);
            window.PortalRealtime.broadcast('tasks', 'reconcile', { tempId: tempId, task: saved });
          }
          var dispatchPostCreateAlerts = function() {
            if (localTask.due_date) notifyTaskDueUrgency(localTask);
            dispatchTaskBriefMentions(saved.id, localTask.title, getTaskBriefBody(localTask.description));
          };
          if (assigneeName || assigneeIc) {
            publishTaskAssignment(localTask).finally(dispatchPostCreateAlerts);
          } else {
            dispatchPostCreateAlerts();
          }
          return saved.id;
        } else if (!inserted) {
          throw new Error('Server returned empty task response');
        }
      } catch (err) {
        console.error('Failed to persist task in background:', err);
        var verifyClient = getSupaClient();
        var doubleCheckRow = null;
        if (verifyClient && !err.protectedTaskWrite) {
          try {
            var chkRows = await verifyClient.get('bb_tasks?title=eq.' + encodeURIComponent(title) + '&order=created_at.desc&limit=1');
            if (Array.isArray(chkRows) && chkRows[0] && chkRows[0].id) {
              doubleCheckRow = chkRows[0];
            }
          } catch (_) {}
        }
        if (doubleCheckRow && doubleCheckRow.id) {
          localTask.id = doubleCheckRow.id;
          localTask._realDbId = doubleCheckRow.id;
          if (doubleCheckRow.assignee_ic && !localTask.assignee_ic) localTask.assignee_ic = doubleCheckRow.assignee_ic;
          if (doubleCheckRow.assignee_name && !localTask.assignee_name) localTask.assignee_name = doubleCheckRow.assignee_name;
          delete _taskMap[tempId];
          _taskMap[doubleCheckRow.id] = localTask;
          if (typeof window !== 'undefined' && window._taskMap) {
            delete window._taskMap[tempId];
            window._taskMap[doubleCheckRow.id] = localTask;
          }
          if (typeof document !== 'undefined') {
            var tempCards = document.querySelectorAll('[data-task-id="' + tempId + '"]');
            tempCards.forEach(function(el) { el.setAttribute('data-task-id', String(doubleCheckRow.id)); });
          }
          if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') {
            window.PortalRealtime.broadcast('tasks', 'create', localTask);
          }
          var dispatchRecoveredAlerts = function() {
            if (localTask.due_date) notifyTaskDueUrgency(localTask);
            dispatchTaskBriefMentions(doubleCheckRow.id, localTask.title, getTaskBriefBody(localTask.description));
          };
          if (assigneeName || assigneeIc) {
            publishTaskAssignment(localTask).finally(dispatchRecoveredAlerts);
          } else {
            dispatchRecoveredAlerts();
          }
          return doubleCheckRow.id;
        }

        // Optimistic update rollback: remove task from memory and re-render only if truly failed
        _allLoadedTasks = _allLoadedTasks.filter(function(x) { return x.id !== tempId; });
        delete _taskMap[tempId];
        if (typeof window !== 'undefined' && window._taskMap) {
          delete window._taskMap[tempId];
        }
        if (_tasksViewMode === 'board') {
          renderActiveProjectSubView();
        } else if (_tasksViewMode === 'mytasks') {
          renderMyTasksView();
        } else {
          renderProjectsView();
        }
        if (typeof showToast === 'function') {
          showToast('Failed to save task to server: ' + (err.message || 'Connection lost') + '. Changes rolled back.', 'error', 4500);
        }
      } finally {
        _isSubmittingTask = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    })();
  } else {
    _isSubmittingTask = false;
    if (submitBtn) submitBtn.disabled = false;
  }
}

// ── Admin Tasks Controllers ────────────────────────────────────────────────

/**
 * Switches the active department filter in Admin Tasks panel
 * @param {string} dept ('all' | 'logistics' | 'secretariat' | 'media')
 */
function switchDeptTab(dept) {
  if (typeof document === 'undefined') return;
  ['all', 'secretariat', 'logistics', 'media', 'hq', 'officers'].forEach(function(d) {
    var btn = document.getElementById('dtab-' + d) || document.querySelector('[data-dept="' + d + '"]');
    if (!btn) return;
    var active = d === dept;
    btn.classList.toggle('active-dept-tab', active);
    if (d !== 'all') {
      var cfg = DEPT_CONFIG[d];
      btn.style.background = active && cfg ? cfg.color + '33' : 'transparent';
    }
  });
  renderAdminTasks(dept);
}

/**
 * Toggles visibility of the Admin Add/Edit Task form
 */
function toggleTaskForm() {
  if (typeof document === 'undefined') return;
  var body    = document.getElementById('task-form-body');
  var chevron = document.getElementById('task-form-chevron');
  var label   = document.getElementById('task-form-toggle-label');
  var open    = body && body.style.display === 'none';
  if (body)    body.style.display      = open ? 'block' : 'none';
  if (chevron) chevron.style.transform = open ? 'rotate(90deg)' : 'rotate(0deg)';
  if (label)   label.textContent       = open ? '\u2715 Close Form' : '\u2795 Add New Task';
}

/**
 * Loads department member options for task assignee assignment
 */
async function loadAssigneeOptions() {
  if (typeof document === 'undefined') return;
  var dept = (document.getElementById('task-dept') || {}).value || '';
  var sel  = document.getElementById('task-assignee');
  if (!sel) return;
  sel.innerHTML = '<option value="">Unassigned</option>';
  if (!dept) return;

  var client = getSupaClient();
  if (!client) return;
  try {
    var members = await client.get('bb_members?department=eq.' + dept + '&select=ic,name&order=name');
    if (Array.isArray(members)) {
      members.forEach(function(m) {
        var opt = document.createElement('option');
        opt.value = m.ic;
        opt.textContent = m.name;
        sel.appendChild(opt);
      });
    }
  } catch (e) {
    console.error('loadAssigneeOptions error:', e);
  }
}

/**
 * Saves a new task or updates an existing task from Admin panel
 */
async function saveTask() {
  if (!hasTaskAdminSession()) return;
  if (typeof document === 'undefined') return;
  var rawTitle = ((document.getElementById('task-title') || {}).value || '').trim();
  var rawDesc  = (typeof reGetValue === 'function') ? (reGetValue('task-desc') || '') : '';
  var title    = (typeof sanitizeText === 'function') ? sanitizeText(rawTitle, 200) : rawTitle;
  var desc     = (typeof sanitizeHtml === 'function') ? sanitizeHtml(rawDesc) : rawDesc;
  var dept     = (document.getElementById('task-dept') || {}).value || '';
  var priority = (document.getElementById('task-priority') || {}).value || 'medium';
  var due      = (document.getElementById('task-due') || {}).value || '';
  var editId   = (document.getElementById('task-edit-id') || {}).value || '';

  if (!title) {
    if (typeof showToast === 'function') {
      showToast('Please enter a task title.', 'warning');
    }
    return;
  }
  if (!dept) {
    if (typeof showToast === 'function') {
      showToast('Please select a department.', 'warning');
    }
    return;
  }

  var assigneeSel = document.getElementById('task-assignee');
  var selected    = (assigneeSel && assigneeSel.selectedOptions)
    ? Array.from(assigneeSel.selectedOptions).filter(function(o) { return o.value; })
    : [];
  var assigneeIc  = selected.map(function(o) { return o.value; }).join(',');
  var assigneeName = selected.map(function(o) { return o.text; }).join(', ');

  var payload = {
    title: title,
    description: desc,
    department: dept,
    priority: priority,
    due_date: due || null,
    assignee_name: assigneeName || null,
    assignee_ic: assigneeIc || null
  };

  if (!editId) {
    payload.created_at = new Date().toISOString();
    payload.status = 'todo';
    payload.creator_name = (typeof sessionGet === 'function' && sessionGet('name')) || 'Jeshua Koh';
  }

  var client = getSupaClient();
  if (!client) return;
  try {
    var previousTask = editId ? findManagedTask(editId) : null;
    if (editId && !previousTask) {
      var previousRows = await client.get('bb_tasks?id=eq.' + encodeURIComponent(editId) + '&limit=1', { cache: false });
      previousTask = previousRows?.[0];
    }
    if (editId) {
      await patchTaskInDatabase(client, editId, payload);
      if (typeof showToast === 'function') showToast('Task updated successfully!', 'success');
      if (typeof logAuditEvent === 'function') {
        logAuditEvent({
          action: 'task.edit',
          targetType: 'task',
          targetId: editId,
          details: { title: title, department: dept }
        });
      }
    } else {
      var taskRes = await persistTaskToDatabase(client, payload);
      if (typeof showToast === 'function') showToast('Task added successfully!', 'success');
      if (typeof logAuditEvent === 'function') {
        logAuditEvent({
          action: 'task.create',
          targetType: 'task',
          targetId: (taskRes && taskRes[0] && taskRes[0].id) || title,
          details: { title: title, department: dept }
        });
      }
    }

    var saved = Array.isArray(taskRes) ? taskRes[0] : taskRes;
    if ((editId || saved?.id) && taskAssignmentChanged(previousTask, payload)) {
      publishTaskAssignment(Object.assign({}, payload, { id: editId || saved.id }));
    }
    clearTaskForm();
    var body = document.getElementById('task-form-body');
    if (body && body.style.display !== 'none') toggleTaskForm();
    renderAdminTasks(_adminTaskFilter);
  } catch (e) {
    if (typeof showToast === 'function') {
      showToast('Failed: ' + e.message, 'error');
    }
  }
}

/**
 * Resets Admin Task form fields
 */
function clearTaskForm() {
  if (typeof document === 'undefined') return;
  ['task-title', 'task-due', 'task-edit-id'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  if (typeof reClearValue === 'function') reClearValue('task-desc');

  var td = document.getElementById('task-dept');     if (td) td.value = '';
  var tp = document.getElementById('task-priority'); if (tp) tp.value = 'medium';
  var ta = document.getElementById('task-assignee'); if (ta) ta.innerHTML = '<option value="" disabled>Select dept first...</option>';
  var tl = document.getElementById('task-form-toggle-label'); if (tl) tl.textContent = '+ Add New Task';
}

/**
 * Renders the Admin task management table/feed
 * @param {string} [filter='all']
 */
async function renderAdminTasks(filter) {
  if (typeof document === 'undefined') return;
  _adminTaskFilter = filter || 'all';
  var SC = { todo: 'var(--text-secondary)', inprogress: 'var(--brand-blue)', done: 'var(--green)' };
  var SL = { todo: 'To Do', inprogress: 'In Progress', done: 'Done' };
  var list = document.getElementById('admin-tasks-list');
  if (!list) return;

  list.innerHTML = (typeof renderSkeletonKanban === 'function') ? renderSkeletonKanban() : '<div class="skeleton-shimmer" style="height:220px;border-radius:8px;"></div>';
  var client = getSupaClient();
  if (!client) return;

  try {
    var url = _adminTaskFilter === 'all'
      ? 'bb_tasks?select=*&order=created_at.desc'
      : 'bb_tasks?department=eq.' + _adminTaskFilter + '&order=created_at.desc';

    _allAdminTasks = await client.get(url);
    if (!_allAdminTasks || !_allAdminTasks.length) {
      list.innerHTML = '<div style="color:var(--text-muted);text-align:center;padding:20px;">No tasks yet.</div>';
      return;
    }

    var html = '';
    _allAdminTasks.forEach(function(t) {
      if (!t || !/^[\w-]+$/.test(t.id || '')) return;
      var dept = DEPT_CONFIG[t.department] || { label: t.department || '', cls: '' };
      var pc   = t.priority === 'high' ? 'high' : t.priority === 'low' ? 'low' : 'medium';

      var statusBtns = Object.keys(SL).map(function(s) {
        var a = s === t.status;
        return '<button data-tid="' + t.id + '" data-ts="' + s + '" style="padding:4px 10px;border:1.5px solid ' + (a ? SC[s] : 'var(--border-card)') + ';border-radius:6px;background:' + (a ? 'rgba(59,130,246,0.12)' : 'transparent') + ';color:' + (a ? SC[s] : 'var(--text-secondary)') + ';font-size:11px;font-weight:700;cursor:pointer;font-family:var(--font-headline);">' + SL[s] + '</button>';
      }).join('');

      var descText = t.description || '';
      var descFormatted = descText
        ? '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;line-height:1.5;">' + ((typeof sanitizeHtml === 'function') ? sanitizeHtml(descText) : (typeof escapeHtml === 'function' ? escapeHtml(descText) : descText)) + '</div>'
        : '';

      html += '<div style="background:var(--bg-card);border-radius:12px;padding:14px 16px;margin-bottom:10px;border:1px solid var(--border-card);">'
        + '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:8px;">'
        + '<div style="font-family:var(--font-headline);font-size:15px;font-weight:700;color:var(--text-primary);flex:1;">' + (typeof escapeHtml === 'function' ? escapeHtml(t.title) : t.title) + '</div>'
        + '<span class="dept-badge ' + dept.cls + '" style="font-size:10px;flex-shrink:0;">' + (typeof escapeHtml === 'function' ? escapeHtml(dept.label) : dept.label) + '</span></div>'
        + descFormatted
        + '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">'
        + '<span class="task-pill ' + pc + '">' + pc + '</span>'
        + (t.assignee_name ? '<span style="font-size:11px;color:var(--text-secondary);display:inline-flex;align-items:center;gap:3px;"><svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>' + (typeof escapeHtml === 'function' ? escapeHtml(t.assignee_name) : t.assignee_name) + '</span>' : '')
        + (t.due_date ? '<span style="font-size:11px;color:var(--text-secondary);display:inline-flex;align-items:center;gap:3px;"><svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>' + new Date(t.due_date).toLocaleDateString('en-MY', { day: 'numeric', month: 'short', year: 'numeric' }) + '</span>' : '')
        + '</div>'
        + '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">' + statusBtns
        + '<button data-edit-tid="' + t.id + '" title="Edit Task" style="margin-left:auto;background:var(--bg-card-subtle);border:1px solid var(--border-card);color:var(--text-primary);padding:4px 10px;border-radius:6px;cursor:pointer;font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;"><svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg></button>'
        + '<button data-del-tid="' + t.id + '" title="Delete Task" style="background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.3);color:var(--red);padding:4px 10px;border-radius:6px;cursor:pointer;font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;"><svg class="ui-icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></button>'
        + '</div></div>';
    });

    list.innerHTML = html;

    list.querySelectorAll('[data-tid]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        updateTaskStatus(btn.getAttribute('data-tid'), btn.getAttribute('data-ts'));
      });
    });

    list.querySelectorAll('[data-edit-tid]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        editAdminTask(btn.getAttribute('data-edit-tid'));
      });
    });

    list.querySelectorAll('[data-del-tid]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        deleteTask(btn.getAttribute('data-del-tid'));
      });
    });
  } catch (e) {
    list.innerHTML = '<div style="color:#f66;text-align:center;padding:20px;">Failed to load tasks.</div>';
  }
}

/**
 * Updates task status from Admin panel
 * @param {string} id
 * @param {string} status
 */
async function updateTaskStatus(id, status) {
  var task = findManagedTask(id) || _allAdminTasks.find(function(row) { return String(row.id) === String(id); });
  var pName = task ? (getTaskProjectName(task) || _activeProject) : _activeProject;
  if (!hasTaskAdminSession() || !isValidTaskStatus(status, pName)) return;
  var completionResult = await completeParentWithSubtasks(task, status);
  if (completionResult !== null) {
    if (completionResult) renderAdminTasks(_adminTaskFilter);
    return completionResult;
  }
  var client = getSupaClient();
  if (!client) return;
  try {
    await patchTaskInDatabase(client, id, { status: status });
    if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') {
      window.PortalRealtime.broadcast('tasks', 'update', { id: id, status: status });
    }
    if (typeof logAuditEvent === 'function') {
      logAuditEvent({
        action: 'task.status_update',
        targetType: 'task',
        targetId: id,
        details: { status: status }
      });
    }
    renderAdminTasks(_adminTaskFilter);
  } catch (e) {
    if (typeof showToast === 'function') {
      showToast('Failed to update status: ' + e.message, 'error');
    }
  }
}

/**
 * Populates form with existing task data for editing
 * @param {string} id
 */
function editAdminTask(id) {
  if (typeof document === 'undefined') return;
  var t = _allAdminTasks.find(function(x) { return String(x.id) === String(id); });
  if (!t) return;

  var set = function(elId, val) {
    var el = document.getElementById(elId);
    if (el) el.value = val || '';
  };

  set('task-title',    t.title);
  if (typeof reSetValue === 'function') reSetValue('task-desc', t.description || '');
  set('task-priority', t.priority || 'medium');
  set('task-due',      t.due_date ? t.due_date.slice(0, 10) : '');
  set('task-dept',     t.department);
  set('task-edit-id',  t.id);

  var tl = document.getElementById('task-form-toggle-label');
  if (tl) tl.textContent = '\u270f\ufe0f Edit Task';

  loadAssigneeOptions().then(function() {
    if (t.assignee_ic) {
      var sel = document.getElementById('task-assignee');
      if (sel) {
        var ics = t.assignee_ic.split(',');
        Array.from(sel.options).forEach(function(o) {
          o.selected = ics.indexOf(o.value) !== -1;
        });
      }
    }
  });

  var body = document.getElementById('task-form-body');
  if (body && body.style.display === 'none') toggleTaskForm();
  var tt = document.getElementById('task-title');
  if (tt) tt.scrollIntoView({ behavior: 'smooth' });
}

/**
 * Deletes a task from Supabase
 * @param {string} id
 */
async function deleteTask(id) {
  if (!hasTaskAdminSession()) return;
  var ok = (typeof showConfirmModal === 'function')
    ? await showConfirmModal('Delete this task?')
    : false;
  if (!ok) return;

  var client = getSupaClient();
  if (!client) return;
  try {
    var rows = await deleteParentTaskInDatabase(client, id);
    if (!Array.isArray(rows) || rows.length !== 1 || String(rows[0].id) !== String(id)) throw new Error('Task deletion was not confirmed');
    _linkedSubtaskRevision++;
    removeSubtasksForParent(id);
    _deletedTaskIds[String(id)] = true;
    _allLoadedTasks = _allLoadedTasks.filter(function(t) { return String(t.id) !== String(id); });
    delete _taskMap[id];
    if (typeof window !== 'undefined' && window._taskMap) {
      delete window._taskMap[id];
    }
    if (typeof window !== 'undefined' && window.PortalRealtime && typeof window.PortalRealtime.broadcast === 'function') window.PortalRealtime.broadcast('tasks', 'delete', { id: id });
    if (_tasksViewMode === 'mytasks') renderMyTasksView();
    else if (_tasksViewMode === 'board') renderActiveProjectSubView();
    renderAdminTasks(_adminTaskFilter);
    if (typeof logAuditEvent === 'function') {
      logAuditEvent({
        action: 'task.delete',
        targetType: 'task',
        targetId: id
      });
    }
    if (typeof showToast === 'function') {
      showToast('Task deleted successfully.', 'success');
    }
  } catch (e) {
    if (typeof showToast === 'function') {
      showToast('Failed to delete task.', 'error');
    }
  }
}

// ── Global and Module Exports ──────────────────────────────────────────────
if (typeof window !== 'undefined') {
  window.DEPT_CONFIG                = DEPT_CONFIG;
  window._activeTasksSection        = _activeTasksSection;
  window._tasksViewMode             = _tasksViewMode;
  window._projectDisplayMode        = _projectDisplayMode;
  window._currentDeptFilter         = _currentDeptFilter;
  window.setProjectDisplayMode      = setProjectDisplayMode;
  window.renderTasksListView        = renderTasksListView;
  window._taskSearchQuery           = _taskSearchQuery;
  try {
    Object.defineProperty(window, '_allLoadedTasks', {
      get: function() { return _allLoadedTasks; },
      set: function(v) { _allLoadedTasks = v; },
      configurable: true
    });
    Object.defineProperty(window, '_taskMap', {
      get: function() { return _taskMap; },
      set: function(v) { _taskMap = v; },
      configurable: true
    });
  } catch (_) {
    window._allLoadedTasks            = _allLoadedTasks;
    window._taskMap                   = _taskMap;
  }
  window._adminTaskFilter           = _adminTaskFilter;
  window._allAdminTasks             = _allAdminTasks;
  window.checkIsNCO                 = checkIsNCO;
  window.switchTaskTab              = switchTaskTab;
  window.normalizeTaskStatus        = normalizeTaskStatus;
  window.switchTaskSectionView      = switchTaskSectionView;
  window.checkTasksAccess           = checkTasksAccess;
  window.setTasksViewMode                = setTasksViewMode;
  window.syncTasksBoardViewportLock      = syncTasksBoardViewportLock;
  window.handleTasksBoardHorizontalWheel = handleTasksBoardHorizontalWheel;
  window.changeTaskDeptFilter       = changeTaskDeptFilter;
  window.filterProjectTasks         = filterProjectTasks;
  window.renderTasksBoard           = renderTasksBoard;
  window.setupKanbanDragAndDrop     = setupKanbanDragAndDrop;
  window.renderMyTasksView          = renderMyTasksView;
  window.persistTaskToDatabase      = persistTaskToDatabase;
  window.patchTaskInDatabase        = patchTaskInDatabase;
  window.deleteParentTaskInDatabase = deleteParentTaskInDatabase;
  window.completeParentWithSubtasks = completeParentWithSubtasks;
  window.handleMyTasksSearchInput   = handleMyTasksSearchInput;
  window.fetchRemoteTaskComments    = fetchRemoteTaskComments;
  window.fetchAllRemoteTaskComments = fetchAllRemoteTaskComments;
  window.toggleMyTasksScope         = toggleMyTasksScope;
  window.toggleMyTasksStatus        = toggleMyTasksStatus;
  window.toggleTaskCheckbox         = toggleTaskCheckbox;
  window.openTaskDetail             = openTaskDetail;
  window.openSharedTaskBrief        = openSharedTaskBrief;
  window.openSharedTaskProject      = openSharedTaskProject;
  window.refreshLinkedSubtasks      = refreshLinkedSubtasks;
  window.toggleProjectSubtasks      = toggleProjectSubtasks;
  window.availableLinkedSubtasks          = availableLinkedSubtasks;
  window.hydrateLegacySubtasksFromChecklists = hydrateLegacySubtasksFromChecklists;
  window.syncLegacySubtasksForParent      = syncLegacySubtasksForParent;
  window.getTaskParentTitle               = getTaskParentTitle;
  window.closeTaskDetail            = closeTaskDetail;
  window.memberUpdateTaskStatus     = memberUpdateTaskStatus;
  window.openCreateTaskModal        = openCreateTaskModal;
  window.handleNewTaskProjectSelect = handleNewTaskProjectSelect;
  window.getAvailableProjectsList   = getAvailableProjectsList;
  window._companyProjects           = _companyProjects;
  window.filterMyTasksList          = filterMyTasksList;
  window.closeCreateTaskModal       = closeCreateTaskModal;
  window.loadNewTaskAssigneeOptions = loadNewTaskAssigneeOptions;
  window.handleCreateTaskSubmit     = handleCreateTaskSubmit;
  window.switchDeptTab              = switchDeptTab;
  window.toggleTaskForm             = toggleTaskForm;
  window.loadAssigneeOptions        = loadAssigneeOptions;
  window.saveTask                   = saveTask;
  window.clearTaskForm              = clearTaskForm;
  window.renderAdminTasks           = renderAdminTasks;
  window.updateTaskStatus           = updateTaskStatus;
  window.editAdminTask              = editAdminTask;
  window.deleteTask                 = deleteTask;
  window.previewTasksBoardDemo      = previewTasksBoardDemo;
  window.filterProjectsList         = filterProjectsList;
window.handleProjectsSearchInput  = handleProjectsSearchInput;
window.toggleProjectFilterMenu    = toggleProjectFilterMenu;
window.setProjectProgressFilter   = setProjectProgressFilter;
window.setProjectMemberFilter     = setProjectMemberFilter;
window.resetProjectFilters        = resetProjectFilters;
window.toggleMyTasksFilterMenu    = toggleMyTasksFilterMenu;
window.setMyTasksScopeFilter      = setMyTasksScopeFilter;
window.setMyTasksStatusFilter     = setMyTasksStatusFilter;
window.setMyTasksProjectFilter    = setMyTasksProjectFilter;
window.resetMyTasksFilters        = resetMyTasksFilters;
window.resetTasksFiltersToDefault = resetTasksFiltersToDefault;
window.getTaskPriorityRank        = getTaskPriorityRank;
window.getTaskDueTimestamp        = getTaskDueTimestamp;
window.getNextTaskListSortState   = getNextTaskListSortState;
window.sortTasksForList           = sortTasksForList;
window.handleMyTasksSortToggle    = handleMyTasksSortToggle;
window.handleProjectListSortToggle = handleProjectListSortToggle;
window.wireTaskTableSorting       = wireTaskTableSorting;
  window.openAddProjectModal        = openAddProjectModal;
  window.renderProjectsView         = renderProjectsView;
  window.openProjectBoard           = openProjectBoard;
  window.formatTaskId               = formatTaskId;
  window.getTaskDueBadgeClass       = getTaskDueBadgeClass;
  window.saveTaskField              = saveTaskField;
  window.toggleTaskDetailStatusMenu = toggleTaskDetailStatusMenu;
  window.selectTaskDetailStatus     = selectTaskDetailStatus;
  window.toggleTaskDetailAssigneeMenu = toggleTaskDetailAssigneeMenu;
  window.selectTaskDetailAssignee   = selectTaskDetailAssignee;
  window.cycleTaskDetailPriority    = cycleTaskDetailPriority;
    window.openTaskDueDatePicker      = openTaskDueDatePicker;
    window.toggleMyTasksProjectDropdown = toggleMyTasksProjectDropdown;
    window.setMyTasksProjectFilter    = setMyTasksProjectFilter;
    window.formatTaskDueDateStr       = formatTaskDueDateStr;
    window.getPriorityIconSvg         = getPriorityIconSvg;
  window.handleTaskDetailDueChange  = handleTaskDetailDueChange;
  window.editTaskDetailEstimate     = editTaskDetailEstimate;
  window.handleTaskDetailDescChange = handleTaskDetailDescChange;
  window.saveActiveTaskBrief        = saveActiveTaskBrief;
  window.queueTaskBriefEdit         = queueTaskBriefEdit;
  window.resolveTaskBriefDraft      = resolveTaskBriefDraft;
  window.handleTaskBriefKeydown     = handleTaskBriefKeydown;
  window.refreshTaskBriefRow        = refreshTaskBriefRow;
  window.applyTaskBriefRow          = applyTaskBriefRow;
  window.handleTaskTitleBlur        = handleTaskTitleBlur;
  window.handleTaskDescBlur         = handleTaskDescBlur;
  window.getTaskProjectName         = getTaskProjectName;
  window.saveProjectsCatalog        = saveProjectsCatalog;
  window.loadProjectsCatalog        = loadProjectsCatalog;
  window.isMemberDepartmentRole     = isMemberDepartmentRole;
  window.deleteActiveTask           = deleteActiveTask;
  window.deleteProject              = deleteProject;
  window.formatTaskDesc             = formatTaskDesc;
  window.insertTaskDescLink         = insertTaskDescLink;
  window.addActiveTaskSubtask       = addActiveTaskSubtask;
  window.addActiveTaskLink          = addActiveTaskLink;
  window.handleTaskCommentSubmit    = handleTaskCommentSubmit;
  window.getTaskComments            = getTaskComments;
  window.saveTaskComments           = saveTaskComments;
  window.renderTaskComments         = renderTaskComments;
  window.handleTaskAttachmentUpload = handleTaskAttachmentUpload;
  window.getTaskAttachments         = getTaskAttachments;
  window.saveTaskAttachments        = saveTaskAttachments;
  window.renderTaskAttachments       = renderTaskAttachments;
  window.openTaskAttachment         = openTaskAttachment;
  window.removeTaskAttachment       = removeTaskAttachment;
  window.getDepartmentMentionCandidates = getDepartmentMentionCandidates;
  window.showMentionDropdown        = showMentionDropdown;
  window.hideMentionDropdown        = hideMentionDropdown;
  window.handleTaskCommentInput     = handleTaskCommentInput;
  window.handleTaskBriefBeforeInput = handleTaskBriefBeforeInput;
  window.handleTaskBriefDescInput   = handleTaskBriefDescInput;
  window.handleTaskMentionKeyDown   = handleTaskMentionKeyDown;
  window.handleTaskCommentKeyDown   = handleTaskCommentKeyDown;
  window.handleTaskCommentPaste     = handleTaskCommentPaste;
  window.ensureCommentInputValueProperty = ensureCommentInputValueProperty;
  window.selectMentionCandidate     = selectMentionCandidate;
  window.formatCommentMentions      = formatCommentMentions;
  window.formatTaskDescriptionMentions = formatTaskDescriptionMentions;
  window.getAllMentionCandidateNames= getAllMentionCandidateNames;
  window.toggleTaskCommentMenu      = toggleTaskCommentMenu;
  window.startEditTaskComment       = startEditTaskComment;
  window.saveEditTaskComment        = saveEditTaskComment;
  window.cancelEditTaskComment      = cancelEditTaskComment;
  window.deleteTaskComment          = deleteTaskComment;
  window.isUserMentionedInComment   = isUserMentionedInComment;
  window.renderColumnsFromTasks     = renderColumnsFromTasks;
  window.getAssigneeAvatarHtml      = getAssigneeAvatarHtml;
  window.deduplicateTasks           = deduplicateTasks;
  window.isMemberDepartmentRole     = isMemberDepartmentRole;
  window.fetchAllRemoteTasks        = fetchAllRemoteTasks;
  window.fetchDepartmentMembers     = fetchDepartmentMembers;
  window.refreshCurrentTasksView    = refreshCurrentTasksView;
  window.refreshVisibleTaskBrief    = refreshVisibleTaskBrief;

  window.getTaskSubtasks            = getTaskSubtasks;
  window.saveTaskSubtasks           = saveTaskSubtasks;
  window.fetchRemoteTaskSubtasks    = fetchRemoteTaskSubtasks;
  window.renderTaskSubtasks         = renderTaskSubtasks;
  window.addActiveTaskSubtask       = addActiveTaskSubtask;
  window._taskSubtasksMap           = _taskSubtasksMap;

  window.getTaskLinks               = getTaskLinks;
  window.saveTaskLinks              = saveTaskLinks;
  window.fetchRemoteTaskLinks       = fetchRemoteTaskLinks;
  window.renderTaskLinks            = renderTaskLinks;
  window.addActiveTaskLink          = addActiveTaskLink;
  window.deleteTaskLink             = deleteTaskLink;
  window._taskLinksMap              = _taskLinksMap;

  window.fetchRemoteTaskAttachments = fetchRemoteTaskAttachments;
  window.fetchAllRemoteTaskDetails  = fetchAllRemoteTaskDetails;
  window._taskAttachmentsMap        = _taskAttachmentsMap;
  window.getTaskEstimate            = getTaskEstimate;
  window.getTaskCreatorName         = getTaskCreatorName;
  window.persistTaskToDatabase      = persistTaskToDatabase;
  window.patchTaskInDatabase        = patchTaskInDatabase;
  window.buildTaskDescriptionWithMeta = buildTaskDescriptionWithMeta;
  window.resolveRealTaskId          = resolveRealTaskId;

  window.getDefaultProjectStatuses  = getDefaultProjectStatuses;
  window.getProjectStatuses         = getProjectStatuses;
  window.taskMatchesStatus          = taskMatchesStatus;
  window.isValidTaskStatus          = isValidTaskStatus;
  window.isTaskCompleted            = isTaskCompleted;
  window.saveProjectStatusesCatalog = saveProjectStatusesCatalog;
  window.loadProjectStatusesCatalog = loadProjectStatusesCatalog;
  window.applyProjectStatusesUpdate = applyProjectStatusesUpdate;
  window.openMoveTasksAndDeleteStatusModal = openMoveTasksAndDeleteStatusModal;
  window.closeMoveTasksModal        = closeMoveTasksModal;
  window.confirmMoveTasksAndDeleteStatus = confirmMoveTasksAndDeleteStatus;
  window.deleteProjectStatus        = deleteProjectStatus;
  window.openEditStatusTitle        = openEditStatusTitle;
  window.handleEditStatusKeyDown    = handleEditStatusKeyDown;
  window.cancelEditStatusTitle      = cancelEditStatusTitle;
  window.saveEditStatusTitle        = saveEditStatusTitle;
  window.openAddStatusInline        = openAddStatusInline;
  window.cancelAddStatus            = cancelAddStatus;
  window.handleAddStatusKeyDown     = handleAddStatusKeyDown;
  window.confirmAddStatus           = confirmAddStatus;
  window.reorderProjectStatuses     = reorderProjectStatuses;
  window._projectStatusesMap        = _projectStatusesMap;

  window.syncProjectViewToggleButtons = syncProjectViewToggleButtons;
  window.renderActiveProjectSubView   = renderActiveProjectSubView;
  window.renderTasksCalendarView      = renderTasksCalendarView;
  window.parseTaskPlainDate           = parseTaskPlainDate;
  window.getTaskCalendarColorState    = getTaskCalendarColorState;
  window.getTaskCalendarMonthGrid     = getTaskCalendarMonthGrid;
  window.formatTaskCalendarDayHeading = formatTaskCalendarDayHeading;
  window.buildTaskCalendarHtml        = buildTaskCalendarHtml;
  window.setTaskCalendarSubMode       = setTaskCalendarSubMode;
  window.navigateTaskCalendar         = navigateTaskCalendar;
  window.jumpTaskCalendarToday        = jumpTaskCalendarToday;
  window.resetTaskCalendarToToday     = resetTaskCalendarToToday;
  window.rerenderActiveTaskCalendar   = rerenderActiveTaskCalendar;
  window.openTaskCalendarMonth        = openTaskCalendarMonth;
  window.openTaskCalendarDayPopover   = openTaskCalendarDayPopover;
  window.closeTaskCalendarDayPopover  = closeTaskCalendarDayPopover;
  window.openCreateTaskFromCalendar   = openCreateTaskFromCalendar;
  window.setMyTasksDisplayMode        = setMyTasksDisplayMode;
  window.setMyTasksAssigneeFilter     = setMyTasksAssigneeFilter;
  window.getFilteredMyTasks           = getFilteredMyTasks;
  window.getDueSoonTaskReminder       = getDueSoonTaskReminder;
  window.notifyTaskDueUrgency         = notifyTaskDueUrgency;

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('bb_avatar_outlines_changed', function() {
      if (typeof refreshCurrentTasksView === 'function') refreshCurrentTasksView();
      if (typeof renderProjectsView === 'function') renderProjectsView();
      if (typeof renderMyTasksView === 'function') renderMyTasksView();
    });
    window.addEventListener('bb_task_subtasks_changed', function(ev) {
      var d = (ev && ev.detail) || {};
      var tid = d.taskId;
      if (tid && Array.isArray(d.subtasks) && !_taskBriefServiceEnabled) {
        _taskSubtasksMap[String(tid)] = d.subtasks;
        syncLegacySubtasksForParent(tid, d.subtasks);
        var actEl = (typeof document !== 'undefined') ? document.activeElement : null;
        var subListEl = (typeof document !== 'undefined') ? document.querySelector('.tb-subtasks-list') : null;
        var editingSubtask = Boolean(actEl && subListEl && subListEl.contains(actEl));
        if (!editingSubtask) {
          paintLinkedSubtaskLists();
          return;
        }
      }
      if (tid && String(_activeDetailTaskId) === String(tid)) {
        var act = (typeof document !== 'undefined') ? document.activeElement : null;
        var sList = (typeof document !== 'undefined') ? document.querySelector('.tb-subtasks-list') : null;
        if (act && sList && sList.contains(act)) return;
        if (typeof renderTaskSubtasks === 'function') renderTaskSubtasks(tid);
      }
    });
    window.addEventListener('bb_task_attachments_changed', function(ev) {
      var d = (ev && ev.detail) || {};
      var tid = d.taskId;
      if (tid && String(_activeDetailTaskId) === String(tid)) {
        if (typeof renderTaskAttachments === 'function') renderTaskAttachments(tid);
      }
    });
    window.addEventListener('bb_task_links_changed', function(ev) {
      var d = (ev && ev.detail) || {};
      var tid = d.taskId;
      if (tid && String(_activeDetailTaskId) === String(tid)) {
        if (typeof renderTaskLinks === 'function') renderTaskLinks(tid);
      }
    });
  }

  if (typeof document !== 'undefined') {
    var initCommentInputs = function() {
      var inputs = document.querySelectorAll('.tb-comment-input');
      if (inputs && inputs.forEach) {
        inputs.forEach(ensureCommentInputValueProperty);
      }
    };
    initCommentInputs();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initCommentInputs);
    }
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    fetchAllRemoteTasks,
    fetchDepartmentMembers,
    refreshCurrentTasksView,
    getAssigneeAvatarHtml,
    deduplicateTasks,
    DEPT_CONFIG,
    _activeTasksSection,
    _tasksViewMode,
    _projectDisplayMode,
    _currentDeptFilter,
    get _activeProject() { return _activeProject; },
    set _activeProject(v) { _activeProject = v; },
    get _taskSearchQuery() { return _taskSearchQuery; },
    set _taskSearchQuery(v) { _taskSearchQuery = v; },
    get _allLoadedTasks() { return _allLoadedTasks; },
    set _allLoadedTasks(v) { _allLoadedTasks = v; },
    _cachedDepartmentMembers,
    _adminTaskFilter,
    _allAdminTasks,
    get _taskMap() { return _taskMap; },
    set _taskMap(v) { _taskMap = v; },
    get _myTasksScopeFilter() { return _myTasksScopeFilter; },
    set _myTasksScopeFilter(v) { _myTasksScopeFilter = v; },
    get _myTasksStatusFilter() { return _myTasksStatusFilter; },
    set _myTasksStatusFilter(v) { _myTasksStatusFilter = v; },
    get _myTasksProjectFilter() { return _myTasksProjectFilter; },
    set _myTasksProjectFilter(v) { _myTasksProjectFilter = v; },
    checkIsNCO,
    hasDepartmentRole,
    buildTaskBriefHash,
    parseTaskBriefHash,
    getTaskProjectHash,
    parseTaskProjectHash,
    switchTaskTab,
  normalizeTaskStatus,
    switchTaskSectionView,
    checkTasksAccess,
    setTasksViewMode,
    syncTasksBoardViewportLock,
    handleTasksBoardHorizontalWheel,
    changeTaskDeptFilter,
    filterProjectTasks,
    renderTasksBoard,
    setProjectDisplayMode,
    renderTasksListView,
    setupKanbanDragAndDrop,
    renderMyTasksView,
    handleMyTasksSearchInput,
    fetchRemoteTaskComments,
    fetchAllRemoteTaskComments,
    toggleMyTasksScope,
    toggleMyTasksStatus,
    toggleTaskCheckbox,
    openTaskDetail,
    closeTaskDetail,
    memberUpdateTaskStatus,
    openCreateTaskModal,
    handleNewTaskProjectSelect,
    getAvailableProjectsList,
    _companyProjects,
    filterMyTasksList,
    closeCreateTaskModal,
    loadNewTaskAssigneeOptions,
    handleCreateTaskSubmit,
    switchDeptTab,
    toggleTaskForm,
    loadAssigneeOptions,
    saveTask,
    clearTaskForm,
    renderAdminTasks,
    updateTaskStatus,
    editAdminTask,
    deleteTask,
    previewTasksBoardDemo,
    filterProjectsList,
    openAddProjectModal,
    renderProjectsView,
    openProjectBoard,
    formatTaskId,
    getTaskDueBadgeClass,
    saveTaskField,
    toggleTaskDetailStatusMenu,
    selectTaskDetailStatus,
    toggleTaskDetailAssigneeMenu,
    selectTaskDetailAssignee,
    cycleTaskDetailPriority,
    openTaskDueDatePicker,
    getPriorityIconSvg,
    handleTaskDetailDueChange,
    editTaskDetailEstimate,
    handleTaskDetailDescChange,
    saveActiveTaskBrief,
    handleTaskTitleBlur,
    handleTaskDescBlur,
    getTaskProjectName,
    saveProjectsCatalog,
    loadProjectsCatalog,
    isMemberDepartmentRole,
    deleteActiveTask,
    deleteProject,
    renderColumnsFromTasks,
    getTaskComments,
    saveTaskComments,
    renderTaskComments,
    handleTaskCommentSubmit,
    handleTaskAttachmentUpload,
    getTaskAttachments,
    saveTaskAttachments,
    renderTaskAttachments,
    openTaskAttachment,
    removeTaskAttachment,
    getDepartmentMentionCandidates,
    showMentionDropdown,
    hideMentionDropdown,
    handleTaskCommentInput,
    handleTaskBriefDescInput,
    handleTaskCommentKeyDown,
    handleTaskCommentPaste,
    ensureCommentInputValueProperty,
    selectMentionCandidate,
    formatCommentMentions,
    formatTaskDescriptionMentions,
    getAllMentionCandidateNames,
    toggleTaskCommentMenu,
    startEditTaskComment,
    saveEditTaskComment,
    cancelEditTaskComment,
    deleteTaskComment,
    isUserMentionedInComment,
    getTaskSubtasks,
    saveTaskSubtasks,
    fetchRemoteTaskSubtasks,
    renderTaskSubtasks,
    addActiveTaskSubtask,
    availableLinkedSubtasks,
    hydrateLegacySubtasksFromChecklists,
    syncLegacySubtasksForParent,
    getTaskParentTitle,
    loadLinkedSubtasks,
    toggleProjectSubtasks,
    getTaskLinks,
    saveTaskLinks,
    fetchRemoteTaskLinks,
    renderTaskLinks,
    addActiveTaskLink,
    deleteTaskLink,
    fetchRemoteTaskAttachments,
    fetchAllRemoteTaskDetails,
    getTaskEstimate,
    getTaskCreatorName,
    persistTaskToDatabase,
    patchTaskInDatabase,
    buildTaskDescriptionWithMeta,
    resolveRealTaskId,
    resetTasksFiltersToDefault,
    handleProjectsSearchInput,
    toggleProjectFilterMenu,
    setProjectProgressFilter,
    setProjectMemberFilter,
    resetProjectFilters,
    toggleMyTasksFilterMenu,
    setMyTasksScopeFilter,
    setMyTasksStatusFilter,
    setMyTasksProjectFilter,
    resetMyTasksFilters,
    getDefaultProjectStatuses,
    getProjectStatuses,
    taskMatchesStatus,
    isValidTaskStatus,
    isTaskCompleted,
    getTaskDaysUntilDue,
    getTaskMalaysiaDay,
    getTaskDueDisplay,
    getOverdueTaskReminder,
    getDueSoonTaskReminder,
    publishTaskAssignment,
    notifyTaskDueUrgency,
    getTaskAssigneeKeys,
    saveProjectStatusesCatalog,
    loadProjectStatusesCatalog,
    applyProjectStatusesUpdate,
    openMoveTasksAndDeleteStatusModal,
    closeMoveTasksModal,
    confirmMoveTasksAndDeleteStatus,
    deleteProjectStatus,
    openEditStatusTitle,
    handleEditStatusKeyDown,
    cancelEditStatusTitle,
    saveEditStatusTitle,
    openAddStatusInline,
    cancelAddStatus,
    handleAddStatusKeyDown,
    confirmAddStatus,
    reorderProjectStatuses,
    syncProjectViewToggleButtons,
    renderActiveProjectSubView,
    renderTasksCalendarView,
    parseTaskPlainDate,
    getTaskCalendarColorState,
    getTaskCalendarMonthGrid,
    formatTaskCalendarDayHeading,
    buildTaskCalendarHtml,
    setTaskCalendarSubMode,
    navigateTaskCalendar,
    jumpTaskCalendarToday,
    resetTaskCalendarToToday,
    rerenderActiveTaskCalendar,
    openTaskCalendarMonth,
    openTaskCalendarDayPopover,
    closeTaskCalendarDayPopover,
    openCreateTaskFromCalendar,
    setMyTasksDisplayMode,
    setMyTasksAssigneeFilter,
    getFilteredMyTasks,
    buildMyTasksListHtml,
    buildMyTasksBoardHtml,
    getTaskPriorityRank,
    getTaskDueTimestamp,
    getNextTaskListSortState,
    sortTasksForList,
    sortTaskEntriesForList,
    buildTaskSortHeaderHtml,
    handleMyTasksSortToggle,
    handleProjectListSortToggle,
    wireTaskTableSorting,
    get _myTasksSortBy() { return _myTasksSortBy; },
    set _myTasksSortBy(v) { _myTasksSortBy = v; },
    get _myTasksSortDir() { return _myTasksSortDir; },
    set _myTasksSortDir(v) { _myTasksSortDir = v; },
    get _projListSortBy() { return _projListSortBy; },
    set _projListSortBy(v) { _projListSortBy = v; },
    get _projListSortDir() { return _projListSortDir; },
    set _projListSortDir(v) { _projListSortDir = v; },
    get _projectDisplayModeValue() { return _projectDisplayMode; },
    set _projectDisplayModeValue(v) { _projectDisplayMode = v; },
    get _myTasksDisplayMode() { return _myTasksDisplayMode; },
    set _myTasksDisplayMode(v) { _myTasksDisplayMode = v; },
    get _myTasksAssigneeFilter() { return _myTasksAssigneeFilter; },
    set _myTasksAssigneeFilter(v) { _myTasksAssigneeFilter = v; },
    get _taskCalSubMode() { return _taskCalSubMode; },
    set _taskCalSubMode(v) { _taskCalSubMode = v; },
    get _taskCalYear() { return _taskCalYear; },
    set _taskCalYear(v) { _taskCalYear = v; },
    get _taskCalMonth() { return _taskCalMonth; },
    set _taskCalMonth(v) { _taskCalMonth = v; },
    get _projectStatusesMap() { return _projectStatusesMap; },
    set _projectStatusesMap(v) { _projectStatusesMap = v; }
  };
}

if (typeof document !== 'undefined') {
  function dismissTaskMentionOutside(e) {
    if (_activeMentionTarget && !_activeMentionTarget.contains(e.target) &&
        !e.target.closest?.('.tb-mentions-dropdown')) hideMentionDropdown();
  }
  document.addEventListener('focusin', dismissTaskMentionOutside);
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && _taskCalPopoverDate) {
      closeTaskCalendarDayPopover(true);
    }
  });
  document.addEventListener('click', function(e) {
    dismissTaskMentionOutside(e);
    if (_taskCalPopoverDate && (!e.target.closest || (!e.target.closest('.task-cal-day-popover') && !e.target.closest('.task-cal-cell') && !e.target.closest('.task-cal-year-day')))) {
      closeTaskCalendarDayPopover(false);
    }
    if (!e.target.closest || !e.target.closest('.tb-comment-actions')) {
      var commentMenus = document.querySelectorAll('.tb-comment-dropdown');
      commentMenus.forEach(function(m) { m.style.display = 'none'; });
    }
    if (!e.target.closest || !e.target.closest('.filter-dropdown-wrapper')) {
      var d1 = document.querySelector('.project-filter-dropdown');
      if (d1) d1.style.display = 'none';
      var d2 = document.querySelector('.my-tasks-filter-dropdown');
      if (d2) d2.style.display = 'none';
    }
    if (!e.target.closest || (!e.target.closest('.task-prop-pill-wrapper') && !e.target.closest('.my-tasks-project-filter-wrap'))) {
      var pMenu = document.querySelector('.my-tasks-project-dropdown');
      if (pMenu) pMenu.style.display = 'none';
      var sMenu = document.querySelector('.tdm-status-dropdown');
      if (sMenu) sMenu.style.display = 'none';
      var aMenu = document.querySelector('.tdm-assignee-dropdown');
      if (aMenu) aMenu.style.display = 'none';
    }
  });
}
