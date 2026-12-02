/**
 * 1st Petaling Jaya Boys' Brigade Portal - UI Notification & Modal System
 * File: js/core/ui.js
 *
 * Provides responsive, non-blocking toast notifications and accessible
 * Promise-based custom confirmation dialogs, replacing native browser alert() and confirm().
 */

(function(global) {
  'use strict';

  /**
   * Helper to safely escape HTML characters
   * @param {*} str
   * @returns {string}
   */
  function safeEscapeHtml(str) {
    if (typeof escapeHtml === 'function') {
      return escapeHtml(str);
    }
    if (typeof window !== 'undefined' && typeof window.escapeHtml === 'function') {
      return window.escapeHtml(str);
    }
    if (typeof global !== 'undefined' && typeof global.escapeHtml === 'function') {
      return global.escapeHtml(str);
    }
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Ensure the toast container DOM element exists
   * @returns {HTMLElement|null}
   */
  function ensureToastContainer() {
    if (typeof document === 'undefined') return null;
    var container = document.getElementById('portal-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'portal-toast-container';
      container.className = 'portal-toast-container';
      container.setAttribute('aria-live', 'polite');
      container.setAttribute('aria-atomic', 'true');
      document.body.appendChild(container);
    }
    return container;
  }

  /**
   * Modern non-blocking Toast notification system
   * @param {string} message - Content of the notification
   * @param {'info'|'success'|'error'|'warning'} [type='info'] - Style variant
   * @param {number} [duration=3500] - Display duration before auto-dismiss in milliseconds
   * @returns {HTMLElement|null} The created toast element
   */
  var _lastToastMap = new Map();
  var pendingToasts = [];
  var MAX_VISIBLE_TOASTS = 3;
  var MAX_PENDING_TOASTS = 20;

  function displayNextToasts() {
    var container = ensureToastContainer();
    if (!container) return;
    while (container.children.length < MAX_VISIBLE_TOASTS && pendingToasts.length) {
      var entry = pendingToasts.shift();
      container.appendChild(entry.toast);
      entry.toast.classList.add('portal-toast-show');
      entry.toast._dismissTimer = setTimeout(dismissToast, entry.duration, entry.toast);
    }
  }

  function showToast(message, type, duration, _options) {
    if (!message) return null;
    if (typeof document === 'undefined') return null;

    type = ['info', 'success', 'error', 'warning'].includes(type) ? type : 'info';
    duration = Number.isFinite(duration) ? Math.max(0, Math.min(duration, 30000)) : 3500;

    // Prevent identical toasts from stacking or repeatedly entering the queue.
    var text = safeEscapeHtml(message).trim();
    if (!text) return null;
    var dedupKey = type + ':' + text;
    var container = document.getElementById('portal-toast-container');
    var visibleToasts = container ? Array.from(container.children) : [];
    if (visibleToasts.some(function(toast) { return toast._dedupKey === dedupKey; }) ||
        pendingToasts.some(function(entry) { return entry.toast._dedupKey === dedupKey; })) {
      return null;
    }
    var now = Date.now();
    if (_lastToastMap.has(dedupKey) && now - _lastToastMap.get(dedupKey) < 1200) {
      return null;
    }
    _lastToastMap.delete(dedupKey);
    _lastToastMap.set(dedupKey, now);
    if (_lastToastMap.size > 64) _lastToastMap.delete(_lastToastMap.keys().next().value);

    var toast = document.createElement('div');
    toast._dedupKey = dedupKey;
    toast.className = 'portal-toast portal-toast-' + type;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

    var iconSvg = '';
    if (type === 'success') {
      iconSvg = '<svg class="portal-toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>';
    } else if (type === 'error') {
      iconSvg = '<svg class="portal-toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>';
    } else if (type === 'warning') {
      iconSvg = '<svg class="portal-toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>';
    } else {
      iconSvg = '<svg class="portal-toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
    }

    var safeMsg = text.replace(/\n/g, '<br>');

    toast.innerHTML = iconSvg +
      '<div class="portal-toast-body">' + safeMsg + '</div>' +
      '<button type="button" class="portal-toast-close" aria-label="Close notification">&times;</button>';

    var closeBtn = toast.querySelector('.portal-toast-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function() {
        dismissToast(toast);
      });
    }

    if (pendingToasts.length >= MAX_PENDING_TOASTS) pendingToasts.shift();
    pendingToasts.push({ toast: toast, duration: duration });
    displayNextToasts();

    return toast;
  }

  /**
   * Dismiss and animate out an existing toast element
   * @param {HTMLElement} el - The toast DOM element to dismiss
   */
  function dismissToast(el) {
    if (!el || el.classList.contains('portal-toast-hide')) return;
    var queued = pendingToasts.findIndex(function(entry) { return entry.toast === el; });
    if (queued !== -1) { pendingToasts.splice(queued, 1); return; }
    if (el._dismissTimer) {
      clearTimeout(el._dismissTimer);
      el._dismissTimer = null;
    }
    el.classList.remove('portal-toast-show');
    el.classList.add('portal-toast-hide');
    setTimeout(function() {
      if (el && el.parentNode) {
        el.parentNode.removeChild(el);
      }
      displayNextToasts();
    }, 250);
  }

  /**
   * Modern non-blocking Confirm Dialog replacing window.confirm
   * @param {string} message - Prompt description
   * @param {string} [title='Please Confirm'] - Header title
   * @param {Object} [options] - Custom button labels & options
   * @param {string} [options.confirmText='Confirm'] - Confirmation button text
   * @param {string} [options.cancelText='Cancel'] - Cancellation button text
   * @param {boolean} [options.isDestructive=false] - Whether this action is destructive
   * @param {Function} [options.onConfirm] - Runs during the confirmation click and supplies the result
   * @returns {Promise<*>} Resolves the confirmation result (true by default), or false on cancel
   */
  function showConfirmModal(message, title, options) {
    options = options || {};
    var confirmText = options.confirmText || 'Confirm';
    var cancelText = options.cancelText || 'Cancel';

    return new Promise(function(resolve) {
      if (typeof document === 'undefined') {
        resolve(false);
        return;
      }

      var overlay = document.createElement('div');
      overlay.className = 'portal-modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');

      var modal = document.createElement('div');
      modal.className = 'portal-modal-card';

      overlay.setAttribute('aria-label', title || 'Please Confirm');
      var safeTitle = safeEscapeHtml(title || 'Please Confirm');
      var safeMsg = safeEscapeHtml(message || '').replace(/\n/g, '<br>');

      modal.innerHTML =
        '<div class="portal-modal-header">' +
          '<h3>' + safeTitle + '</h3>' +
        '</div>' +
        '<div class="portal-modal-body">' +
          '<p>' + safeMsg + '</p>' +
        '</div>' +
        '<div class="portal-modal-actions">' +
          '<button type="button" class="portal-btn portal-btn-secondary" id="portal-modal-cancel">' + safeEscapeHtml(cancelText) + '</button>' +
          '<button type="button" class="portal-btn portal-btn-primary" id="portal-modal-ok">' + safeEscapeHtml(confirmText) + '</button>' +
        '</div>';

      var cancelBtn = modal.querySelector('#portal-modal-cancel');
      var okBtn = modal.querySelector('#portal-modal-ok');
      var confirm = typeof options.onConfirm === 'function' ? options.onConfirm : function () { return true; };
      var cancel = typeof options.onCancel === 'function' ? function() {
        options.onCancel();
        return false;
      } : false;
      mountPortalDialog(overlay, modal, cancelBtn || okBtn, cancelBtn, okBtn, cancel, confirm, resolve);
    });
  }

  /**
   * Prompts the user with a modern accessible dialog matching portal design tokens
   * @param {string} title - Dialog title
   * @param {string} [placeholder=''] - Input placeholder
   * @param {string} [defaultValue=''] - Initial value
   * @param {Object} [options] - Configuration
   * @param {string} [options.subtitle=''] - Optional description/instructions
   * @param {string} [options.confirmText='Save'] - Confirmation button label
   * @param {string} [options.cancelText='Cancel'] - Cancel button label
   * @returns {Promise<string|null>} Resolves entered string or null if cancelled
   */
  function showPromptModal(title, placeholder, defaultValue, options) {
    options = options || {};
    var confirmText = options.confirmText || 'Save';
    var cancelText = options.cancelText || 'Cancel';
    var subtitle = options.subtitle || '';

    return new Promise(function(resolve) {
      if (typeof document === 'undefined') {
        resolve(null);
        return;
      }

      var overlay = document.createElement('div');
      overlay.className = 'portal-modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');

      var modal = document.createElement('div');
      modal.className = 'portal-modal-card';
      modal.style.maxWidth = '460px';

      overlay.setAttribute('aria-label', title || 'Enter Value');
      var safeTitle = safeEscapeHtml(title || 'Enter Value');
      var safePlaceholder = safeEscapeHtml(placeholder || '');
      var safeVal = safeEscapeHtml(defaultValue || '');
      var safeSubtitle = subtitle ? ('<p style="margin:0 0 14px 0;font-size:13px;color:var(--text-secondary);line-height:1.5;">' + safeEscapeHtml(subtitle) + '</p>') : '';

      modal.innerHTML =
        '<div class="portal-modal-header">' +
          '<h3>' + safeTitle + '</h3>' +
        '</div>' +
        '<div class="portal-modal-body">' +
          safeSubtitle +
          '<div style="margin-bottom:18px;">' +
            '<input type="text" class="form-input portal-prompt-input" style="width:100%;box-sizing:border-box;padding:10px 14px;border-radius:8px;font-size:14px;background:var(--bg-card-subtle);border:1px solid var(--border-card);color:var(--text-primary);outline:none;" value="' + safeVal + '" placeholder="' + safePlaceholder + '" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" />' +
          '</div>' +
        '</div>' +
        '<div class="portal-modal-actions">' +
          '<button type="button" class="portal-btn portal-btn-secondary" id="portal-prompt-cancel">' + safeEscapeHtml(cancelText) + '</button>' +
          '<button type="button" class="portal-btn portal-btn-primary" id="portal-prompt-ok">' + safeEscapeHtml(confirmText) + '</button>' +
        '</div>';

      var input = modal.querySelector('.portal-prompt-input');
      if (input) input.setAttribute('aria-label', title || 'Enter value');
      if (input && options.password === true) {
        input.type = 'password';
        input.autocomplete = 'current-password';
      }
      var cancelBtn = modal.querySelector('#portal-prompt-cancel');
      var okBtn = modal.querySelector('#portal-prompt-ok');
      mountPortalDialog(overlay, modal, input || okBtn, cancelBtn, okBtn, null, function() { return input ? input.value : null; }, resolve);
      if (input && input.select) input.select();
    });
  }

  function showTaskChecklistItemDialog(item, canEdit) {
    return new Promise(function(resolve) {
      var overlay = document.createElement('div');
      overlay.className = 'portal-modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', 'Subtask');
      var modal = document.createElement('div');
      modal.className = 'portal-modal-card';
      modal.innerHTML = '<div class="portal-modal-header"><h3>Subtask</h3></div>'
        + '<div class="portal-modal-body task-checklist-fields">'
        + '<label>Title<input class="form-input task-checklist-title" type="text" /></label>'
        + '<label>Status<select class="form-input task-checklist-status"><option value="todo">To Do</option><option value="completed">Complete</option></select></label>'
        + '</div><div class="portal-modal-actions">'
        + (canEdit ? '<button type="button" class="portal-btn portal-btn-secondary task-checklist-delete">Delete subtask</button>' : '')
        + '<button type="button" class="portal-btn portal-btn-secondary task-checklist-close">' + (canEdit ? 'Cancel' : 'Close') + '</button>'
        + (canEdit ? '<button type="button" class="portal-btn portal-btn-primary task-checklist-save">Save</button>' : '')
        + '</div>';
      var title = modal.querySelector('.task-checklist-title');
      var status = modal.querySelector('.task-checklist-status');
      var cancel = modal.querySelector('.task-checklist-close');
      var save = modal.querySelector('.task-checklist-save');
      var remove = modal.querySelector('.task-checklist-delete');
      title.value = item.text || 'Subtask';
      title.readOnly = !canEdit;
      status.value = item.completed ? 'completed' : 'todo';
      status.disabled = !canEdit;
      var deleting = false;
      var initialHash = window.location.hash;
      var closeOnNavigation = function() {
        if (window.location.hash !== initialHash) cancel.click();
      };
      window.addEventListener('hashchange', closeOnNavigation);
      window.addEventListener('popstate', closeOnNavigation);
      remove?.addEventListener('click', function() {
        deleting = true;
        save.click();
      });
      mountPortalDialog(overlay, modal, canEdit ? title : cancel, cancel, save, null, function() {
        return deleting ? { delete: true } : { text: title.value.trim(), completed: status.value === 'completed' };
      }, function(result) {
        window.removeEventListener('hashchange', closeOnNavigation);
        window.removeEventListener('popstate', closeOnNavigation);
        resolve(result);
      });
    });
  }

  var portalDialogStack = [];

  function mountPortalDialog(overlay, modal, initialFocus, cancelButton, confirmButton, cancelResult, confirmedValue, resolve) {
    var previousFocus = document.activeElement;
    var parent = portalDialogStack[portalDialogStack.length - 1];
    var state = { overlay: overlay, closing: false, initialFocus: initialFocus || modal, previousFocus: previousFocus };
    portalDialogStack.push(state);
    if (parent) {
      parent.overlay.inert = true;
      parent.overlay.removeAttribute('aria-modal');
    }
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    modal.setAttribute('tabindex', '-1');
    (initialFocus || modal).focus?.({ preventScroll: true });

    function onTop() {
      return portalDialogStack[portalDialogStack.length - 1] === state;
    }

    function cleanup(result) {
      if (!onTop() || state.closing) return;
      state.closing = true;
      overlay.classList.add('portal-modal-closing');
      setTimeout(function() {
        document.removeEventListener('keydown', handleKeyDown, true);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        var index = portalDialogStack.indexOf(state);
        var wasTop = onTop();
        if (index !== -1) portalDialogStack.splice(index, 1);
        if (wasTop) {
          var active = portalDialogStack[portalDialogStack.length - 1];
          if (active) {
            active.overlay.inert = false;
            active.overlay.setAttribute('aria-modal', 'true');
          }
          var restoreTo = state.previousFocus?.isConnected ? state.previousFocus : active?.initialFocus;
          restoreTo?.focus?.({ preventScroll: true });
        } else if (portalDialogStack[index]) {
          portalDialogStack[index].previousFocus = state.previousFocus;
        }
        resolve(result);
      }, 200);
    }

    function dismiss() {
      if (!onTop() || state.closing) return;
      cleanup(typeof cancelResult === 'function' ? cancelResult() : cancelResult);
    }

    function handleKeyDown(e) {
      if (!onTop()) return;
      if (e.key === 'Escape' || e.keyCode === 27) {
        e.preventDefault?.();
        e.stopImmediatePropagation?.();
        dismiss();
      } else if (e.key === 'Enter' && e.target === initialFocus && initialFocus?.tagName === 'INPUT' && !e.isComposing) {
        e.preventDefault();
        cleanup(confirmedValue());
      } else if (e.key === 'Tab') {
        var controls = Array.from(modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]'))
          .filter(function(node) { return node.getClientRects().length > 0; });
        var index = controls.indexOf(document.activeElement);
        if (!controls.length || index === -1 || (e.shiftKey ? index === 0 : index === controls.length - 1)) {
          e.preventDefault();
          (controls[e.shiftKey ? controls.length - 1 : 0] || modal).focus();
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown, true);
    cancelButton?.addEventListener('click', dismiss);
    confirmButton?.addEventListener('click', function() { cleanup(confirmedValue()); });
    overlay.addEventListener('click', function(e) {
      if (e.target === overlay) dismiss();
    });
  }

  /**
   * Initializes global button debouncing
   * Intercepts rapid button clicks within delayMs to prevent accidental duplicate actions and request floods.
   * @param {number} [delayMs=500]
   */
  function initGlobalButtonDebounce(delayMs) {
    if (typeof document === 'undefined') return;
    var wait = typeof delayMs === 'number' ? delayMs : 500;
    document.addEventListener(
      'click',
      function(e) {
        var btn = e.target && e.target.closest ? e.target.closest('button, [role="button"], input[type="submit"], input[type="button"], .btn') : null;
        if (!btn) return;
        if (
          btn.hasAttribute('data-no-debounce') ||
          btn.classList.contains('no-debounce') ||
          btn.classList.contains('hq-carousel-arrow') ||
          btn.classList.contains('hq-carousel-dot') ||
          btn.classList.contains('nav-link') ||
          btn.classList.contains('tab-btn') ||
          btn.classList.contains('channel-item')
        ) return;

        var now = Date.now();
        var last = parseInt(btn.getAttribute('data-last-click') || '0', 10);
        if (now - last < wait) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        btn.setAttribute('data-last-click', String(now));
      },
      true
    );
  }

  /**
   * Wraps an async button action with busy/disabled state
   * @param {HTMLElement} btn
   * @param {Function} asyncFn
   * @returns {Promise<any>}
   */
  async function withButtonLock(btn, asyncFn) {
    if (!btn || typeof asyncFn !== 'function') return typeof asyncFn === 'function' ? asyncFn() : null;
    var wasDisabled = btn.disabled;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    try {
      return await asyncFn();
    } finally {
      btn.disabled = wasDisabled;
      btn.removeAttribute('aria-busy');
    }
  }

  if (typeof document !== 'undefined') {
    initGlobalButtonDebounce(500);
  }

  // Non-blocking alert safety-net wrapper
  if (typeof global !== 'undefined' && global.window) {
    global.window.alert = function(msg) {
      var str = String(msg || '');
      var isSuccess = str.indexOf('✅') !== -1 || /success|saved|added|updated|created|synced/i.test(str);
      var isError = str.indexOf('❌') !== -1 || /failed|error|wrong|cannot|invalid|incorrect|denied/i.test(str);
      var isWarning = /please|warning|at least|select|required|fill|do not/i.test(str);
      var type = isSuccess ? 'success' : (isError ? 'error' : (isWarning ? 'warning' : 'info'));
      showToast(str, type);
    };
  }

  // ── Rich Text Formatting & Color Popover Engine ──────
  var RICH_TEXT_COLOR_PALETTE = [
    '#000000', '#262626', '#434343', '#555555', '#737373', '#8c8c8c', '#a6a6a6', '#d9d9d9', '#f2f2f2', '#ffffff',
    '#7f0000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff', '#9900ff', '#ff00ff',
    '#e6b8af', '#f4cccc', '#fce5cd', '#fff2cc', '#d9ead3', '#d0e0e3', '#c9daf8', '#cfe2f3', '#d9d2e9', '#ead1dc',
    '#dd7e6b', '#ea9999', '#f9cb9c', '#ffe599', '#b6d7a8', '#a2c4c9', '#a4c2f4', '#9fc5e8', '#b4a7d6', '#d5a6bd',
    '#cc4125', '#e06666', '#f6b26b', '#ffd966', '#93c47d', '#76a5af', '#6d9eeb', '#6fa8dc', '#8e7cc3', '#c27ba0',
    '#a61c00', '#cc0000', '#e69138', '#f1c232', '#6aa84f', '#45818e', '#3c78d8', '#3d85c6', '#674ea7', '#a64d79',
    '#85200c', '#990000', '#b45f06', '#bf9000', '#38761d', '#134f5c', '#1155cc', '#0b5394', '#351c75', '#741b47',
    '#5b0f00', '#660000', '#783f04', '#7f6000', '#274e13', '#0c343d', '#1c4587', '#073763', '#20124d', '#4c1130'
  ];

  var _activeRichEditor = null;
  var _activeRichRange = null;

    function saveRichEditorRange(editor) {
    if (typeof window === 'undefined' || !window.getSelection) return;
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    var r = sel.getRangeAt(0);
    var ed = editor;
    if (!ed) {
      var node = r.commonAncestorContainer;
      var el = (node && node.nodeType === 1) ? node : (node ? node.parentElement : null);
      if (el && el.closest) {
        ed = el.closest('.task-editable-desc, .new-task-desc-input, #ann-body-input, [contenteditable="true"]');
      }
    }
    if (ed && (ed.contains(r.commonAncestorContainer) || ed === r.commonAncestorContainer)) {
      _activeRichEditor = ed;
      _activeRichRange = r.cloneRange();
    }
  }

  function restoreRichEditorRange(editor) {
    var ed = editor || _activeRichEditor;
    if (!ed) return;
    if (typeof window === 'undefined' || !window.getSelection) return;

    var sel = window.getSelection();
    // If the browser already has an active selection inside `ed`, NEVER destroy it!
    if (sel && sel.rangeCount > 0) {
      var currentRange = sel.getRangeAt(0);
      if (ed.contains(currentRange.commonAncestorContainer) || ed === currentRange.commonAncestorContainer) {
        _activeRichEditor = ed;
        _activeRichRange = currentRange.cloneRange();
        return;
      }
    }

    if (typeof ed.focus === 'function') ed.focus();
    if (_activeRichRange) {
      try {
        sel.removeAllRanges();
        sel.addRange(_activeRichRange);
      } catch (_) {}
    }
  }

  function resolveTargetRichEditor(btnOrEl) {
    if (!btnOrEl || typeof document === 'undefined') {
      return _activeRichEditor || document.querySelector('.task-editable-desc') || document.getElementById('ann-body-input');
    }
    if (typeof btnOrEl === 'string') {
      return document.getElementById(btnOrEl) || document.querySelector(btnOrEl);
    }
    if (btnOrEl.isContentEditable) return btnOrEl;
    var customTarget = btnOrEl.getAttribute('data-target-editor');
    if (customTarget) {
      var found = document.querySelector(customTarget) || document.getElementById(customTarget);
      if (found) return found;
    }
    // Check closest container
    var toolbar = btnOrEl.closest('.task-brief-toolbar, .ann-toolbar, .new-task-desc-toolbar');
    if (toolbar) {
      var nextEd = toolbar.parentElement.querySelector('.task-editable-desc, .new-task-desc-input, #ann-body-input, [contenteditable="true"]');
      if (nextEd) return nextEd;
    }
    return _activeRichEditor || document.getElementById('tdm-desc') || document.getElementById('ann-body-input');
  }

  function checklistRowContents(withPlaceholder) {
    return '<input type="checkbox" contenteditable="false" aria-label="Toggle checklist item"><span>' +
      (withPlaceholder ? 'Checklist item' : '<br>') + '</span>';
  }

  function getRichQuote(editor, range) {
    var start = range.startContainer;
    var quote = (start.nodeType === 1 ? start : start.parentElement)?.closest('blockquote');
    return quote && editor.contains(quote) && quote.contains(range.endContainer) ? quote : null;
  }

  function removeRichQuote(editor, quote, selection, range) {
    var paragraph = document.createElement('div');
    var { startContainer, startOffset, endContainer, endOffset } = range;
    paragraph.append(...quote.childNodes);
    quote.replaceWith(paragraph);
    range.setStart(startContainer === quote ? paragraph : startContainer, startOffset);
    range.setEnd(endContainer === quote ? paragraph : endContainer, endOffset);
    selection.removeAllRanges();
    selection.addRange(range);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function quoteEdge(node, fromEnd) {
    if (node.nodeType === 3) return node.textContent.trim() ? node : null;
    if (node.matches?.('br, img, input, hr, table')) return node;
    var child = fromEnd ? node.lastChild : node.firstChild;
    while (child) {
      var edge = quoteEdge(child, fromEnd);
      if (edge) return edge;
      child = fromEnd ? child.previousSibling : child.nextSibling;
    }
    return null;
  }

  function handleRichQuoteParagraph(event) {
    if (event.inputType !== 'insertParagraph' || !event.cancelable || event.defaultPrevented || event.isComposing) return;
    var editor = event.target;
    if (!editor.matches?.('.task-editable-desc, .new-task-desc-input, #ann-body-input') || !editor.isContentEditable) return;
    var selection = window.getSelection();
    if (!selection?.rangeCount) return;
    var range = selection.getRangeAt(0);
    var quote = getRichQuote(editor, range);
    if (!quote) return;
    var start = range.startContainer;
    var startElement = start.nodeType === 1 ? start : start.parentElement;
    var nestedEditorBlock = startElement.closest('li, pre, td, th, .tb-checklist-row');
    if (nestedEditorBlock && quote.contains(nestedEditorBlock)) return;
    if (!range.collapsed) {
      if (document.execCommand('insertLineBreak', false, null)) event.preventDefault();
      return;
    }
    var block = startElement.closest('blockquote, div, p');

    var before = range.cloneRange();
    var after = range.cloneRange();
    before.setStart(block, 0);
    after.setEnd(block, block.childNodes.length);
    var previous = quoteEdge(before.cloneContents(), true);
    var next = quoteEdge(after.cloneContents(), false);
    if ((previous && previous.nodeName !== 'BR') || (next && next.nodeName !== 'BR')) {
      if (document.execCommand('insertLineBreak', false, null)) event.preventDefault();
      return;
    }

    event.preventDefault();
    before.setStart(quote, 0);
    after.setEnd(quote, quote.childNodes.length);
    var emptyBlock = block !== quote && !block.textContent.trim() && !block.querySelector('img, input, hr, table');
    if (emptyBlock) {
      before.setEndBefore(block);
      after.setStartAfter(block);
    }
    var earlier = before.cloneContents();
    var later = after.cloneContents();
    if (!emptyBlock && previous?.nodeName === 'BR') quoteEdge(earlier, true)?.remove();
    if (!emptyBlock && next?.nodeName === 'BR') quoteEdge(later, false)?.remove();
    var paragraph = document.createElement('p');
    paragraph.append(document.createElement('br'));
    quote.after(paragraph);
    if (earlier.textContent.trim() || earlier.querySelector('img, input, hr, table')) quote.replaceChildren(earlier);
    else quote.remove();
    if (later.textContent.trim() || later.querySelector('img, input, hr, table')) {
      var followingQuote = quote.cloneNode(false);
      followingQuote.append(later);
      paragraph.after(followingQuote);
    }
    selection.collapse(paragraph, 0);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }


  var inlineCodeSelector = 'code, font[face="Consolas" i]';

  function richInlineCodeAt(editor, node) {
    var element = node.nodeType === 1 ? node : node.parentElement;
    var code = element?.closest(inlineCodeSelector);
    if (!code || !editor.contains(code) || code.closest('pre')) return null;
    var outer = code.parentElement.closest(inlineCodeSelector);
    while (outer && editor.contains(outer)) {
      code = outer;
      outer = code.parentElement.closest(inlineCodeSelector);
    }
    return code;
  }

  function splitRichInlineCode(code, range) {
    var before = document.createRange();
    before.selectNodeContents(code);
    before.setEnd(range.startContainer, range.startOffset);
    var after = document.createRange();
    after.selectNodeContents(code);
    after.setStart(range.endContainer, range.endOffset);

    var leading = code.cloneNode(false);
    leading.append(before.cloneContents());
    var trailing = code.cloneNode(false);
    trailing.append(after.cloneContents());
    var middle = range.cloneContents();
    if (range.collapsed) middle.append(document.createTextNode(''));
    // cloneContents leaves out formatting shared by both selection endpoints.
    var ancestor = range.commonAncestorContainer;
    if (ancestor.nodeType === 3) ancestor = ancestor.parentElement;
    while (ancestor !== code) {
      var format = ancestor.cloneNode(false);
      format.append(middle);
      middle.append(format);
      ancestor = ancestor.parentElement;
    }
    middle.querySelectorAll(inlineCodeSelector).forEach(function(nestedCode) {
      nestedCode.replaceWith(...nestedCode.childNodes);
    });
    var first = middle.firstChild;
    var last = middle.lastChild;
    var replacement = document.createDocumentFragment();
    if (leading.textContent || leading.querySelector('br, img')) replacement.append(leading);
    replacement.append(middle);
    if (trailing.textContent || trailing.querySelector('br, img')) replacement.append(trailing);
    code.replaceWith(replacement);
    return { first: first, last: last };
  }

  function toggleRichInlineCode(editor, selection, range) {
    var code = richInlineCodeAt(editor, range.startContainer);
    if (range.collapsed) {
      if (code?.tagName === 'CODE') {
        var caret = splitRichInlineCode(code, range).first;
        selection.collapse(caret, 0);
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
      var currentFont = document.queryCommandValue('fontName');
      var normalFont = window.getComputedStyle(editor).fontFamily.split(',')[0].trim();
      document.execCommand('fontName', false, code || /^["']?consolas["']?(?:\s*,|$)/i.test(currentFont) ? normalFont : 'Consolas');
      return;
    }

    var walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    var node = range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer : walker.nextNode();
    var selected = new Map();
    while (node) {
      if (range.intersectsNode(node)) {
        var start = node === range.startContainer ? range.startOffset : 0;
        var end = node === range.endContainer ? range.endOffset : node.length;
        if (node.data.slice(start, end).trim()) {
          code = richInlineCodeAt(editor, node);
          if (!code) {
            document.execCommand('fontName', false, 'Consolas');
            return;
          }
          var part = selected.get(code);
          if (!part) {
            part = document.createRange();
            part.setStart(node, start);
            selected.set(code, part);
          }
          part.setEnd(node, end);
        }
      }
      node = walker.nextNode();
    }
    if (!selected.size) return;
    var first;
    var last;
    selected.forEach(function(part, wrapper) {
      var segment = splitRichInlineCode(wrapper, part);
      first ||= segment.first;
      last = segment.last;
    });
    var restored = document.createRange();
    restored.setStartBefore(first);
    restored.setEndAfter(last);
    selection.removeAllRanges();
    selection.addRange(restored);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function getTaskBriefWebUrl(value) {
    var url = (value || '').trim();
    if (/^www\./i.test(url)) url = 'https://' + url;
    return /^https?:\/\//i.test(url) ? safeUrl(url, '') : '';
  }

  function createTaskBriefLink(url, label) {
    var anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = label;
    return anchor;
  }

  function linkifyTaskBriefUrls(root, selection) {
    var range = selection?.rangeCount && selection.isCollapsed ? selection.getRangeAt(0) : null;
    var caretNode = range?.startContainer;
    var caretOffset = range?.startOffset;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var nodes = [];
    while (walker.nextNode()) {
      var node = walker.currentNode;
      if (/https?:\/\/|www\./i.test(node.data) &&
          !node.parentElement?.closest('a, pre, ' + inlineCodeSelector + ', .tb-mention-pill, [contenteditable="false"]')) nodes.push(node);
    }
    var changed = false;
    nodes.forEach(function(node) {
      var urls = Array.from(node.data.matchAll(/(^|[\s([{>])((?:https?:\/\/|www\.)[^\s<>"“”‘’]+)/gi));
      // Split from the end so offsets of preceding links still refer to the same text node.
      urls.reverse().forEach(function(match) {
        var label = match[2].replace(/[.,!?;:]+$/, '');
        while (label.endsWith(')') && label.split(')').length > label.split('(').length) {
          label = label.slice(0, -1).replace(/[.,!?;:]+$/, '');
        }
        label = label.replace(/[\]}]+$/, '');
        var url = getTaskBriefWebUrl(label);
        if (!url) return;
        var start = match.index + match[1].length;
        var end = start + label.length;
        var remaining = node.splitText(end);
        var linkText = node.splitText(start);
        var anchor = createTaskBriefLink(url, label);
        linkText.replaceWith(anchor);
        if (caretNode === node && caretOffset >= start) {
          caretNode = remaining;
          caretOffset = Math.max(0, caretOffset - end);
        }
        changed = true;
      });
    });
    if (changed && caretNode?.nodeType === 3 && root.contains(caretNode)) selection.collapse(caretNode, caretOffset);
    return changed;
  }

  function taskBriefLinkContext(target) {
    var anchor = target?.closest?.('a[href]');
    var editor = anchor?.closest('.task-editable-desc');
    var url = editor && getTaskBriefWebUrl(anchor.getAttribute('href'));
    return url && { anchor: anchor, editor: editor, url: url };
  }

  function editTaskBriefLink(editor, range, anchor) {
    var dialog = document.createElement('dialog');
    dialog.className = 'portal-modal-card tb-link-dialog';
    dialog.setAttribute('aria-label', anchor ? 'Edit link' : 'Insert link');
    dialog.innerHTML =
      '<form>' +
        '<div class="portal-modal-header"><h3>' + (anchor ? 'Edit link' : 'Insert link') + '</h3></div>' +
        '<label>Text<input class="form-input" name="label" type="text"></label>' +
        '<label>Link<input class="form-input" name="url" type="text" inputmode="url" required placeholder="https://…" spellcheck="false"></label>' +
        '<div class="portal-modal-actions">' +
          '<button type="button" class="portal-btn portal-btn-secondary">Cancel</button>' +
          '<button type="submit" class="portal-btn portal-btn-primary">' + (anchor ? 'Save' : 'Insert') + '</button>' +
        '</div>' +
      '</form>';
    var form = dialog.querySelector('form');
    var labelInput = form.elements.namedItem('label');
    var urlInput = form.elements.namedItem('url');
    labelInput.value = anchor?.textContent || range?.toString() || '';
    urlInput.value = anchor?.getAttribute('href') || '';
    dialog.querySelector('button[type="button"]').onclick = function() { dialog.close(); };
    dialog.addEventListener('close', function() { dialog.remove(); }, { once: true });
    urlInput.addEventListener('input', function() { urlInput.setCustomValidity(''); });
    form.addEventListener('submit', function(event) {
      event.preventDefault();
      var url = getTaskBriefWebUrl(urlInput.value);
      if (!url) {
        urlInput.setCustomValidity('Enter a valid HTTP or HTTPS link.');
        urlInput.reportValidity();
        return;
      }
      var label = labelInput.value.trim() || url;
      dialog.close();
      if (!editor.isContentEditable || !editor.getClientRects().length) return;
      if (anchor) {
        if (!editor.contains(anchor)) return;
        anchor.href = url;
        if (anchor.textContent !== label) anchor.textContent = label;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (range && editor.contains(range.commonAncestorContainer)) {
        editor.focus({ preventScroll: true });
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('insertHTML', false, createTaskBriefLink(url, label).outerHTML);
      }
    });
    document.body.append(dialog);
    dialog.showModal();
    (anchor ? labelInput : urlInput).focus();
  }

  var closeTaskBriefLinkMenu;

  function showTaskBriefLinkMenu(link, x, y) {
    closeTaskBriefLinkMenu?.();
    var menu = document.createElement('div');
    menu.className = 'tb-table-context-menu tb-link-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Link actions');

    var events = new AbortController();
    var options = { signal: events.signal };
    var previousFocus = document.activeElement;
    closeTaskBriefLinkMenu = function(restoreFocus) {
      events.abort();
      menu.remove();
      closeTaskBriefLinkMenu = null;
      if (restoreFocus && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };

    var actions = [
      ['Copy link', async function() {
        try {
          await navigator.clipboard.writeText(link.url);
          showToast('Link copied', 'success');
        } catch (_) {
          showToast('Could not copy the link', 'warning');
        }
      }]
    ];
    if (link.editor.isContentEditable) {
      actions.push(['Edit link', function() { editTaskBriefLink(link.editor, null, link.anchor); }]);
    }
    actions.push(['Open in browser', function() { window.open(link.url, '_blank', 'noopener,noreferrer'); }]);
    if (link.editor.isContentEditable && getTaskBriefWebUrl(link.anchor.textContent) !== link.url) {
      actions.push(['Show URL', function() {
        link.anchor.textContent = link.url;
        link.editor.dispatchEvent(new Event('input', { bubbles: true }));
      }]);
    }
    actions.forEach(function(action) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'tb-table-ctx-item';
      button.textContent = action[0];
      button.addEventListener('click', function() {
        closeTaskBriefLinkMenu(true);
        if (link.editor.contains(link.anchor)) action[1]();
      });
      menu.append(button);
    });
    document.body.append(menu);
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4)) + 'px';
    menu.firstElementChild.focus({ preventScroll: true });

    document.addEventListener('pointerdown', function(event) {
      if (!menu.contains(event.target)) closeTaskBriefLinkMenu(false);
    }, options);
    document.addEventListener('focusin', function(event) {
      if (!menu.contains(event.target)) closeTaskBriefLinkMenu(false);
    }, options);
    document.addEventListener('keydown', function(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeTaskBriefLinkMenu(true);
    }, { capture: true, signal: events.signal });
    window.addEventListener('scroll', function() { closeTaskBriefLinkMenu(true); }, { capture: true, signal: events.signal });
  }

  async function executeRichFormat(cmd, value, btnOrEl) {
    if (typeof document === 'undefined') return;
    var editor = resolveTargetRichEditor(btnOrEl);
    if (editor) {
      _activeRichEditor = editor;
      var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
      var hasActiveCaret = sel && sel.rangeCount > 0 && (editor.contains(sel.getRangeAt(0).commonAncestorContainer) || editor === sel.getRangeAt(0).commonAncestorContainer);
      if (!hasActiveCaret) {
        restoreRichEditorRange(editor);
      } else {
        saveRichEditorRange(editor);
      }
    }

    if (cmd === 'blockquote') {
      var quoteSelection = window.getSelection();
      var quoteRange = quoteSelection?.rangeCount ? quoteSelection.getRangeAt(0) : null;
      if (!editor?.isContentEditable || !quoteRange || !editor.contains(quoteRange.commonAncestorContainer)) return;
      var quote = getRichQuote(editor, quoteRange);
      if (quote) removeRichQuote(editor, quote, quoteSelection, quoteRange);
      else document.execCommand('formatBlock', false, '<blockquote>');
    } else if (cmd === 'formatBlock') {
      document.execCommand('formatBlock', false, '<' + (value || 'p') + '>');
    } else if (cmd === 'code') {
      var codeSelection = window.getSelection();
      if (!editor?.isContentEditable || !codeSelection?.rangeCount ||
          !editor.contains(codeSelection.getRangeAt(0).commonAncestorContainer)) return;
      toggleRichInlineCode(editor, codeSelection, codeSelection.getRangeAt(0));
    } else if (cmd === 'link' && editor?.matches('.task-editable-desc')) {
      var selection = window.getSelection();
      var range = selection?.rangeCount && selection.getRangeAt(0).cloneRange();
      if (!editor.isContentEditable || !range || !editor.contains(range.commonAncestorContainer)) return;
      var start = range.startContainer;
      var link = taskBriefLinkContext(start.nodeType === 1 ? start : start.parentElement);
      editTaskBriefLink(editor, range, link?.anchor.contains(range.endContainer) ? link.anchor : null);
    } else if (cmd === 'link') {
      var url = await showPromptModal('Insert Link', 'https://...', '', { confirmText: 'Insert', cancelText: 'Cancel' });
      if (url && url.trim()) {
        restoreRichEditorRange();
        var validUrl = typeof safeUrl === 'function' ? safeUrl(url, '') : '';
        if (validUrl && validUrl !== '#') {
          document.execCommand('createLink', false, validUrl);
        }
      }
    } else if (cmd === 'image') {
      var imgUrl = await showPromptModal('Insert Image', 'https://...', '', { confirmText: 'Insert Image', cancelText: 'Cancel' });
      if (imgUrl && imgUrl.trim()) {
        restoreRichEditorRange();
        var validImgUrl = typeof safeUrl === 'function' ? safeUrl(imgUrl, '') : '';
        if (validImgUrl) {
          document.execCommand('insertHTML', false, '<img src="' + safeEscapeHtml(validImgUrl) + '" alt="Embedded image" style="max-width:100%;height:auto;border-radius:8px;margin:8px 0;" /><br/>');
        }
      }
    } else if (cmd === 'checklist') {
      document.execCommand('insertHTML', false, '<div class="tb-checklist-row">' + checklistRowContents(true) + '</div><div><br></div>');
    } else if (cmd === 'table') {
      if (btnOrEl && btnOrEl.parentElement && btnOrEl.parentElement.querySelector('.tb-table-grid-popover')) {
        toggleTableGridPicker(btnOrEl);
      } else {
        insertTableWithDimensions(2, 2, btnOrEl);
      }
    } else if (cmd === 'divider') {
      document.execCommand('insertHTML', false, '<hr style="border:none;border-top:1px solid var(--border-card);margin:14px 0;"/><div><br></div>');
    } else {
      document.execCommand(cmd, false, value || null);
    }

    if (editor) {
      saveRichEditorRange(editor);
    }
  }

  function toggleRichColorPicker(btn, _targetSelector) {
    if (typeof document === 'undefined' || !btn) return;
    var editor = resolveTargetRichEditor(btn);
    if (editor) {
      _activeRichEditor = editor;
      saveRichEditorRange(editor);
    }

    // Close any existing open popovers
    var existing = document.querySelector('.rich-color-popover');
    if (existing) {
      var wasThisBtn = existing._anchorBtn === btn;
      existing.remove();
      if (wasThisBtn) return;
    }

    var popover = document.createElement('div');
    popover.className = 'rich-color-popover';
    popover._anchorBtn = btn;
    popover.style.cssText = 'position:absolute;z-index:9999;background:var(--bg-card);border:1px solid var(--border-card);box-shadow:var(--shadow-elevated);border-radius:12px;padding:12px;width:250px;animation:menuPopIn 0.15s ease-out;';

    // Position popover right below button
    var rect = btn.getBoundingClientRect();
    popover.style.top = (rect.bottom + (typeof window !== 'undefined' ? window.scrollY : 0) + 6) + 'px';
    var leftOffset = (rect.left + (typeof window !== 'undefined' ? window.scrollX : 0) - 60);
    var maxLeft = (typeof window !== 'undefined' ? window.innerWidth : 800) - 260;
    popover.style.left = Math.max(10, Math.min(maxLeft, leftOffset)) + 'px';

    // Build 10x8 grid (Image 5)
    var gridHtml = '<div style="display:grid;grid-template-columns:repeat(10, 1fr);gap:5px;margin-bottom:10px;">';
    RICH_TEXT_COLOR_PALETTE.forEach(function(hex) {
      gridHtml += '<button type="button" class="rcp-swatch" data-hex="' + hex + '" title="' + hex + '" style="width:18px;height:18px;border-radius:50%;background:' + hex + ';border:1px solid rgba(128,128,128,0.3);cursor:pointer;padding:0;transition:transform 0.1s;outline:none;"></button>';
    });
    gridHtml += '</div>';

    // Custom color section (Image 5)
    var customHtml = '<div style="border-top:1px solid var(--border-subtle);padding-top:8px;">'
      + '<div style="font-size:10px;font-weight:700;letter-spacing:1px;color:var(--text-secondary);margin-bottom:6px;">CUSTOM</div>'
      + '<div style="display:flex;align-items:center;gap:8px;">'
      + '<label class="rcp-custom-btn-wrap" style="display:inline-flex;align-items:center;gap:6px;background:var(--bg-card-subtle);border:1px solid var(--border-card);border-radius:6px;padding:4px 8px;cursor:pointer;font-size:12px;color:var(--text-primary);">'
      + '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>'
      + '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m14 12 3 3m-9-9 9 9-4 4-9-9 4-4Z"/><path d="M18 2l4 4"/><path d="m2 22 5-1-4-4-1 5Z"/></svg>'
      + '<span>Pick Color</span>'
      + '<input type="color" class="rcp-custom-input" style="opacity:0;position:absolute;width:1px;height:1px;pointer-events:none;" />'
      + '</label>'
      + '</div></div>';

    popover.innerHTML = gridHtml + customHtml;
    document.body.appendChild(popover);

    function applyChosenColor(hex) {
      if (editor) {
        restoreRichEditorRange(editor);
        document.execCommand('foreColor', false, hex);
        saveRichEditorRange(editor);
        if (typeof editor.focus === 'function') editor.focus();
      }
      popover.remove();
    }

    popover.querySelectorAll('.rcp-swatch').forEach(function(swatch) {
      swatch.addEventListener('click', function(e) {
        e.preventDefault();
        applyChosenColor(swatch.getAttribute('data-hex'));
      });
    });

    var customInp = popover.querySelector('.rcp-custom-input');
    if (customInp) {
      var customLbl = customInp.parentElement;
      if (customLbl) {
        customLbl.addEventListener('click', function() {
          try { customInp.click(); } catch (_) {}
        });
      }
      customInp.addEventListener('change', function() {
        applyChosenColor(customInp.value);
      });
    }

    setTimeout(function() {
      function closeOnOutside(e) {
        if (!popover.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
          popover.remove();
          document.removeEventListener('click', closeOnOutside);
        }
      }
      document.addEventListener('click', closeOnOutside);
    }, 50);
  }

  function toggleRichDropdownMenu(btn, menuSelector) {
    if (typeof document === 'undefined' || !btn) return;
    var editor = resolveTargetRichEditor(btn);
    if (editor) {
      _activeRichEditor = editor;
      saveRichEditorRange(editor);
    }
    var menu = btn.parentElement.querySelector(menuSelector);
    if (!menu) return;

    var isOpen = menu.style.display === 'flex' || menu.style.display === 'block';
    // Close other dropdown menus
    btn.parentElement.querySelectorAll('.tb-dropdown-menu').forEach(function(m) {
      m.style.display = 'none';
    });

    if (!isOpen) {
      menu.style.display = 'flex';
      setTimeout(function() {
        function closeDropdown(e) {
          if (!menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
            menu.style.display = 'none';
            document.removeEventListener('click', closeDropdown);
          }
        }
        document.addEventListener('click', closeDropdown);
      }, 50);
    } else {
      menu.style.display = 'none';
    }
  }

  // ── Announcement Infographic Zoom / Lightbox Modal ───────────────────────
  function openAnnouncementZoomModal(imageUrl, title) {
    if (typeof document === 'undefined') return;
    imageUrl = typeof safeUrl === 'function' ? safeUrl(imageUrl, '') : '';
    if (!imageUrl) return;
    var modal = document.querySelector('.ann-zoom-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'ann-zoom-modal';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-label', 'Announcement Infographic Preview');
      modal.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,0.85);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);z-index:99999;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;animation:fadeIn 0.2s ease-out;';
      modal.innerHTML = '<div class="ann-zoom-card" style="position:relative;max-width:92vw;max-height:88vh;display:flex;flex-direction:column;align-items:center;">'
        + '<button type="button" class="ann-zoom-close-btn" style="position:absolute;top:-40px;right:0;background:rgba(255,255,255,0.15);border:none;color:#fff;width:32px;height:32px;border-radius:50%;cursor:pointer;font-size:18px;display:flex;align-items:center;justify-content:center;transition:background 0.15s;" title="Close (Esc)">&times;</button>'
        + '<img class="ann-zoom-img" src="" alt="Announcement Infographic" style="max-width:92vw;max-height:82vh;object-fit:contain;border-radius:10px;box-shadow:0 20px 40px rgba(0,0,0,0.6);" />'
        + '<div class="ann-zoom-caption" style="margin-top:12px;color:rgba(255,255,255,0.9);font-size:14px;font-weight:600;text-align:center;font-family:var(--font-headline);max-width:85vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></div>'
        + '</div>';
      document.body.appendChild(modal);

      modal.addEventListener('click', function(e) {
        if (e.target === modal || e.target.classList.contains('ann-zoom-close-btn')) {
          closeAnnouncementZoomModal();
        }
      });
    }

    var img = modal.querySelector('.ann-zoom-img');
    if (img) {
      img._hasRetried = false;
      img.style.display = 'block';
      img.setAttribute('data-original-url', imageUrl);
      img.onerror = function() {
        var errFn = (typeof window !== 'undefined' && typeof window.handleAnnouncementImageError === 'function')
          ? window.handleAnnouncementImageError
          : (typeof global !== 'undefined' && typeof global.handleAnnouncementImageError === 'function' ? global.handleAnnouncementImageError : null);
        if (errFn) errFn(img, imageUrl);
      };
      img.src = imageUrl;
    }
    var cap = modal.querySelector('.ann-zoom-caption');
    if (cap) cap.textContent = title || 'Announcement Infographic';
    if (modal.style.display !== 'flex' || !modal._opener) modal._opener = document.activeElement;
    modal.style.display = 'flex';
    modal.querySelector('.ann-zoom-close-btn')?.focus?.({ preventScroll: true });
  }

  function closeAnnouncementZoomModal() {
    if (typeof document === 'undefined') return;
    var modal = document.querySelector('.ann-zoom-modal');
    if (modal) {
      modal.style.display = 'none';
      if (modal._opener?.isConnected) modal._opener.focus({ preventScroll: true });
      modal._opener = null;
    }
  }

  
  var _lastContextCell = null;

  function executeRichTableAction(action, btnOrEl) {
    if (typeof document === 'undefined') return;
    var cell = _lastContextCell;
    if (!cell && typeof window !== 'undefined' && window.getSelection) {
      var sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        var node = sel.anchorNode;
        var el = (node && node.nodeType === 1) ? node : (node ? node.parentElement : null);
        if (el && el.closest) cell = el.closest('td, th');
      }
    }
    if (!cell && btnOrEl) {
      var editor = resolveTargetRichEditor(btnOrEl);
      if (editor) cell = editor.querySelector('td, th');
    }

    if (action === 'insertTable') {
      executeRichFormat('table', null, btnOrEl);
      return;
    }

    if (!cell) {
      if (typeof showToast === 'function') {
        showToast('Click or right-click inside a table to manage rows and columns.', 'info', 2500);
      }
      return;
    }

    var tr = cell.closest ? cell.closest('tr') : null;
    var table = tr && tr.closest ? tr.closest('table') : null;
    if (!tr || !table) return;

    if (action === 'insertRowAbove' || action === 'insertRowBelow') {
      var cols = tr.cells.length;
      var newTr = document.createElement('tr');
      var isHeader = tr.parentElement && tr.parentElement.tagName.toLowerCase() === 'thead';
      for (var i = 0; i < cols; i++) {
        var newCell = document.createElement(isHeader ? 'th' : 'td');
        newCell.style.cssText = 'border:1px solid var(--border-card);padding:8px 10px;font-size:13px;color:var(--text-secondary);';
        if (isHeader) newCell.style.background = 'rgba(255,255,255,0.04)';
        newCell.innerHTML = '&nbsp;';
        newTr.appendChild(newCell);
      }
      if (action === 'insertRowAbove') {
        tr.insertAdjacentElement('beforebegin', newTr);
      } else {
        tr.insertAdjacentElement('afterend', newTr);
      }
      var firstC = newTr.cells[0];
      if (firstC && typeof window !== 'undefined' && window.getSelection) {
        firstC.focus();
        var r = document.createRange();
        r.setStart(firstC, 0);
        r.collapse(true);
        var s = window.getSelection();
        if (s) { s.removeAllRanges(); s.addRange(r); }
      }
    } else if (action === 'insertColLeft' || action === 'insertColRight') {
      var colIdx = cell.cellIndex;
      var allRows = table.querySelectorAll('tr');
      allRows.forEach(function(row) {
        var isH = (row.parentElement && row.parentElement.tagName.toLowerCase() === 'thead') || row.querySelector('th');
        var c = document.createElement(isH ? 'th' : 'td');
        c.style.cssText = 'border:1px solid var(--border-card);padding:8px 10px;font-size:13px;color:var(--text-secondary);';
        if (isH) c.style.background = 'rgba(255,255,255,0.04)';
        c.innerHTML = '&nbsp;';
        var refCell = row.cells[colIdx];
        if (refCell) {
          if (action === 'insertColLeft') {
            row.insertBefore(c, refCell);
          } else {
            row.insertBefore(c, refCell.nextSibling);
          }
        } else {
          row.appendChild(c);
        }
      });
    } else if (action === 'deleteRow') {
      tr.remove();
      if (!table.querySelector('tr')) table.remove();
    } else if (action === 'deleteCol') {
      var delColIdx = cell.cellIndex;
      var rows = table.querySelectorAll('tr');
      rows.forEach(function(row) {
        if (row.cells[delColIdx]) row.cells[delColIdx].remove();
      });
      if (table.querySelector('tr') && table.querySelector('tr').cells.length === 0) {
        table.remove();
      }
    } else if (action === 'deleteTable') {
      table.remove();
    }
  }

  function ensureTableContextMenu() {
    if (typeof document === 'undefined') return null;
    var menu = document.querySelector('.tb-table-context-menu');
    if (!menu) {
      menu = document.createElement('div');
      menu.className = 'tb-table-context-menu';
      menu.style.display = 'none';
      document.body.appendChild(menu);
      document.addEventListener('click', function(ev) {
        if (!menu.contains(ev.target)) closeTableContextMenu();
      });
      document.addEventListener('keydown', function(ev) {
        if (ev.key === 'Escape') closeTableContextMenu();
      });
    }
    return menu;
  }

  function showTableContextMenu(cell, x, y) {
    if (typeof document === 'undefined' || !cell) return;
    _lastContextCell = cell;
    var menu = ensureTableContextMenu();
    if (!menu) return;
    menu.innerHTML = ''
      + '<button type="button" class="tb-table-ctx-item" data-action="insertRowAbove"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Insert Row Above</button>'
      + '<button type="button" class="tb-table-ctx-item" data-action="insertRowBelow"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Insert Row Below</button>'
      + '<button type="button" class="tb-table-ctx-item" data-action="insertColLeft"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Insert Column Left</button>'
      + '<button type="button" class="tb-table-ctx-item" data-action="insertColRight"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg> Insert Column Right</button>'
      + '<div class="tb-table-ctx-divider"></div>'
      + '<button type="button" class="tb-table-ctx-item danger" data-action="deleteRow"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/></svg> Delete Row</button>'
      + '<button type="button" class="tb-table-ctx-item danger" data-action="deleteCol"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/></svg> Delete Column</button>'
      + '<button type="button" class="tb-table-ctx-item danger" data-action="deleteTable"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg> Delete Table</button>';

    var winW = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 1000;
    var winH = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800;
    var menuW = 180;
    var menuH = 220;
    var posX = (x + menuW > winW) ? (winW - menuW - 10) : x;
    var posY = (y + menuH > winH) ? (winH - menuH - 10) : y;
    menu.style.left = Math.max(10, posX) + 'px';
    menu.style.top = Math.max(10, posY) + 'px';
    menu.style.display = 'flex';

    var items = menu.querySelectorAll('.tb-table-ctx-item');
    items.forEach(function(item) {
      item.addEventListener('click', function(ev) {
        ev.stopPropagation();
        var act = item.getAttribute('data-action');
        closeTableContextMenu();
        executeRichTableAction(act, cell);
      });
    });
  }

  
  function insertTableWithDimensions(cols, rows, btnOrEditor) {
    if (typeof document === 'undefined') return;
    var c = Math.max(1, Math.min(10, parseInt(cols, 10) || 2));
    var r = Math.max(1, Math.min(12, parseInt(rows, 10) || 2));
    var editor = resolveTargetRichEditor(btnOrEditor);
    if (editor) {
      _activeRichEditor = editor;
      var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
      var hasActiveCaret = sel && sel.rangeCount > 0 && (editor.contains(sel.getRangeAt(0).commonAncestorContainer) || editor === sel.getRangeAt(0).commonAncestorContainer);
      if (!hasActiveCaret) {
        restoreRichEditorRange(editor);
      }
    }

    var tableHtml = '<table class="tb-table" style="width:100%;border-collapse:collapse;margin:12px 0;border:1px solid var(--border-card);">';
    tableHtml += '<thead><tr style="background:rgba(255,255,255,0.04);">';
    for (var i = 1; i <= c; i++) {
      tableHtml += '<th style="border:1px solid var(--border-card);padding:8px 10px;text-align:left;font-size:12px;font-weight:600;color:var(--text-primary);">Header ' + i + '</th>';
    }
    tableHtml += '</tr></thead><tbody>';

    var bodyRows = (r > 1) ? (r - 1) : 1;
    for (var rowIdx = 1; rowIdx <= bodyRows; rowIdx++) {
      tableHtml += '<tr>';
      for (var colIdx = 1; colIdx <= c; colIdx++) {
        tableHtml += '<td style="border:1px solid var(--border-card);padding:8px 10px;font-size:13px;color:var(--text-secondary);">&nbsp;</td>';
      }
      tableHtml += '</tr>';
    }
    tableHtml += '</tbody></table><div><br></div>';

    document.execCommand('insertHTML', false, tableHtml);

    if (editor) {
      saveRichEditorRange(editor);
      if (typeof editor.focus === 'function') editor.focus();
    }
  }

  function toggleTableGridPicker(btn) {
    if (typeof document === 'undefined' || !btn) return;
    var editor = resolveTargetRichEditor(btn);
    if (editor) {
      _activeRichEditor = editor;
      saveRichEditorRange(editor);
    }

    var popover = btn.parentElement ? btn.parentElement.querySelector('.tb-table-grid-popover') : null;
    if (!popover) return;

    var isOpen = popover.style.display === 'flex' || popover.style.display === 'block';

    // Close any other open popovers
    document.querySelectorAll('.tb-dropdown-menu, .rich-color-popover').forEach(function(m) {
      m.style.display = 'none';
    });

    if (isOpen) {
      popover.style.display = 'none';
      return;
    }

    renderTableGridPickerContent(popover, btn, editor);
    popover.style.display = 'flex';

    setTimeout(function() {
      function closeGridOnOutside(e) {
        if (!popover.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
          popover.style.display = 'none';
          document.removeEventListener('click', closeGridOnOutside);
        }
      }
      document.addEventListener('click', closeGridOnOutside);
    }, 50);
  }

  function renderTableGridPickerContent(popover, btn, editor) {
    var html = ''
      + '<div class="tb-grid-header">'
      + '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 3v18"/></svg>'
      + '<span>Table</span>'
      + '</div>'
      + '<div class="tb-grid-matrix">';

    for (var r = 1; r <= 8; r++) {
      for (var c = 1; c <= 10; c++) {
        html += '<div class="tb-grid-cell" data-col="' + c + '" data-row="' + r + '"></div>';
      }
    }

    html += '</div>'
      + '<div class="tb-grid-dimension">1 x 1</div>';

    var inTable = false;
    if (_lastContextCell && editor && editor.contains(_lastContextCell)) inTable = true;
    if (inTable) {
      html += '<div class="tb-table-quick-actions" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border-card);display:flex;flex-direction:column;gap:2px;">'
        + '<button type="button" class="tb-dropdown-item" onmousedown="event.preventDefault()" data-act="insertRowBelow">+ Insert Row Below</button>'
        + '<button type="button" class="tb-dropdown-item" onmousedown="event.preventDefault()" data-act="insertColRight">+ Insert Column Right</button>'
        + '<button type="button" class="tb-dropdown-item" style="color:#ef4444;" onmousedown="event.preventDefault()" data-act="deleteTable">🗑 Delete Table</button>'
        + '</div>';
    }

    popover.innerHTML = html;

    var matrix = popover.querySelector('.tb-grid-matrix');
    var dim = popover.querySelector('.tb-grid-dimension');
    var cells = popover.querySelectorAll('.tb-grid-cell');

    function updateHover(maxCol, maxRow) {
      cells.forEach(function(cell) {
        var col = parseInt(cell.getAttribute('data-col'), 10);
        var row = parseInt(cell.getAttribute('data-row'), 10);
        if (col <= maxCol && row <= maxRow) {
          cell.classList.add('is-selected');
        } else {
          cell.classList.remove('is-selected');
        }
      });
      dim.textContent = maxCol + ' x ' + maxRow;
    }

    updateHover(1, 1);

    cells.forEach(function(cell) {
      cell.addEventListener('mouseenter', function() {
        var col = parseInt(cell.getAttribute('data-col'), 10);
        var row = parseInt(cell.getAttribute('data-row'), 10);
        updateHover(col, row);
      });

      cell.addEventListener('mousedown', function(e) {
        e.preventDefault();
        var col = parseInt(cell.getAttribute('data-col'), 10);
        var row = parseInt(cell.getAttribute('data-row'), 10);
        popover.style.display = 'none';
        insertTableWithDimensions(col, row, editor || btn);
      });
    });

    if (matrix) {
      matrix.addEventListener('mouseleave', function() {
        updateHover(1, 1);
      });
    }

    var actionBtns = popover.querySelectorAll('.tb-table-quick-actions .tb-dropdown-item');
    actionBtns.forEach(function(actBtn) {
      actBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        var act = actBtn.getAttribute('data-act');
        popover.style.display = 'none';
        executeRichTableAction(act, _lastContextCell || editor);
      });
    });
  }

  function closeTableContextMenu() {
    if (typeof document === 'undefined') return;
    var menu = document.querySelector('.tb-table-context-menu');
    if (menu) menu.style.display = 'none';
  }

  function handleRichEditorKeydown(e) {
    if (typeof document === 'undefined') return;
    var target = e.target;
    if (target?.matches?.('.tb-checklist-row > input[type="checkbox"]')) return;
    var editor = (target && target.closest) ? target.closest('.task-editable-desc, .new-task-desc-input, #ann-body-input, [contenteditable="true"]') : null;
    if (!editor) return;

    // 1. Tab Key -> Indent (or Outdent if Shift is held)
    if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) {
        document.execCommand('outdent', false, null);
      } else {
        document.execCommand('indent', false, null);
      }
      return;
    }

    // 2. Checklist Enter Key Handling -> Insert new row, or exit if empty
    if (e.key === 'Enter') {
      var sel = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
      if (sel && sel.rangeCount > 0) {
        var anchor = sel.anchorNode;
        var el = (anchor && anchor.nodeType === 1) ? anchor : (anchor ? anchor.parentElement : null);
        var checkRow = (el && el.closest) ? el.closest('.tb-checklist-row') : null;
        if (checkRow && editor.contains(checkRow)) {
          e.preventDefault();
          var textSpan = checkRow.querySelector('span') || checkRow;
          var text = (textSpan.textContent || '').replace(/\u00a0/g, ' ').trim();

          // If row is empty, exit checklist
          if (!text || text === 'Checklist item') {
            var p = document.createElement('div');
            p.innerHTML = '<br>';
            checkRow.parentNode.replaceChild(p, checkRow);
            var range = document.createRange();
            range.setStart(p, 0);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            return;
          }

          // Append next checklist row
          var nextRow = document.createElement('div');
          nextRow.className = 'tb-checklist-row';
          nextRow.innerHTML = checklistRowContents(false);
          checkRow.insertAdjacentElement('afterend', nextRow);

          var nextSpan = nextRow.querySelector('span');
          if (nextSpan) {
            nextSpan.focus();
            var r = document.createRange();
            r.setStart(nextSpan, 0);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
          }
          return;
        }
      }
    }

    // 3. Checklist Backspace on Empty Item -> convert to blank paragraph
    if (e.key === 'Backspace') {
      var selBk = (typeof window !== 'undefined' && window.getSelection) ? window.getSelection() : null;
      if (selBk && selBk.rangeCount > 0) {
        var anc = selBk.anchorNode;
        var elem = (anc && anc.nodeType === 1) ? anc : (anc ? anc.parentElement : null);
        var chk = (elem && elem.closest) ? elem.closest('.tb-checklist-row') : null;
        if (chk && editor.contains(chk)) {
          var sp = chk.querySelector('span') || chk;
          var t = (sp.textContent || '').replace(/\u00a0/g, ' ').trim();
          if (!t) {
            e.preventDefault();
            var prevEl = chk.previousElementSibling;
            var divP = document.createElement('div');
            divP.innerHTML = '<br>';
            chk.parentNode.replaceChild(divP, chk);
            var rBk = document.createRange();
            if (prevEl) {
              rBk.selectNodeContents(prevEl);
              rBk.collapse(false);
            } else {
              rBk.setStart(divP, 0);
              rBk.collapse(true);
            }
            selBk.removeAllRanges();
            selBk.addRange(rBk);
          }
        }
      }
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('beforeinput', handleRichQuoteParagraph);
    document.addEventListener('input', function (event) {
      var checkbox = event.target;
      if (!checkbox?.matches?.('.tb-checklist-row > input[type="checkbox"]') ||
          !checkbox.parentElement.isContentEditable) return;
      // Native clicks update the property. Autosave reads HTML, so reflect it before input bubbles.
      checkbox.toggleAttribute('checked', checkbox.checked);
    }, true);

    // Save range on mouseup (never on every keystroke)
    // Save range on mousedown of toolbar button to preserve active caret
    document.addEventListener('mousedown', function(e) {
      var tbBtn = (e.target && e.target.closest) ? e.target.closest('.tb-btn, .rich-tb-btn') : null;
      if (tbBtn) {
        var editor = resolveTargetRichEditor(tbBtn);
        if (editor) saveRichEditorRange(editor);
      }
    });

    document.addEventListener('mouseup', function(e) {
      var ed = (e.target && e.target.closest) ? e.target.closest('.task-editable-desc, .new-task-desc-input, #ann-body-input, [contenteditable="true"]') : null;
      if (ed) saveRichEditorRange(ed);
    });

    // Keydown handler for Tab indentation and checklist Enter
    document.addEventListener('keydown', handleRichEditorKeydown, false);

    // Convert completed URLs before the brief's input listener queues autosave.
    document.addEventListener('input', function(event) {
      var editor = event.target;
      if (!editor.matches?.('.task-editable-desc') || event.isComposing) return;
      if (['insertFromPaste', 'insertParagraph', 'insertLineBreak', 'insertFromDrop'].includes(event.inputType) ||
          (event.inputType === 'insertText' && /\s/.test(event.data || ''))) {
        linkifyTaskBriefUrls(editor, window.getSelection());
      }
    }, true);

    document.addEventListener('focusout', function(event) {
      var editor = event.target;
      if (editor.matches?.('.task-editable-desc') && linkifyTaskBriefUrls(editor)) {
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    document.addEventListener('click', function(event) {
      var link = taskBriefLinkContext(event.target);
      if (!link || event.defaultPrevented || event.shiftKey) return;
      event.preventDefault();
      window.open(link.url, '_blank', 'noopener,noreferrer');
    });

    // Links within a table take precedence over the table's context menu.
    document.addEventListener('contextmenu', function(e) {
      var link = taskBriefLinkContext(e.target);
      if (link) {
        e.preventDefault();
        closeTableContextMenu();
        var bounds = link.anchor.getBoundingClientRect();
        showTaskBriefLinkMenu(link, e.clientX || bounds.left, e.clientY || bounds.bottom);
        return;
      }
      closeTaskBriefLinkMenu?.();
      var cell = (e.target && e.target.closest) ? e.target.closest('table.tb-table td, table.tb-table th') : null;
      if (cell) {
        var editor = cell.closest ? cell.closest('.task-editable-desc, .new-task-desc-input, #ann-body-input, [contenteditable="true"]') : null;
        if (editor) {
          e.preventDefault();
          showTableContextMenu(cell, e.clientX, e.clientY);
          return;
        }
      }
      closeTableContextMenu();
    });
  }


  // ── Portal Notification Sound Effect ──────────────────────────────────────
  var NOTIF_SOUND_URL = 'assets/Sound%20Effects/Notification%20Sound_PopSound%20(1).wav';
  var _notifAudioInstance = null;
  var _lastNotifSoundPlayTs = 0;
  var _audioUnlocked = false;
  var _audioUnlockPending = false;

  function _getWebAudioCtx() {
    try {
      if (typeof window === 'undefined') return null;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!window._bbAudioCtx) {
        window._bbAudioCtx = new Ctx();
      }
      return window._bbAudioCtx;
    } catch (_) {
      return null;
    }
  }

  function _playWebAudioPopFallback() {
    try {
      var ctx = _getWebAudioCtx();
      if (!ctx || ctx.state !== 'running') return;
      var now = ctx.currentTime;
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(440, now + 0.12);
      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } catch (_) {}
  }

  function unlockAudioContextAndElement() {
    if (_audioUnlocked || _audioUnlockPending) return;
    try {
      var ctx = _getWebAudioCtx();
      if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(function() {});
      }
      if (!_notifAudioInstance && typeof Audio !== 'undefined') {
        _notifAudioInstance = new Audio(NOTIF_SOUND_URL);
        _notifAudioInstance.preload = 'auto';
      }
      if (_notifAudioInstance) {
        var audio = _notifAudioInstance;
        var lastPlay = _lastNotifSoundPlayTs;
        audio.muted = true;
        _audioUnlockPending = true;
        var p = audio.play();
        if (p && typeof p.then === 'function') {
          p.then(function() {
            if (lastPlay === _lastNotifSoundPlayTs) {
              audio.pause();
              audio.currentTime = 0;
              audio.muted = false;
            }
            _audioUnlocked = true;
          }).catch(function() {}).finally(function() { _audioUnlockPending = false; });
        } else {
          _audioUnlocked = true;
          _audioUnlockPending = false;
        }
      }
    } catch (_) { _audioUnlockPending = false; }
  }

  function playNotificationSound(soundUrl) {
    try {
      var now = Date.now();
      if (now - _lastNotifSoundPlayTs < 750) return null;
      _lastNotifSoundPlayTs = now;
      if (typeof Audio === 'undefined') {
        _playWebAudioPopFallback();
        return null;
      }

      var url = soundUrl || NOTIF_SOUND_URL;
      if (!_notifAudioInstance || (_notifAudioInstance.src && _notifAudioInstance.src.indexOf('Notification%20Sound_PopSound%20(1).wav') === -1 && soundUrl)) {
        _notifAudioInstance = new Audio(url);
        _notifAudioInstance.preload = 'auto';
      }
      _notifAudioInstance.muted = false;
      _notifAudioInstance.volume = 1.0;
      _notifAudioInstance.currentTime = 0;
      var audio = _notifAudioInstance;
      if (audio.readyState === 0) {
        _playWebAudioPopFallback();
        return null;
      }
      var p = audio.play();
      if (p && typeof p.catch === 'function') {
        // Drop a stalled chime so it cannot play long after the inbox entry appeared.
        var timeout = setTimeout(function() {
          if (_lastNotifSoundPlayTs === now) audio.pause?.();
        }, 500);
        p.catch(function() {
          if (_lastNotifSoundPlayTs === now && Date.now() - now < 500) _playWebAudioPopFallback();
        }).finally(function() { clearTimeout(timeout); });
      }
      return _notifAudioInstance;
    } catch (err) {
      _playWebAudioPopFallback();
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('playNotificationSound error:', err);
      }
      return null;
    }
  }

  // Pre-prime audio on any user gesture across window and document
  if (typeof document !== 'undefined') {
    var _interactionEvents = ['click', 'pointerdown', 'keydown', 'touchstart'];
    _interactionEvents.forEach(function(ev) {
      document.addEventListener(ev, unlockAudioContextAndElement, { passive: true });
    });
  }

  // ── Native OS Desktop & Mobile Web Notifications ─────────────────────────
  var _lastSystemNotifTs = 0;
  var _recentDispatchedTags = new Map();
  var _recentNativeDispatchedTags = new Map();
  var nativeNotificationId = Math.floor(Date.now() / 1000);

  function nativeNotificationPlugin() {
    if (typeof window === 'undefined' || !window.Capacitor?.isNativePlatform?.()) return null;
    return window.Capacitor.Plugins?.LocalNotifications || null;
  }

  var _nativeNotifClickListenerAttached = false;

  function ensureNativeNotificationClickListener(plugin) {
    var targetPlugin = plugin || nativeNotificationPlugin();
    if (!targetPlugin || typeof targetPlugin.addListener !== 'function' || _nativeNotifClickListenerAttached) {
      return;
    }
    _nativeNotifClickListenerAttached = true;
    try {
      targetPlugin.addListener('localNotificationActionPerformed', function(actionEvent) {
        var extra = actionEvent && actionEvent.notification && actionEvent.notification.extra;
        if (!extra || typeof extra !== 'object') return;
        if (typeof window !== 'undefined' && typeof window.handlePortalNotificationDeepLink === 'function') {
          window.handlePortalNotificationDeepLink(extra);
        } else if (extra.tab && typeof window !== 'undefined' && typeof window.switchTabNav === 'function') {
          window.switchTabNav(extra.tab);
        }
      });
    } catch (_) {
      _nativeNotifClickListenerAttached = false;
    }
  }

  async function scheduleNativeNotification(plugin, test, sound, tag, title, body, routeMeta) {
    ensureNativeNotificationClickListener(plugin);
    if ((await plugin.checkPermissions()).display !== 'granted') return false;

    var now = Date.now();
    var tagKey = tag ? String(tag) : null;
    if (tagKey && !test) {
      if (_recentNativeDispatchedTags.has(tagKey)) {
        var last = _recentNativeDispatchedTags.get(tagKey);
        if (now - last < 300000) {
          return true; // Deduplicated within 5 minutes to prevent dual cards
        }
      }
      _recentNativeDispatchedTags.set(tagKey, now);
      if (_recentNativeDispatchedTags.size > 128) {
        var firstKey = _recentNativeDispatchedTags.keys().next().value;
        _recentNativeDispatchedTags.delete(firstKey);
      }
    }

    var schedId = ++nativeNotificationId;
    if (tag) {
      var hash = 0;
      var strTag = String(tag);
      for (var i = 0; i < strTag.length; i++) {
        hash = ((hash << 5) - hash) + strTag.charCodeAt(i);
        hash |= 0;
      }
      schedId = Math.abs(hash) % 2147483647;
      if (schedId === 0) schedId = 1;
    }

    var finalTitle = title || "1st Petaling Jaya Boys' Brigade";
    var finalBody = body || (test ? 'This is a test notification.' : (title ? ('Update: ' + title) : 'Tap to view company updates.'));

    var notification = {
      id: schedId,
      title: finalTitle,
      body: finalBody,
      smallIcon: 'ic_launcher',
      largeIcon: 'ic_launcher',
      iconColor: '#002B49',
      foreground: true,
      isExactNotification: false
    };
    if (routeMeta && (routeMeta.tab || routeMeta.targetId || routeMeta.category)) {
      notification.extra = {
        tab: String(routeMeta.tab || ''),
        targetId: String(routeMeta.targetId || ''),
        category: String(routeMeta.category || ''),
        notifId: tag ? String(tag) : ''
      };
    }

    if (window.Capacitor.getPlatform() === 'android') {
      notification.channelId = 'portal-alerts-v2';
      await plugin.createChannel({
        id: 'portal-alerts-v2',
        name: sound ? '1st PJ BB Alerts' : 'Silent portal alerts',
        importance: 5,
        visibility: 1,
        vibration: true,
        ...(sound ? { sound: 'portal_chime.wav' } : {})
      });
    }
    if (sound) notification.sound = 'portal_chime.wav';
    await plugin.schedule({ notifications: [notification] });
    return true;
  }

  function triggerPortalSystemNotification(title, body, options) {
    options = options || {};
    var now = Date.now();
    var isForce = options && options.force === true;
    var routeMeta = {
      tab: (options && options.tab) || '',
      targetId: (options && options.targetId) || '',
      category: (options && options.category) || '',
      notifId: (options && options.tag) ? String(options.tag) : ''
    };

    if (options.tag && !isForce) {
      var tagKey = String(options.tag);
      if (_recentDispatchedTags.has(tagKey)) {
        var lastDispatch = _recentDispatchedTags.get(tagKey);
        if (now - lastDispatch < 300000) {
          return null;
        }
      }
      _recentDispatchedTags.set(tagKey, now);
      if (_recentDispatchedTags.size > 128) {
        var firstTag = _recentDispatchedTags.keys().next().value;
        _recentDispatchedTags.delete(firstTag);
      }
    }

    // 1. Notification Sound Chime - strictly for inbox arrivals and device notifications
    var soundEnabled = true;
    try {
      if (typeof localStorage !== 'undefined') {
        soundEnabled = localStorage.getItem('bb_notif_sound_enabled') !== 'false';
      }
    } catch (_) {}

    var isSilentSound = options && options.silentSound === true;
    var nativePlugin = nativeNotificationPlugin();
    if (nativePlugin) {
      try {
        if (localStorage.getItem('bb_notif_system_enabled') !== 'true') return null;
        if (!isForce && (now - _lastSystemNotifTs < 1500)) return null;
      } catch (_) { return null; }
      _lastSystemNotifTs = now;
      return scheduleNativeNotification(nativePlugin, false, soundEnabled && !isSilentSound, options && options.tag, title, body, routeMeta).catch(function() { return false; });
    }

    // 2. Native OS System Notification (Windows Desktop Toast / macOS Banner)
    var sysEnabled = true;
    try {
      if (typeof localStorage !== 'undefined') {
        sysEnabled = localStorage.getItem('bb_notif_system_enabled') !== 'false';
      }
    } catch (_) {}

    var desktopNotificationCreated = false;
    var notifInstance = null;

    if (isForce || sysEnabled) {
      if (isForce || (now - _lastSystemNotifTs >= 1500)) {
        _lastSystemNotifTs = now;

        if (typeof window !== 'undefined' && 'Notification' in window) {
          if (Notification.permission === 'granted') {
            var notifTitle = title || "1st Petaling Jaya Boys' Brigade";
            var iconUrl = (options && options.icon) || 'assets/logo.png';
            try {
              if (window.location && typeof URL === 'function') {
                iconUrl = new URL(iconUrl, window.location.href).href;
              }
            } catch (_) {}

            var targetTab = routeMeta.tab || 'home';
            var deepLinkUrl = (options && options.url) || '';
            if (!deepLinkUrl) {
              var qParts = ['notif_tab=' + encodeURIComponent(targetTab)];
              if (routeMeta.category) qParts.push('notif_cat=' + encodeURIComponent(routeMeta.category));
              if (routeMeta.targetId) qParts.push('notif_target=' + encodeURIComponent(routeMeta.targetId));
              if (routeMeta.notifId) qParts.push('notif_id=' + encodeURIComponent(routeMeta.notifId));
              deepLinkUrl = './index.html?' + qParts.join('&') + '#' + targetTab;
            }

            var notifOpts = {
              body: body || '',
              icon: iconUrl,
              badge: iconUrl,
              tag: (options && options.tag) || ('bb-notif-' + now),
              renotify: true,
              silent: isSilentSound || !soundEnabled,
              requireInteraction: false,
              data: {
                url: deepLinkUrl,
                tab: targetTab,
                targetId: routeMeta.targetId,
                category: routeMeta.category,
                notifId: routeMeta.notifId
              }
            };
            if (!notifOpts.silent) notifOpts.vibrate = [200, 100, 200, 100, 200];

            // Match the server push's task comment tag within the same worker registration.
            if (routeMeta.category === 'task_comment' && window.PortalWebPush?.isEnabled?.() &&
                typeof navigator !== 'undefined' && navigator.serviceWorker?.ready) {
              notifOpts.renotify = false;
              navigator.serviceWorker.ready.then(function(registration) {
                if (Date.now() - now < 1000) return registration.showNotification(notifTitle, notifOpts);
              }).catch(function() {});
              return null;
            }

            // Directly spawn native desktop OS notification (Windows Action Center Toast)
            try {
              var notif = new Notification(notifTitle, notifOpts);
              desktopNotificationCreated = true;
              notifInstance = notif;
              notif.onclick = function() {
                try {
                  window.focus();
                  if (options && typeof options.onClick === 'function') {
                    options.onClick();
                  } else if (typeof window.handlePortalNotificationDeepLink === 'function' && (routeMeta.tab || routeMeta.targetId || routeMeta.category)) {
                    window.handlePortalNotificationDeepLink(routeMeta);
                  } else if (options && options.tab && typeof window.switchTabNav === 'function') {
                    window.switchTabNav(options.tab);
                  }
                  notif.close();
                } catch (_) {}
              };
            } catch (_) {
              // Mobile fallback for environments that disallow window Notification constructor (e.g. Android Chrome)
              if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
                try {
                  var swPromise = navigator.serviceWorker.getRegistration();
                  if (swPromise && typeof swPromise.then === 'function') {
                    swPromise.then(function(reg) {
                      if (Date.now() - now < 1000 && reg && typeof reg.showNotification === 'function') {
                        return reg.showNotification(notifTitle, notifOpts);
                      }
                    }).catch(function() {});
                  }
                } catch (_) {}
              }
            }
          }
        }
      }
    }

    // Deduplicate notification sound: If a native desktop OS notification was spawned, Windows / macOS
    // already sounds its native notification chime. Only trigger in-app Audio chime if desktop notification was NOT spawned.
    if (!desktopNotificationCreated && !isSilentSound && soundEnabled && typeof playNotificationSound === 'function') {
      playNotificationSound();
    }

    return notifInstance;
  }

  async function requestNotificationPermission(options) {
    var nativePlugin = nativeNotificationPlugin();
    if (nativePlugin) {
      try {
        var permission = (await nativePlugin.requestPermissions()).display;
        localStorage.setItem('bb_notif_system_enabled', String(permission === 'granted'));
        return permission;
      } catch (_) {
        return 'error';
      }
    }
    if (typeof window !== 'undefined' && (window.PortalWebPush?.isIOS() || window.PortalWebPush?.supportsBackgroundPush?.())) {
      if (!options?.userGesture) return 'default';
      try {
        await window.PortalWebPush.enable();
        showToast('Background notifications enabled on this device.', 'success', 2500, { silent: true });
        return 'granted';
      } catch (error) {
        showToast(error.message, 'warning', 5000, { silent: true });
        return 'error';
      }
    }
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }
    try {
      var perm = await Notification.requestPermission();
      if (options?.userGesture && (perm === 'granted' || perm === 'denied')) {
        localStorage.setItem('bb_notif_system_enabled', String(perm === 'granted'));
        rememberNotificationSetupAnswer();
      }
      if (perm === 'granted') {
        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker.ready) {
          navigator.serviceWorker.ready.then(function(reg) {
            if (reg && 'periodicSync' in reg) {
              try {
                reg.periodicSync.register('bb-announcements-sync', { minInterval: 60 * 1000 }).catch(function() {});
              } catch (_) {}
            }
          }).catch(function() {});
        }
        triggerPortalSystemNotification(
          "1st Petaling Jaya Boys' Brigade",
          "System notifications active! Live updates for parade rundowns, announcements & forum alerts are enabled.",
          { tag: 'bb-notif-welcome', silentSound: false, force: true }
        );
      }
      return perm;
    } catch (err) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('requestNotificationPermission error:', err);
      }
      return 'error';
    }
  }

  var notificationSetupOffered = false;

  var notificationSetupAnsweredKey = 'bb_notif_setup_answered';

  function rememberNotificationSetupAnswer() {
    try { localStorage.setItem(notificationSetupAnsweredKey, 'true'); } catch (_) {}
  }

  function hasAnsweredNotificationSetup() {
    // Carry previous browser, installed app, and background push answers forward.
    return [
      notificationSetupAnsweredKey,
      'bb_notif_setup_offered_browser',
      'bb_notif_setup_offered_installed',
      'bb_notif_setup_offered_browser_background',
      'bb_notif_setup_offered_installed_background'
    ].some(function(key) { return localStorage.getItem(key) === 'true'; });
  }

  async function maybeOfferNotificationSetup() {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body ||
        !window.isSecureContext || window.location.protocol === 'file:' ||
        window.Capacitor?.isNativePlatform?.() || window.AndroidFCM) return;
    var member = typeof sessionGet === 'function' && sessionGet('ic');
    if (!member) return;

    var webPush = window.PortalWebPush;
    var supportsBackground = webPush?.supportsBackgroundPush?.();
    var backgroundPush = webPush?.isIOS() || supportsBackground ? webPush : null;
    var standalone = navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches;

    function canOffer() {
      var preference = localStorage.getItem('bb_notif_system_enabled');
      var permission = window.Notification?.permission;
      if (notificationSetupOffered || sessionGet('ic') !== member || document.querySelector('.portal-onboarding-overlay') ||
          hasAnsweredNotificationSetup() || preference === 'false' || !permission || permission === 'denied') return false;
      if (backgroundPush) return !backgroundPush.isEnabled();
      return permission === 'default' || (standalone && permission === 'granted');
    }

    try {
      if (!canOffer()) return;
      if (backgroundPush && (!await backgroundPush.readyForSetup() || !canOffer())) return;
      notificationSetupOffered = true;
      await showConfirmModal(
        'Get pop-up alerts for company updates, tasks, and reminders. You can change notifications and sound in Settings.',
        'Enable notifications and audio alerts?',
        {
          confirmText: 'Enable alerts',
          cancelText: 'Not now',
          onCancel: rememberNotificationSetupAnswer,
          onConfirm: function () {
            rememberNotificationSetupAnswer();
            // The iOS subscription and browser permission request must begin in this click.
            if (sessionGet('ic') !== member) return 'error';
            var requesting = requestNotificationPermission({ userGesture: true });
            if (localStorage.getItem('bb_notif_sound_enabled') !== 'false') unlockAudioContextAndElement();
            return requesting;
          }
        }
      );
    } catch (_) {}
  }

  async function testNotificationPopup() {
    if (typeof window === 'undefined') return;
    if ((window.PortalWebPush?.isIOS() || window.PortalWebPush?.supportsBackgroundPush?.())) {
      try {
        await window.PortalWebPush.test();
        var webPushToggle = document.getElementById('settings-toggle-sysnotif');
        if (webPushToggle) webPushToggle.checked = true;
        showToast('Test push sent. Check your banner or Notification Center.', 'success', 3500, { silent: true });
      } catch (error) {
        showToast(error.message, 'warning', 5000, { silent: true });
      }
      return;
    }
    var nativePlugin = nativeNotificationPlugin();
    if (nativePlugin) {
      try {
        if (await requestNotificationPermission() !== 'granted') {
          showToast('Allow app notifications in your phone settings to send a test.', 'warning', 4000, { silent: true });
          return;
        }
        var sound = localStorage.getItem('bb_notif_sound_enabled') !== 'false';
        if (!await scheduleNativeNotification(nativePlugin, true, sound)) {
          showToast('Your phone blocked the test notification.', 'warning', 3000, { silent: true });
          return;
        }
        var nativeToggle = document.getElementById('settings-toggle-sysnotif');
        if (nativeToggle) nativeToggle.checked = true;
        showToast('Test notification sent.', 'success', 2500, { silent: true });
      } catch (_) {
        showToast('Could not send the test notification. Try again from Settings.', 'warning', 3000, { silent: true });
      }
      return;
    }
    if (!('Notification' in window)) {
      if (typeof showToast === 'function') {
        showToast('System notifications are not supported in this browser.', 'warning');
      }
      return;
    }

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('bb_notif_system_enabled', 'true');
        var toggleEl = document.getElementById('settings-toggle-sysnotif');
        if (toggleEl) toggleEl.checked = true;
      }
    } catch (_) {}

    if (Notification.permission === 'granted') {
      triggerPortalSystemNotification(
        "1st Petaling Jaya Boys' Brigade",
        "Test notification active! Live updates for parade rundowns, announcements & forum alerts are enabled.",
        { tag: 'bb-test-' + Date.now(), silentSound: false, force: true }
      );
      if (typeof showToast === 'function') {
        showToast('Test notification sent to your device!', 'success', 2500);
      }
      return;
    }

    if (Notification.permission === 'denied') {
      if (typeof showToast === 'function') {
        showToast('Notifications are blocked by your browser settings. Please allow notifications in site permissions.', 'warning', 4500);
      }
      return;
    }

    try {
      var perm = await (typeof requestNotificationPermission === 'function' ? requestNotificationPermission() : Notification.requestPermission());
      if (perm === 'granted') {
        triggerPortalSystemNotification(
          "1st Petaling Jaya Boys' Brigade",
          "Test notification active! Live updates for parade rundowns, announcements & forum alerts are enabled.",
          { tag: 'bb-test-' + Date.now(), silentSound: false, force: true }
        );
        if (typeof showToast === 'function') {
          showToast('Notifications enabled! Test notification sent to your device.', 'success', 2500);
        }
      } else {
        if (typeof showToast === 'function') {
          showToast('Notification permission was not granted (' + perm + ').', 'info', 3000);
        }
      }
    } catch (err) {
      if (typeof showToast === 'function') {
        showToast('Could not request notification permission: ' + (err && err.message ? err.message : err), 'warning', 3000);
      }
    }
  }

  function isAndroidNative() {
    return typeof window !== 'undefined' && Boolean(
      window.AndroidFCM || (window.Capacitor?.isNativePlatform?.() && window.Capacitor?.getPlatform?.() === 'android')
    );
  }

  function isXiaomiDevice() {
    if (typeof window !== 'undefined' && window.AndroidFCM && typeof window.AndroidFCM.isXiaomiDevice === 'function') {
      try {
        return Boolean(window.AndroidFCM.isXiaomiDevice());
      } catch (_) {}
    }
    return false;
  }

  function isAndroidBatteryOptimized() {
    if (typeof window !== 'undefined' && window.AndroidFCM && typeof window.AndroidFCM.isIgnoringBatteryOptimizations === 'function') {
      try {
        return Boolean(window.AndroidFCM.isIgnoringBatteryOptimizations());
      } catch (_) {}
    }
    return false;
  }

  function requestAndroidBatteryExemption() {
    if (typeof window !== 'undefined' && window.AndroidFCM && typeof window.AndroidFCM.requestIgnoreBatteryOptimizations === 'function') {
      try {
        window.AndroidFCM.requestIgnoreBatteryOptimizations();
        return true;
      } catch (_) {}
    }
    return false;
  }

  function openAndroidAutostart() {
    if (typeof window !== 'undefined' && window.AndroidFCM && typeof window.AndroidFCM.openAutostartSettings === 'function') {
      try {
        window.AndroidFCM.openAutostartSettings();
        return true;
      } catch (_) {}
    }
    return false;
  }

  function openAndroidNotificationSettings() {
    if (typeof window !== 'undefined' && window.AndroidFCM && typeof window.AndroidFCM.openNotificationSettings === 'function') {
      try {
        window.AndroidFCM.openNotificationSettings();
        return true;
      } catch (_) {}
    }
    return false;
  }

  var _lastSeenNotifUnread = -1;
  function triggerNewPortalNotifications() {
    if (typeof document === 'undefined') return;
    var countPill = document.getElementById('notif-unread-count');
    if (!countPill) return;
    var count = parseInt(countPill.textContent, 10) || 0;
    if (_lastSeenNotifUnread === -1) {
      _lastSeenNotifUnread = count;
      return;
    }
    if (count > _lastSeenNotifUnread) {
      _lastSeenNotifUnread = count;
      var notifList = (typeof window !== 'undefined' && Array.isArray(window._allPortalNotifications))
        ? window._allPortalNotifications
        : ((typeof global !== 'undefined' && Array.isArray(global._allPortalNotifications)) ? global._allPortalNotifications : []);
      var activeList = notifList.filter(function(n) { return n && n.unread; });
      var latest = activeList[0];
      var title = latest ? (latest.title || "1st PJ Notification") : "1st PJ Boys' Brigade";
      var body = latest ? (latest.snippet || latest.message || latest.text || "You have a new unread notification.") : "You have new unread notifications.";
      triggerPortalSystemNotification(title, body, {
        tag: latest ? latest.id : undefined,
        tab: latest ? (latest.tab || (latest.route && latest.route.tab) || '') : '',
        targetId: latest ? (latest.targetId || (latest.route && latest.route.targetId) || '') : '',
        category: latest ? (latest.routeCategory || (latest.route && latest.route.category) || latest.category || '') : '',
        onClick: (latest && typeof latest.action === 'function') ? latest.action : undefined
      });
    } else {
      _lastSeenNotifUnread = count;
    }
  }

// Disable browser password manager autofill on all search bars and non-auth inputs
  function disableNonAuthAutofill() {
    if (typeof document === 'undefined') return;
    var inputs = document.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="file"]):not([type="button"]):not([type="submit"]), textarea');
    for (var i = 0; i < inputs.length; i++) {
      var el = inputs[i];
      if (el.closest && (el.closest('#auth-login') || el.closest('#auth-register') || el.closest('#auth-forgot'))) {
        continue;
      }
      if (!el.getAttribute('autocomplete') || el.getAttribute('autocomplete') === 'on') {
        el.setAttribute('autocomplete', 'off');
      }
      if (!el.getAttribute('data-lpignore')) {
        el.setAttribute('data-lpignore', 'true');
      }
      if (!el.getAttribute('data-1p-ignore')) {
        el.setAttribute('data-1p-ignore', 'true');
      }
    }
  }

  if (typeof document !== 'undefined') {
    ensureNativeNotificationClickListener();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function() {
        disableNonAuthAutofill();
        ensureNativeNotificationClickListener();
      });
    } else {
      disableNonAuthAutofill();
    }
    document.addEventListener('focusin', function(e) {
      if (e && e.target && e.target.tagName === 'INPUT') {
        var el = e.target;
        if (el.closest && (el.closest('#auth-login') || el.closest('#auth-register') || el.closest('#auth-forgot'))) return;
        if (!el.getAttribute('autocomplete') || el.getAttribute('autocomplete') === 'on') {
          el.setAttribute('autocomplete', 'off');
        }
        if (!el.getAttribute('data-lpignore')) el.setAttribute('data-lpignore', 'true');
        if (!el.getAttribute('data-1p-ignore')) el.setAttribute('data-1p-ignore', 'true');
      }
    }, true);
  }

  function _resolveGlobalFn(fnName) {
    if (typeof window !== 'undefined' && typeof window[fnName] === 'function') return window[fnName];
    if (typeof global !== 'undefined' && typeof global[fnName] === 'function') return global[fnName];
    return null;
  }

  /**
   * Unified global modal Escape key dismissal handler
   * Follows WAI-ARIA Dialog recommendations: closes topmost visible dialog/modal on Escape
   */
  function handleGlobalModalEscape(e) {
    if (!e || e.defaultPrevented || portalDialogStack.length || (e.key !== 'Escape' && e.keyCode !== 27)) return;
    if (typeof document === 'undefined') return;

    // 1. Zoom Modal
    var zoomModal = document.querySelector('.ann-zoom-modal');
    if (zoomModal && zoomModal.style.display !== 'none') {
      closeAnnouncementZoomModal();
      return;
    }

    // 2. Lightbox Modal
    var lbModal = document.getElementById('gallery-lightbox-modal');
    if (lbModal && lbModal.style.display !== 'none') {
      var closeLb = _resolveGlobalFn('closeGalleryLightbox');
      if (closeLb) { closeLb(); return; }
    }

    // 3. Story Viewer Modal
    var storyModal = document.getElementById('story-viewer-modal');
    if (storyModal && storyModal.style.display !== 'none') {
      var closeSv = _resolveGlobalFn('closeStoryViewer');
      if (closeSv) { closeSv(); return; }
    }

    // 4. Calendar Day Modal
    var calDayModal = document.getElementById('calendar-day-modal');
    if (calDayModal && calDayModal.style.display !== 'none') {
      var closeCdm = _resolveGlobalFn('closeCalendarDayModal');
      if (closeCdm) { closeCdm(); return; }
    }

    // 5. Admin Event Edit Modal
    var admEventModal = document.getElementById('adm-event-edit-modal');
    if (admEventModal && admEventModal.style.display !== 'none') {
      var closeAem = _resolveGlobalFn('closeAdminEventModal') || _resolveGlobalFn('closeEventEditModal');
      if (closeAem) { closeAem(); return; }
    }

    // 6. Admin Story Modal
    var admStoryModal = document.getElementById('adm-story-modal');
    if (admStoryModal && admStoryModal.style.display !== 'none') {
      var closeAsm = _resolveGlobalFn('closeAdminStoryModal');
      if (closeAsm) { closeAsm(); return; }
    }

    // 7. Uniform Orders Schedule Modal
    var uoModal = document.querySelector('.uo-schedule-modal-overlay');
    if (uoModal && uoModal.style.display !== 'none') {
      var closeUo = _resolveGlobalFn('closeUniformOrdersScheduleModal');
      if (closeUo) { closeUo(); return; }
    }

    // 8. Admin Product Modal
    var prodModal = document.querySelector('.adm-product-modal-overlay');
    if (prodModal && prodModal.style.display !== 'none') {
      var closeProd = _resolveGlobalFn('closeProductModal');
      if (closeProd) { closeProd(); return; }
    }

    // 9. Edit Member Modal
    var editMemModal = document.getElementById('edit-member-modal');
    if (editMemModal && editMemModal.classList.contains('active')) {
      var closeEm = _resolveGlobalFn('closeEditMember');
      if (closeEm) { closeEm(); return; }
    }

    // 10. Child Safety Modal
    var csModal = document.getElementById('child-safety-modal');
    if (csModal && csModal.style.display !== 'none') {
      var closeCs = _resolveGlobalFn('closeChildSafetyModal');
      if (closeCs) { closeCs(); return; }
    }

    // 11. Task Detail Modal
    var detailModal = document.getElementById('task-detail-modal');
    if (detailModal && detailModal.style.display !== 'none') {
      var closeTd = _resolveGlobalFn('closeTaskDetail');
      if (closeTd) { closeTd(); return; }
    }

    // 12. Create Task Modal
    var createModal = document.querySelector('.task-create-modal');
    if (createModal && createModal.style.display !== 'none') {
      var closeCt = _resolveGlobalFn('closeCreateTaskModal');
      if (closeCt) { closeCt(); return; }
    }

    // 13. Global Search Palette
    var searchModal = document.getElementById('global-search-modal');
    if (searchModal && searchModal.style.display !== 'none') {
      var closeGs = _resolveGlobalFn('closeGlobalSearch');
      if (closeGs) { closeGs(); return; }
    }

    // 14. Table Context Menu
    var ctxMenu = document.getElementById('tb-context-menu');
    if (ctxMenu && ctxMenu.style.display !== 'none') {
      closeTableContextMenu();
      return;
    }

    var admin = document.getElementById('admin-overlay');
    if (admin && admin.style.display === 'block' && (e.target === admin || admin.contains(e.target))) {
      var closeAdmin = _resolveGlobalFn('closeAdmin');
      if (closeAdmin) { e.preventDefault(); closeAdmin(); }
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', handleGlobalModalEscape, false);
  }

  // Expose to window / global
  if (typeof global !== 'undefined') {
    global.showToast = showToast;
    global.dismissToast = dismissToast;
    global.showConfirmModal = showConfirmModal;
    global.showPromptModal = showPromptModal;
    global.showTaskChecklistItemDialog = showTaskChecklistItemDialog;
    global.ensureToastContainer = ensureToastContainer;
    global.initGlobalButtonDebounce = initGlobalButtonDebounce;
    global.withButtonLock = withButtonLock;
    global.RICH_TEXT_COLOR_PALETTE = RICH_TEXT_COLOR_PALETTE;
    global.saveRichEditorRange = saveRichEditorRange;
    global.restoreRichEditorRange = restoreRichEditorRange;
    global.resolveTargetRichEditor = resolveTargetRichEditor;
    global.executeRichFormat = executeRichFormat;
    global.linkifyTaskBriefUrls = linkifyTaskBriefUrls;
    global.toggleRichColorPicker = toggleRichColorPicker;
    global.toggleRichDropdownMenu = toggleRichDropdownMenu;
    global.openAnnouncementZoomModal = openAnnouncementZoomModal;
    global.closeAnnouncementZoomModal = closeAnnouncementZoomModal;
    global.executeRichTableAction = executeRichTableAction;
    global.showTableContextMenu = showTableContextMenu;
    global.closeTableContextMenu = closeTableContextMenu;
    global.handleRichEditorKeydown = handleRichEditorKeydown;
    global.insertTableWithDimensions = insertTableWithDimensions;
    global.toggleTableGridPicker = toggleTableGridPicker;
    global.playNotificationSound = playNotificationSound;
    global.unlockAudioContextAndElement = unlockAudioContextAndElement;
    global.NOTIF_SOUND_URL = NOTIF_SOUND_URL;
    global.triggerPortalSystemNotification = triggerPortalSystemNotification;
    global.requestNotificationPermission = requestNotificationPermission;
    global.maybeOfferNotificationSetup = maybeOfferNotificationSetup;
    global.testNotificationPopup = testNotificationPopup;
    global.triggerNewPortalNotifications = triggerNewPortalNotifications;
    global.handleGlobalModalEscape = handleGlobalModalEscape;
    global.isAndroidNative = isAndroidNative;
    global.isXiaomiDevice = isXiaomiDevice;
    global.isAndroidBatteryOptimized = isAndroidBatteryOptimized;
    global.requestAndroidBatteryExemption = requestAndroidBatteryExemption;
    global.openAndroidAutostart = openAndroidAutostart;
    global.openAndroidNotificationSettings = openAndroidNotificationSettings;
  }

  // CommonJS export for Node testing
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      showToast: showToast,
      dismissToast: dismissToast,
      showConfirmModal: showConfirmModal,
      showPromptModal: showPromptModal,
      ensureToastContainer: ensureToastContainer,
      initGlobalButtonDebounce: initGlobalButtonDebounce,
            withButtonLock: withButtonLock,
      RICH_TEXT_COLOR_PALETTE: RICH_TEXT_COLOR_PALETTE,
      saveRichEditorRange: saveRichEditorRange,
      restoreRichEditorRange: restoreRichEditorRange,
      resolveTargetRichEditor: resolveTargetRichEditor,
      executeRichFormat: executeRichFormat,
      toggleRichColorPicker: toggleRichColorPicker,
      toggleRichDropdownMenu: toggleRichDropdownMenu,
      openAnnouncementZoomModal: openAnnouncementZoomModal,
      closeAnnouncementZoomModal: closeAnnouncementZoomModal,
      executeRichTableAction: executeRichTableAction,
      showTableContextMenu: showTableContextMenu,
      closeTableContextMenu: closeTableContextMenu,
      handleRichEditorKeydown: handleRichEditorKeydown,
      insertTableWithDimensions: insertTableWithDimensions,
      toggleTableGridPicker: toggleTableGridPicker,
      playNotificationSound: playNotificationSound,
      unlockAudioContextAndElement: unlockAudioContextAndElement,
      NOTIF_SOUND_URL: NOTIF_SOUND_URL,
      triggerPortalSystemNotification: triggerPortalSystemNotification,
      requestNotificationPermission: requestNotificationPermission,
      testNotificationPopup: testNotificationPopup,
      triggerNewPortalNotifications: triggerNewPortalNotifications,
      handleGlobalModalEscape: handleGlobalModalEscape,
      isAndroidNative: isAndroidNative,
      isXiaomiDevice: isXiaomiDevice,
      isAndroidBatteryOptimized: isAndroidBatteryOptimized,
      requestAndroidBatteryExemption: requestAndroidBatteryExemption,
      openAndroidAutostart: openAndroidAutostart,
      openAndroidNotificationSettings: openAndroidNotificationSettings
    };
  }
})(typeof window !== 'undefined' ? window : this);
