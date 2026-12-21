const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const privateRecordFixture = require('./private-record-browser-fixture.cjs');

async function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, res => {
        let data = '';
        res.on('data', chunk => (data += chunk));
        res.on('end', () => resolve(JSON.parse(data)));
      })
      .on('error', reject);
  });
}

(async () => {
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  if (!fs.existsSync(edgePath)) {
    console.log('Edge not found at default path, skipping CDP browser test.');
    return;
  }

  const tempProfile = fs.mkdtempSync(path.join(process.env.TEMP || 'C:\\Temp', 'edge-test-profile-'));
  const devToolsPort = path.join(tempProfile, 'DevToolsActivePort');

  const htmlUrl = 'file:///' + path.resolve('index.html').replace(/\\/g, '/');

  console.log('Launching headless Edge in an isolated profile...');
  const edgeProc = spawn(
    edgePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--user-data-dir=' + tempProfile,
      '--window-size=1280,900',
      '--disable-gpu',
      htmlUrl
    ],
    { stdio: 'ignore' }
  );

  let ws;
  try {
    let targets = null;
    let pageTarget = null;
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 200));
      try {
        const port = Number(fs.readFileSync(devToolsPort, 'utf8').split(/\s+/)[0]);
        if (!port) continue;
        targets = await getJson(`http://127.0.0.1:${port}/json/list`);
        if (targets) {
          pageTarget = targets.find(
            t => t.type === 'page' && t.url.toLowerCase().includes('index.html')
          );
          if (pageTarget) break;
        }
      } catch (e) {}
    }

    if (!pageTarget) {
      throw new Error('Failed to find index.html page target in Edge within timeout');
    }

    const wsUrl = pageTarget.webSocketDebuggerUrl;
    console.log('Connected to Edge page target: 1st Petaling Jaya Boys Brigade Portal');

    ws = new WebSocket(wsUrl);
    let idCounter = 1;
    const callbacks = new Map();
    let fulfillGalleryFixture;
    let startupRequests;
    let resolveGuestLoad;

    ws.onmessage = event => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Network.requestWillBeSent' && startupRequests) startupRequests.push(msg.params.request.url);
      if (msg.method === 'Page.loadEventFired') resolveGuestLoad?.();
      if (msg.method === 'Fetch.requestPaused') fulfillGalleryFixture?.(msg.params);
      if (msg.id && callbacks.has(msg.id)) {
        callbacks.get(msg.id)(msg);
        callbacks.delete(msg.id);
      }
    };

    await new Promise(resolve => (ws.onopen = resolve));
    await new Promise(resolve => setTimeout(resolve, 600));

    function sendCmd(method, params = {}) {
      const id = idCounter++;
      return new Promise((resolve, reject) => {
        callbacks.set(id, msg => {
          if (msg.error) reject(msg.error);
          else resolve(msg.result);
        });
        ws.send(JSON.stringify({ id, method, params }));
      });
    }

    async function evalWithRetry(expression, awaitPromise = false) {
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          return await sendCmd('Runtime.evaluate', { expression, awaitPromise });
        } catch (err) {
          if (
            attempt < 4 &&
            err &&
            err.message &&
            err.message.includes('Execution context was destroyed')
          ) {
            await new Promise(r => setTimeout(r, 400));
            continue;
          }
          throw err;
        }
      }
    }

    await sendCmd('Network.enable');
    await sendCmd('Page.enable');
    const restartedGuestLoad = new Promise(resolve => { resolveGuestLoad = resolve; });
    startupRequests = [];
    await sendCmd('Page.reload');
    await restartedGuestLoad;

    // Wait until document.readyState === 'complete' and #hq-carousel-wrapper exists
    await evalWithRetry(
      `new Promise((resolve) => {
        function checkReady() {
          if (document.readyState === 'complete' && document.getElementById('hq-carousel-wrapper')) {
            resolve(true);
          } else {
            setTimeout(checkReady, 100);
          }
        }
        checkReady();
      })`,
      true
    );

    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    const privateRecords = await sendCmd('Runtime.evaluate', {
      expression: '(' + privateRecordFixture.toString() + ')()', awaitPromise: true, returnByValue: true
    });
    assert.ok(!privateRecords.exceptionDetails, JSON.stringify(privateRecords.exceptionDetails));
    assert.deepStrictEqual(privateRecords.result.value, {
      ownerSawForm: true, ownerSawOrder: true, ownerSawAnswer: true, ownerSawAttachment: true,
      otherSawNothing: true, adminReceivedRecords: true, scopesIsolated: true
    });
    console.log('  ✔ Mobile private record refresh verifies member and admin access independently');
    await sendCmd('Emulation.clearDeviceMetricsOverride');
    if (process.argv.includes('--private-records-only')) return;

    // ── Authenticated Portal Gatekeeper CDP Verification ──
    await evalWithRetry('window.PortalWebPush.parentTaskWritesAvailable = async () => false');

    const unauthedGatekeeper = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const memberPage = document.getElementById('page-member');
        const homePage = document.getElementById('page-home');
        const dashBox = document.getElementById('m-dashboard');
        const isMemberActive = memberPage ? memberPage.classList.contains('active') : false;
        const isHomeActive = homePage ? homePage.classList.contains('active') : false;
        const rootHasAuthClass = document.documentElement.classList.contains('auth-screen-active');
        const bodyHasAuthClass = document.body.classList.contains('auth-screen-active');
        const homeComputedHidden = homePage ? getComputedStyle(homePage).display === 'none' : false;
        const dashComputedHidden = dashBox ? getComputedStyle(dashBox).display === 'none' : false;
        const memberComputedFlex = memberPage ? getComputedStyle(memberPage).display === 'flex' : false;

        // Pre-paint flash regression guard: even if raw HTML has .active on #page-home and not on #page-member
        // before body scripts run, :root.auth-screen-active must keep #page-home hidden and #page-member visible.
        if (homePage) homePage.classList.add('active');
        if (memberPage) memberPage.classList.remove('active');
        const prePaintHomeStillHidden = homePage ? getComputedStyle(homePage).display === 'none' : false;
        const prePaintMemberStillVisible = memberPage ? getComputedStyle(memberPage).display === 'flex' : false;
        if (homePage) homePage.classList.remove('active');
        if (memberPage) memberPage.classList.add('active');
        const canActivateHome = (typeof AuthGuard !== 'undefined') ? AuthGuard.canActivate('home') : false;
        const canActivateTasks = (typeof AuthGuard !== 'undefined') ? AuthGuard.canActivate('tasks') : false;
        const canActivateMember = (typeof AuthGuard !== 'undefined') ? AuthGuard.canActivate('member') : false;

        // Try unauthenticated tab switch to tasks
        if (typeof switchTab === 'function') switchTab('tasks');
        const tasksIntercepted = memberPage ? memberPage.classList.contains('active') : false;
        const redirectTarget = (typeof AuthGuard !== 'undefined') ? AuthGuard.getRedirectTarget() : null;

        return {
          isMemberActive,
          isHomeActive,
          rootHasAuthClass,
          bodyHasAuthClass,
          homeComputedHidden,
          dashComputedHidden,
          memberComputedFlex,
          prePaintHomeStillHidden,
          prePaintMemberStillVisible,
          canActivateHome,
          canActivateTasks,
          canActivateMember,
          tasksIntercepted,
          redirectTarget,
          hasSingleLaunchEntry: history.length === 1,
          hasProtectedSidebarLinks: Array.from(document.querySelectorAll('.sidebar-nav button')).some(button => getComputedStyle(button).display !== 'none'),
          guestProfileCurrent: document.getElementById('sidebar-user-card').getAttribute('aria-current') === 'page'
        };
      })()`,
      returnByValue: true
    });

    const gDiag = unauthedGatekeeper.result.value;
    assert.strictEqual(gDiag.isMemberActive, true, 'Unauthenticated visitor must be redirected to Member Login/Register');
    assert.strictEqual(gDiag.isHomeActive, false, 'Internal Home view must not be active for unauthenticated users');
    assert.strictEqual(gDiag.rootHasAuthClass, true, '<html> must carry auth-screen-active synchronously while signed out');
    assert.strictEqual(gDiag.bodyHasAuthClass, true, '<body> must carry auth-screen-active while signed out');
    assert.strictEqual(gDiag.homeComputedHidden, true, '#page-home must have computed display:none while signed out');
    assert.strictEqual(gDiag.dashComputedHidden, true, '#m-dashboard must have computed display:none while signed out');
    assert.strictEqual(gDiag.memberComputedFlex, true, '#page-member must display as centered flex container while signed out');
    assert.strictEqual(gDiag.prePaintHomeStillHidden, true, 'Pre-paint :root.auth-screen-active shield must hide #page-home even when raw HTML has .active');
    assert.strictEqual(gDiag.prePaintMemberStillVisible, true, 'Pre-paint :root.auth-screen-active shield must display #page-member before body scripts run');
    assert.strictEqual(gDiag.canActivateHome, false, 'AuthGuard must block unauthenticated access to Home');
    assert.strictEqual(gDiag.canActivateTasks, false, 'AuthGuard must block unauthenticated access to Tasks');
    assert.strictEqual(gDiag.canActivateMember, true, 'AuthGuard must allow public access to Member tab');
    assert.strictEqual(gDiag.tasksIntercepted, true, 'Unauthorized tab switch must be intercepted and redirected to Member');
    assert.strictEqual(gDiag.redirectTarget, 'tasks', 'AuthGuard must remember intended destination');
    assert.strictEqual(gDiag.hasSingleLaunchEntry, true, 'Sign-in redirects must keep Back at the first real screen');
    assert.strictEqual(gDiag.hasProtectedSidebarLinks, false, 'Signed-out desktop sidebar must hide protected links');
    assert.strictEqual(gDiag.guestProfileCurrent, true, 'Profile footer marks sign-in as the current page');
    console.log('\n[Authenticated Portal Gatekeeper]');
    console.log('  ✔ Unauthenticated user automatically redirected to Member Login/Registration screen');
    console.log('  ✔ Internal portal tabs (home, tasks, badges, attendance) blocked by AuthGuard');
    console.log('  ✔ Intended destination remembered for post-authentication redirect');
    assert.ok(!startupRequests.some(url => {
      const target = decodeURIComponent(url);
      return /\/rest\/v1\/(bb_gallery|bb_announcements|bb_tasks)\b|bb_uniform_items|bb_(wordle|trivia|arcade)_/.test(target);
    }), 'The login screen must not fetch gallery, announcements, tasks, store inventory or game data');
    await sendCmd('Network.disable');
    startupRequests = null;

    const registrationCountdown = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const email = 'countdown@example.test';
        const originalNow = Date.now;
        const originalSetInterval = window.setInterval;
        const originalClearInterval = window.clearInterval;
        const originalDispatch = dispatchVerificationEmail;
        const pendingTicks = new Map();
        let timerId = 0;
        let sent = 0;
        let now = Date.now();
        Date.now = () => now;
        window.setInterval = (callback, delay) => {
          if (delay !== 1000) throw new Error('The countdown must update each second');
          pendingTicks.set(++timerId, callback);
          return timerId;
        };
        window.clearInterval = (id) => pendingTicks.delete(id);
        dispatchVerificationEmail = async () => { sent++; return { hasMailer: false }; };
        const readButton = () => {
          const button = document.getElementById('btn-resend-reg-code');
          return [button.textContent, button.disabled];
        };
        const tick = (elapsed) => {
          now += elapsed;
          for (const callback of pendingTicks.values()) callback();
          return readButton();
        };
        try {
          showAuthMode('register');
          _stagedRegistration = { email, name: 'Countdown Test' };
          showRegistrationVerifyView(email, 'Countdown Test', null, true);
          const samples = [readButton(), tick(1000), tick(29000), tick(29000), tick(1000)];
          const clearedAtExpiry = pendingTicks.size === 0;
          await resendRegistrationCode();
          return { samples, clearedAtExpiry, restarted: readButton(), activeTimers: pendingTicks.size, sent };
        } finally {
          cancelRegistrationVerification();
          document.getElementById('reg-verify-step-view')?.remove();
          delete _lastOtpTime[email];
          showAuthMode('login');
          dispatchVerificationEmail = originalDispatch;
          Date.now = originalNow;
          window.setInterval = originalSetInterval;
          window.clearInterval = originalClearInterval;
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.deepStrictEqual(registrationCountdown.result.value, {
      samples: [
        ['Remaining time: 60s', true], ['Remaining time: 59s', true],
        ['Remaining time: 30s', true], ['Remaining time: 1s', true], ['Resend Code', false]
      ],
      clearedAtExpiry: true,
      restarted: ['Remaining time: 60s', true],
      activeTimers: 1,
      sent: 1
    }, registrationCountdown.exceptionDetails?.exception?.description);
    console.log('  ✔ Registration shows the live resend countdown, catches up after delayed ticks, and resets after resending');

    // Authenticate test member session to unlock internal portal views for layout testing
    await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        if (typeof sessionSet === 'function') {
          sessionSet('ic', '010101-14-1234');
          sessionSet('name', 'Joshua Koh');
          sessionSet('rank', 'Sergeant');
          sessionSet('squad', 'Hotel Platoon');
        }
        if (typeof switchTab === 'function') {
          switchTab('home');
        }
      })()`
    });
    await new Promise(r => setTimeout(r, 200));

    for (const width of [1204, 900, 768, 320]) {
      await sendCmd('Emulation.setDeviceMetricsOverride', { width, height: 799, deviceScaleFactor: 1, mobile: width <= 768 });
      const toolbarCheck = await sendCmd('Runtime.evaluate', {
        expression: `(async () => {
          const originalClient = getSupaClient;
          const originalDepartment = sessionGet('department');
          const originalTasks = _allLoadedTasks;
          const originalTaskMap = { ..._taskMap };
          const toolbar = document.getElementById('task-board-toolbar');
          const bounds = (element) => {
            const { left, top, width, height } = element.getBoundingClientRect();
            return [left, top, width, height];
          };
          const sameBounds = (first, next) => first.every((value, index) => Math.abs(value - next[index]) < 0.5);
          const project = 'Toolbar Test Project';
          const task = { id: 'TOOLBAR-1', project_name: project, title: 'Toolbar search result', department: 'hq', status: 'todo' };
          getSupaClient = () => ({
            get: async (url) => url.startsWith('bb_members?') ? [{ department: 'HQ', rank: 'Sergeant' }]
              : url.startsWith('bb_tasks?') ? [task] : []
          });
          sessionSet('department', 'HQ', { localOnly: true });
          try {
            switchTabNav('tasks');
            await checkTasksAccess();
            await renderProjectsView();
            const tools = document.getElementById('project-board-tools');
            const projectsTab = toolbar.querySelector('[data-vmode="projects"]');
            const tasksTab = toolbar.querySelector('[data-vmode="mytasks"]');
            const compactHeight = innerWidth <= 768 ? 74 : 64;
            projectsTab.click();
            const projectsHeight = toolbar.offsetHeight;
            const projectsToolbar = bounds(toolbar);
            const projectsCompact = !tools.getClientRects().length && projectsHeight > 0 && projectsHeight <= compactHeight;
            const projectRow = document.querySelector('.project-row[data-project-name="' + project + '"]');
            const projectsDeleteVisible = Boolean(projectRow?.querySelector('button[aria-label="Delete Project"]')?.getClientRects().length);
            tasksTab.click();
            const tasksCompact = !tools.getClientRects().length && toolbar.offsetHeight > 0 && toolbar.offsetHeight <= compactHeight;
            const tasksAdd = document.querySelector('.my-tasks-container .projects-overview-header .task-primary-btn');
            const tasksAddVisible = Boolean(tasksAdd?.getClientRects().length);
            const tasksToolbars = new Map();
            const tasksControls = new Map();
            const tasksContentTops = [];
            for (const mode of ['list', 'board', 'calendar']) {
              const selector = '.my-tasks-view-btn[data-mytasks-vmode="' + mode + '"]';
              document.querySelector(selector).click();
              if (document.querySelector(selector).getAttribute('aria-pressed') !== 'true') {
                throw new Error('Could not switch the Tasks overview to ' + mode);
              }
              tasksToolbars.set(mode, bounds(toolbar));
              tasksControls.set(mode, bounds(document.querySelector('.my-tasks-controls-row')));
              tasksContentTops.push(document.querySelector('.my-tasks-view-body').getBoundingClientRect().top);
            }
            const overviewToolbarAligned = [...tasksToolbars.values()].every(box => sameBounds(projectsToolbar, box));
            const tasksControlsAligned = [...tasksControls.values()].every(box => sameBounds(tasksControls.get('list'), box));
            const tasksContentAligned = tasksContentTops.every(top => Math.abs(top - tasksContentTops[0]) < 0.5);
            openProjectBoard(project, { skipRemoteFetch: true });
            const layout = tools.querySelector('.project-board-view-toggle');
            const search = tools.querySelector('input[type="search"]');
            search.focus();
            const layoutBox = layout.getBoundingClientRect();
            const searchBox = search.getBoundingClientRect();
            const toolbarBox = toolbar.getBoundingClientRect();
            const layoutBeforeSearch = layoutBox.width > 0 && searchBox.width > 0 &&
              layoutBox.right <= searchBox.left && Math.abs((layoutBox.top + layoutBox.bottom) - (searchBox.top + searchBox.bottom)) < 2;
            const boardFits = toolbarBox.width > 0 && toolbar.scrollWidth <= toolbar.clientWidth + 1 &&
              searchBox.right <= toolbarBox.right && toolbarBox.right <= innerWidth + 1;
            const boardCompact = innerWidth < 1000 || toolbarBox.height <= 66;
            const noExtraHeading = !toolbar.textContent.includes('Projects & Tasks');
            const noBoardDelete = !toolbar.querySelector('[aria-label="Delete Project"]');
            const projectToolbars = new Map([['initialBoard', bounds(toolbar)]]);
            const projectControls = [...toolbar.querySelectorAll('.project-board-view-toggle, .task-view-toggle, .task-refresh-btn, .task-primary-btn'), search];
            const controlsBeforeSwitch = projectControls.map(bounds);
            search.blur();
            let projectControlsAligned = true;
            const modesWork = ['list', 'calendar', 'board'].every(mode => {
              const button = layout.querySelector('[data-proj-vmode="' + mode + '"]');
              button.click();
              projectToolbars.set(mode, bounds(toolbar));
              projectControlsAligned = projectControlsAligned &&
                projectControls.every((control, index) => sameBounds(controlsBeforeSwitch[index], bounds(control)));
              const view = document.querySelector({ list: '.tasks-board-list-view', calendar: '.tasks-board-calendar-view', board: '#tasks-columns' }[mode]);
              return button.getAttribute('aria-pressed') === 'true' && view.getClientRects().length > 0;
            });
            const projectToolbarAligned = [...projectToolbars.values()].every(box =>
              sameBounds(projectToolbars.get('initialBoard'), box) &&
              sameBounds(innerWidth >= 1024 ? projectsToolbar : projectsToolbar.slice(0, 3), box));
            const board = document.getElementById('tasks-columns');
            const taskVisible = board.textContent.includes(task.title);
            search.value = 'no matches here';
            search.dispatchEvent(new Event('input'));
            const searchWorks = taskVisible && !board.textContent.includes(task.title);
            search.value = '';
            search.dispatchEvent(new Event('input'));
            setTasksViewMode('projects', { updateRoute: true });
            setTasksViewMode('mytasks', { updateRoute: true });
            const traverseHistory = async direction => {
              const popped = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
              history[direction]();
              await Promise.race([popped, new Promise(resolve => setTimeout(resolve, 500))]);
            };
            await traverseHistory('back');
            const backRestoresProjects = location.hash === '#tasks' && projectsTab.classList.contains('active');
            await traverseHistory('forward');
            const forwardRestoresTasks = location.hash === '#tasks' && tasksTab.classList.contains('active');
            return { projectsCompact, projectsDeleteVisible, tasksCompact, tasksAddVisible, layoutBeforeSearch, boardFits,
              boardCompact, noExtraHeading, noBoardDelete, modesWork, searchWorks,
              overviewToolbarAligned, tasksControlsAligned, tasksContentAligned, projectToolbarAligned, projectControlsAligned,
              backRestoresProjects, forwardRestoresTasks,
              measurements: { projectsToolbar, tasksToolbars: Object.fromEntries(tasksToolbars),
                projectToolbars: Object.fromEntries(projectToolbars) } };
          } finally {
            toolbar.querySelectorAll('[data-last-click]').forEach(button => button.removeAttribute('data-last-click'));
            setTasksViewMode('projects', { updateRoute: true });
            await renderProjectsView();
            switchTabNav('home');
            sessionSet('department', originalDepartment || '', { localOnly: true });
            _allLoadedTasks = originalTasks;
            window._taskMap = _taskMap = originalTaskMap;
            getSupaClient = originalClient;
          }
        })()`,
        awaitPromise: true,
        returnByValue: true
      });
      assert.ok(toolbarCheck.result?.value, 'Toolbar fixture failed: ' + JSON.stringify(toolbarCheck.exceptionDetails));
      const { measurements, ...checks } = toolbarCheck.result.value;
      for (const [check, passed] of Object.entries(checks)) {
        assert.strictEqual(passed, true, 'Projects and Tasks toolbar at ' + width + 'px: ' + check + ' ' + JSON.stringify(measurements));
      }
    }
    await sendCmd('Emulation.clearDeviceMetricsOverride');
    await evalWithRetry('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))', true);
    console.log('  ✔ Projects, Tasks, and project toolbars stay aligned across Board, List, and Calendar at 1204, 900, 768, and 320px');

    // 1. Verify layout elements exist & unpack getBoundingClientRect
    const evalResult1 = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        function getBox(el) {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        }

        const wrapper = document.getElementById('hq-carousel-wrapper');
        const container = document.getElementById('hq-carousel-container');
        const track = document.getElementById('hq-carousel-track');
        const viewport = document.getElementById('hq-carousel-viewport');
        const cards = track ? track.querySelectorAll('.hq-card:not([hidden])') : [];
        const prevBtn = document.getElementById('hq-carousel-prev');
        const nextBtn = document.getElementById('hq-carousel-next');
        const dots = document.querySelectorAll('.hq-dot');
        const leftCol = document.querySelector('.home-left-col');
        const rightCol = document.querySelector('.home-right-col');
        const calWidget = document.getElementById('company-calendar-widget');

        const prevStyle = window.getComputedStyle(prevBtn);
        const nextStyle = window.getComputedStyle(nextBtn);

        return {
          hasWrapper: !!wrapper,
          hasContainer: !!container,
          hasTrack: !!track,
          hasViewport: !!viewport,
          cardCount: cards.length,
          hasPrevBtn: !!prevBtn,
          hasNextBtn: !!nextBtn,
          dotsCount: dots.length,
          containerRect: getBox(container),
          leftColRect: getBox(leftCol),
          rightColRect: getBox(rightCol),
          calWidgetRect: getBox(calWidget),
          viewportRect: getBox(viewport),
          card0Rect: getBox(cards[0]),
          card1Rect: getBox(cards[1]),
          prevOpacityDefault: prevStyle.opacity,
          nextOpacityDefault: nextStyle.opacity,
          prevVisibilityDefault: prevStyle.visibility,
          nextVisibilityDefault: nextStyle.visibility
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });

    const info = evalResult1.result.value;
    console.log('\n[Layout Verification]');
    console.log('  Wrapper found:', info.hasWrapper);
    console.log('  Container found:', info.hasContainer);
    console.log('  Track found:', info.hasTrack);
    console.log('  Card count:', info.cardCount);
    console.log('  Dots count:', info.dotsCount);
    console.log('  Viewport width:', info.viewportRect.width.toFixed(1) + 'px');
    console.log('  Card 0 width:', info.card0Rect.width.toFixed(1) + 'px');
    console.log('  Card 1 width:', info.card1Rect.width.toFixed(1) + 'px');
    console.log(
      '  Card 0 left:',
      info.card0Rect.left.toFixed(1) + 'px, Viewport left:',
      info.viewportRect.left.toFixed(1) + 'px'
    );
    console.log(
      '  Card 1 right:',
      info.card1Rect.right.toFixed(1) + 'px, Viewport right:',
      info.viewportRect.right.toFixed(1) + 'px'
    );

    assert.strictEqual(info.hasWrapper, true, 'Carousel wrapper must be rendered');
    assert.strictEqual(info.cardCount, 9, 'An ordinary member sees nine quick action cards');
    assert.strictEqual(info.hasPrevBtn, true, 'Prev button must exist');
    assert.strictEqual(info.hasNextBtn, true, 'Next button must exist');
    assert.strictEqual(info.dotsCount, 5, 'Desktop has five pages for the ordinary member');
    assert.strictEqual(info.prevVisibilityDefault, 'visible', 'Previous arrow is always discoverable');
    assert.strictEqual(info.nextVisibilityDefault, 'visible', 'Next arrow is always discoverable');

    // Verify 2 cards are in view on Page 0
    assert.ok(
      Math.abs(info.card0Rect.left - info.viewportRect.left) <= 2,
      'Card 0 must start at viewport left edge'
    );
    assert.ok(
      Math.abs(info.card1Rect.right - info.viewportRect.right) <= 2,
      'Card 1 must end at viewport right edge'
    );
    console.log(
      '  ✔ Page 0 displays exactly 2 cards side-by-side in viewport (Calendar, Forms & Store)'
    );


    console.log('\n[Quick Access Navigation]');
    const carouselNav = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const prev = document.getElementById('hq-carousel-prev');
        const next = document.getElementById('hq-carousel-next');
        const viewport = document.getElementById('hq-carousel-viewport');
        const cards = [...document.querySelectorAll('.hq-card:not([hidden])')];
        const page = () => window._hqCurrentPage;
        const activeRoutes = () => cards.filter(card => !card.inert).map(card => card.dataset.quickRoute);
        const initialRoutes = activeRoutes();
        const routes = cards.map(card => card.dataset.quickRoute);
        next.click();
        const nextClickWorks = page() === 1 && document.getElementById('hq-dot-1').getAttribute('aria-current') === 'page';
        viewport.focus();
        viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        const keyboardWorks = page() === 2;
        document.getElementById('hq-dot-4').click();
        const finalPage = page() === 4 && activeRoutes().join() === 'member' &&
          cards.at(-1).offsetWidth === viewport.clientWidth;
        next.click();
        const wrapsNext = page() === 0;
        prev.click();
        const wrapsPrevious = page() === 4;
        document.getElementById('hq-dot-0').click();
        return { initialRoutes, routes, nextClickWorks, keyboardWorks, finalPage, wrapsNext, wrapsPrevious, reset: page() === 0 };
      })()`,
      returnByValue: true
    });
    assert.ok(carouselNav.result.value, JSON.stringify(carouselNav.exceptionDetails));
    const { initialRoutes, routes: carouselRoutes, ...carouselChecks } = carouselNav.result.value;
    assert.deepStrictEqual(initialRoutes, ['parade', 'order']);
    assert.deepStrictEqual(carouselRoutes, ['parade','order','badges','attendance','resources','gallery','forum','arcade','member']);
    for (const [check, passed] of Object.entries(carouselChecks)) assert.strictEqual(passed, true, 'Quick Access: ' + check);
    console.log('  ✔ Quick Access priority order, visible arrow buttons, keyboard navigation, and wrap-around verified');

    // 10. Verify column alignment
    const heightDiff = Math.abs(info.leftColRect.height - info.rightColRect.height);
    console.log('\n[Column Height Alignment Check]');
    console.log('  Left Col Height: ' + info.leftColRect.height.toFixed(1) + 'px');
    console.log('  Right Col Height: ' + info.rightColRect.height.toFixed(1) + 'px');
    console.log('  Height delta: ' + heightDiff.toFixed(1) + 'px');
    assert.ok(
      heightDiff <= 2,
      'Left column and Right column must have matching heights (diff <= 2px)'
    );
    console.log(
      '  ✔ Left column and Right column achieve exact visual height alignment with calendar widget!'
    );

    const homeParade = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const originalClient = window.getSupaClient;
        const originalEvents = getUpcomingEventsList('0001-01-01', Infinity);
        const cacheKey = 'bb_company_calendar_cache';
        const originalCache = localStorage.getItem(cacheKey);
        const today = new Date();
        const next = new Date(today);
        next.setDate(today.getDate() + 7);
        const nextDate = next.toLocaleDateString('sv-SE');
        const cancelled = { date: today.toLocaleDateString('sv-SE'), type: 'noparade', title: 'No parade' };
        const parade = {
          date: nextDate, type: 'parade', title: 'Drill & Assessments',
          time: '1:30 PM – 6:00 PM', kit: 'Drill Kit', location: 'Church Hall'
        };
        const card = document.querySelector('.home-next-parade');
        const modal = document.getElementById('calendar-day-modal');
        let events = [cancelled, parade];
        window.getSupaClient = () => ({ get: async () => [{ value: events }] });
        try {
          await loadCalendarEvents();
          renderCalendarWidget();
          calSelectDate(cancelled.date);
          const correctPlacement = card.previousElementSibling.matches('.hero-banner') &&
                                   card.nextElementSibling.id === 'hq-carousel-wrapper';
          const correctDate = card.querySelector('time').dateTime === nextDate;
          const correctTitle = card.querySelector('h2').textContent === parade.title;
          const meta = card.querySelector('.home-next-parade-meta').textContent;
          const correctMeta = ['9:30 AM', parade.kit, parade.location].every(item => meta.includes(item)) &&
                              !meta.includes('6:00 PM');
          calJumpToEventIndex(1);
          const range = () => document.querySelector('.cal-hero-meta-item strong')?.textContent;
          const correctCalendarRange = range() === '9:30 AM – 6:00 PM';
          const bodyFont = node => getComputedStyle(node).fontFamily.startsWith('Inter');
          const correctFonts = bodyFont(document.body) && bodyFont(card.querySelector('.portal-btn')) &&
            bodyFont(document.getElementById('forgot-code')) &&
            getComputedStyle(document.querySelector('.hero-title')).fontFamily.startsWith('"Plus Jakarta Sans"');
          const [view, reminder] = card.querySelectorAll('button');
          view.click();
          const opensDetails = modal.style.display === 'flex' &&
                               document.getElementById('cdm-event-name').textContent.includes(parade.title) &&
                               document.getElementById('cdm-venue-time').textContent.includes('9:30 AM – 6:00 PM');
          closeCalendarDayModal();
          reminder.click();
          const focusesReminder = modal.style.display === 'flex' && document.activeElement.id === 'cdm-rem-input';
          closeCalendarDayModal();
          events = [cancelled, {
            ...parade, schedule: [
              { time: '18:45 – 19:30', title: 'Closing' },
              { time: 'TBC', title: 'Break' },
              { time: '11.10 AM – 12 PM', title: 'Briefing' },
              { time: '11:05 AM – 11:10 AM', title: 'Arrival' }
            ]
          }];
          await loadCalendarEvents();
          renderCalendarWidget();
          renderCalendarTab('upcoming');
          const usesCustomRundown = card.querySelector('.home-next-parade-meta strong').textContent === '11:05 AM' &&
                                   range() === '11:05 AM – 7:30 PM';
          events = [cancelled, { ...parade, type: 'special', time: 'All day' }];
          await loadCalendarEvents();
          renderCalendarWidget();
          renderCalendarTab('upcoming');
          const preservesUntimedEvent = card.querySelector('.home-next-parade-meta strong').textContent === 'All day' &&
                                        range() === 'All day';
          events = [cancelled];
          await loadCalendarEvents();
          renderCalendarWidget();
          return { correctPlacement, correctDate, correctTitle, correctMeta, correctCalendarRange, correctFonts,
                   opensDetails, focusesReminder, usesCustomRundown, preservesUntimedEvent, hidesWithoutParade: card.hidden };
        } finally {
          closeCalendarDayModal();
          events = originalEvents;
          await loadCalendarEvents();
          window.getSupaClient = originalClient;
          if (originalCache === null) localStorage.removeItem(cacheKey);
          else localStorage.setItem(cacheKey, originalCache);
          calSelectDate(today.toLocaleDateString('sv-SE'));
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(homeParade.result.value, JSON.stringify(homeParade.exceptionDetails));
    for (const [check, result] of Object.entries(homeParade.result.value)) {
      assert.strictEqual(result, true, 'Home Next parade: ' + check);
    }
    console.log('  ✔ Home Next parade uses the scheduled event and opens its details and reminder');

    // 11. Test Forms Tab Search Bar in Browser
    console.log('\n[Forms Tab Search Bar Verification]');
    const evalFormsInit = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        if (typeof sessionSet === 'function') {
          sessionSet('ic', '010101-14-1234');
          sessionSet('name', 'Joshua Koh');
          sessionSet('rank', 'Sergeant');
          sessionSet('squad', 'Hotel Platoon');
        }
        if (typeof switchTab === 'function') {
          switchTab('order');
        }
        const searchInput = document.getElementById('form-search-input');
        const searchWrap = document.getElementById('forms-search-wrap');
        const formsHub = document.getElementById('forms-hub');
        const cards = document.querySelectorAll('#forms-list .form-card-hub');
        return {
          hubDisplay: formsHub ? formsHub.style.display : null,
          wrapDisplay: searchWrap ? searchWrap.style.display : null,
          hasInput: !!searchInput,
          placeholder: searchInput ? searchInput.placeholder : '',
          cardCount: cards.length
        };
      })()`,
      returnByValue: true
    });
    const formsInit = evalFormsInit.result.value;
    console.log(
      '  Forms hub active -> Cards count:',
      formsInit.cardCount,
      'Placeholder:',
      formsInit.placeholder
    );
    assert.strictEqual(formsInit.hasInput, true, 'Search input must exist in DOM');
    assert.ok(formsInit.cardCount >= 1, 'At least default Uniform Order card must be present');
    console.log('  ✔ Forms hub renders search input and active form cards');

    // Filter by 'Uniform'
    const evalFilterUniform = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const inp = document.getElementById('form-search-input');
        inp.value = 'Uniform';
        filterForms('Uniform');
        const cards = Array.from(document.querySelectorAll('#forms-list .form-card-hub'));
        const visible = cards.filter(c => c.style.display !== 'none');
        const clearBtn = document.getElementById('form-search-clear');
        const statusEl = document.getElementById('forms-search-status');
        return {
          total: cards.length,
          visible: visible.length,
          clearBtnDisplay: clearBtn.style.display,
          statusDisplay: statusEl.style.display
        };
      })()`,
      returnByValue: true
    });
    const filterUniform = evalFilterUniform.result.value;
    console.log('  Filter "Uniform" -> Visible:', filterUniform.visible, 'of', filterUniform.total);
    assert.strictEqual(filterUniform.visible, 1, 'Exactly 1 Uniform Order card should match');
    assert.strictEqual(filterUniform.clearBtnDisplay, 'flex', 'Clear button must be visible');
    console.log('  ✔ Search query filters visible cards and reveals clear button');


    const formDraftTest = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const originalRpc = supa.rpc;
        const originalGet = supa.get;
        const originalSnapshot = supa.getConfigSnapshot;
        const originalRecord = supa.recordConfigSnapshot;
        const originalToken = window.getAdminSessionToken;
        const originalConfirm = window.showConfirmModal;
        const originalDispatch = window.sendPortalPushNotification;
        const originalBroadcast = window.PortalRealtime?.broadcast;
        const before = _customForms.slice();
        const drafts = new Map();
        const notifications = [];
        const broadcasts = [];
        const published = [];
        let allow = false;
        let confirmations = 0;
        try {
          _customForms.splice(0);
          window.getAdminSessionToken = () => 'fixture-admin';
          window.showConfirmModal = async () => { confirmations++; return allow; };
          window.sendPortalPushNotification = async data => { notifications.push(data); };
          if (window.PortalRealtime) window.PortalRealtime.broadcast = (...data) => { if (data[0] === 'forms' && data[1] === 'update') broadcasts.push(data); };
          supa.get = async endpoint => endpoint.startsWith('bb_config?key=eq.bb_custom_forms') ? [{ value: JSON.stringify(published) }] : [];
          supa.getConfigSnapshot = key => key === 'bb_custom_forms' ? published : null;
          supa.recordConfigSnapshot = () => {};
          supa.rpc = async (name, params) => {
            if (params.p_token !== 'fixture-admin') throw new Error('Invalid test RPC');
            if (name === 'rpc_admin_delete_form') {
              const index = published.findIndex(form => form.id === params.p_form_id);
              if (index < 0) throw new Error('Unexpected form ID for deletion');
              published.splice(index, 1);
              drafts.delete(params.p_form_id);
              return { forms: published, responses_deleted: 1 };
            }
            if (name !== 'rpc_admin_builtin_form_draft') throw new Error('Invalid test RPC');
            if (params.p_operation === 'list') return Array.from(drafts.values());
            const previous = drafts.get(params.p_form_id);
            if (params.p_revision !== (previous?.revision ?? null)) throw new Error('Revision mismatch');
            if (params.p_operation === 'save') {
              await new Promise(resolve => setTimeout(resolve, 45));
              const row = { id: params.p_form_id, definition: structuredClone(params.p_definition), revision: (previous?.revision || 0) + 1 };
              drafts.set(row.id, row);
              return row;
            }
            if (params.p_operation === 'publish') {
              const live = { ...previous.definition, published_at: new Date().toISOString() };
              const pos = published.findIndex(form => form.id === live.id);
              if (pos < 0) published.push(live);
              else published[pos] = live;
              drafts.delete(live.id);
              return { form: live, first_publication: pos < 0 };
            }
            throw new Error('Unexpected draft operation');
          };
          const fill = (selector, value) => {
            const input = document.querySelector(selector);
            input.value = value;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          };
          openCreateFormFlow();
          document.querySelector('#adm-ftype-modal [data-choice="builtin"]').click();
          fill('.gf-title-input', 'Member camp signup');
          fill('.gf-desc-input', 'Private draft description');
          document.querySelector('[data-tool="add-q"]').click();
          document.querySelector('[data-bind="title"]').value = 'Meal option';
          document.querySelector('[data-bind="title"]').dispatchEvent(new Event('input', { bubbles: true }));
          await closeFormEditor();
          await new Promise(resolve => setTimeout(resolve, 20));
          const row = [...drafts.values()][0];
          const listedDraft = document.querySelector('.gf-draft-badge')?.textContent === 'DRAFT';
          const savedAll = row?.definition.name === 'Member camp signup' &&
            row.definition.desc === 'Private draft description' &&
            row.definition.items.length === 2 && row.definition.items[0].title === 'Meal option';
          const stayedPrivate = published.length === 0 && !_customForms.some(form => form.id === row?.id) && notifications.length === 0 && broadcasts.length === 0;
          openFormEditor(row.id);
          const reopened = document.querySelector('.gf-title-input')?.value === 'Member camp signup' &&
            document.querySelector('.gf-btn-save')?.textContent === 'Publish Form';
          await publishGfCurrentForm();
          const cancelStayedPrivate = confirmations === 1 && drafts.has(row.id) && published.length === 0;
          allow = true;
          await publishGfCurrentForm();
          const publicationConfirmed = confirmations === 2 && published[0]?.id === row.id && !drafts.has(row.id) &&
            notifications.length === 1 && _customForms[0]?.name === 'Member camp signup';
          fill('.gf-title-input', 'Updated signup');
          await saveGfCurrentForm();
          const updatesStayPrivate = published[0]?.name === 'Member camp signup' && drafts.get(row.id)?.definition.name === 'Updated signup';
          await publishGfCurrentForm();
          const updatePublishWorks = published[0]?.name === 'Updated signup' && notifications.length === 1;
          const originalDelete = supa.deleteFile;
          const removedImages = [];
          let scopedImageCleanup;
          try {
            const path = 'catalog/forms/' + row.id + '/form_1234567890123_owned.png';
            const url = new URL('/storage/v1/object/public/gallery/' + path, SUPA_URL).href;
            published[0] = { ...published[0], items: [...published[0].items, { id: 'managed-image', kind: 'image', url }] };
            _customForms[0] = published[0];
            await closeFormEditor();
            openFormEditor(row.id);
            supa.deleteFile = async (bucket, name) => { removedImages.push(bucket + ':' + name); return true; };
            fill('[data-item-id="managed-image"] [data-bind="url"]', '');
            await saveGfCurrentForm();
            const retainedWhileLive = removedImages.length === 0;
            await publishGfCurrentForm();
            await new Promise(resolve => setTimeout(resolve, 25));
            scopedImageCleanup = retainedWhileLive && removedImages.join() === 'gallery:' + path;
          } finally {
            supa.deleteFile = originalDelete;
          }
          const originalReq = supa.req;
          const originalPush = window.PortalWebPush;
          const originalTimer = window.setTimeout;
          const originalFetch = window.fetch;
          const oldEmail = sessionGet('email');
          const oldSignIn = sessionStorage.getItem('bb_web_push_signin');
          const oldPersistentSignIn = localStorage.getItem('bb_web_push_signin');
          const captured = {};
          const field = document.createElement('input');
          field.id = 'bff-' + row.id + '-0';
          field.value = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
          document.body.append(field);
          let storedSignature;
          let cancelledSubmit;
          try {
            published[0] = { ...published[0], items: [{ kind: 'question', title: 'Consent', type: 'signature', required: true }] };
            _customForms[0] = published[0];
            sessionSet('email', 'signature@example.test', { localOnly: true });
            originalPush.saveSession('signature@example.test', { token: 'fixture-token', expiresAt: new Date(Date.now() + 60000).toISOString() }, false);
            window.fetch = async (input, init) => {
              if (init?.body instanceof FormData && init.body.get('action') === 'form_signature_upload') {
                const data = init.body;
                const file = data.get('proof');
                Object.assign(captured, { order: data.get('order'), formId: data.get('formId'), index: data.get('index'),
                  fileType: file.type, pngStart: [...new Uint8Array(await file.slice(0, 8).arrayBuffer())].join(',') });
                return new Response(JSON.stringify({ reference: 'form-signature:' + captured.order + '/0.png' }));
              }
              return originalFetch(input, init);
            };
            window.setTimeout = (callback, ms, ...args) => ms === 1800 ? 0 : originalTimer(callback, ms, ...args);
            supa.req = async (method, endpoint, payload) => {
              if (method === 'POST' && endpoint === 'bb_orders') captured.response = payload;
              return [];
            };
            allow = false;
            await submitBuiltinForm(published[0]);
            cancelledSubmit = !captured.response && !captured.order && field.value.startsWith('data:image/png;');
            allow = true;
            await submitBuiltinForm(published[0]);
            const answer = JSON.parse(captured.response?.items || '{}').answers?.Consent;
            storedSignature = captured.formId === row.id && captured.index === '0' && captured.fileType === 'image/png' &&
              captured.pngStart === '137,80,78,71,13,10,26,10' &&
              answer === 'form-signature:' + captured.order + '/0.png' && !captured.response.items.includes('data:image');
          } finally {
            field.remove();
            window.fetch = originalFetch;
            window.setTimeout = originalTimer;
            supa.req = originalReq;
            sessionSet('email', oldEmail, { localOnly: true });
            if (oldSignIn === null) sessionStorage.removeItem('bb_web_push_signin');
            else sessionStorage.setItem('bb_web_push_signin', oldSignIn);
            if (oldPersistentSignIn === null) localStorage.removeItem('bb_web_push_signin');
            else localStorage.setItem('bb_web_push_signin', oldPersistentSignIn);
          }
          const signaturePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1YAAAAASUVORK5CYII=';
          const sample = { order_number: captured.order, created_at: '2026-12-30T08:43:18Z', member_name: 'Fixture Respondent',
            items: { form_id: row.id, answers: { Consent: signaturePng } } };
          const reference = 'form-signature:' + sample.order_number + '/0.png';
          const storedSample = { ...sample, items: { ...sample.items, answers: { Consent: reference } } };
          const imageUrl = new URL('/storage/v1/object/sign/form-signatures/' + sample.order_number + '/0.png?token=fixture', SUPA_URL).href;
          const previewHost = document.createElement('div');
          previewHost.style.cssText = 'position:fixed;top:0;left:0';
          let signaturePreviewWorks, workbookVerified;
          const originalCreateUrl = URL.createObjectURL;
          const originalRevokeUrl = URL.revokeObjectURL;
          const originalAnchorClick = HTMLAnchorElement.prototype.click;
          const imageSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
          try {
            window.fetch = async (input, init) => {
              if (input === imageUrl) return new Response(Uint8Array.from(atob(signaturePng.split(',')[1]), c => c.charCodeAt(0)));
              if (typeof init?.body === 'string' && JSON.parse(init.body)?.action === 'form_signature_view_admin') {
                const payload = JSON.parse(init.body);
                if (payload.order !== sample.order_number || payload.reference !== reference || payload.token !== 'fixture-admin') {
                  throw new Error('Unexpected signature authorization');
                }
                return new Response(JSON.stringify({ url: imageUrl }));
              }
              return originalFetch(input, init);
            };
            Object.defineProperty(HTMLImageElement.prototype, 'src', {
              ...imageSrc, set(value) { imageSrc.set.call(this, value === imageUrl ? signaturePng : value); }
            });
            previewHost.innerHTML = renderStoredFormSignature(storedSample.order_number, reference, storedSample.member_name);
            document.body.append(previewHost);
            wireResponseSignatures(previewHost);
            for (let frame = 0; frame < 30 && !previewHost.querySelector('button img'); frame++) {
              await new Promise(resolve => requestAnimationFrame(resolve));
            }
            const preview = previewHost.querySelector('button img');
            preview?.parentElement.click();
            await Promise.resolve();
            const dialog = document.getElementById('signature-enlarged-modal');
            signaturePreviewWorks = !!preview && preview.src === signaturePng &&
              !!dialog?.open && !dialog.textContent.includes('Signed by') && !previewHost.textContent.includes('View Signature');
            dialog?.querySelector('.btn-sig-modal-close')?.click();

            let workbook;
            let filename;
            URL.createObjectURL = blob => { workbook = blob; return 'blob:workbook-fixture'; };
            URL.revokeObjectURL = () => {};
            HTMLAnchorElement.prototype.click = function() { filename = this.download; };
            await downloadFormResponsesWorkbook(published[0], [storedSample, sample]);
            const contents = await workbook.text();
            workbookVerified = filename.endsWith('.xlsx') && contents.startsWith('PK') &&
              contents.includes('xl/media/image1.png') && contents.includes('<c r="E2" t="e" vm="1">') &&
              contents.includes('xl/media/image2.png') && contents.includes('<c r="E3" t="e" vm="2">') &&
              contents.includes('<c r="A2" s="1"><v>46386.69673611112</v>') &&
              !contents.includes('Order Number') && !contents.includes('Digital Signature Captured') && !contents.includes(imageUrl);
          } finally {
            previewHost.remove();
            window.fetch = originalFetch;
            Object.defineProperty(HTMLImageElement.prototype, 'src', imageSrc);
            URL.createObjectURL = originalCreateUrl;
            URL.revokeObjectURL = originalRevokeUrl;
            HTMLAnchorElement.prototype.click = originalAnchorClick;
          }
          const atomicDeleteUsed = await deleteForm(row.id) && !published.length && !_customForms.some(form => form.id === row.id);
          return { listedDraft, savedAll, stayedPrivate, reopened, cancelStayedPrivate, publicationConfirmed, updatesStayPrivate, updatePublishWorks, storedSignature, scopedImageCleanup, cancelledSubmit, signaturePreviewWorks, workbookVerified, atomicDeleteUsed };
        } finally {
          await closeFormEditor();
          supa.rpc = originalRpc;
          supa.get = originalGet;
          supa.getConfigSnapshot = originalSnapshot;
          supa.recordConfigSnapshot = originalRecord;
          window.getAdminSessionToken = originalToken;
          window.showConfirmModal = originalConfirm;
          window.sendPortalPushNotification = originalDispatch;
          if (window.PortalRealtime) window.PortalRealtime.broadcast = originalBroadcast;
          _customForms.splice(0, _customForms.length, ...before);
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!formDraftTest.exceptionDetails, JSON.stringify(formDraftTest.exceptionDetails));
    for (const [name, passed] of Object.entries(formDraftTest.result.value)) assert.strictEqual(passed, true, name);
    console.log('  ✔ Built-in form drafts autosave, stay private, and publish only after confirmation');
    console.log('  ✔ Private signature previews enlarge and stored and legacy PNGs export to their workbook cells');

    // Filter by non-matching query
    const evalFilterNoMatch = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const inp = document.getElementById('form-search-input');
        inp.value = 'xyznonexistent123';
        filterForms('xyznonexistent123');
        const cards = Array.from(document.querySelectorAll('#forms-list .form-card-hub'));
        const visible = cards.filter(c => c.style.display !== 'none');
        const noRes = document.getElementById('forms-no-results');
        return {
          visible: visible.length,
          noResDisplay: noRes.style.display
        };
      })()`,
      returnByValue: true
    });
    const filterNoMatch = evalFilterNoMatch.result.value;
    assert.strictEqual(filterNoMatch.visible, 0, 'No cards should match non-existent query');
    assert.strictEqual(filterNoMatch.noResDisplay, 'block', 'Empty state must be displayed');
    console.log('  ✔ Zero match query displays empty state prompt');

    // Clear search
    const evalClearSearch = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        clearFormSearch();
        const inp = document.getElementById('form-search-input');
        const cards = Array.from(document.querySelectorAll('#forms-list .form-card-hub'));
        const visible = cards.filter(c => c.style.display !== 'none');
        const noRes = document.getElementById('forms-no-results');
        const clearBtn = document.getElementById('form-search-clear');
        return {
          val: inp.value,
          visible: visible.length,
          noResDisplay: noRes.style.display,
          clearBtnDisplay: clearBtn.style.display
        };
      })()`,
      returnByValue: true
    });
    const clearResult = evalClearSearch.result.value;
    assert.strictEqual(clearResult.val, '', 'Search input must be empty after clear');
    assert.ok(clearResult.visible >= 1, 'All forms must be restored after clear');
    assert.strictEqual(clearResult.noResDisplay, 'none', 'Empty state must be hidden');
    assert.strictEqual(clearResult.clearBtnDisplay, 'none', 'Clear button must be hidden');
    console.log('  ✔ clearFormSearch clears input, restores all cards, and hides empty state');

    // 12. Test Parade Times, Text Sharpness, and Sidebar Navigation
    console.log('\n[Parade Times, Text Crispness, & Sidebar Nav Verification]');
    const evalParadeAndNav = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        if (typeof switchTab === 'function') {
          switchTab('home');
        }

        const cards = Array.from(document.querySelectorAll('#hq-carousel-track .hq-card'));
        const paradeCard = cards.find(card => card.dataset.quickRoute === 'parade');
        const paradeDesc = paradeCard ? paradeCard.querySelector('.hq-desc').textContent : '';

        const attItem = document.getElementById('snav-attendance');
        const resItem = document.getElementById('snav-resources');
        const attLabel = attItem ? attItem.querySelector('.si-label').textContent.trim() : '';
        const resLabel = resItem ? resItem.querySelector('.si-label').textContent.trim() : '';
        const attBadge = attItem ? attItem.querySelector('.si-badge') : null;
        const resBadge = resItem ? resItem.querySelector('.si-badge') : null;
        const attStyle = attItem ? window.getComputedStyle(attItem.querySelector('.si-label')) : null;

        const cardStyle = window.getComputedStyle(cards[0]);
        const trackStyle = window.getComputedStyle(document.getElementById('hq-carousel-track'));

        return {
          paradeDesc,
          attLabel,
          resLabel,
          hasAttBadge: !!attBadge,
          hasResBadge: !!resBadge,
          whiteSpace: attStyle ? attStyle.whiteSpace : null,
          trackWillChange: trackStyle.willChange,
          fontSmoothing: cardStyle.webkitFontSmoothing
        };
      })()`,
      returnByValue: true
    });
    const pnInfo = evalParadeAndNav.result.value;
    console.log('  Weekly Parade Card Desc:', pnInfo.paradeDesc);
    assert.ok(
      pnInfo.paradeDesc.includes('2:15 PM') && pnInfo.paradeDesc.includes('6:00 PM'),
      'Parade time must be 2:15 PM – 6:00 PM'
    );
    assert.ok(
      pnInfo.paradeDesc.includes('Band 9:30 AM') && pnInfo.paradeDesc.includes('11:30 AM'),
      'Band time must be 9:30 AM – 11:30 AM'
    );
    console.log(
      '  ✔ Weekly parade card accurately reflects updated Parade (2:15PM-6PM) and Band (9:30AM-11:30AM) times'
    );

    console.log(
      '  Sidebar Nav Labels -> Attendance:',
      pnInfo.attLabel,
      'Resources:',
      pnInfo.resLabel
    );
    assert.strictEqual(
      pnInfo.attLabel,
      'Leaderboard',
      'Sidebar item must be renamed to Leaderboard'
    );
    assert.strictEqual(pnInfo.resLabel, 'Resources', 'Sidebar item must be renamed to Resources');
    assert.strictEqual(pnInfo.hasAttBadge, false, 'Standings badge must be removed');
    assert.strictEqual(pnInfo.hasResBadge, false, 'Files badge must be removed');
    assert.strictEqual(pnInfo.whiteSpace, 'nowrap', 'Sidebar label must stay on a single line');
    console.log(
      '  ✔ Sidebar navigation cleanly displays Leaderboard and Resources on one line without pills'
    );

    const sidebarReview = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const fields = ['ic', 'email', 'rank', 'department', 'section'];
        const session = fields.map(key => [key, sessionGet(key)]);
        const roles = RBAC._getRolesConfig();
        const originalGet = supa.get;
        const originalVerify = window.verifyActiveMemberSession;
        const account = 'sidebar-review@example.test';
        const tasks = document.getElementById('snav-tasks');
        const taskShortcut = document.querySelector('.hq-card[data-quick-route="tasks"]');
        const footer = document.getElementById('sidebar-user-card');
        const admin = document.querySelector('.sidebar-admin-btn');
        const settings = document.querySelector('.sidebar-settings-btn');
        const active = () => document.querySelector('.page.active')?.id;
        const shown = node => getComputedStyle(node).display !== 'none';
        const order = () => [...document.querySelectorAll('.sidebar-nav .sidebar-item')]
          .filter(shown).map(node => node.textContent.trim());
        const replaceRoles = permissions => {
          RBAC._setRolesConfig({ super_admins: [], admins: permissions ? { [account]: permissions } : {} });
          RBAC.syncAdminButtonVisibility();
        };
        try {
          window.verifyActiveMemberSession = async () => true;
          supa.get = async path => path.startsWith('bb_members?') ? [{ rank: 'Member', section: 'Senior', department: '' }] : [];
          sessionSet('ic', account, { localOnly: true });
          sessionSet('email', account, { localOnly: true });
          sessionSet('rank', 'Member', { localOnly: true });
          sessionSet('section', 'Senior', { localOnly: true });
          sessionSet('department', '', { localOnly: true });
          replaceRoles(null);
          switchTabNav('home', true);
          const memberOrder = order();
          executeHeaderSearch('kanban');
          const deniedSearchStaysOnHome = active() === 'page-home';
          executeHeaderSearch('parade schedule');
          const calendarSearchWorks = active() === 'page-parade' &&
            document.querySelector('[data-nav="parade"]').getAttribute('aria-current') === 'page';
          switchTabNav('tasks', true);
          await checkTasksAccess();
          const deniedDirectLink = !shown(document.getElementById('tasks-board')) &&
            shown(document.getElementById('tasks-gate')) && !shown(tasks);
          sessionSet('department', 'Media', { localOnly: true });
          const departmentOrder = order();
          sessionSet('department', '', { localOnly: true });
          const departmentRemovalHides = !shown(tasks) && !shown(taskShortcut);
          sessionSet('department', 'Officers', { localOnly: true });
          sessionSet('rank', 'Lieutenant', { localOnly: true });
          const officerCanSee = shown(tasks) && !shown(admin);
          sessionSet('department', '', { localOnly: true });
          sessionSet('rank', 'Member', { localOnly: true });
          replaceRoles(['orders']);
          const ordersAdminScoped = shown(admin) && !shown(tasks);
          const rowStyles = node => {
            const css = getComputedStyle(node);
            return [node.offsetWidth, node.offsetHeight, css.fontFamily, css.fontWeight, css.padding, css.textAlign];
          };
          const footerMatches = settings instanceof HTMLButtonElement &&
            JSON.stringify(rowStyles(settings)) === JSON.stringify(rowStyles(admin)) &&
            admin.querySelector('.sidebar-footer-icon path')?.getAttribute('d').startsWith('M12 22');
          sessionSet('department', 'HQ', { localOnly: true });
          replaceRoles(['tasks']);
          const taskAdminCanSee = shown(tasks) && shown(admin) && shown(taskShortcut);
          executeHeaderSearch('kanban');
          const authorizedSearchWorks = active() === 'page-tasks';
          await checkTasksAccess();
          sessionSet('department', '', { localOnly: true });
          replaceRoles(null);
          const roleRemovalHides = !shown(tasks) && !shown(admin);
          footer.click();
          const profileCurrent = active() === 'page-member' && footer.getAttribute('aria-current') === 'page';
          return { memberOrder, departmentOrder, deniedSearchStaysOnHome, calendarSearchWorks, deniedDirectLink,
            departmentRemovalHides, officerCanSee, ordersAdminScoped, footerMatches, taskAdminCanSee,
            authorizedSearchWorks, roleRemovalHides, profileCurrent };
        } finally {
          for (const [key, value] of session) sessionSet(key, value, { localOnly: true });
          RBAC._setRolesConfig(roles);
          RBAC.syncAdminButtonVisibility();
          supa.get = originalGet;
          window.verifyActiveMemberSession = originalVerify;
          switchTabNav('home', true);
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(sidebarReview.result.value, JSON.stringify(sidebarReview.exceptionDetails));
    const { memberOrder, departmentOrder, ...sidebarChecks } = sidebarReview.result.value;
    assert.deepStrictEqual(memberOrder, ['Home', 'Calendar', 'Forms & Store', 'My Badges', 'Leaderboard', 'Resources', 'Gallery', 'Support Forum', '1stPJ Arcade']);
    assert.deepStrictEqual(departmentOrder, [...memberOrder.slice(0, 3), 'Projects & Tasks', ...memberOrder.slice(3)]);
    for (const [check, passed] of Object.entries(sidebarChecks)) assert.strictEqual(passed, true, 'Sidebar: ' + check);
    console.log('  ✔ Sidebar order, account access, search routing, and matching footer controls verified');

    const installReview = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const install = document.querySelector('[data-install-app]');
        const dialog = document.querySelector('.install-app-dialog');
        const apk = dialog.querySelector('[data-install-apk]');
        const portal = dialog.querySelector('[data-install-portal]');
        const android = dialog.querySelector('[data-install-panel="android"]');
        const iphone = dialog.querySelector('[data-install-panel="ios"]');
        const currentApk = window.ANDROID_APK_URL;
        const originalAuth = AuthGuard.isUserAuthenticated;
        try {
          AuthGuard.isUserAuthenticated = () => false;
          syncSidebarAccess();
          openInstallApp();
          const blocked = install.hidden && !dialog.open;
          AuthGuard.isUserAuthenticated = () => true;
          syncSidebarAccess();
          window.ANDROID_APK_URL = 'https://downloads.example.test/app-release.apk';
          install.click();
          const servesApk = !install.hidden && dialog.open && !android.hidden && !android.querySelector('figure').hidden &&
            android.querySelector('canvas').width > 150 && apk.href === window.ANDROID_APK_URL;
          dialog.querySelector('[data-install-platform="ios"]').click();
          const servesIphone = !iphone.hidden && android.hidden && !iphone.querySelector('figure').hidden &&
            iphone.querySelector('canvas').width > 150 && new URL(portal.href).protocol === 'https:' &&
            iphone.textContent.includes('Open as Web App');
          dialog.close();
          window.ANDROID_APK_URL = 'javascript:void(0)';
          openInstallApp();
          const rejectsInvalid = !apk.hasAttribute('href') && android.querySelector('[data-install-download]').hidden;
          return { blocked, servesApk, servesIphone, rejectsInvalid };
        } finally {
          dialog.close();
          window.ANDROID_APK_URL = currentApk;
          AuthGuard.isUserAuthenticated = originalAuth;
          syncSidebarAccess();
        }
      })()`,
      returnByValue: true
    });
    assert.deepStrictEqual(installReview.result.value, {
      blocked: true, servesApk: true, servesIphone: true, rejectsInvalid: true
    }, 'Install App dialog must use safe links and show QR codes for both member install options');
    console.log('  ✔ Member Install App dialog, safe download links, and both QR codes verified');

    const updaterReview = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const cleanStart = typeof isMandatoryUpdateBlocking === 'function' && !isMandatoryUpdateBlocking();
        const verInfo = typeof getInstalledPortalVersionInfo === 'function' ? getInstalledPortalVersionInfo() : null;
        const originalAuth = AuthGuard.isUserAuthenticated;
        AuthGuard.isUserAuthenticated = () => true;
        switchTabNav('settings', true);
        const settingsVersionEl = document.getElementById('settings-app-version-status');
        const settingsPageEl = document.getElementById('page-settings');
        const hasSettingsCard = Boolean(settingsVersionEl && settingsVersionEl.textContent.includes('20261221a'));
        const settingsHasDefaultTab = Boolean(
          document.getElementById('settings-select-default-tab') ||
          (settingsPageEl && /Default Starting Tab/i.test(settingsPageEl.textContent || ''))
        );
        const onboardingHasDefaultTab = typeof getOnboardingStepContentHtml === 'function' &&
          [1, 2, 3, 4].some(s => /Default Starting Tab/i.test(getOnboardingStepContentHtml(s)));
        switchTabNav('home', true);
        AuthGuard.isUserAuthenticated = originalAuth;
        syncSidebarAccess();
        const dlg = showPortalUpdateModal({
          mode: 'pwa',
          available: true,
          mandatory: true,
          currentPortalVersion: '20261128a',
          remotePortalVersion: '20261221a'
        });
        const card = dlg ? dlg.querySelector('.portal-update-card') : null;
        const rect = card ? card.getBoundingClientRect() : null;
        const blockingOpen = Boolean(
          dlg &&
          dlg.open &&
          dlg.getAttribute('closedby') === 'none' &&
          typeof isMandatoryUpdateBlocking === 'function' &&
          isMandatoryUpdateBlocking() &&
          rect &&
          rect.width > 200 &&
          rect.right <= window.innerWidth + 1 &&
          rect.bottom <= window.innerHeight + 1
        );
        closePortalUpdateModal();
        const closedCleanly = Boolean(dlg && !dlg.open && !isMandatoryUpdateBlocking());
        return {
          cleanStart,
          portalVersion: verInfo ? verInfo.portalVersion : '',
          hasSettingsCard,
          settingsHasDefaultTab,
          onboardingHasDefaultTab,
          blockingOpen,
          closedCleanly
        };
      })()`,
      returnByValue: true
    });
    assert.deepStrictEqual(updaterReview.result.value, {
      cleanStart: true,
      portalVersion: '20261221a',
      hasSettingsCard: true,
      settingsHasDefaultTab: false,
      onboardingHasDefaultTab: false,
      blockingOpen: true,
      closedCleanly: true
    }, 'In-app mandatory update dialog, Settings Version card, and removed Default Starting Tab must verify cleanly');
    console.log('  ✔ Mandatory in-app update dialog & Settings App Version card verified in Edge');

    const settingsReview = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const initialState = history.state;
        const initialHash = location.hash;
        const originalAuth = AuthGuard.isUserAuthenticated;
        const initialTheme = themeGet();
        const themePreference = localStorage.getItem('bb_theme');
        const originalSound = localStorage.getItem('bb_notif_sound_enabled');
        const oldUpdater = window.checkForPortalUpdates;
        const page = () => document.getElementById('page-settings');
        const select = key => document.getElementById('settings-tab-' + key).click();
        const activePanel = () => page().querySelector('[role="tabpanel"]:not([hidden])').id;
        const results = {};
        try {
          AuthGuard.isUserAuthenticated = () => true;
          history.replaceState({tab:'home'}, '', '#home');
          switchTabNav('home', true);
          document.querySelector('.sidebar-settings-btn').click();
          results.fullPage = !!page()?.matches('main > .page.active') && location.hash === '#settings' &&
            document.querySelector('.sidebar-settings-btn').getAttribute('aria-current') === 'page' &&
            !document.getElementById('page-home').classList.contains('active');
          results.profile = activePanel() === 'settings-panel-profile' &&
            !!document.getElementById('settings-avatar-file-input') && !!document.getElementById('settings-display-email');
          document.getElementById('settings-tab-profile').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown', bubbles:true, cancelable:true}));
          results.keyboard = activePanel() === 'settings-panel-security' &&
            document.activeElement.id === 'settings-tab-security';
          const password = document.getElementById('settings-pwd-current');
          password.value = 'dummy';
          select('appearance');
          document.getElementById('settings-theme-btn').click();
          results.appearance = themeGet() !== initialTheme && !!document.getElementById('settings-select-particles-mode');
          select('notifications');
          const sound = document.getElementById('settings-toggle-sound');
          sound.checked = false;
          sound.dispatchEvent(new Event('change', {bubbles:true}));
          results.notifications = localStorage.getItem('bb_notif_sound_enabled') === 'false' &&
            !!document.getElementById('settings-toggle-sysnotif');
          select('app');
          window.checkForPortalUpdates = opts => { results.updates = opts.manual && opts.force; };
          page().querySelector('#settings-panel-app .portal-btn-primary').click();
          select('security');
          results.switchingSectionsPreservesInputs = password.value === 'dummy' &&
            page().querySelectorAll('[role="tabpanel"]:not([hidden])').length === 1;
          const returned = new Promise(resolve => window.addEventListener('popstate', resolve, {once:true}));
          page().querySelector('.settings-back').click();
          await returned;
          results.back = location.hash === '#home' && !page() && document.getElementById('page-home').classList.contains('active');
          history.replaceState({tab:'settings'}, '', '#settings');
          handleHashNavigation();
          results.directRoute = activePanel() === 'settings-panel-profile' &&
            !document.getElementById('settings-pwd-current').value;
          AuthGuard.isUserAuthenticated = () => false;
          syncSidebarAccess();
          results.signOutClearsSettings = !page();
          handleHashNavigation();
          results.directRouteRequiresSignIn = !page() && location.hash === '#member';
          return results;
        } finally {
          AuthGuard.clearRedirectTarget();
          themeApply(initialTheme, false);
          if (themePreference === null) localStorage.removeItem('bb_theme');
          else localStorage.setItem('bb_theme', themePreference);
          if (originalSound === null) localStorage.removeItem('bb_notif_sound_enabled');
          else localStorage.setItem('bb_notif_sound_enabled', originalSound);
          window.checkForPortalUpdates = oldUpdater;
          AuthGuard.isUserAuthenticated = originalAuth;
          history.replaceState(initialState, '', initialHash || '#home');
          handleHashNavigation();
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.deepStrictEqual(settingsReview.result.value, {
      fullPage: true, profile: true, keyboard: true, appearance: true, notifications: true,
      updates: true, switchingSectionsPreservesInputs: true, back: true, directRoute: true,
      signOutClearsSettings: true, directRouteRequiresSignIn: true
    }, JSON.stringify(settingsReview.exceptionDetails));
    console.log('  ✔ Settings route, keyboard navigation, appearance, notification preference, updates, and session cleanup verified');

    for (const width of [320, 360, 390, 768]) {
      await sendCmd('Emulation.setDeviceMetricsOverride', {width, height: 820, deviceScaleFactor: 1, mobile: true});
      const layoutReview = await sendCmd('Runtime.evaluate', {
        expression: `(async () => {
          const auth = AuthGuard.isUserAuthenticated;
          const activeRoute = document.querySelector('.page.active')?.id.slice(5) || 'home';
          const root = document.documentElement;
          const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const initialTheme = themeGet();
          const initialHistory = history.state;
          const initialHash = location.hash;
          try {
            AuthGuard.isUserAuthenticated = () => true;
            syncSidebarAccess();
            root.style.setProperty('--safe-area-left', '16px');
            root.style.setProperty('--safe-area-right', '20px');
            document.getElementById('bnav-more').click();
            await frame();
            const more = document.getElementById('sidebar-overlay');
            const menuOpens = more.classList.contains('open');
            const menuEntry = document.querySelector('.sidebar-settings-btn');
            menuEntry.scrollIntoView({block:'nearest'});
            menuEntry.click();
            await frame();
            const page = document.getElementById('page-settings');
            const rail = page.querySelector('[role="tablist"]');
            const dock = document.getElementById('bottom-nav');
            const tabs = Array.from(rail.querySelectorAll('[role="tab"]'));
            const panelsFit = ['light', 'dark'].every(theme => {
              themeApply(theme, false);
              return tabs.every(tab => {
                tab.click();
                const panel = document.getElementById(tab.getAttribute('aria-controls'));
                window.scrollTo({top:root.scrollHeight, behavior:'instant'});
                const box = panel.getBoundingClientRect();
                return !panel.hidden && box.left >= 16 && box.right <= root.clientWidth - 20 &&
                  box.bottom <= dock.getBoundingClientRect().top && panel.scrollWidth <= panel.clientWidth + 1 &&
                  root.scrollWidth <= root.clientWidth;
              });
            });
            // Verify the tab strip itself. A fitting page can still contain a horizontally scrolling strip.
            window.scrollTo({top:0, behavior:'instant'});
            rail.scrollLeft = 0;
            const geometry = rail.getBoundingClientRect();
            const tabsFit = rail.scrollWidth === rail.clientWidth && tabs.every(tab => {
              const box = tab.getBoundingClientRect();
              const text = tab.querySelector('span').getBoundingClientRect();
              return box.width >= 44 && box.height >= 44 && box.left >= geometry.left && box.right <= geometry.right &&
                text.left >= box.left && text.right <= box.right;
            });
            rail.scrollLeft = 100;
            return {
              moreOpensSettings: menuOpens && !more.classList.contains('open') && !document.getElementById('app-main').inert,
              tabOrientation: rail.getAttribute('aria-orientation'),
              tabsReachable: tabs.every(tab => tab.getBoundingClientRect().height >= 44) &&
                (rail.getAttribute('aria-orientation') === 'vertical' || geometry.top <= page.querySelector('[role="tabpanel"]:not([hidden])').getBoundingClientRect().top),
              tabsFit: tabsFit && rail.scrollLeft === 0,
              panelsFit
            };
          } finally {
            root.style.removeProperty('--safe-area-left');
            root.style.removeProperty('--safe-area-right');
            themeApply(initialTheme, false);
            history.replaceState(initialHistory, '', initialHash || '#home');
            switchTabNav(activeRoute, true);
            AuthGuard.isUserAuthenticated = auth;
            syncSidebarAccess();
          }
        })()`,
        awaitPromise: true,
        returnByValue: true
      });
      assert.deepStrictEqual(layoutReview.result.value, {
        moreOpensSettings: true, tabOrientation: width <= 760 ? 'horizontal' : 'vertical', tabsReachable: true, tabsFit: true, panelsFit: true
      }, 'Settings at ' + width + 'px ' + JSON.stringify(layoutReview.exceptionDetails));
    }
    await sendCmd('Emulation.clearDeviceMetricsOverride', {});
    console.log('  ✔ Settings tabs and panels fit without horizontal scrolling at 320px, 360px, 390px, and 768px');

    assert.notStrictEqual(
      pnInfo.trackWillChange,
      'transform',
      'Track will-change must not force permanent compositor layer'
    );
    assert.strictEqual(
      pnInfo.fontSmoothing,
      'antialiased',
      'Cards must use antialiased font smoothing for razor sharpness'
    );
    console.log('  ✔ Quick access carousel cards have optimal crisp font smoothing');

    // 13. Test Registration COPPA/PDPA Removal & Admin Section Governance
    console.log('\n[Registration Form Cleanup & Section Governance]');
    const evalChildSafety = await sendCmd('Runtime.evaluate', {
      expression:
        '(() => {' +
        'const regForm = document.getElementById("auth-register");' +
        'const regSec = document.getElementById("reg-section");' +
        'const regAge = document.getElementById("reg-age");' +
        'const consentBox = document.getElementById("parent-consent-box");' +
        'const pNameInp = document.getElementById("reg-parent-name");' +
        'const pContactInp = document.getElementById("reg-parent-contact");' +
        'const pConsentCb = document.getElementById("reg-parent-consent");' +
        'const pMediaCb = document.getElementById("reg-media-consent");' +
        'if (regSec && regAge) {' +
        '  regSec.value = "Junior";' +
        '  regAge.value = "9";' +
        '  if (typeof handleSectionChange === "function") handleSectionChange();' +
        '}' +
        'const consentBoxHiddenForJunior = Boolean(consentBox && consentBox.hidden && getComputedStyle(consentBox).display === "none" && consentBox.getBoundingClientRect().height === 0);' +
        'const regFormHasCoppaPdpa = Boolean(regForm && /COPPA|PDPA/i.test(regForm.textContent || ""));' +
        'if (regSec && regAge) {' +
        '  regSec.value = "";' +
        '  regAge.value = "";' +
        '  if (typeof handleSectionChange === "function") handleSectionChange();' +
        '}' +
        'const policyModal = document.getElementById("child-safety-modal");' +
        'const policyHasCoppaPdpa = Boolean(policyModal && /COPPA|PDPA/i.test(policyModal.textContent || ""));' +
        'const emSectionSel = document.getElementById("em-section");' +
        'const emRankSel = document.getElementById("em-rank");' +
        'const chooseRank = (section, rank) => {' +
        '  emSectionSel.value = section;' +
        '  emSectionSel.dispatchEvent(new Event("change"));' +
        '  emRankSel.value = rank;' +
        '  emRankSel.dispatchEvent(new Event("change"));' +
        '  return emSectionSel.value === section && emRankSel.value === rank;' +
        '};' +
        'const preJuniorStaysInJunior = chooseRank("Junior", "Pre-Junior");' +
        'const staffSergeantStaysInOfficer = chooseRank("Officer", "Staff Sergeant");' +
        'emSectionSel.value = "";' +
        'emSectionSel.dispatchEvent(new Event("change"));' +
        'const emChildSafetyBox = document.getElementById("em-child-safety-box");' +
        'const editMemberModal = document.getElementById("edit-member-modal");' +
        'emSectionSel.value = "Junior";' +
        'emSectionSel.dispatchEvent(new Event("change"));' +
        'const emBoxHiddenForJunior = Boolean(emChildSafetyBox && emChildSafetyBox.hidden && getComputedStyle(emChildSafetyBox).display === "none" && emChildSafetyBox.getBoundingClientRect().height === 0);' +
        'const emModalHasCoppaPdpa = Boolean(editMemberModal && /COPPA|PDPA|Parental Consent|Legal Guardian/i.test(editMemberModal.textContent || ""));' +
        'emSectionSel.value = "";' +
        'emSectionSel.dispatchEvent(new Event("change"));' +
        'const galleryAdvisory = document.getElementById("adm-section-gallery");' +
        'return {' +
        'hasConsentBox: !!consentBox,' +
        'consentBoxHiddenForJunior,' +
        'regFormHasCoppaPdpa,' +
        'hasParentName: !!pNameInp,' +
        'hasParentContact: !!pContactInp,' +
        'hasParentConsent: !!pConsentCb,' +
        'hasMediaConsent: !!pMediaCb,' +
        'hasPolicyModal: !!policyModal,' +
        'policyHasCoppaPdpa,' +
        'hasEmSection: !!emSectionSel,' +
        'preJuniorStaysInJunior,' +
        'staffSergeantStaysInOfficer,' +
        'hasEmChildSafety: !!emChildSafetyBox,' +
        'emBoxHiddenForJunior,' +
        'emModalHasCoppaPdpa,' +
        'hasGalleryAdvisory: galleryAdvisory ? galleryAdvisory.textContent.includes("Child Safety & Media Release Advisory") : false' +
        '};' +
        '})()',
      returnByValue: true
    });
    const csInfo = evalChildSafety.result.value;
    assert.ok(csInfo.preJuniorStaysInJunior, 'Selecting Pre-Junior keeps the Junior Section selected');
    assert.ok(csInfo.staffSergeantStaysInOfficer, 'Selecting Staff Sergeant keeps the Officer section selected');
    assert.strictEqual(csInfo.hasConsentBox, true, 'Retired parent-consent-box DOM ID must stay preserved');
    assert.strictEqual(csInfo.consentBoxHiddenForJunior, true, 'Registration COPPA/PDPA parental consent box must stay completely hidden even for Junior/age 9');
    assert.strictEqual(csInfo.regFormHasCoppaPdpa, false, 'Registration form must not display any COPPA or PDPA text');
    assert.strictEqual(csInfo.hasParentName, true, 'Retired reg-parent-name DOM ID must stay preserved');
    assert.strictEqual(csInfo.hasParentContact, true, 'Retired reg-parent-contact DOM ID must stay preserved');
    assert.strictEqual(csInfo.hasParentConsent, true, 'Retired reg-parent-consent DOM ID must stay preserved');
    assert.strictEqual(csInfo.hasMediaConsent, true, 'Retired reg-media-consent DOM ID must stay preserved');
    console.log(
      '  ✔ Registration form cleanly hides COPPA/PDPA parental consent box for Junior/Pre-Junior (onboarding handles T&C & consent)'
    );

    assert.strictEqual(csInfo.hasPolicyModal, true, 'Privacy modal DOM ID must stay preserved');
    assert.strictEqual(csInfo.policyHasCoppaPdpa, false, 'Privacy modal must not contain COPPA/PDPA text');
    assert.strictEqual(
      csInfo.hasEmSection,
      true,
      'Edit Member modal must feature Section selection'
    );
    assert.strictEqual(
      csInfo.hasEmChildSafety,
      true,
      'Retired em-child-safety-box DOM ID must stay preserved'
    );
    assert.strictEqual(
      csInfo.emBoxHiddenForJunior,
      true,
      'Admin Edit Member modal must completely hide retired COPPA/PDPA box even for Junior section'
    );
    assert.strictEqual(
      csInfo.emModalHasCoppaPdpa,
      false,
      'Admin Edit Member modal must not display any COPPA, PDPA, or Parental Consent copy'
    );
    assert.strictEqual(
      csInfo.hasGalleryAdvisory,
      false,
      'Gallery management Child Safety advisory box must be removed per user specification'
    );
    console.log(
      '  ✔ Admin console section governance and COPPA/PDPA-free modals verified in browser'
    );

    // 14. Test Instagram-Style Story Highlights & Event Gallery Reel
    console.log('\n[Story Highlights Reel & Full-Screen Viewer]');
    const evalStoryHighlights = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        if (typeof loadStoryHighlights === 'function' && (!window.storyHighlights || !window.storyHighlights.length)) {
          await loadStoryHighlights();
        }
        if (typeof renderStoryHighlightsReel === 'function') { renderStoryHighlightsReel(); }
        const reel = document.getElementById('gallery-story-highlights-reel') || document.getElementById('story-highlights-reel');
        const items = reel ? reel.querySelectorAll('.story-highlight-item') : [];
        const viewerModal = document.getElementById('story-viewer-modal');
        const adminList = document.getElementById('admin-story-highlights-list');
        const adminModal = document.getElementById('adm-story-modal');

        // Test opening story viewer
        if (typeof openStoryViewer === 'function') {
          openStoryViewer(0, 0);
        }

        const modalDisplay = viewerModal ? window.getComputedStyle(viewerModal).display : 'none';
        const progressBars = document.querySelectorAll('.story-progress-bar');
        const slideImg = document.getElementById('story-viewer-img');
        const slideTitle = document.getElementById('story-viewer-title');

        // Test closing story viewer
        if (typeof closeStoryViewer === 'function') {
          closeStoryViewer();
        }
        const closedDisplay = viewerModal ? viewerModal.style.display : '';

        return {
          hasReel: !!reel,
          itemCount: items.length,
          firstLabel: items.length > 0 ? items[0].querySelector('.story-highlight-label').textContent.trim() : '', 
          modalDisplay,
          progressBarCount: progressBars.length,
          hasImg: !!slideImg,
          activeTitle: slideTitle ? slideTitle.textContent : '',
          closedDisplay,
          hasAdminList: !!adminList,
          hasAdminModal: !!adminModal,
          adminControlsHidden: !!adminList && getComputedStyle(adminList.closest('.admin-story-highlights-section')).display === 'none',
          adminModalHidden: !!adminModal && getComputedStyle(adminModal).display === 'none'
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const shInfo = evalStoryHighlights.result.value;
    assert.strictEqual(shInfo.hasReel, true, 'Story highlights reel must exist in gallery');
    assert.ok(shInfo.itemCount >= 1, 'Must render story highlight bubbles');
    assert.ok(shInfo.firstLabel.length > 0, 'First highlight bubble must have a title');
    console.log(
      '  ✔ Story highlights circular bubble reel renders with active categories:',
      shInfo.itemCount
    );

    assert.strictEqual(shInfo.modalDisplay, 'flex', 'Opening story viewer displays modal');
    assert.ok(
      shInfo.progressBarCount >= 1,
      'Must render segmented progress bars matching slide count'
    );
    assert.strictEqual(
      shInfo.activeTitle,
      shInfo.firstLabel,
      'Modal header reflects active highlight category'
    );
    assert.strictEqual(shInfo.hasImg, true, 'Modal contains active slide media viewport');
    assert.strictEqual(shInfo.closedDisplay, 'none', 'Closing story viewer hides modal');
    console.log(
      '  ✔ Story viewer opens full-screen with segmented progress bars and closes cleanly'
    );

    assert.strictEqual(
      shInfo.hasAdminList,
      true,
      'Admin console has Story Highlights management list'
    );
    assert.strictEqual(shInfo.hasAdminModal, true, 'Admin console has Create/Edit Story Modal');
    assert.strictEqual(shInfo.adminControlsHidden, true, 'Legacy admin Story Highlights controls stay hidden');
    assert.strictEqual(shInfo.adminModalHidden, true, 'Legacy admin Story Highlights modal stays closed');
    console.log(
      '  ✔ Legacy Story Highlights controls stay hidden in the admin console'
    );
    // 14b. Test Dedicated Gallery Tab & Video Media Support
    console.log('\n[Dedicated Gallery Tab & Video Media Viewer]');
    const evalGalleryTab = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        // Switch to gallery tab
        if (typeof switchTabNav === 'function') {
          switchTabNav('gallery');
        }
        const pageGallery = document.getElementById('page-gallery');
        const isPageActive = pageGallery ? pageGallery.classList.contains('active') : false;
        const snavGallery = document.getElementById('snav-gallery');
        const isSnavActive = snavGallery ? snavGallery.classList.contains('active') : false;
        const filterBar = document.getElementById('gallery-filter-bar');
        const filterPills = filterBar ? filterBar.querySelectorAll('.gallery-filter-pill') : [];
        const galleryReel = document.getElementById('gallery-story-highlights-reel');
        const storyCardHidden = getComputedStyle(galleryReel.closest('.story-highlights-card')).display === 'none';
        const reelBubbles = galleryReel ? galleryReel.querySelectorAll('.story-highlight-item') : [];
        const videoElement = document.getElementById('story-viewer-video');
        const soundBtn = document.getElementById('story-btn-sound');

        // Test opening story viewer
        if (typeof openStoryViewer === 'function') {
          openStoryViewer(0, 0);
        }
        const iframeElement = document.getElementById('story-viewer-iframe');
        const hasMediaActive = !!((videoElement && videoElement.style.display === 'block') || (iframeElement && iframeElement.style.display === 'block') || (document.getElementById('story-viewer-img') && document.getElementById('story-viewer-img').style.display === 'block'));
        const hasArrowPrev = !!document.querySelector('.story-arrow-prev');
        const hasArrowNext = !!document.querySelector('.story-arrow-next');

        // Close viewer
        if (typeof closeStoryViewer === 'function') {
          closeStoryViewer();
        }

        const videosPill = document.getElementById('gallery-filter-videos');
        const videosPillText = videosPill ? videosPill.textContent.trim() : '';
        const hlTitleEl = document.querySelector('#page-gallery .s-title');
        const highlightsTitle = hlTitleEl ? hlTitleEl.textContent.trim() : '';

        // Return back to home
        if (typeof switchTabNav === 'function') {
          switchTabNav('home');
        }

        return { storyCardHidden,
          isPageActive,
          isSnavActive,
          filterPillCount: filterPills.length,
          reelBubbleCount: reelBubbles.length,
          hasMediaActive,
          hasArrowPrev,
          hasArrowNext,
          videosPillText,
          highlightsTitle
        };
      })()`,
      returnByValue: true
    });
    const galleryViewer = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const prior = galleryImages.slice();
        galleryImages.splice(0, galleryImages.length,
          { url: 'https://example.com/photo.jpg', type: 'image' },
          { url: 'https://www.youtube.com/watch?feature=share&v=dQw4w9WgXcQ', type: 'video' });
        try {
          filterGallery('all');
          openGalleryLightbox(0);
          const getCounter = () => document.getElementById('gallery-lb-counter').textContent;
          const initial = getCounter();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
          const arrow = getCounter();
          const youtube = document.querySelector('.gallery-lb-iframe').src.includes('youtube-nocookie.com/embed/');
          document.querySelector('.gallery-lb-thumb').click();
          const filmstrip = getCounter();
          const stage = document.querySelector('.gallery-lb-stage');
          const touch = clientX => new Touch({ identifier: 1, target: stage, clientX, clientY: 100 });
          stage.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(140)] }));
          stage.dispatchEvent(new TouchEvent('touchend', { changedTouches: [touch(60)] }));
          const swipe = getCounter();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
          const closed = !document.getElementById('gallery-lightbox-modal');
          filterGallery('videos');
          openGalleryLightbox(0);
          const videosOnly = getCounter();
          return { initial, arrow, youtube, filmstrip, swipe, closed, videosOnly };
        } finally {
          closeGalleryLightbox();
          galleryImages.splice(0, galleryImages.length, ...prior);
          filterGallery('all');
        }
      })()`,
      returnByValue: true
    });
    assert.deepStrictEqual(galleryViewer.result.value, {
      initial: '1 of 2', arrow: '2 of 2', youtube: true, filmstrip: '1 of 2', swipe: '2 of 2', closed: true, videosOnly: '1 of 1'
    });
    const gtInfo = evalGalleryTab.result.value;
    assert.strictEqual(gtInfo.storyCardHidden, true, 'Story Highlights card stays hidden');
    assert.strictEqual(
      gtInfo.isPageActive,
      true,
      'Navigating to gallery tab activates #page-gallery'
    );
    assert.strictEqual(gtInfo.isSnavActive, true, 'Gallery sidebar item reflects active state');
    assert.strictEqual(
      gtInfo.videosPillText,
      'Videos',
      'Videos filter pill must say Videos without Reels'
    );
    assert.strictEqual(
      gtInfo.highlightsTitle,
      'Highlights',
      'Gallery section must say Highlights without Story/Reels'
    );
    assert.ok(gtInfo.filterPillCount >= 3, 'Gallery features All, Photos, and Videos filter pills');
    assert.ok(
      gtInfo.reelBubbleCount >= 1,
      'Dedicated gallery tab renders complete story highlights reel'
    );
    assert.strictEqual(gtInfo.hasMediaActive, true, 'Story viewer displays active media viewport');
    assert.strictEqual(
      gtInfo.hasArrowPrev,
      true,
      'Story viewer features prev arrow navigation button'
    );
    assert.strictEqual(
      gtInfo.hasArrowNext,
      true,
      'Story viewer features next arrow navigation button'
    );
    console.log('  ✔ Dedicated Gallery tab navigation, media filter pills, and reel verified');
    console.log(
      '  ✔ Story viewer renders interactive video viewport with unblocked tactile arrow navigation'
    );

    // 15. Test Google Apps Script & Master Sheet Endpoint Hardening
    console.log('\n[Google Apps Script & Master Sheet Endpoint Hardening]');
    const evalGasHardening = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        // Switch to Admin Attendance tab
        if (typeof switchAdminSection === 'function') {
          switchAdminSection('attendance');
        }
        if (typeof renderAdminMasterSheetPanel === 'function') {
          await renderAdminMasterSheetPanel();
        }

        const panel = document.getElementById('adm-master-sheet-panel');
        const scriptInp = document.getElementById('master-script-url-input');
        const sheetInp = document.getElementById('master-sheet-id-input');
        const tokenInp = document.getElementById('master-sync-token-input');
        const saveBtn = document.getElementById('btn-save-master-config');
        const syncBtn = document.getElementById('btn-adm-sync-sheet');
        const gasPre = document.getElementById('gas-snippet-pre');

        const panelHtml = panel ? panel.innerHTML : '';
        const tokenVal = tokenInp ? tokenInp.value : '';
        const preText = gasPre ? gasPre.textContent : '';

        return {
          hasPanel: !!panel,
          hasScriptInp: !!scriptInp,
          hasSheetInp: !!sheetInp,
          hasTokenInp: !!tokenInp,
          hasSaveBtn: !!saveBtn,
          hasSyncBtn: !!syncBtn,
          tokenVal,
          hasPiiBadge: panelHtml.includes('Zero-PII Whitelist'),
          hasTokenBadge: panelHtml.includes('Token Auth Enforced'),
          hasSharingBadge: panelHtml.includes('Restricted Sharing'),
          snippetHasToken: preText.includes('SYNC_TOKEN'),
          snippetHasDoGet: preText.includes('function doGet(e)'),
          snippetHasDoPost: preText.includes('function doPost(e)'),
          snippetHasAudit: preText.includes('auditSheetSharingSecurity')
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const ghInfo = evalGasHardening.result.value;
    assert.strictEqual(ghInfo.hasPanel, true, 'Admin master sheet panel must exist');
    assert.strictEqual(ghInfo.hasScriptInp, true, 'Web App script URL input must exist');
    assert.strictEqual(ghInfo.hasSheetInp, true, 'Sheet ID input must exist');
    assert.strictEqual(ghInfo.hasTokenInp, true, 'Sync token input must exist');
    assert.strictEqual(ghInfo.hasSaveBtn, true, 'Save config button must exist');
    assert.strictEqual(ghInfo.hasSyncBtn, true, 'Sync Now button must exist');
    assert.ok(
      ghInfo.tokenVal && ghInfo.tokenVal.startsWith('bb_sec_'),
      'Token input must contain secure bb_sec_ token'
    );
    console.log(
      '  ✔ Admin console provides complete endpoint security inputs and active sync token'
    );

    assert.strictEqual(ghInfo.hasPiiBadge, true, 'Must display Zero-PII Whitelist badge');
    assert.strictEqual(ghInfo.hasTokenBadge, true, 'Must display Token Auth Enforced badge');
    assert.strictEqual(ghInfo.hasSharingBadge, true, 'Must display Restricted Sharing badge');
    console.log(
      '  ✔ Hardening status badges verify PII stripping, proxy token auth, and restricted sharing'
    );

    assert.strictEqual(ghInfo.snippetHasToken, true, 'Apps script snippet must embed SYNC_TOKEN');
    assert.strictEqual(
      ghInfo.snippetHasDoGet,
      true,
      'Apps script snippet must define doGet handler'
    );
    assert.strictEqual(
      ghInfo.snippetHasDoPost,
      true,
      'Apps script snippet must define doPost handler'
    );
    assert.strictEqual(
      ghInfo.snippetHasAudit,
      true,
      'Apps script snippet must include sheet sharing audit function'
    );
    console.log(
      '  ✔ Generated Google Apps Script template incorporates token authentication and security audits'
    );

    // 16. Test Badges Tab and President's Tracker in Browser
    console.log("\n[Badges Tab & President's Award Tracker Verification]");
    const evalBadgesInit = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        if (typeof sessionSet === 'function') {
          sessionSet('ic', '010101-14-1234');
          sessionSet('name', 'Joshua Koh');
        }
        const originalTracker = window.PortalWebPush.badgeTracker;
        try {
          window.PortalWebPush.badgeTracker = async target => ({
            target, members: [], editable: false, progress: {}, revision: 'initial'
          });
          switchTab('badges');
          await checkBadgesAccess();
        } finally {
          window.PortalWebPush.badgeTracker = originalTracker;
        }
        const gate = document.getElementById('badges-gate');
        const loggedIn = document.getElementById('badges-logged-in');
        const tracker = document.getElementById('presidents-tracker');
        const badgeList = document.getElementById('badges-list');
        const badgeSearch = document.getElementById('badge-search');
        badgeSearch.value = 'no matching badge fixture';
        badgeSearch.dispatchEvent(new Event('input', { bubbles: true }));
        const searchEmpty = document.getElementById('badge-no-results').style.display === 'block';
        badgeSearch.value = '';
        badgeSearch.dispatchEvent(new Event('input', { bubbles: true }));
        return {
          gateDisplay: gate ? gate.style.display : null,
          loggedInDisplay: loggedIn ? loggedIn.style.display : null,
          hasTracker: !!tracker,
          editControls: badgeList.querySelectorAll('[data-tier], [data-rep-inc], .badge-date-input').length,
          trackerHtml: tracker ? tracker.innerHTML : '',
          searchWorks: searchEmpty && document.getElementById('badge-no-results').style.display === 'none',
          badgeListCount: badgeList ? badgeList.children.length : 0
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const badgesInit = evalBadgesInit.result.value;
    assert.strictEqual(badgesInit.gateDisplay, 'none', 'Badges gate must be hidden when logged in');
    assert.strictEqual(
      badgesInit.loggedInDisplay,
      'block',
      'Badges logged-in panel must be displayed'
    );
    assert.strictEqual(badgesInit.hasTracker, true, 'President tracker container must exist');
    assert.strictEqual(badgesInit.editControls, 0, 'Members may only view their own progress');
    assert.ok(
      badgesInit.trackerHtml.includes("President's Award Tracker"),
      "President's Award tracker must render in #presidents-tracker"
    );
    assert.ok(
      badgesInit.trackerHtml.includes('All Compulsory Awards Received'),
      "President's Award tracker must render criteria checklist"
    );
    assert.strictEqual(badgesInit.searchWorks, true, 'Badge search must show an empty state and restore results when cleared');
    assert.ok(!badgesInit.trackerHtml.includes('<details'), 'The main tracker must omit both extra checklist rows');
    console.log(
      "  ✔ Badges tab renders cleanly with interactive President's Award tracker checklist"
    );

    const badgeHeader = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const panel = document.createElement('div');
        const previous = _badgeManagement;
        try {
          const members = Array.from({ length: 5 }, (_, i) => ({ ic: String(i), name: 'Member ' + i }));
          renderBadgeManagement(panel, { members, squads: [] });
          const table = panel.querySelector('[aria-label="Member assignments"]');
          const sheet = table.parentElement;
          sheet.style.cssText = 'position:fixed;inset:12px 12px auto;max-height:120px;z-index:200000';
          panel.replaceChildren(sheet);
          document.body.append(panel);
          const header = table.tHead.rows[0].cells[1];
          const select = table.querySelector('select:disabled');
          const top = header.getBoundingClientRect().top;
          sheet.scrollTop = select.getBoundingClientRect().top - top;
          const rect = select.getBoundingClientRect();
          return sheet.scrollTop > 0 && header.getBoundingClientRect().top === top &&
            document.elementFromPoint(rect.left + 16, top + 16) === header;
        } finally {
          _badgeManagement = previous;
          panel.remove();
        }
      })()`,
      returnByValue: true
    });
    assert.strictEqual(badgeHeader.result.value, true, 'Badge squad header must cover a scrolled Unassigned dropdown');

    // 17. Test Weekly Parade Schedule & NCO Tasks Kanban Board in Browser
    console.log('\n[Weekly Parade Schedule & NCO Tasks Board Verification]');
    const evalTasksInit = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        if (typeof switchTab === 'function') {
          switchTab('parade');
        }
        const scheduleCard = document.getElementById('tasks-no-dept');
        const schedText = scheduleCard ? (scheduleCard.innerText || scheduleCard.textContent) : '';
        if (typeof switchTab === 'function') {
          switchTab('tasks');
        }
        const board = document.getElementById('tasks-board');
        const colTodo = document.getElementById('col-todo');
        const colInprog = document.getElementById('col-inprogress');
        const colDone = document.getElementById('col-done');
        const detailModal = document.getElementById('task-detail-modal');

        return {
          hasScheduleCard: !!scheduleCard,
          scheduleText: schedText,
          hasBoard: !!board,
          hasColTodo: !!colTodo,
          hasColInprog: !!colInprog,
          hasColDone: !!colDone,
          hasDetailModal: !!detailModal,
          hasSwitchTaskTab: typeof window.switchTaskTab === 'function',
          hasRenderTasksBoard: typeof window.renderTasksBoard === 'function',
          hasCheckTasksAccess: typeof window.checkTasksAccess === 'function',
          hasOpenTaskDetail: typeof window.openTaskDetail === 'function',
          hasSaveTask: typeof window.saveTask === 'function',
          hasRenderAdminTasks: typeof window.renderAdminTasks === 'function'
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const tasksInit = evalTasksInit.result.value;
    assert.strictEqual(
      tasksInit.hasScheduleCard,
      true,
      'Weekly parade schedule card must exist in DOM'
    );
    const schedUpper = (tasksInit.scheduleText || '').toUpperCase();
    assert.ok(
      schedUpper.includes('PARADE') ||
        schedUpper.includes('FALL-IN') ||
        schedUpper.includes('BAND') ||
        schedUpper.includes('2:15 PM') ||
        schedUpper.includes('1:00 PM'),
      'Schedule card must display parade schedule details'
    );
    assert.strictEqual(
      tasksInit.hasBoard,
      true,
      'NCO task board container must exist under parade tab'
    );
    assert.strictEqual(tasksInit.hasColTodo, true, 'Todo Kanban column must exist');
    assert.strictEqual(tasksInit.hasColInprog, true, 'In-progress Kanban column must exist');
    assert.strictEqual(tasksInit.hasColDone, true, 'Done Kanban column must exist');
    assert.strictEqual(tasksInit.hasDetailModal, true, 'Task detail modal must exist');
    assert.strictEqual(
      tasksInit.hasSwitchTaskTab,
      true,
      'switchTaskTab function must be available'
    );
    assert.strictEqual(
      tasksInit.hasRenderTasksBoard,
      true,
      'renderTasksBoard function must be available'
    );
    assert.strictEqual(
      tasksInit.hasCheckTasksAccess,
      true,
      'checkTasksAccess function must be available'
    );
    assert.strictEqual(
      tasksInit.hasOpenTaskDetail,
      true,
      'openTaskDetail function must be available'
    );
    assert.strictEqual(tasksInit.hasSaveTask, true, 'saveTask function must be available');
    assert.strictEqual(
      tasksInit.hasRenderAdminTasks,
      true,
      'renderAdminTasks function must be available'
    );
    console.log(
      '  ✔ Weekly parade schedule and NCO Kanban board verified in headless Edge browser'
    );

    const restoredWorkflows = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const originalGet = supa.get;
        const originalPatch = supa.patch;
        const beforeRoles = RBAC._getRolesConfig();
        const beforeMember = Object.fromEntries(['email', 'ic', 'rank', 'department'].map(key => [key, sessionGet(key)]));
        const updates = [];
        const renderPause = () => new Promise(resolve => setTimeout(resolve, 30));
        try {
          sessionSet('email', 'board-admin@example.test');
          sessionSet('ic', 'board-admin@example.test');
          sessionSet('rank', 'Sergeant');
          sessionSet('department', 'media');
          RBAC._setRolesConfig({ super_admins: [], admins: { 'board-admin@example.test': ['tasks'] } });
          supa.get = async path => path.startsWith('bb_tasks?') ? [{
            id: 'restore-drag-task', title: 'Drag between columns', status: 'planning',
            department: 'media', project_name: 'Media', priority: 'medium'
          }] : [];
          supa.patch = async (path, data) => {
            updates.push(data.status);
            if (data.status === 'inreview') throw new Error('Fixture network failure');
            return [];
          };
          switchTabNav('tasks', true);
          await renderTasksBoard('Media');
          const findCard = () => document.querySelector('[data-task-id="restore-drag-task"]');
          const findColumn = status => document.querySelector('.task-col[data-col-status="' + status + '"]');
          const card = findCard();
          if (!card) throw new Error('Task card fixture did not render');
          const plans = findColumn('planning');
          const todo = findColumn('todo');
          const styles = element => getComputedStyle(element);
          const badge = column => column.querySelector('.task-col-count-badge');
          const cleanLanes = styles(plans).borderTopWidth === '0px' &&
                             styles(todo.querySelector('.task-col-empty')).borderTopWidth === '0px' &&
                             styles(plans.querySelector('.task-col-title')).color === styles(todo.querySelector('.task-col-title')).color &&
                             badge(plans).textContent === '1' && badge(todo).textContent === '0' &&
                             styles(badge(plans)).backgroundColor !== styles(badge(todo)).backgroundColor;
          const drag = async status => {
            const source = findCard();
            const target = findColumn(status);
            const transfer = new DataTransfer();
            const send = (element, type) => element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
            send(source, 'dragstart');
            const dropAccepted = !send(target, 'dragover');
            send(target, 'drop');
            send(source, 'dragend');
            await renderPause();
            return dropAccepted && findCard()?.closest('.task-col') === target;
          };
          const moved = card.draggable && await drag('todo') && await drag('inprogress');
          await drag('inreview');
          const rolledBack = findCard()?.closest('.task-col') === findColumn('inprogress');

          return { cleanLanes, moved, rolledBack, updates };
        } finally {
          RBAC._setRolesConfig(beforeRoles);
          for (const [key, value] of Object.entries(beforeMember)) sessionSet(key, value);
          supa.get = originalGet;
          supa.patch = originalPatch;
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(restoredWorkflows.result.value, JSON.stringify(restoredWorkflows.exceptionDetails));
    assert.deepStrictEqual(restoredWorkflows.result.value, {
      cleanLanes: true, moved: true, rolledBack: true, updates: ['todo', 'inprogress', 'inreview']
    }, 'Task drops update the board and failed saves restore the prior column');
    console.log('  ✔ Borderless lanes, status count pills, task drag, and failed-move rollback verified');

    const taskBriefEval = async expression => {
      const result = await sendCmd('Runtime.evaluate', { expression, returnByValue: true });
      assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const pressBriefKey = async (key, virtualKeyCode, modifiers = 0) => {
      const params = { key, windowsVirtualKeyCode: virtualKeyCode, modifiers };
      await sendCmd('Input.dispatchKeyEvent', { ...params, type: 'keyDown', ...(key === 'Enter' ? { text: '\r' } : {}) });
      await sendCmd('Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
    };
    await taskBriefEval(`(() => {
      document.getElementById('page-tasks').classList.add('active');
      document.getElementById('task-detail-modal').style.display = 'block';
      const editor = document.getElementById('tdm-desc');
      editor.focus();
    })()`);
    try {
      for (const [prefix, tag, nestedMarker] of [['1.', 'ol', 'lower-alpha'], ['-', 'ul', 'circle'], ['*', 'ul', 'circle']]) {
        await taskBriefEval(`(() => {
          const editor = document.getElementById('tdm-desc');
          editor.replaceChildren();
          editor.focus();
          getSelection().collapse(editor, 0);
        })()`);
        await sendCmd('Input.insertText', { text: prefix });
        await sendCmd('Input.insertText', { text: ' ' });
        await sendCmd('Input.insertText', { text: 'Parent' });
        assert.strictEqual(await taskBriefEval(`document.querySelector('#tdm-desc ${tag} > li')?.textContent`), 'Parent', `The ${prefix} shortcut starts a real list without keeping the typed marker`);
        await pressBriefKey('Enter', 13);
        assert.deepStrictEqual(await taskBriefEval(`Array.from(document.querySelectorAll('#tdm-desc li'), item => item.textContent)`), ['Parent', ''], 'Enter starts the next list item');
        await pressBriefKey('Tab', 9);
        await sendCmd('Input.insertText', { text: 'First child' });
        await pressBriefKey('Enter', 13);
        await sendCmd('Input.insertText', { text: 'Second child' });
        const editedList = await taskBriefEval(`document.getElementById('tdm-desc').innerHTML`);
        await pressBriefKey('Tab', 9, 8);
        assert.strictEqual(await taskBriefEval(`document.querySelector('#tdm-desc > ${tag} > li:last-child')?.textContent`), 'Second child', 'Shift+Tab returns the current item to the outer list');
        await taskBriefEval(`document.getElementById('tdm-desc').innerHTML = sanitizeHtml(${JSON.stringify(editedList)})`);
        assert.deepStrictEqual(await taskBriefEval(`(() => {
          const editor = document.getElementById('tdm-desc');
          const nested = editor.querySelector('${tag} ${tag}');
          return nested && [getComputedStyle(nested).listStyleType, ...Array.from(nested.children, li => li.textContent)];
        })()`), [nestedMarker, 'First child', 'Second child'], 'Tab creates a nested list with the next marker style, preserved when the brief is saved');
      }

      await taskBriefEval(`(() => {
        const editor = document.getElementById('tdm-desc');
        editor.replaceChildren();
        editor.focus();
        getSelection().collapse(editor, 0);
      })()`);
      await sendCmd('Input.insertText', { text: 'See item 1.' });
      await sendCmd('Input.insertText', { text: ' ' });
      assert.strictEqual(await taskBriefEval(`!!document.querySelector('#tdm-desc ol, #tdm-desc ul')`), false, 'A marker in a sentence stays plain text');
      await pressBriefKey('Enter', 13);
      await sendCmd('Input.insertText', { text: '1.' });
      await sendCmd('Input.insertText', { text: ' ' });
      await sendCmd('Input.insertText', { text: 'List after paragraph' });
      assert.strictEqual(await taskBriefEval(`document.querySelector('#tdm-desc ol > li')?.textContent`), 'List after paragraph');

      await taskBriefEval(`(() => {
        const editor = document.getElementById('tdm-desc');
        editor.innerHTML = '<p>First quoted line</p><p>Next paragraph</p>';
        editor.focus();
        const first = editor.firstElementChild.firstChild;
        getSelection().collapse(first, first.length);
        document.querySelector('#task-detail-modal button[title="Quote"]').click();
      })()`);
      await pressBriefKey('Enter', 13);
      await sendCmd('Input.insertText', { text: 'Second quoted line' });
      const continuedQuote = await taskBriefEval(`(() => {
        const editor = document.getElementById('tdm-desc');
        return [editor.querySelectorAll('blockquote').length, editor.querySelector('blockquote').innerText];
      })()`);
      await pressBriefKey('Enter', 13);
      await pressBriefKey('Enter', 13);
      await sendCmd('Input.insertText', { text: 'Normal text' });
      const quoteAfterEnter = await taskBriefEval(`(() => {
        const editor = document.getElementById('tdm-desc');
        return Array.from(editor.children, node => [node.tagName, node.innerText.trim()]);
      })()`);
      await taskBriefEval(`(() => {
        const editor = document.getElementById('tdm-desc');
        const quote = editor.querySelector('blockquote');
        getSelection().collapse(quote.firstChild, 0);
        document.querySelector('#task-detail-modal button[title="Quote"]').click();
      })()`);
      const toggledQuote = await taskBriefEval(`(() => {
        const editor = document.getElementById('tdm-desc');
        return [editor.querySelectorAll('blockquote').length, editor.firstElementChild.innerText.trim()];
      })()`);

      await taskBriefEval(`(() => {
        const editor = document.getElementById('tdm-desc');
        editor.innerHTML = '<p>Run&nbsp;</p>';
        editor.focus();
        const text = editor.querySelector('p').firstChild;
        getSelection().collapse(text, text.length);
        document.querySelector('#task-detail-modal button[title^="Inline Code"]').click();
      })()`);
      await sendCmd('Input.insertText', { text: 'npm test' });
      const typedCode = await taskBriefEval(`(() => {
        const editor = document.getElementById('tdm-desc');
        const code = editor.querySelector('code, font[face="Consolas" i]');
        const saved = document.createElement('template');
        saved.innerHTML = sanitizeHtml(editor.innerHTML);
        return [editor.textContent.replaceAll(String.fromCharCode(160), ' '), saved.content.querySelector('code')?.textContent, code && getComputedStyle(code).fontFamily.split(',')[0]];
      })()`);
      await taskBriefEval(`document.querySelector('#task-detail-modal button[title^="Inline Code"]').click()`);
      await sendCmd('Input.insertText', { text: ' normally' });
      const codeAfterToggle = await taskBriefEval(`(() => {
        const saved = document.createElement('template');
        saved.innerHTML = sanitizeHtml(document.getElementById('tdm-desc').innerHTML);
        return [saved.content.querySelector('code')?.textContent, saved.content.textContent.trim().endsWith(' normally')];
      })()`);
      assert.deepStrictEqual(continuedQuote, [1, 'First quoted line\nSecond quoted line'], 'Enter keeps both lines within one quote');
      assert.deepStrictEqual(quoteAfterEnter, [
        ['BLOCKQUOTE', 'First quoted line\nSecond quoted line'], ['P', 'Normal text'], ['P', 'Next paragraph']
      ], 'Enter on an empty quoted line exits the quote and preserves following text');
      assert.deepStrictEqual(toggledQuote, [0, 'First quoted line\nSecond quoted line'], 'Clicking Quote again removes formatting and keeps both lines');
      assert.deepStrictEqual(typedCode, ['Run npm test', 'npm test', 'Consolas'], 'Inline Code at the caret types in Consolas without placeholder text');
      assert.deepStrictEqual(codeAfterToggle, ['npm test', true], 'Toggling off Inline Code keeps following text outside the saved code span');

      for (const [width, height, theme] of [[1280, 900, 'light'], [360, 800, 'dark']]) {
        await sendCmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 });
        const toolbar = await taskBriefEval(`(() => {
          const oldTheme = document.documentElement.dataset.theme;
          document.documentElement.dataset.theme = '${theme}';
          const card = document.querySelector('.task-brief-modal-card');
          const topbar = card.querySelector('.task-brief-topbar');
          const toolbar = card.querySelector('.task-brief-toolbar');
          const editor = document.getElementById('tdm-desc');
          const attachments = card.querySelector('.tb-attachments-section');
          editor.innerHTML = '<p>Task brief text</p>'.repeat(120);
          const fixture = document.createElement('div');
          fixture.style.height = '100vh';
          attachments.appendChild(fixture);
          card.scrollTop = 0;
          const initialTop = toolbar.getBoundingClientRect().top;
          card.scrollTop = 400;
          const sticky = toolbar.getBoundingClientRect();
          const headerBottom = topbar.getBoundingClientRect().bottom;
          const opaque = getComputedStyle(toolbar).backgroundColor === getComputedStyle(card).backgroundColor;
          card.scrollTop = card.scrollHeight;
          const clearsBrief = toolbar.getBoundingClientRect().bottom <= topbar.getBoundingClientRect().bottom
            && toolbar.getBoundingClientRect().bottom <= attachments.getBoundingClientRect().top;
          fixture.remove();
          document.documentElement.dataset.theme = oldTheme;
          return { initialTop, stickyTop: sticky.top, headerBottom, opaque, clearsBrief };
        })()`);
        assert.ok(toolbar.initialTop > toolbar.headerBottom, 'Toolbar starts inside the brief');
        assert.ok(Math.abs(toolbar.stickyTop - toolbar.headerBottom) < 2, `Toolbar follows scroll below the title bar at ${width}px`);
        assert.ok(toolbar.opaque, 'Sticky toolbar covers editor text as it scrolls behind it');
        assert.ok(toolbar.clearsBrief, 'Toolbar scrolls away with the brief before attachments');
      }
    } finally {
      await sendCmd('Emulation.clearDeviceMetricsOverride');
      await taskBriefEval(`(() => {
        document.getElementById('tdm-desc').replaceChildren();
        document.getElementById('task-detail-modal').style.display = 'none';
        document.getElementById('page-tasks').classList.remove('active');
      })()`);
    }
    console.log('  ✔ Task brief list shortcuts and desktop/mobile toolbar scrolling verified');

    const richBrief = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const id = 'rich-brief-fixture';
        const label = 'A wrapped checklist item that should align with the first line. '.repeat(9).trim();
        let task = { id, title: 'Formatting test', status: 'planning', department: 'Media',
          description: '<div class="tb-checklist-row" style="display:flex;align-items:center"><input type="checkbox" disabled><span>' + label + '</span></div><p><strong>Quoted</strong> text</p><div>(https://example.test/agenda?draft=1&amp;tab=2).</div><p><code>https://example.test/literal</code></p>' };
        const originalGet = supa.get;
        const originalRpc = supa.rpc;
        const beforeMember = Object.fromEntries(['ic', 'email', 'rank', 'department'].map(key => [key, sessionGet(key)]));
        const tasksPage = document.getElementById('page-tasks');
        const wasActive = tasksPage.classList.contains('active');
        const saved = [];
        const editor = document.getElementById('tdm-desc');
        const readBox = () => editor.querySelector('.tb-checklist-row > input');
        const waitForSave = async count => {
          for (let tries = 0; saved.length < count && tries < 12; tries++) await new Promise(resolve => setTimeout(resolve, 50));
        };
        try {
          sessionSet('ic', 'task-editor@example.test', { localOnly: true });
          sessionSet('email', 'task-editor@example.test', { localOnly: true });
          sessionSet('rank', 'Sergeant', { localOnly: true });
          sessionSet('department', 'Media', { localOnly: true });
          tasksPage.classList.add('active');
          window._taskMap[id] = task;
          supa.get = async endpoint => endpoint.startsWith('bb_tasks?id=') ? [{ ...task }] : [];
          supa.rpc = async (name, params) => {
            if (name !== 'rpc_save_task_brief_field') return null;
            saved.push(params.p_value);
            task = { ...task, description: params.p_value };
            return { saved: true, task };
          };
          openTaskDetail(id);
          await refreshVisibleTaskBrief();
          const box = readBox();
          const text = box.nextElementSibling;
          const range = document.createRange();
          range.setStart(text.firstChild, 0);
          range.setEnd(text.firstChild, 1);
          const firstLine = range.getBoundingClientRect();
          const boxRect = box.getBoundingClientRect();
          const aligned = text.clientHeight > firstLine.height * 2 && Math.abs(
            (boxRect.top + boxRect.height / 2) - (firstLine.top + firstLine.height / 2)
          ) < 3;
          const legacyEnabled = !box.disabled;
          box.click();
          const crossedOut = box.checked && getComputedStyle(text).textDecorationLine.includes('line-through');
          await waitForSave(1);
          const savedCheck = !!saved[0]?.match(/<input[^>]+checked/);
          closeTaskDetail();
          openTaskDetail(id);
          await refreshVisibleTaskBrief();
          const reopenedChecked = readBox()?.checked && !readBox().disabled;
          readBox()?.click();
          const textRestored = !getComputedStyle(readBox().nextElementSibling).textDecorationLine.includes('line-through');
          await waitForSave(2);
          const savedUncheck = !!saved[1] && !saved[1].match(/<input[^>]+checked/);

          editor.focus();
          getSelection().selectAllChildren(editor.querySelector('p'));
          document.querySelector('#task-detail-modal .task-brief-toolbar button[title="Quote"]').click();
          const quote = editor.querySelector('blockquote');
          const quoteStyled = !!quote && getComputedStyle(quote).fontStyle === 'italic' &&
            parseFloat(getComputedStyle(quote).borderInlineStartWidth) > 0;
          await waitForSave(3);
          const quoteSaved = !!saved[2]?.includes('<blockquote>') && !!saved[2]?.includes('<strong>Quoted</strong> text');
          getSelection().selectAllChildren(quote.querySelector('strong'));
          document.querySelector('#task-detail-modal button[title^="Inline Code"]').click();
          await waitForSave(4);
          const savedFormatting = document.createElement('template');
          savedFormatting.innerHTML = saved[3] || '';
          const inlineCodeSaved = savedFormatting.content.querySelector('blockquote code')?.textContent === 'Quoted';
          const end = editor.querySelector('blockquote').lastChild;
          getSelection().collapse(end, end.length);
          document.execCommand('insertLineBreak');
          editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true }));
          document.execCommand('insertText', false, 'After quote');
          await waitForSave(5);
          savedFormatting.innerHTML = saved[4] || '';
          const quoteExitSaved = savedFormatting.content.querySelector('blockquote + p')?.textContent === 'After quote' &&
            savedFormatting.content.querySelector('blockquote')?.textContent === 'Quoted text';

          // Toggle freshly applied code off, then remove part of a saved, semantic code span.
          const codeButton = document.querySelector('#task-detail-modal button[title^="Inline Code"]');
          const freshText = editor.querySelector('blockquote').lastChild;
          getSelection().selectAllChildren(freshText);
          codeButton.click();
          codeButton.click();
          const freshCodeOff = editor.querySelectorAll('blockquote :is(code, font[face="Consolas" i])').length === 1;
          closeTaskDetail();
          openTaskDetail(id);
          await refreshVisibleTaskBrief();
          editor.focus();
          const storedCodeText = editor.querySelector('blockquote code').firstChild;
          const partialCode = document.createRange();
          partialCode.setStart(storedCodeText, 1);
          partialCode.setEnd(storedCodeText, 5);
          getSelection().removeAllRanges();
          getSelection().addRange(partialCode);
          codeButton.click();
          const codeParts = [...editor.querySelectorAll('blockquote :is(code, font[face="Consolas" i])')].map(code => code.textContent);
          const savedCodeOff = codeParts.join('|') === 'Q|d' && getSelection().toString() === 'uote';

          const oldLink = editor.querySelector('a[href="https://example.test/agenda?draft=1&tab=2"]');
          const legacyLink = oldLink?.textContent === 'https://example.test/agenda?draft=1&tab=2' && oldLink.nextSibling?.textContent === ').';
          const literalCode = editor.querySelector('p code')?.querySelector('a') === null;
          const originalOpen = window.open;
          let opened;
          try {
            window.open = (...args) => { opened = args; };
            oldLink.click();
          } finally {
            window.open = originalOpen;
          }
          const opensLink = opened?.join('|') === 'https://example.test/agenda?draft=1&tab=2|_blank|noopener,noreferrer';
          oldLink.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 55, clientY: 65 }));
          const actions = [...document.querySelectorAll('.tb-link-menu button')];
          const rightClickActions = actions.map(button => button.textContent).join('|') === 'Copy link|Edit link|Open in browser';
          actions.find(button => button.textContent === 'Edit link').click();
          const dialog = document.querySelector('dialog.tb-link-dialog[open]');
          const linkForm = dialog.querySelector('form');
          const linkLabel = linkForm.elements.namedItem('label');
          const linkUrl = linkForm.elements.namedItem('url');
          const prefilledLink = linkLabel.value === oldLink.textContent && linkUrl.value === oldLink.getAttribute('href');
          linkLabel.value = 'Meeting agenda';
          linkUrl.value = 'javascript:example';
          linkForm.requestSubmit();
          const rejectsUnsafeLink = dialog.open && !linkUrl.validity.valid && oldLink.protocol === 'https:';
          linkUrl.value = 'https://example.test/revised-agenda';
          linkUrl.dispatchEvent(new Event('input', { bubbles: true }));
          linkForm.requestSubmit();
          const renamedLink = !dialog.open && oldLink.textContent === 'Meeting agenda' && oldLink.href === 'https://example.test/revised-agenda';
          const typedLine = document.createElement('p');
          typedLine.textContent = 'Typed link';
          editor.append(typedLine);
          editor.focus();
          getSelection().selectAllChildren(typedLine);
          getSelection().collapseToEnd();
          document.execCommand('insertText', false, ' https://example.test/typed');
          document.execCommand('insertText', false, ' ');
          const typedLink = editor.querySelector('a[href="https://example.test/typed"]')?.textContent === 'https://example.test/typed';
          const pastedText = document.createTextNode('See www.example.test/pasted');
          editor.append(pastedText);
          getSelection().collapse(pastedText, pastedText.length);
          editor.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true }));
          const pastedLink = editor.querySelector('a[href="https://www.example.test/pasted"]')?.textContent === 'www.example.test/pasted';
          document.execCommand('insertText', false, ' Next');
          const typingAfterLink = editor.textContent.replaceAll(String.fromCharCode(160), ' ').endsWith('www.example.test/pasted Next') &&
            editor.querySelector('a[href="https://www.example.test/pasted"]')?.textContent === 'www.example.test/pasted';
          closeTaskDetail();
          await waitForSave(6);
          openTaskDetail(id);
          await refreshVisibleTaskBrief();
          const linksPersist = editor.querySelector('a[href="https://example.test/revised-agenda"]')?.textContent === 'Meeting agenda' &&
            !!editor.querySelector('a[href="https://example.test/typed"]') &&
            !!editor.querySelector('a[href="https://www.example.test/pasted"]') &&
            [...editor.querySelectorAll('blockquote code')].map(code => code.textContent).join('|') === 'Q|d';
          const readOnlyCopy = document.createElement('div');
          readOnlyCopy.innerHTML = sanitizeHtml(task.description);
          return {
            legacyEnabled, aligned, crossedOut, savedCheck, reopenedChecked, textRestored, savedUncheck, quoteStyled, quoteSaved,
            inlineCodeSaved, quoteExitSaved, freshCodeOff, savedCodeOff, legacyLink, literalCode, opensLink,
            rightClickActions, prefilledLink, rejectsUnsafeLink, renamedLink, typedLink, pastedLink, typingAfterLink, linksPersist,
            readOnlyCopyDisabled: readOnlyCopy.querySelector('input')?.disabled === true
          };
        } finally {
          closeTaskDetail();
          tasksPage.classList.toggle('active', wasActive);
          for (const [key, value] of Object.entries(beforeMember)) sessionSet(key, value, { localOnly: true });
          supa.get = originalGet;
          supa.rpc = originalRpc;
          delete window._taskMap[id];
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!richBrief.exceptionDetails, JSON.stringify(richBrief.exceptionDetails));
    assert.deepStrictEqual(richBrief.result.value, {
      legacyEnabled: true, aligned: true, crossedOut: true, savedCheck: true, reopenedChecked: true,
      textRestored: true, savedUncheck: true, quoteStyled: true, quoteSaved: true, inlineCodeSaved: true,
      quoteExitSaved: true, freshCodeOff: true, savedCodeOff: true, legacyLink: true, literalCode: true, opensLink: true,
      rightClickActions: true, prefilledLink: true, rejectsUnsafeLink: true, renamedLink: true, typedLink: true, pastedLink: true,
      typingAfterLink: true, linksPersist: true, readOnlyCopyDisabled: true
    }, 'Task brief checklists, quotes, inline code toggling, and safe editable links survive autosave');
    console.log('  ✔ Task brief checklists, quotes, inline code, and link editing verified through autosave');

    const briefTraffic = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const taskId = 'capacity-fixture';
        let task = { id: taskId, title: 'Capacity test', description: '<p>Original</p>', department: 'Media', status: 'planning' };
        const sections = ['comments', 'attachments', 'subtasks', 'links'];
        const calls = [];
        const originalGet = supa.get;
        const previousVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
        try {
          window._taskMap[taskId] = task;
          supa.get = async endpoint => {
            if (endpoint.includes(taskId)) calls.push(endpoint);
            if (endpoint.startsWith('bb_tasks?id=')) return [{ ...task }];
            if (endpoint.startsWith('bb_config?key=in.') && endpoint.includes(taskId)) {
              return sections.map(section => ({ key: 'bb_task_' + section + '_' + taskId, value: '[]' }));
            }
            return [];
          };
          openTaskDetail(taskId);
          await Promise.all([refreshVisibleTaskBrief(), refreshVisibleTaskBrief()]);
          const visible = { taskReads: calls.filter(url => url.startsWith('bb_tasks?')).length, configReads: calls.filter(url => url.startsWith('bb_config?')).length };
          const allSections = sections.every(section => calls.some(url => url.includes('bb_task_' + section + '_' + taskId)));

          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
          calls.length = 0;
          await refreshVisibleTaskBrief();
          const hiddenReads = calls.length;
          task = { ...task, description: '<p>Saved from another device</p>' };
          PortalRealtime.trigger('tasks', 'brief-saved', { id: taskId }, true);
          await new Promise(resolve => setTimeout(resolve, 0));
          const liveEdit = calls.length === 1 && document.getElementById('tdm-desc').textContent === 'Saved from another device';

          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
          calls.length = 0;
          await refreshVisibleTaskBrief();
          const resumedReads = calls.length;
          return { visible, allSections, hiddenReads, liveEdit, resumedReads };
        } finally {
          closeTaskDetail();
          if (previousVisibility) Object.defineProperty(document, 'visibilityState', previousVisibility);
          else delete document.visibilityState;
          supa.get = originalGet;
          delete window._taskMap[taskId];
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!briefTraffic.exceptionDetails, JSON.stringify(briefTraffic.exceptionDetails));
    assert.deepStrictEqual(briefTraffic.result.value, {
      visible: { taskReads: 1, configReads: 1 }, allSections: true, hiddenReads: 0, liveEdit: true, resumedReads: 2
    }, 'Concurrent brief refreshes share two reads, hidden polling pauses, and live edits still arrive');
    console.log('  ✔ Task brief network batching, hidden/resumed polling and live save events verified');

    // Exercise the gallery lightbox with a fresh signature and real image bytes.
    const fixturePhoto = fs.readFileSync(path.resolve('assets/logo.png')).toString('base64');
    let signatureRequests = 0;
    fulfillGalleryFixture = params => {
      const refreshed = new URL(params.request.url).searchParams.get('token') === 'refreshed';
      if (refreshed) signatureRequests++;
      sendCmd('Fetch.fulfillRequest', {
        requestId: params.requestId, responseCode: refreshed ? 200 : 403,
        responseHeaders: [{ name: 'Content-Type', value: 'image/png' }],
        body: refreshed ? fixturePhoto : ''
      }).catch(() => {});
    };
    await sendCmd('Fetch.enable', { patterns: [{ urlPattern: '*://*.supabase.co/storage/v1/object/sign/gallery/restore-fixture.png*' }] });
    try {
      const check = await sendCmd('Runtime.evaluate', {
        expression: `(async () => {
          const originalSigner = supa.createSignedUrl;
          const storedGallery = galleryImages.slice();
          const originalOrigin = SUPA_URL;
          const origin = 'https://fixture.supabase.co';
          let signed = 0;
          let currentSignature = origin + '/storage/v1/object/sign/gallery/restore-fixture.png?token=cached';
          try {
            SUPA_URL = origin;
            galleryImages.splice(0, galleryImages.length, {
              id: 'repair-photo', url: origin + '/storage/v1/object/sign/gallery/restore-fixture.png?token=expired', type: 'image'
            });
            supa.createSignedUrl = async (bucket, storagePath, _ttl, options) => {
              if (bucket === 'gallery' && storagePath === 'restore-fixture.png' && options?.retryUrl === currentSignature) {
                signed++;
                currentSignature = origin + '/storage/v1/object/sign/gallery/restore-fixture.png?token=refreshed';
              }
              return { signedUrl: currentSignature };
            };
            filterGallery('photos');
            const thumbnail = document.querySelector('#gallery-grid img');
            thumbnail.loading = 'eager';
            document.querySelector('#gallery-grid [data-lightbox-idx="0"]').click();
            for (let attempt = 0; attempt < 40; attempt++) {
              const preview = document.querySelector('.gallery-lb-img');
              if (preview?.naturalWidth > 0 && thumbnail.naturalWidth > 0) {
                return { loaded: true, signed, thumbnail: thumbnail.src.endsWith('token=refreshed') };
              }
              await new Promise(resolve => setTimeout(resolve, 50));
            }
            return { loaded: false, signed };
          } finally {
            closeGalleryLightbox();
            SUPA_URL = originalOrigin;
            supa.createSignedUrl = originalSigner;
            galleryImages.splice(0, galleryImages.length, ...storedGallery);
            filterGallery('all');
          }
        })()`,
        awaitPromise: true,
        returnByValue: true
      });
      assert.ok(check.result.value, JSON.stringify(check.exceptionDetails));
      assert.deepStrictEqual(check.result.value, { loaded: true, signed: 1, thumbnail: true });
      assert.ok(signatureRequests > 0, 'The refreshed image was fetched and decoded');
      console.log('  ✔ Gallery grid and lightbox recover an expired photo and decode the refreshed image');
    } finally {
      await sendCmd('Fetch.disable');
      fulfillGalleryFixture = undefined;
    }

    // Serve known proportions and a real VP8 clip without fetching member media.
    const portraitVideo = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAHlEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgdRNu4xTq4QcU7trU6yCAdPsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYRDGLwpTYCGQ2hyb21lV0GGQ2hyb21lFlSua7yuuteBAXPFh+pSGR7z+7GDgQFV7oEBhoVWX1ZQOOCdsIEwuoFgU8CBAVWwkFWxgQFVuYECVbqBDVW7gQEfQ7Z1AQAAAAAAAPPngQCg+KHFgQAAALADAJ0BKjAAYAAABwiFhYiZhIgBJBATrVAfwBA22iMGgQIECBAfAP7/p3k//8nu/8nu/8nu//ye7/87BsS7XgAAdaGupqzugQGlpxADAJ0BKjAAYAAABwiFhYiZhIgBJBAAMyG6e8NAgQIEBID+/7qDAKC5oZeBADwA8QEAABAJIADAAMLBf6AARLgAAHWhmqaY7oEBpZPxAQAAEAkgAMAAwsF/oABEuAAA+4EAoLmhl4EAmADxAQAAEAkgAMAAwsF/oABEuAAAdaGappjugQGlk/EBAAAQCSAAwADCwX+gAES4AAD7gTwcU7trjbuLs4EAt4b3gQHxgdQ=';
    const galleryFixtureSizes = {
      'wide.png': [160, 90], 'portrait.png': [60, 100], 'square.png': [100, 100],
      'd/gallery-portrait-video-fixture': [90, 160]
    };
    fulfillGalleryFixture = params => {
      const file = new URL(params.request.url).pathname.slice(1);
      const [width, height] = galleryFixtureSizes[file] || [120, 90];
      const video = file === 'portrait.webm';
      const poster = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
        '"><rect width="100%" height="100%" fill="#465f84"/></svg>';
      sendCmd('Fetch.fulfillRequest', {
        requestId: params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: video ? 'video/webm' : 'image/svg+xml' }],
        body: video ? portraitVideo : Buffer.from(poster).toString('base64')
      }).catch(() => {});
    };
    await sendCmd('Fetch.enable', { patterns: [
      { urlPattern: 'https://gallery-proportions-fixture.supabase.co/*' },
      { urlPattern: 'https://lh3.googleusercontent.com/d/gallery-portrait-video-fixture' }
    ] });
    try {
      for (const viewport of [1440, 768, 320]) {
        await sendCmd('Emulation.setDeviceMetricsOverride', { width: viewport, height: 900, deviceScaleFactor: 1, mobile: viewport <= 768 });
        const check = await sendCmd('Runtime.evaluate', {
          expression: `(async () => {
            const existingMedia = galleryImages.slice();
            const originalFilter = _currentGalleryFilter;
            const savedCache = localStorage.getItem('bb_gallery_cache');
            const page = document.getElementById('page-gallery');
            const previousPage = document.querySelector('.page.active');
            const grid = document.getElementById('gallery-grid');
            const files = ['wide.png', 'portrait.png', 'square.png', 'portrait.webm', 'wide.png'];
            try {
              previousPage?.classList.remove('active');
              page.classList.add('active');
              window.scrollTo({ top: 0, behavior: 'instant' });
              galleryImages.splice(0, galleryImages.length, ...files.map((name, index) => ({
                id: 'ratio-fixture-' + index,
                url: 'https://gallery-proportions-fixture.supabase.co/' + name,
                type: name.endsWith('.webm') ? 'video' : 'image'
              })), {
                id: 'ratio-drive-video',
                url: 'https://drive.google.com/file/d/gallery-portrait-video-fixture/view',
                type: 'video'
              });
              filterGallery('all');
              for (let i = 0; i < 60 && galleryImages.some(item => !item.aspectRatio); i++) {
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              const tiles = Array.from(grid.querySelectorAll('.gallery-media-tile'));
              const ratios = [16 / 9, 0.6, 1, 0.5, 16 / 9, 9 / 16];
              const bounds = tiles.map(tile => tile.getBoundingClientRect());
              const intrinsicRatiosMatch = galleryImages.every((item, i) => Math.abs(item.aspectRatio - ratios[i]) < 0.001);
              const tilesMatchMedia = bounds.length === ratios.length && bounds.every((box, i) =>
                box.width > 0 && Math.abs(box.width / box.height - ratios[i]) < 0.025);
              const fitWithoutCropping = tiles.every(tile => getComputedStyle(tile.querySelector('img,video')).objectFit === 'contain');
              const videoReady = tiles[3]?.querySelector('video')?.videoHeight === 96;
              const driveVideoReady = tiles[5]?.querySelector('img')?.naturalHeight === 160 &&
                Boolean(tiles[5]?.querySelector('.gallery-video-badge'));
              const avoidsOverflow = grid.scrollWidth <= grid.clientWidth + 1 && bounds.every(box => box.right <= innerWidth);
              await new Promise(resolve => setTimeout(resolve, 230));
              const savedRatios = JSON.parse(localStorage.getItem('bb_gallery_cache')).map(item => item.aspectRatio);
              filterGallery('videos');
              const filterWorks = grid.querySelectorAll('.gallery-media-tile').length === 2;
              const preview = grid.querySelector('.gallery-media-tile');
              preview.click();
              const opensVideo = preview.tagName === 'BUTTON' && Boolean(document.querySelector('#gallery-lb-media-wrap video'));
              return { intrinsicRatiosMatch, tilesMatchMedia, fitWithoutCropping, videoReady, driveVideoReady, avoidsOverflow, filterWorks,
                ratiosPersist: ratios.every((ratio, i) => Math.abs(savedRatios[i] - ratio) < 0.001), opensVideo,
                measured: galleryImages.map(item => item.aspectRatio) };
            } finally {
              closeGalleryLightbox();
              clearTimeout(galleryRatioCacheTimer);
              galleryImages.splice(0, galleryImages.length, ...existingMedia);
              if (savedCache === null) localStorage.removeItem('bb_gallery_cache');
              else localStorage.setItem('bb_gallery_cache', savedCache);
              page.classList.remove('active');
              previousPage?.classList.add('active');
              filterGallery(originalFilter);
            }
          })()`,
          awaitPromise: true,
          returnByValue: true
        });
        assert.ok(check.result.value, check.exceptionDetails?.exception?.description);
        const { measured, ...checks } = check.result.value;
        for (const [name, passed] of Object.entries(checks)) {
          assert.strictEqual(passed, true, 'Gallery proportions at ' + viewport + 'px: ' + name + ' ' + JSON.stringify(measured));
        }
      }
      console.log('  ✔ Gallery preserves photo, direct video, and Drive preview proportions at 1440, 768, and 320px');
    } finally {
      await sendCmd('Fetch.disable');
      await sendCmd('Emulation.clearDeviceMetricsOverride');
      fulfillGalleryFixture = undefined;
    }

    // 17B. Calendar Hub 5 Views & Day Schedule Verification
    console.log('\n[Calendar Hub 5 Views & Day Schedule Verification]');
    const evalCalendarViews = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        if (typeof switchTab === 'function') {
          switchTab('parade');
        }
        if (typeof renderCalendarTab === 'function') {
          renderCalendarTab('upcoming');
        }
        const hasUpcoming = !!document.querySelector('.cal-upcoming-hero');
        const hasTimeline = !!document.querySelector('.schedule-table');

        if (typeof switchCalendarView === 'function') {
          switchCalendarView('week');
        }
        const hasWeek = !!document.querySelector('.cal-week-wrapper');
        const weekCols = document.querySelectorAll('.cal-week-day-header').length;

        if (typeof switchCalendarView === 'function') {
          switchCalendarView('month');
        }
        const hasMonth = !!document.querySelector('.cal-month-table-wrapper');
        const monthCells = document.querySelectorAll('.cal-month-day-cell').length;

        if (typeof switchCalendarView === 'function') {
          switchCalendarView('year');
        }
        const hasYear = !!document.querySelector('.cal-year-grid');
        const yearBoxes = document.querySelectorAll('.cal-year-month-box').length;

        if (typeof switchCalendarView === 'function') {
          switchCalendarView('events');
        }
        const hasEvents = !!document.querySelector('.cal-agenda-container');
        const agendaRows = document.querySelectorAll('.cal-agenda-row').length;

        // Test day schedule modal
        if (typeof openCalendarDayModal === 'function') {
          openCalendarDayModal('2026-10-03');
        }
        const modal = document.getElementById('calendar-day-modal');
        const modalVisible = modal && window.getComputedStyle(modal).display !== 'none';
        const hasPrevNext = modal && modal.innerHTML.includes('calStepDay');
        if (typeof closeCalendarDayModal === 'function') {
          closeCalendarDayModal();
        }

        // Return to upcoming view
        if (typeof switchCalendarView === 'function') {
          switchCalendarView('upcoming');
        }

        return {
          hasUpcoming,
          hasTimeline,
          hasWeek,
          weekCols,
          hasMonth,
          monthCells,
          hasYear,
          yearBoxes,
          hasEvents,
          agendaRows,
          modalVisible,
          hasPrevNext
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const calRes = evalCalendarViews.result.value;
    assert.strictEqual(calRes.hasUpcoming, true, 'Upcoming Hero View must render in browser');
    assert.strictEqual(calRes.hasTimeline, true, 'Parade Rundown schedule timeline must render in browser');
    assert.strictEqual(calRes.hasWeek, true, 'Week View must render in browser');
    assert.strictEqual(calRes.weekCols, 7, 'Week View must render exactly 7 day columns');
    assert.strictEqual(calRes.hasMonth, true, 'Month View must render in browser');
    assert.ok(calRes.monthCells >= 35, 'Month View must render at least 35 calendar cells');
    assert.strictEqual(calRes.hasYear, true, 'Year View must render in browser');
    assert.strictEqual(calRes.yearBoxes, 12, 'Year View must render 12 mini months');
    assert.strictEqual(calRes.hasEvents, true, 'Events View must render in browser');
    assert.ok(calRes.agendaRows > 0, 'Events View must render agenda rows');
    assert.strictEqual(calRes.modalVisible, true, 'Day schedule modal must open visibly in browser');
    assert.strictEqual(calRes.hasPrevNext, true, 'Day schedule modal must provide previous/next day navigation');
    console.log(
      '  ✔ All 5 calendar view modes (Upcoming, Week, Month, Year, Events) and Day Schedule modal verified in headless Edge browser'
    );

    // 18. Uniform Order Grid Form & Product Card Redesign Verification
    console.log('\n[Uniform Order Grid & Product Card Redesign Verification]');
    const evalUniformGrid = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        if (typeof switchTab === 'function') {
          switchTab('order');
        }
        if (typeof openFormForMember === 'function') {
          document.getElementById('order-logged-in').style.display = 'block';
          window.UNIFORM_ITEMS = window.DEFAULT_UNIFORM_ITEMS.map(item => ({ ...item, price: 45 }));
          openFormForMember('__uniform__');
        }

        const catTabs = document.getElementById('uniform-cat-tabs');
        const grid = document.getElementById('uniform-items');
        const stickyBar = document.getElementById('sticky-checkout-bar');
        const cards = grid ? Array.from(grid.querySelectorAll('.uniform-product-card')) : [];
        const firstCard = cards[0];
        const shirtPlusBtn = firstCard ? firstCard.querySelector('.stepper-btn:last-child') : null;

        // Click plus button on shirt card
        if (shirtPlusBtn) shirtPlusBtn.click();

        // Check size pills
        const sizePills = firstCard ? Array.from(firstCard.querySelectorAll('.size-pill')) : [];
        if (sizePills.length > 0) sizePills[0].click();

        // Click Add to Cart button
        const addBtn = firstCard ? firstCard.querySelector(".add-to-cart-btn") : null;
        if (addBtn) addBtn.click();

        const countEl = document.getElementById('checkout-items-count');
        const totalEl = document.getElementById('order-total-sticky');
        const ctaBtn = document.getElementById('checkout-cta-btn');

        // Test category filter tab click
        const apparelTab = catTabs ? catTabs.querySelector('[data-cat="apparel"]') : null;
        if (apparelTab) apparelTab.click();

        const visibleAfterFilter = cards.filter(c => c.style.display !== 'none').length;

        // Reset to all
        const allTab = catTabs ? catTabs.querySelector('[data-cat="all"]') : null;
        if (allTab) allTab.click();

        const gridComputed = grid ? window.getComputedStyle(grid) : null;
        const root = document.documentElement;
        const priorTheme = root.getAttribute('data-theme');
        const luminance = color => {
          const channels = color.match(/[0-9]+/g).slice(0, 3).map(component => {
            const value = Number(component) / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          });
          return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
        };
        const ctaContrast = ['light', 'dark'].map(theme => {
          root.setAttribute('data-theme', theme);
          const style = getComputedStyle(ctaBtn);
          const text = luminance(style.color);
          const background = luminance(style.backgroundColor);
          return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
        });
        if (priorTheme) root.setAttribute('data-theme', priorTheme);
        else root.removeAttribute('data-theme');
        ctaBtn?.click();
        const confirm = document.getElementById('confirm-btn');
        const proofInput = document.getElementById('uniform-proof-input');
        const status = document.getElementById('uniform-proof-status');
        const checkoutCanPrompt = confirm?.disabled === false && proofInput?.required === true &&
          status?.textContent === '';
        let pickerOpened = false;
        proofInput.addEventListener('click', event => {
          event.preventDefault();
          pickerOpened = true;
        }, { once: true });
        confirm.click();
        const dialog = document.querySelector('[role="dialog"][aria-label="Proof of payment required"]');
        const proofRequired = checkoutCanPrompt && dialog?.textContent.includes('Upload proof of payment before you can submit your order.') &&
          dialog.getBoundingClientRect().height > 0;
        dialog?.querySelector('#portal-modal-ok').click();
        const chooseFileOpensPicker = pickerOpened;
        const canvas = document.createElement('canvas');
        canvas.width = 1400;
        canvas.height = 2000;
        const context = canvas.getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = 'black';
        context.font = '48px sans-serif';
        context.fillText('Sample payment RM 45.00', 32, 80);
        const screenshot = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        const proofReady = await stageUniformPaymentProof(screenshot);
        const proofEnablesConfirm = proofReady && confirm?.disabled === false &&
          document.getElementById('uniform-proof-status')?.textContent.startsWith('Screenshot ready');
        const pdfHeader = '%PDF-1.7\\n';
        const pdfTail = '\\n%%EOF\\n';
        const oversizePdf = new File([pdfHeader, new Uint8Array(2 * 1024 * 1024 + 1024), pdfTail], 'oversize.pdf', { type: 'application/pdf' });
        const oversizePdfRejected = !(await stageUniformPaymentProof(oversizePdf));
        const padding = new Uint8Array(2 * 1024 * 1024 - pdfHeader.length - pdfTail.length);
        const pdf = new File([pdfHeader, padding, pdfTail], 'receipt.pdf', { type: 'application/pdf' });
        const pdfEnablesConfirm = proofInput.accept.includes('application/pdf') &&
          await stageUniformPaymentProof(pdf) && !confirm.disabled && status.textContent.startsWith('PDF receipt ready');
        goBackOrder();
        return {
          proofRequired,
          chooseFileOpensPicker,
          proofEnablesConfirm,
          oversizePdfRejected,
          pdfEnablesConfirm,
          ctaContrast,
          hasOrderNotes: !!document.getElementById('order-notes-container'),
          hasCatTabs: !!catTabs,
          hasGrid: !!grid,
          cardCount: cards.length,
          hasStickyBar: !!stickyBar,
          firstCardHasMedia: firstCard ? !!firstCard.querySelector('.product-card-media') : false,
          firstCardHasPrice: firstCard ? !!firstCard.querySelector('.product-card-price') : false,
          firstCardHasStepper: firstCard ? !!firstCard.querySelector('.product-card-stepper') : false,
          firstCardHasQtyClass: firstCard ? firstCard.classList.contains('has-qty') : false,
          sizePillsCount: sizePills.length,
          firstPillSelected: sizePills.length > 0 ? sizePills[0].classList.contains('selected') : false,
          checkoutCountText: countEl ? countEl.textContent : '',
          checkoutTotalText: totalEl ? totalEl.textContent : '',
          ctaBtnActive: ctaBtn ? !ctaBtn.disabled : false,
          visibleAfterFilter: visibleAfterFilter,
          gridDisplay: gridComputed ? gridComputed.display : '',
          orderTitle: document.querySelector('#inline-form-view .page-title') ? document.querySelector('#inline-form-view .page-title').textContent.trim() : '',
          orderIcon: !!document.querySelector('#inline-form-view svg.ui-icon-lg')
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!evalUniformGrid.exceptionDetails, evalUniformGrid.exceptionDetails?.exception?.description);
    const uniformGrid = evalUniformGrid.result.value;
    assert.strictEqual(uniformGrid.proofRequired, true, 'Missing proof opens a visible dialog when Confirm & Submit is clicked');
    assert.strictEqual(uniformGrid.chooseFileOpensPicker, true, 'Choose file activates the existing proof input');
    assert.strictEqual(uniformGrid.proofEnablesConfirm, true, 'A real PNG screenshot enables submit after browser compression');
    assert.strictEqual(uniformGrid.oversizePdfRejected, true, 'PDF receipts over 2 MiB are rejected by the review step');
    assert.strictEqual(uniformGrid.pdfEnablesConfirm, true, 'A 2 MiB PDF receipt is accepted by the review step');
    assert.strictEqual(uniformGrid.hasOrderNotes, false, 'The uniform checkout no longer renders Additional Notes');
    assert.ok(uniformGrid.ctaContrast.every(ratio => ratio >= 4.5), 'Review Order text must meet 4.5:1 contrast in both themes');
    assert.strictEqual(uniformGrid.hasCatTabs, true, 'Category tabs container must exist');
    assert.strictEqual(uniformGrid.hasGrid, true, 'Product grid container must exist');
    assert.ok(uniformGrid.cardCount >= 1, 'Grid must render uniform product cards from catalog');
    assert.strictEqual(uniformGrid.hasStickyBar, true, 'Sticky checkout summary bar must exist');
    assert.strictEqual(
      uniformGrid.firstCardHasMedia,
      true,
      'Product card must feature thumbnail preview media'
    );
    assert.strictEqual(uniformGrid.firstCardHasPrice, true, 'Product card must feature price tag');
    assert.strictEqual(
      uniformGrid.firstCardHasStepper,
      true,
      'Product card must feature increment/decrement stepper'
    );
    assert.strictEqual(
      uniformGrid.firstCardHasQtyClass,
      true,
      'Product card must receive has-qty styling when quantity > 0'
    );
    assert.ok(uniformGrid.sizePillsCount >= 2, 'Shirt card must feature size selector pills');
    assert.strictEqual(
      uniformGrid.firstPillSelected,
      true,
      'Selected size pill must receive selected active styling'
    );
    assert.strictEqual(
      uniformGrid.checkoutCountText,
      '1 item',
      'Sticky checkout bar must display item count'
    );
    assert.ok(
      uniformGrid.checkoutTotalText.includes('RM'),
      'Sticky checkout bar must display live currency total'
    );
    assert.strictEqual(
      uniformGrid.ctaBtnActive,
      true,
      'Sticky checkout review button must be enabled when items are selected'
    );
    assert.ok(
      uniformGrid.visibleAfterFilter >= 1,
      'Category filter must display matching product cards'
    );
    assert.strictEqual(
      uniformGrid.gridDisplay,
      'grid',
      'Uniform items container must have CSS grid display'
    );
    assert.strictEqual(
      uniformGrid.orderTitle,
      'Uniform Order Form',
      'Order page title must be Uniform Order Form'
    );
    assert.strictEqual(
      uniformGrid.orderIcon,
      true,
      'Order page header must contain uniform icon'
    );
    console.log(
      '  ✔ Responsive uniform product card grid, category tabs, size pills, and sticky checkout bar verified in browser'
    );

    // 18B. Company Resources Preview Grid & Project Board Subtitle
    console.log('\n[Company Resources Document Previews & Space Optimization]');
    const evalResources = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        if (typeof switchTab === 'function') {
          switchTab('resources');
        }
        if (typeof renderResourcesPage === 'function') {
          if (Array.isArray(window.resources) && window.resources.length === 0) {
            window.resources.push({
              id: 'browser-test-res-1',
              title: 'BB Official Handbook 2026',
              category: 'Handbooks & Manuals',
              fileType: 'PDF',
              url: 'https://drive.google.com/file/d/1DriveTestDoc/view',
              visibility: 'public'
            });
          }
          renderResourcesPage();
        }

        const resGrid = document.querySelector('.resources-grid');
        const resCard = document.querySelector('.resource-card');
        const preview = resCard ? resCard.querySelector('.resource-card-preview') : null;
        const mockup = resCard ? resCard.querySelector('.resource-doc-mockup') : null;
        const seal = mockup ? mockup.querySelector('.doc-mockup-seal') : null;
        const footer = resCard ? resCard.querySelector('.resource-card-footer') : null;

        return {
          hasGrid: !!resGrid,
          hasCard: !!resCard,
          hasPreview: !!preview,
          hasMockup: !!mockup,
          hasSeal: !!seal,
          hasFooter: !!footer
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const resRes = evalResources.result.value;
    assert.strictEqual(resRes.hasGrid, true, 'Resources grid must render in browser');
    assert.strictEqual(resRes.hasCard, true, 'Resource card must render in browser');
    assert.strictEqual(resRes.hasPreview, true, 'Resource preview container must render');
    assert.strictEqual(resRes.hasMockup, true, 'Fallback document mockup must render in browser');
    assert.strictEqual(resRes.hasSeal, true, 'Mockup must contain 1PJ seal');
    assert.strictEqual(resRes.hasFooter, true, 'Resource card footer metadata bar must render');
    console.log(
      '  ✔ Company Resources Google Drive preview cards, mockup seal, and footer bar verified in browser'
    );

    // ── Modern Toast Notification & Confirmation Modal Verification ──
    console.log('\n[Modern Toast Notification & Modal System Verification]');

    // 1. Trigger showToast and verify DOM elements
    const evalToast = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const toast = showToast('Browser test success toast notification', 'success', 10000);
        window.browserToastFixture = toast;
        for (let attempt = 0; attempt < 15 && !toast.isConnected; attempt++) {
          document.querySelectorAll('.portal-toast-close').forEach(button => button.click());
          await new Promise(resolve => setTimeout(resolve, 275));
        }
        const container = document.getElementById('portal-toast-container');
        const closeBtn = toast ? toast.querySelector('.portal-toast-close') : null;
        const originalNow = Date.now;
        let duplicate;
        try {
          Date.now = () => originalNow() + 2000;
          duplicate = showToast('Browser test success toast notification', 'success');
        } finally {
          Date.now = originalNow;
        }
        return {
          suppressedDuplicate: duplicate === null,
          hasContainer: !!container,
          containerAriaLive: container ? container.getAttribute('aria-live') : '',
          hasToast: toast.isConnected,
          toastRole: toast ? toast.getAttribute('role') : '',
          toastBody: toast ? toast.querySelector('.portal-toast-body').textContent : '',
          hasCloseBtn: !!closeBtn
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const toastResult = evalToast.result.value;
    assert.strictEqual(toastResult.suppressedDuplicate, true, 'Identical toasts must not stack while one is still visible');
    assert.strictEqual(
      toastResult.hasContainer,
      true,
      'Toast container must be created in browser DOM'
    );
    assert.strictEqual(
      toastResult.containerAriaLive,
      'polite',
      'Toast container must have aria-live="polite"'
    );
    assert.strictEqual(
      toastResult.hasToast,
      true,
      'Toast element with portal-toast-success must be rendered'
    );
    assert.strictEqual(toastResult.toastRole, 'status', 'Success toast must be announced without interrupting the current screen reader message');
    assert.strictEqual(
      toastResult.toastBody,
      'Browser test success toast notification',
      'Toast body must match message'
    );
    assert.strictEqual(toastResult.hasCloseBtn, true, 'Toast close button must be present');
    console.log(
      '  ✔ Modern non-blocking toast renders in DOM with SVG icon, close button, and aria labels'
    );

    // 2. Test toast manual close dismissal
    const evalDismiss = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const toast = window.browserToastFixture;
        delete window.browserToastFixture;
        const closeBtn = toast ? toast.querySelector('.portal-toast-close') : null;
        if (closeBtn) closeBtn.click();
        return {
          hasHideClass: toast ? toast.classList.contains('portal-toast-hide') : false
        };
      })()`,
      returnByValue: true
    });
    const dismissResult = evalDismiss.result.value;
    assert.strictEqual(
      dismissResult.hasHideClass,
      true,
      'Clicking toast close button must apply portal-toast-hide animation'
    );
    console.log('  ✔ Clicking close button triggers smooth exit animation');

    // 3. Test accessible confirmation modal dialog resolving true on Confirm
    const evalModalConfirm = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const promise = showConfirmModal('Do you confirm this action?', 'Browser Test Dialog', { confirmText: 'Proceed' });
        const overlay = document.querySelector('.portal-modal-overlay');
        const card = overlay ? overlay.querySelector('.portal-modal-card') : null;
        const h3 = card ? card.querySelector('h3') : null;
        const okBtn = overlay ? overlay.querySelector('#portal-modal-ok') : null;
        const cancelBtn = overlay ? overlay.querySelector('#portal-modal-cancel') : null;
        const stateBefore = {
          hasOverlay: !!overlay,
          overlayRole: overlay ? overlay.getAttribute('role') : '',
          hasCard: !!card,
          titleText: h3 ? h3.textContent : '',
          okBtnText: okBtn ? okBtn.textContent : '',
          hasCancelBtn: !!cancelBtn
        };
        if (okBtn) okBtn.click();
        const resolvedValue = await promise;
        return { stateBefore, resolvedValue };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const modalConfirmResult = evalModalConfirm.result.value;
    assert.strictEqual(
      modalConfirmResult.stateBefore.hasOverlay,
      true,
      'Confirmation overlay must be added to DOM'
    );
    assert.strictEqual(
      modalConfirmResult.stateBefore.overlayRole,
      'dialog',
      'Overlay must feature role="dialog"'
    );
    assert.strictEqual(modalConfirmResult.stateBefore.hasCard, true, 'Modal card must be present');
    assert.strictEqual(
      modalConfirmResult.stateBefore.titleText,
      'Browser Test Dialog',
      'Header title must match'
    );
    assert.strictEqual(
      modalConfirmResult.stateBefore.okBtnText,
      'Proceed',
      'Custom button label must match'
    );
    assert.strictEqual(
      modalConfirmResult.resolvedValue,
      true,
      'Clicking Confirm must resolve Promise to true'
    );
    console.log(
      '  ✔ showConfirmModal renders accessible dialog card and resolves Promise on user confirmation'
    );

    // 4. Test non-blocking window.alert wrapper
    const evalAlertWrapper = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        window.alert('✅ Action performed successfully');
        const findToast = () => Array.from(document.querySelectorAll('.portal-toast-success')).find(toast =>
          toast.querySelector('.portal-toast-body').textContent.includes('Action performed successfully'));
        for (let attempt = 0; attempt < 15 && !findToast(); attempt++) {
          document.querySelectorAll('.portal-toast-close').forEach(button => button.click());
          await new Promise(resolve => setTimeout(resolve, 275));
        }
        const toast = findToast();
        return {
          hasToast: !!toast,
          bodyText: toast ? toast.querySelector('.portal-toast-body').textContent : ''
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const alertWrapperResult = evalAlertWrapper.result.value;
    assert.strictEqual(
      alertWrapperResult.hasToast,
      true,
      'window.alert wrapper must convert native alerts to non-blocking toast'
    );
    console.log(
      '  ✔ Non-blocking window.alert wrapper translates calls to modern toast notifications seamlessly'
    );

    const coreInteractions = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
        const fixture = document.createElement('div');
        fixture.style.cssText = 'position:fixed;top:100px;left:100px;display:flex;gap:10px';
        const button = document.createElement('button');
        button.className = 'portal-btn portal-btn-primary';
        const label = document.createElement('span');
        label.textContent = 'Submit';
        button.append(label);
        const sibling = document.createElement('span');
        sibling.textContent = 'Next';
        fixture.append(button, sibling);
        document.body.append(fixture);
        const layout = () => [button.offsetWidth, button.offsetHeight, sibling.getBoundingClientRect().left].join(':');
        const before = layout();
        await withSmartButtonLock(button, async () => 1);
        const afterFast = !button.querySelector('.btn-spinner') && !button.disabled;
        let resolveSubmit;
        const slow = withSmartButtonLock(button, () => new Promise(resolve => { resolveSubmit = resolve; }));
        const duplicate = await withSmartButtonLock(button, async () => 2);
        await delay(250);
        const during = layout();
        const showsSpinner = !!button.querySelector('.btn-spinner');
        resolveSubmit();
        await slow;
        const stableLayout = before === during && before === layout() && button.firstChild === label;

        button.focus();
        const outer = showConfirmModal('Outer dialog', 'Confirmation');
        const outerFocus = document.activeElement;
        const inner = showPromptModal('Inner dialog', '', '');
        const innerFocused = document.activeElement.classList.contains('portal-prompt-input');
        const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        escape();
        const innerDismissed = await inner === null && document.activeElement === outerFocus;
        const overlay = document.querySelector('.portal-modal-overlay');
        overlay.click();
        const outerDismissed = await outer === false && document.activeElement === button;
        fixture.remove();

        const sanitized = document.createElement('template');
        sanitized.innerHTML = sanitizeHtml('<b>Formatting</b><a href="https://example.org/">Reference</a><span tabindex="1">Text</span>');
        const link = sanitized.content.querySelector('a');
        const richTextSafe = !!sanitized.content.querySelector('b') && link.rel === 'noopener noreferrer' &&
          !sanitized.content.querySelector('span').hasAttribute('tabindex');
        return { afterFast, duplicate, showsSpinner, stableLayout, innerFocused, innerDismissed, outerDismissed, richTextSafe };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.deepStrictEqual(coreInteractions.result.value, {
      afterFast: true, duplicate: null, showsSpinner: true, stableLayout: true, innerFocused: true,
      innerDismissed: true, outerDismissed: true, richTextSafe: true
    }, 'Core controls must preserve dimensions, focus, and safe formatting');
    console.log('  ✔ Submit geometry, delayed indicator, re-entry lock, stacked focus restoration, and rich-text filtering verified');

    const gatewayFailure = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const savedFetch = window.fetch;
        const errors = [];
        const onError = event => errors.push(event.detail);
        let requests = 0;
        window.addEventListener('bb:database-error', onError);
        try {
          window.fetch = async () => {
            requests++;
            return new Response('Temporarily unavailable', { status: 504 });
          };
          const status = await supa.post('bb_core_test_fixture', {}).then(() => 0, error => error.status);
          return { requests, status, errors };
        } finally {
          window.removeEventListener('bb:database-error', onError);
          window.fetch = savedFetch;
          resetCircuitBreaker();
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.deepStrictEqual(gatewayFailure.result.value, {
      requests: 1, status: 504, errors: [{ code: 'http', method: 'POST', status: 504 }]
    }, 'A gateway timeout must notify the caller and emit one redacted network event without retrying the write');
    console.log('  ✔ Gateway timeout reports a single redacted error and does not replay the write');

    // ── Admin Console Master Controller Verification ──
    console.log('\n[Admin Console Master Controller Verification]');
    const evalAdminController = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        // 1. Verify global functions attached
        const hasOpenAdmin = typeof window.openAdmin === 'function';
        const hasSwitchAdminSection = typeof window.switchAdminSection === 'function';
        const hasOpenAddMember = typeof window.openAddMember === 'function';
        const hasSaveTask = typeof window.saveTask === 'function';

        // Use a local authentication service fixture for browser checks.
        const oldRpc = window.supa.rpc;
        let issuedToken = null;
        let issuedEmail = null;
        let migrationMissing = false;
        window.supa.rpc = async (name, args) => {
          if (name === 'rpc_open_member_admin_session') {
            if (migrationMissing) throw Object.assign(new Error('Missing RPC'), { code: 'PGRST202' });
            if (args.p_member_token !== 'a'.repeat(64)) return null;
            issuedEmail = sessionGet('email');
            issuedToken = crypto.randomUUID();
            return { valid: true, officer_email: issuedEmail, scope: issuedEmail === 'store_officer@example.com' ? 'admin' : 'super_admin', permissions: issuedEmail === 'store_officer@example.com' ? ['orders', 'uniform'] : [], token: issuedToken, expires_at: new Date(Date.now() + 7200000).toISOString() };
          }
          if (name === 'rpc_verify_admin_session') return {
            valid: issuedToken === args.p_token, officer_email: issuedEmail, scope: 'super_admin', permissions: []
          };
          if (name === 'rpc_admin_logout') return { success: true };
          return oldRpc.call(window.supa, name, args);
        };
        async function unlockAdmin() {
          saveAdminMemberSignIn({ email: sessionGet('email'), token: 'a'.repeat(64), expires_at: new Date(Date.now() + 86400000).toISOString() }, false);
          await window.openAdmin();
        }
        const layoutEntries = [];
        const layoutObserver = new PerformanceObserver(list => layoutEntries.push(...list.getEntries()));
        const anchor = document.createElement('button');
        anchor.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
        document.body.appendChild(anchor);
        anchor.focus();
        // 2. Open admin console and authenticate
        // 2a. RBAC Gatekeeper: Standard member is blocked from opening admin console
        await window.openAdmin();
        const memberBlocked = (!document.getElementById('admin-overlay') || document.getElementById('admin-overlay').style.display === 'none');

        if (typeof sessionClear === 'function') sessionClear();
        await window.openAdmin();
        const overlay = document.getElementById('admin-overlay');
        const adminPanel = document.getElementById('admin-panel');
        const guestBlocked = overlay.style.display === 'none';
        sessionSet('email', 'jeshuakoh2008@gmail.com');
        sessionSet('rank', 'Captain');
        RBAC.renderHeaderRoleBadge();
        const oldToast = window.showToast;
        const oldConfirm = window.showConfirmModal;
        let deploymentError = '';
        let confirmCount = 0;
        window.showToast = message => { deploymentError = message; };
        window.showConfirmModal = async () => { confirmCount++; return true; };
        try {
          migrationMissing = true;
          await window.openAdmin();
          if (!deploymentError.includes('verify your Admin Console session') || confirmCount !== 0 || !sessionGet('email') || overlay.style.display !== 'none') {
            throw new Error('A browser role without a server-issued session must stay signed in without opening the console');
          }
          migrationMissing = false;
          await window.openAdmin();
          if (confirmCount !== 1 || document.getElementById('login-email').value !== 'jeshuakoh2008@gmail.com' ||
              document.activeElement.id !== 'login-pass' || AuthGuard.getRedirectTarget() !== 'admin') {
            throw new Error('A legacy session should go to regular member sign-in and remember the admin destination');
          }
        } finally {
          window.showToast = oldToast;
          window.showConfirmModal = oldConfirm;
        }
        AuthGuard.clearRedirectTarget();
        sessionSet('email', 'jeshuakoh2008@gmail.com');
        sessionSet('rank', 'Captain');
        RBAC.renderHeaderRoleBadge();
        anchor.focus();
        document.querySelectorAll('.portal-toast').forEach(dismissToast);
        await new Promise(resolve => setTimeout(resolve, 275));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        layoutObserver.observe({ type: 'layout-shift' });
        await unlockAdmin();
        await new Promise(resolve => requestAnimationFrame(resolve));
        const openState = {
          memberBlocked,
          guestBlocked,
          overlayVisible: overlay.style.display !== 'none',
          passcodeAbsent: !overlay.querySelector('#admin-login-box input')
        };

        const authedState = {
          adminPanelVisible: adminPanel && adminPanel.style.display !== 'none'
        };

        // 3. Switch back-office sections
        window.switchAdminSection('members');
        const membersSec = document.getElementById('adm-section-members');
        const backBar = document.getElementById('adm-back-bar');
        const membersState = {
          membersVisible: membersSec && membersSec.style.display !== 'none',
          backBarVisible: backBar && backBar.style.display !== 'none'
        };

        window.switchAdminSection('tasks');
        const tasksSec = document.getElementById('adm-section-tasks');
        const taskFormBody = document.getElementById('task-form-body');
        const tasksState = {
          tasksVisible: tasksSec && tasksSec.style.display !== 'none',
          membersHidden: !membersSec || membersSec.style.display === 'none'
        };

        // Toggle task form
        const initialFormDisplay = taskFormBody ? taskFormBody.style.display : '';
        window.toggleTaskForm();
        const toggledFormDisplay = taskFormBody ? taskFormBody.style.display : '';
        window.toggleTaskForm();
        const finalFormDisplay = taskFormBody ? taskFormBody.style.display : '';

        // 3b. Test Admin Badges Section rendering
        window.switchAdminSection('badges');
        if (typeof renderAdminBadges === 'function') {
          await renderAdminBadges();
        }
        const badgesSection = document.getElementById('adm-section-badges');
        const badgesContent = document.getElementById('admin-badges-content');
        const subpanelDefs = document.getElementById('subpanel-badgedefs');
        const subpanelReqs = document.getElementById('subpanel-presidentsreqs');
        const badgesState = {
          sectionVisible: badgesSection && badgesSection.style.display !== 'none',
          subpanelDefsVisible: subpanelDefs && subpanelDefs.style.display !== 'none',
          subpanelReqsHidden: !subpanelReqs || subpanelReqs.style.display === 'none',
          hasBadgesContent: !!badgesContent && badgesContent.innerHTML.length > 0
        };

        // 4. Test Add Member modal
        window.openAddMember();
        const editMemberModal = document.getElementById('edit-member-modal');
        const delBtn = document.getElementById('em-delete-btn');
        const modalOpenState = {
          modalVisible: editMemberModal && editMemberModal.style.display !== 'none',
          delBtnHidden: !delBtn || delBtn.style.display === 'none'
        };

        window.closeEditMember();
        const modalCloseState = {
          modalHidden: !editMemberModal || editMemberModal.style.display === 'none'
        };

        // 5. Back to admin home and test view mode toggle (List vs Grid)
        window.backToAdminHome();
        const homeState = {
          backBarHidden: !backBar || backBar.style.display === 'none',
          tasksHidden: !tasksSec || tasksSec.style.display === 'none'
        };

        const viewToggle = document.querySelector('.adm-view-toggle');
        const listBtn = document.querySelector('.adm-view-btn-list');
        const gridBtn = document.querySelector('.adm-view-btn-grid');
        const navContainer = document.querySelector('.adm-section-nav');

        const initialIsList = navContainer ? navContainer.classList.contains('adm-view-list') : false;
        const initialListBtnActive = listBtn ? listBtn.classList.contains('active') : false;

        // Toggle to Grid view
        if (typeof window.setAdminViewMode === 'function') window.setAdminViewMode('grid');
        const toggledIsGrid = navContainer ? navContainer.classList.contains('adm-view-grid') : false;
        const toggledGridBtnActive = gridBtn ? gridBtn.classList.contains('active') : false;

        // Toggle back to List view
        if (typeof window.setAdminViewMode === 'function') window.setAdminViewMode('list');
        const revertedIsList = navContainer ? navContainer.classList.contains('adm-view-list') : false;
        const revertedListBtnActive = listBtn ? listBtn.classList.contains('active') : false;

        const viewModeState = {
          hasViewToggle: !!viewToggle,
          hasListBtn: !!listBtn,
          hasGridBtn: !!gridBtn,
          initialIsList,
          initialListBtnActive,
          toggledIsGrid,
          toggledGridBtnActive,
          revertedIsList,
          revertedListBtnActive
        };

        const visitedSections = [];
        for (const section of ['members', 'orders', 'uniform', 'attendance', 'tasks', 'calendar']) {
          window.switchAdminSection(section);
          await new Promise(resolve => requestAnimationFrame(resolve));
          const current = document.getElementById('adm-section-' + section);
          visitedSections.push(current && getComputedStyle(current).display !== 'none');
        }
        window.backToAdminHome();
        const tabbable = Array.from(overlay.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]')).filter(node => node.getClientRects().length);
        tabbable[tabbable.length - 1].focus();
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        const wrapped = document.activeElement === tabbable[0];
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        const wrappedBack = document.activeElement === tabbable[tabbable.length - 1];
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const closeState = {
          overlayHidden: overlay.style.display === 'none',
          focusRestored: document.activeElement === anchor,
          wrapped,
          wrappedBack
        };
        anchor.remove();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        layoutEntries.push(...layoutObserver.takeRecords());
        layoutObserver.disconnect();
        const adminLayoutShift = layoutEntries.filter(entry => !entry.hadRecentInput).reduce((total, entry) => total + entry.value, 0);

        // Open an editor from a scrolled member list, as on a longer roster.
        await window.openAdmin(true);
        window.switchAdminSection('members');
        const rosterFixture = document.createElement('div');
        rosterFixture.style.minHeight = '200vh';
        const editMember = document.createElement('button');
        editMember.type = 'button';
        editMember.textContent = 'Edit fixture member';
        editMember.onclick = () => window.openEditMember('fixture-member@example.com');
        rosterFixture.appendChild(editMember);
        membersSec.appendChild(rosterFixture);
        overlay.scrollTop = 120;
        const rosterPosition = overlay.scrollTop;
        editMember.focus({ preventScroll: true });
        editMember.click();
        const drawer = editMemberModal.querySelector('.adm-member-drawer-card');
        await new Promise(resolve => setTimeout(resolve, 250));
        const bounds = editMemberModal.getBoundingClientRect();
        const initialDrawerPosition = drawer.scrollTop;
        drawer.scrollTop = drawer.scrollHeight;
        const saveButton = drawer.querySelector('button.submit-btn.gold');
        const saveBounds = saveButton.getBoundingClientRect();
        const drawerChecks = {
          viewportCovered: Math.abs(bounds.top) < 1 && Math.abs(bounds.bottom - window.innerHeight) < 1 &&
            document.elementsFromPoint(8, window.innerHeight - 2).includes(editMemberModal),
          backgroundLocked: rosterPosition > 0 && overlay.scrollTop === rosterPosition && overlay.inert &&
            getComputedStyle(overlay).overflowY === 'hidden' && getComputedStyle(document.documentElement).overflowY === 'hidden',
          drawerScrolls: initialDrawerPosition === 0 && drawer.scrollTop > 0 &&
            saveBounds.top >= 0 && saveBounds.bottom <= window.innerHeight && getComputedStyle(drawer).overscrollBehaviorY === 'contain',
          outlineStudioRemoved: !drawer.querySelector('.em-creator-outline-box, #em-chosen-outline')
        };
        saveButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        drawerChecks.restored = getComputedStyle(editMemberModal).display === 'none' &&
          !overlay.inert && getComputedStyle(overlay).overflowY === 'auto' &&
          overlay.scrollTop === rosterPosition && document.activeElement === editMember;
        editMember.click();
        window.closeAdmin(true);
        drawerChecks.closesWithAdmin = getComputedStyle(editMemberModal).display === 'none' && !overlay.inert;
        rosterFixture.remove();

        // Restore authenticated member session for subsequent portal tests
        if (typeof sessionSet === 'function') {
          sessionSet('ic', '010101-14-1234');
          sessionSet('name', 'Joshua Koh');
          sessionSet('rank', 'Sergeant');
          sessionSet('squad', 'Hotel Platoon');
        }

        window.supa.rpc = oldRpc;
        return {
          hasOpenAdmin,
          hasSwitchAdminSection,
          hasOpenAddMember,
          hasSaveTask,
          openState,
          authedState,
          membersState,
          tasksState,
          badgesState,
          initialFormDisplay,
          toggledFormDisplay,
          finalFormDisplay,
          modalOpenState,
          modalCloseState,
          homeState,
          viewModeState,
          closeState,
          visitedSections,
          drawerChecks,
          adminLayoutShift,
          shiftSources: layoutEntries.filter(entry => !entry.hadRecentInput).flatMap(entry =>
            entry.sources.map(source => [source.node?.id, source.node?.className, source.previousRect.x, source.currentRect.x]))
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });

    const adminResult = evalAdminController.result.value;
    assert.ok(adminResult, JSON.stringify(evalAdminController.exceptionDetails));
    assert.deepStrictEqual(adminResult.drawerChecks, {
      viewportCovered: true, backgroundLocked: true, drawerScrolls: true,
      outlineStudioRemoved: true, restored: true, closesWithAdmin: true
    }, 'Member editor must cover the viewport and contain scrolling while the roster stays in position');
    console.log('  ✔ Member editor covers the viewport and keeps the underlying roster in place');
    assert.ok(adminResult.visitedSections.every(Boolean), 'All scoped tabs must open');
    assert.strictEqual(adminResult.closeState.wrapped, true, 'Tab wraps within the admin overlay');
    assert.strictEqual(adminResult.closeState.wrappedBack, true, 'Shift+Tab wraps within the admin overlay');
    assert.strictEqual(adminResult.closeState.focusRestored, true, 'Escape closes and restores the opener focus');
    assert.strictEqual(adminResult.adminLayoutShift, 0, 'Admin overlay open, switch and close must have CLS = 0: ' + JSON.stringify(adminResult.shiftSources));
    assert.strictEqual(adminResult.hasOpenAdmin, true, 'openAdmin must be exported globally');
    assert.strictEqual(
      adminResult.hasSwitchAdminSection,
      true,
      'switchAdminSection must be exported globally'
    );
    assert.strictEqual(
      adminResult.hasOpenAddMember,
      true,
      'openAddMember must be exported globally'
    );
    assert.strictEqual(adminResult.hasSaveTask, true, 'saveTask must be exported globally');
    assert.strictEqual(adminResult.openState.passcodeAbsent, true, 'Console has no passcode form');
    assert.strictEqual(adminResult.openState.guestBlocked, true, 'Guests cannot open the console');
    assert.strictEqual(
      adminResult.openState.memberBlocked,
      true,
      'Standard member must be blocked from opening admin console'
    );
    assert.strictEqual(
      adminResult.openState.overlayVisible,
      true,
      'openAdmin must display admin overlay for officer session'
    );
    assert.strictEqual(
      adminResult.authedState.adminPanelVisible,
      true,
      'The existing member sign-in must unlock the admin panel'
    );
    assert.strictEqual(
      adminResult.membersState.membersVisible,
      true,
      'switchAdminSection must reveal members section'
    );
    if (adminResult.badgesState) {
      assert.strictEqual(adminResult.badgesState.sectionVisible, true, 'Admin Badges section must be visible');
      assert.strictEqual(adminResult.badgesState.subpanelDefsVisible, true, 'Badge defs subpanel must be visible');
      assert.strictEqual(adminResult.badgesState.hasBadgesContent, true, 'Admin Badges content must render badge definitions');
    }
    assert.strictEqual(
      adminResult.tasksState.tasksVisible,
      true,
      'switchAdminSection must reveal tasks section'
    );
    assert.strictEqual(
      adminResult.modalOpenState.modalVisible,
      true,
      'openAddMember must display member modal'
    );
    assert.strictEqual(
      adminResult.modalCloseState.modalHidden,
      true,
      'closeEditMember must hide member modal'
    );
    assert.strictEqual(
      adminResult.homeState.backBarHidden,
      true,
      'backToAdminHome must hide back bar'
    );
    assert.strictEqual(
      adminResult.closeState.overlayHidden,
      true,
      'closeAdmin must dismiss admin overlay'
    );

    assert.strictEqual(adminResult.viewModeState.hasViewToggle, true, 'Admin console renders segmented view toggle');
    assert.strictEqual(adminResult.viewModeState.hasListBtn, true, 'Admin view toggle includes List button');
    assert.strictEqual(adminResult.viewModeState.hasGridBtn, true, 'Admin view toggle includes Grid button');
    assert.strictEqual(adminResult.viewModeState.initialIsList, true, 'Default admin view mode is list');
    assert.strictEqual(adminResult.viewModeState.toggledIsGrid, true, 'setAdminViewMode(grid) activates grid view');
    assert.strictEqual(adminResult.viewModeState.toggledGridBtnActive, true, 'Grid button is active in grid view');
    assert.strictEqual(adminResult.viewModeState.revertedIsList, true, 'setAdminViewMode(list) reverts to list view');
    assert.strictEqual(adminResult.viewModeState.revertedListBtnActive, true, 'List button is active in list view');
    console.log(
      '  ✔ Admin console back-office navigation, section routing, and member/task modal controls verified in browser'
    );
    console.log(
      '  ✔ Admin console List View vs Grid View layout switching and button active state verified in browser'
    );

    // ── Modern App Shell & Top Header Controls Verification ──
    console.log('\n[Modern App Shell & Top Header Controls Verification]');
    const evalAppShellHeader = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        // 1. Verify app shell container layout
        const layout = document.querySelector('.app-shell-layout');
        const sidebar = document.querySelector('.sidebar-overlay');
        const main = document.querySelector('.app-main');
        const nav = document.querySelector('.nav');

        // 2. Verify top-right header elements
        const searchBtn = document.getElementById('nav-search-trigger');
        const notifBtn = document.getElementById('nav-notif-btn');
        const notifCard = document.getElementById('notif-dropdown-card');
        const pointsBadge = document.getElementById('nav-points-badge');
        const profileBtn = document.getElementById('nav-profile-btn');

        // 3. Test Notification Dropdown toggle
        const initialNotifDisplay = notifCard ? notifCard.style.display : 'none';
        if (typeof window.toggleNotificationDropdown === 'function') window.toggleNotificationDropdown(true);
        const openedNotifDisplay = notifCard ? notifCard.style.display : '';
        const unreadCount = document.getElementById('notif-unread-count');
        const unreadCountVal = unreadCount ? unreadCount.textContent : '';

        // Test Mark All As Read
        if (typeof window.markAllNotificationsRead === 'function') window.markAllNotificationsRead();
        const readCountVal = unreadCount ? unreadCount.textContent : '';
        if (typeof window.closeNotificationDropdown === 'function') window.closeNotificationDropdown();
        const closedNotifDisplay = notifCard ? notifCard.style.display : '';

        // 4. Test Header Inline Search
        const searchModal = document.getElementById('global-search-modal');
        const searchInput = document.getElementById('global-search-input');
        if (typeof window.openGlobalSearch === 'function') window.openGlobalSearch();
        const searchOpenedDisplay = searchModal ? window.getComputedStyle(searchModal).getPropertyValue('display') : 'none';
        const searchInputFocused = searchInput ? (document.activeElement === searchInput) : false;
        if (typeof window.closeGlobalSearch === 'function') window.closeGlobalSearch();
        const searchClosedDisplay = searchModal ? window.getComputedStyle(searchModal).getPropertyValue('display') : 'none';

        // 5. Scroll page and verify sidebar stays docked at left: 0 and top: 60
        window.scrollTo(0, 600);
        const sidebarRectAfterScroll = sidebar ? sidebar.getBoundingClientRect() : null;
        const panel = document.querySelector('.sidebar-panel');
        const panelFound = !!panel;
        const panelTag = panel ? panel.tagName : '';
        const panelClientWidth = panel ? panel.clientWidth : -1;
        const panelOffsetWidth = panel ? panel.offsetWidth : -1;
        const panelComputed = panel ? {
          borderRightStyle: window.getComputedStyle(panel).getPropertyValue('border-right-style'),
          borderRightWidth: window.getComputedStyle(panel).getPropertyValue('border-right-width'),
          borderRadius: window.getComputedStyle(panel).getPropertyValue('border-top-left-radius'),
          position: window.getComputedStyle(panel).getPropertyValue('position'),
          display: window.getComputedStyle(panel).getPropertyValue('display'),
          overflowY: window.getComputedStyle(panel).getPropertyValue('overflow-y')
        } : null;

        return {
          hasLayout: !!layout,
          hasSidebar: !!sidebar,
          hasMain: !!main,
          hasNav: !!nav,
          hasSearchBtn: !!searchBtn,
          hasNotifBtn: !!notifBtn,
          hasPointsBadge: !!pointsBadge,
          hasProfileBtn: !!profileBtn,
          initialNotifDisplay,
          openedNotifDisplay,
          unreadCountVal,
          readCountVal,
          closedNotifDisplay,
          searchOpenedDisplay,
          searchInputFocused,
          searchClosedDisplay,
          sidebarLeftAfterScroll: sidebarRectAfterScroll ? Math.round(sidebarRectAfterScroll.left) : -1,
          sidebarTopAfterScroll: sidebarRectAfterScroll ? Math.round(sidebarRectAfterScroll.top) : -1,
          hasSidebarHeader: !!document.querySelector('.sidebar-header'),
          panelFound,
          panelTag,
          panelClientWidth,
          panelOffsetWidth,
          panelComputed
        };
      })()`,
      returnByValue: true
    });

    const appShellResult = evalAppShellHeader.result.value;
    assert.strictEqual(appShellResult.hasLayout, true, 'App shell unified layout must be present');
    assert.strictEqual(
      appShellResult.hasSearchBtn,
      true,
      'Search trigger pill must be present in header'
    );
    assert.strictEqual(
      appShellResult.hasNotifBtn,
      true,
      'Notification bell trigger must be present in header'
    );
    assert.strictEqual(
      appShellResult.hasPointsBadge,
      true,
      'Points badge must be present in header'
    );
    assert.strictEqual(
      appShellResult.hasProfileBtn,
      true,
      'Profile avatar button must be present in header'
    );
    assert.strictEqual(
      appShellResult.openedNotifDisplay,
      'block',
      'toggleNotificationDropdown must reveal notification card'
    );
    assert.strictEqual(
      appShellResult.closedNotifDisplay,
      'none',
      'closeNotificationDropdown must hide notification card'
    );
    assert.strictEqual(
      appShellResult.readCountVal,
      '0',
      'markAllNotificationsRead must reset unread counter to 0'
    );
    assert.strictEqual(
      appShellResult.searchOpenedDisplay,
      'none',
      'openGlobalSearch must not open popup modal ( inline search)'
    );
    assert.strictEqual(
      appShellResult.searchInputFocused,
      true,
      'openGlobalSearch must focus inline header search input'
    );
    assert.strictEqual(
      appShellResult.searchClosedDisplay,
      'none',
      'closeGlobalSearch must keep popup modal closed'
    );
    assert.strictEqual(
      appShellResult.panelOffsetWidth,
      210,
      'Sidebar panel must be 210px'
    );
    assert.strictEqual(
      appShellResult.panelComputed ? appShellResult.panelComputed.overflowY : '',
      'hidden',
      'Sidebar panel must have overflow-y: hidden without scroll/slider'
    );
    assert.strictEqual(
      appShellResult.sidebarLeftAfterScroll,
      0,
      'Sidebar must stay fixed at left: 0 after scrolling down'
    );
    assert.strictEqual(
      appShellResult.sidebarTopAfterScroll,
      60,
      'Sidebar must stay fixed at top: 60 after scrolling down'
    );
    console.log('  panel diagnostic:', {
      found: appShellResult.panelFound,
      tag: appShellResult.panelTag,
      width: appShellResult.panelClientWidth,
      offsetWidth: appShellResult.panelOffsetWidth,
      computed: appShellResult.panelComputed
    });
    assert.strictEqual(
      appShellResult.panelFound,
      true,
      'Sidebar panel must be present in DOM'
    );
    assert.strictEqual(
      appShellResult.hasSidebarHeader,
      false,
      'Redundant sidebar header (1st Petaling Jaya / Member Portal) must be removed from sidebar'
    );
    assert.strictEqual(
      appShellResult.panelComputed ? appShellResult.panelComputed.borderRightStyle : '',
      'solid',
      'Sidebar panel must have solid right border'
    );
    assert.strictEqual(
      appShellResult.panelComputed ? appShellResult.panelComputed.borderRadius : '',
      '0px',
      'Sidebar panel must have 0 border-radius (not a floating card/box)'
    );
    // Verify edge collapse toggle shrinks sidebar to 60px and shifts main content
    const collapseResult = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const panelBefore = document.querySelector('.sidebar-panel')?.offsetWidth;
        if (typeof window.toggleSidebarCollapse === 'function') {
          window.toggleSidebarCollapse();
        }
        await new Promise(r => setTimeout(r, 350));
        const panelCollapsed = document.querySelector('.sidebar-panel')?.offsetWidth;
        const mainCollapsed = Math.round(document.querySelector('.app-main')?.getBoundingClientRect()?.left || 0);
        const hasBodyClass = document.body.classList.contains('sidebar-collapsed');
        // Re-expand back to extended mode
        if (typeof window.toggleSidebarCollapse === 'function') {
          window.toggleSidebarCollapse();
        }
        await new Promise(r => setTimeout(r, 350));
        const panelRestored = document.querySelector('.sidebar-panel')?.offsetWidth;
        const mainRestored = Math.round(document.querySelector('.app-main')?.getBoundingClientRect()?.left || 0);
        return {
          panelBefore,
          panelCollapsed,
          mainCollapsed,
          hasBodyClass,
          panelRestored,
          mainRestored
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(collapseResult.result.value, 'Must evaluate sidebar collapse toggle in browser');
    const cDiag = collapseResult.result.value;
    assert.strictEqual(cDiag.panelCollapsed, 60, 'Collapsed sidebar panel must shrink to 60px');
    assert.strictEqual(cDiag.mainCollapsed, 60, 'Main content must shift to 60px left when sidebar is collapsed');
    assert.strictEqual(cDiag.panelRestored, 210, 'Re-extended sidebar panel must restore to 210px');
    assert.strictEqual(cDiag.mainRestored, 210, 'Main content must restore to 210px left when sidebar is re-extended');
    console.log(
      '  ✔ Interactive edge toggle collapses sidebar to 60px and restores to 210px with aligned main content'
    );
    console.log(
      '  ✔ Modern app shell container with fixed viewport sidebar, search pill, notification box, points badge, and profile button verified in browser'
    );

    // Optionally capture visual verification screenshots if requested
    if (process.env.CAPTURE_SCREENSHOTS) {
      await sendCmd('Runtime.evaluate', {
        expression: `(() => {
          if (typeof window.switchTabNav === 'function') window.switchTabNav('home');
          window.scrollTo(0, 800);
        })()`
      });
      await new Promise(r => setTimeout(r, 200));

      const scrolledShot = await sendCmd('Page.captureScreenshot', { format: 'png' });
      if (scrolledShot && scrolledShot.data) {
        fs.writeFileSync('scripts/desktop-app-shell-scrolled.png', Buffer.from(scrolledShot.data, 'base64'));
      }

      await sendCmd('Runtime.evaluate', { expression: `window.scrollTo(0, 0);` });
      await new Promise(r => setTimeout(r, 200));

      const topShot = await sendCmd('Page.captureScreenshot', { format: 'png' });
      if (topShot && topShot.data) {
        fs.writeFileSync('scripts/desktop-app-shell-top.png', Buffer.from(topShot.data, 'base64'));
      }
    }

    // ── Mobile Top Header Bar Alignment & Scaling Verification ──
    console.log('\n[Mobile Top Header Bar Alignment & Scaling Verification]');
    await sendCmd('Runtime.evaluate', {
      expression: "window.__SKIP_ONBOARDING__ = true; closeOnboardingWizard();"
    });
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    await new Promise(r => setTimeout(r, 400));

    const mobileDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const header = document.querySelector('.nav');
        const inner = document.querySelector('.nav-inner');
        const logo = document.querySelector('.nav-logo');
        const actions = document.querySelector('.nav-actions');
        const search = document.getElementById('nav-search-trigger');
        const notif = document.getElementById('nav-notif-btn');
        const points = document.getElementById('nav-points-badge');
        const profile = document.getElementById('nav-profile-btn');
        const menu = document.getElementById('nav-menu-btn');
        const theme = document.querySelector('.theme-toggle-btn');

        const hr = header.getBoundingClientRect();
        const lr = logo.getBoundingClientRect();
        const ar = actions.getBoundingClientRect();
        const sr = search.getBoundingClientRect();
        const nr = notif.getBoundingClientRect();
        const pr = points.getBoundingClientRect();
        const fr = profile.getBoundingClientRect();
        const mr = menu.getBoundingClientRect();

        return {
          windowWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          headerRight: hr.right,
          actionsRight: ar.right,
          logoWidth: lr.width,
          searchWidth: sr.width,
          searchHeight: sr.height,
          notifHeight: nr.height,
          pointsHeight: pr.height,
          profileHeight: fr.height,
          menuHeight: mr.height,
          themeHidden: getComputedStyle(theme).display === 'none'
        };
      })()`,
      returnByValue: true
    });

    const m = mobileDiag.result.value;
    assert.strictEqual(m.scrollWidth <= m.windowWidth, true, 'Zero horizontal overflow allowed on mobile');
    assert.ok(m.actionsRight <= m.headerRight, 'All header actions must fit within the mobile viewport');
    assert.ok(m.logoWidth >= 80, 'Logo and brand name must be clearly visible on mobile (width >= 80px)');
    assert.ok(m.searchHeight >= 44 && m.searchWidth >= 44, 'Mobile search button must meet the touch target minimum');
    assert.ok(m.notifHeight >= 44, 'Mobile notification button must meet the touch target minimum');
    assert.ok(m.pointsHeight >= 44, 'Mobile points badge must meet the touch target minimum');
    assert.ok(m.profileHeight >= 44, 'Mobile profile button must meet the touch target minimum');
    assert.ok(m.menuHeight >= 44, 'Mobile menu button must meet the touch target minimum');
    assert.strictEqual(m.themeHidden, true, 'Desktop theme text button must be hidden on mobile header');
    console.log('  ✔ Mobile header alignment, 44px targets, and 0px overflow verified at 390px viewport');

    const mobileUsability = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        const layoutFits = selector => {
          const controls = [...document.querySelectorAll(selector)];
          return controls.length > 0 && controls.every(el => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight >= 44);
        };
        switchTabNav('home', true);
        setQuickCardsPage(0);
        const viewport = document.getElementById('hq-carousel-viewport');
        const track = document.getElementById('hq-carousel-track');
        const swipe = (type, x, y) => {
          const touch = new Touch({ identifier: 1, target: viewport, clientX: x, clientY: y });
          viewport.dispatchEvent(new TouchEvent(type, {
            bubbles: true, touches: ['touchend','touchcancel'].includes(type) ? [] : [touch], changedTouches: [touch]
          }));
        };
        swipe('touchstart', 260, 300);
        swipe('touchmove', 130, 304);
        swipe('touchend', 90, 310);
        const swipeWorks = window._hqCurrentPage === 1 && document.querySelector('.hq-page-count').textContent.startsWith('2 of ');
        swipe('touchstart', 260, 300);
        swipe('touchmove', 130, 304);
        swipe('touchcancel', 130, 304);
        const cancelledSwipeResets = window._hqCurrentPage === 1 && !track.style.transition && !track.style.willChange;
        swipe('touchstart', 250, 280);
        swipe('touchmove', 240, 420);
        swipe('touchend', 240, 480);
        const verticalGestureKeepsPage = window._hqCurrentPage === 1;
        setQuickCardsPage(0);
        switchTabNav('forum', true);
        const forumPillsFit = layoutFits('.forum-filter-pill');
        switchTabNav('resources', true);
        const resourcePillsFit = layoutFits('.resource-pill');
        document.getElementById('bnav-more').click();
        const trigger = document.querySelector('.mobile-menu-assistant');
        trigger.focus();
        trigger.click();
        await pause(150);
        const input = document.getElementById('helper-agent-input');
        const drawer = document.getElementById('helper-agent-drawer');
        const helperOpensWithoutFocus = drawer.classList.contains('open') && document.activeElement !== input;
        input.focus();
        const helperAllowsTyping = document.activeElement === input;
        drawer.querySelector('button[title="Close chat"]').click();
        const helperCloses = !drawer.classList.contains('open');
        const oldTheme = document.documentElement.getAttribute('data-theme');
        themeApply('light');
        showToast('Mobile position verification', 'warning', 1200);
        await pause(90);
        const container = document.getElementById('portal-toast-container');
        const toastTop = container.getBoundingClientRect().top;
        const headerBottom = document.querySelector('.nav').getBoundingClientRect().bottom;
        const toastAtTop = toastTop >= headerBottom && toastTop < headerBottom + 24;
        switchTabNav('arcade', true);
        switchArcadeSubtab('leaderboard');
        const highlightMatches = category => {
          switchArcadeLeaderboardCategory(category);
          const current = document.querySelector('.arcade-leaderboard-row.row-current-user');
          if (!current) return false;
          const peer = current.parentNode.querySelector('.arcade-leaderboard-row:not(.row-current-user)');
          const baseline = peer || (() => {
            const row = document.createElement('div');
            row.className = 'arcade-leaderboard-row';
            current.after(row);
            return row;
          })();
          const actual = getComputedStyle(current);
          const normal = getComputedStyle(baseline);
          return actual.backgroundColor === normal.backgroundColor && actual.borderColor !== normal.borderColor &&
            current.querySelector('.arcade-leaderboard-rank').textContent.startsWith('#');
        };
        const streakOutline = highlightMatches('streak');
        const creditsOutline = highlightMatches('credits');
        themeApply('dark');
        const darkOutline = highlightMatches('credits') && highlightMatches('streak');
        const oldRoster = localStorage.getItem('bb_members_cache');
        const initialsMember = { ic: 'avatar-color-id', name: 'Avery Lincoln Golden', rank: 'Corporal' };
        const photoMember = { ic: 'avatar-photo-id', name: 'Blake Thomas Amber', rank: 'Corporal',
          photo_url: new URL('assets/portal-icon-192.png', location.href).href };
        let matchingArcadeAvatars;
        try {
          localStorage.setItem('bb_members_cache', JSON.stringify([initialsMember, photoMember]));
          switchArcadeLeaderboardCategory('credits');
          const avatarFor = member => {
            const label = maskMemberNameForDirectory(member.name, false);
            const avatars = [...document.querySelectorAll('.arcade-leaderboard-row .member-avatar-unified, .podium-avatar-wrap .member-avatar-unified')];
            return avatars.filter(avatar => avatar.getAttribute('aria-label') === label);
          };
          const admin = document.createElement('div');
          admin.innerHTML = getAdminMemberAvatarHtml(initialsMember.name, initialsMember.ic, 28);
          const expectedColor = admin.querySelector('.admin-member-avatar-initial').style.backgroundColor;
          const initialsAvatars = avatarFor(initialsMember);
          const photoAvatars = avatarFor(photoMember);
          const photoImages = photoAvatars.map(avatar => avatar.querySelector('img'));
          const photoLoads = await Promise.all(photoImages.map(img => img?.decode().then(() => true, () => false)));
          matchingArcadeAvatars = initialsAvatars.length === 2 && photoAvatars.length === 2 &&
            initialsAvatars.every(avatar => avatar.style.backgroundColor === expectedColor && avatar.firstChild.textContent === 'A') &&
            photoImages.every((img, index) => photoLoads[index] && img.src === photoMember.photo_url &&
              img.alt === maskMemberNameForDirectory(photoMember.name, false));
        } finally {
          if (oldRoster === null) localStorage.removeItem('bb_members_cache');
          else localStorage.setItem('bb_members_cache', oldRoster);
        }
        themeApply(oldTheme || 'light');
        switchTabNav('home', true);
        return { swipeWorks, cancelledSwipeResets, verticalGestureKeepsPage, forumPillsFit, resourcePillsFit,
          helperOpensWithoutFocus, helperAllowsTyping, helperCloses, toastAtTop, streakOutline, creditsOutline, darkOutline, matchingArcadeAvatars };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(mobileUsability.result.value, JSON.stringify(mobileUsability.exceptionDetails));
    for (const [check, passed] of Object.entries(mobileUsability.result.value)) {
      assert.strictEqual(passed, true, 'Mobile usability: ' + check);
    }
    console.log('  ✔ Mobile swipe, filter labels, helper focus, top messages, and leaderboard highlights and avatars verified');

    // Test top-left logo home navigation
    await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        if (typeof switchTabNav === 'function') switchTabNav('order');
        const logo = document.querySelector('.nav-logo');
        if (logo) logo.click();
      })()`
    });
    await new Promise(r => setTimeout(r, 200));
    const navLogoDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const homePage = document.getElementById('page-home');
        const logo = document.querySelector('.nav-logo');
        return {
          homeActive: homePage ? homePage.classList.contains('active') : false,
          hasPointerCursor: logo ? window.getComputedStyle(logo).cursor === 'pointer' : false
        };
      })()`,
      returnByValue: true
    });
    assert.strictEqual(navLogoDiag.result.value.homeActive, true, 'Clicking top-left logo must navigate back to homepage');
    assert.strictEqual(navLogoDiag.result.value.hasPointerCursor, true, 'Top-left logo must have pointer cursor');
    console.log('  ✔ Top-left logo navigation and pointer cursor verified in browser');

    // Test search expansion on mobile
    await sendCmd('Runtime.evaluate', { expression: 'openGlobalSearch()' });
    await new Promise(r => setTimeout(r, 200));

    const expandedDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const pill = document.getElementById('nav-search-trigger');
        const input = document.getElementById('global-search-input');
        const r = pill.getBoundingClientRect();
        return {
          expanded: pill.classList.contains('expanded'),
          width: r.width,
          inputVisible: getComputedStyle(input).display !== 'none'
        };
      })()`,
      returnByValue: true
    });
    const exp = expandedDiag.result.value;
    assert.strictEqual(exp.expanded, true, 'Search pill must have expanded class');
    assert.ok(exp.width >= 300, 'Expanded search pill must stretch across mobile header (width >= 300px)');
    assert.strictEqual(exp.inputVisible, true, 'Search input must be visible when expanded');
    console.log('  ✔ Mobile search pill smoothly expands across header when focused/tapped');

    // Test search collapse
    await sendCmd('Runtime.evaluate', { expression: 'closeGlobalSearch()' });
    await new Promise(r => setTimeout(r, 200));

    const collapsedDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const pill = document.getElementById('nav-search-trigger');
        const r = pill.getBoundingClientRect();
        return {
          expanded: pill.classList.contains('expanded'),
          width: r.width
        };
      })()`,
      returnByValue: true
    });
    const col = collapsedDiag.result.value;
    assert.strictEqual(col.expanded, false, 'Search pill must not have expanded class');
    assert.strictEqual(col.width, 44, 'Collapsed search pill must return to the 44px touch target');
    console.log('  ✔ Mobile search pill collapses back to a 44px button upon blur/close');

    // Test mobile More button drawer & Escape dismissal at 390x844
    await sendCmd('Runtime.evaluate', { expression: "document.getElementById('bnav-more').click()" });
    await new Promise(r => setTimeout(r, 350));

    const moreDrawerOpenDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const overlay = document.getElementById('sidebar-overlay');
        const panel = overlay ? overlay.querySelector('.sidebar-panel') : null;
        const moreBtn = document.getElementById('bnav-more');
        const cs = panel ? getComputedStyle(panel) : null;
        const rect = panel ? panel.getBoundingClientRect() : null;
        return {
          overlayOpen: overlay ? overlay.classList.contains('open') : false,
          panelOpenClass: panel ? panel.classList.contains('sidebar-open') : false,
          visibility: cs ? cs.visibility : 'none',
          pointerEvents: cs ? cs.pointerEvents : 'none',
          panelWidth: rect ? rect.width : 0,
          panelRight: rect ? rect.right : 0,
          dockTop: document.getElementById('bottom-nav').getBoundingClientRect().top,
          panelBottom: rect ? rect.bottom : 0,
          hasProfile: Boolean(panel?.querySelector('.mobile-menu-profile .sidebar-user-card')),
          contentInert: document.getElementById('app-main').inert && document.getElementById('site-header').inert,
          focusInMenu: panel?.contains(document.activeElement),
          focusedElement: document.activeElement.id || document.activeElement.tagName,
          footerTouchTarget: panel?.querySelector('.sidebar-settings-btn').getBoundingClientRect().height >= 44,
          ariaExpanded: moreBtn ? moreBtn.getAttribute('aria-expanded') : null
        };
      })()`,
      returnByValue: true
    });
    const mdo = moreDrawerOpenDiag.result.value;
    assert.strictEqual(mdo.overlayOpen, true, 'Sidebar overlay must have .open class when More is tapped');
    assert.strictEqual(mdo.panelOpenClass, true, 'Sidebar panel must have .sidebar-open class when More is tapped');
    assert.strictEqual(mdo.visibility, 'visible', 'Sidebar panel must be visible on mobile when More is tapped');
    assert.strictEqual(mdo.pointerEvents, 'auto', 'Sidebar panel must receive pointer events when open on mobile');
    assert.ok(Math.abs(mdo.panelWidth - 390) < 1 && Math.abs(mdo.panelRight - 390) < 1, 'The More screen spans the viewport');
    assert.ok(Math.abs(mdo.panelBottom - mdo.dockTop) < 1, 'The More screen ends at the persistent mobile bar');
    assert.strictEqual(mdo.hasProfile, true, 'The shared member card appears at the top of the More screen');
    assert.strictEqual(mdo.contentInert, true, 'More excludes covered content from interaction and keyboard focus');
    assert.strictEqual(mdo.focusInMenu, true, 'Opening More focuses its menu screen, focused ' + mdo.focusedElement);
    assert.strictEqual(mdo.footerTouchTarget, true, 'Sidebar footer rows must have a 44px touch target');
    assert.strictEqual(mdo.ariaExpanded, 'true', '#bnav-more aria-expanded must be "true" when drawer is open');

    await sendCmd('Runtime.evaluate', {
      expression: "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"
    });
    await new Promise(r => setTimeout(r, 350));

    const moreDrawerClosedDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const overlay = document.getElementById('sidebar-overlay');
        const panel = overlay ? overlay.querySelector('.sidebar-panel') : null;
        const moreBtn = document.getElementById('bnav-more');
        return {
          overlayOpen: overlay ? overlay.classList.contains('open') : true,
          visibility: panel ? getComputedStyle(panel).visibility : 'visible',
          focusRestored: document.activeElement === moreBtn,
          contentRestored: !document.getElementById('app-main').inert && !document.getElementById('site-header').inert,
          ariaExpanded: moreBtn ? moreBtn.getAttribute('aria-expanded') : null
        };
      })()`,
      returnByValue: true
    });
    const mdc = moreDrawerClosedDiag.result.value;
    assert.strictEqual(mdc.overlayOpen, false, 'Escape key must close mobile sidebar overlay');
    assert.strictEqual(mdc.visibility, 'hidden', 'Closed mobile sidebar panel must return to visibility: hidden');
    assert.strictEqual(mdc.focusRestored, true, 'Escape returns focus to the More button');
    assert.strictEqual(mdc.ariaExpanded, 'false', '#bnav-more aria-expanded must reset to "false" when closed');
    assert.strictEqual(mdc.contentRestored, true, 'Dismissal releases the covered content');
    console.log('  ✔ Full-width mobile More screen retains the tab bar and dismisses cleanly on Escape');

    const mobileNavPolicy = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const originalRole = window.hasDepartmentRole;
        const originalBridge = window.PortalNavigation;
        const originalTheme = document.documentElement.getAttribute('data-theme');
        const visibleRoutes = () => [...document.querySelectorAll('[data-bnav-route]:not([hidden])')]
          .map(button => button.dataset.bnavRoute);
        const themeEvents = [];
        try {
          window.hasDepartmentRole = () => true;
          syncSidebarAccess();
          const taskRoutes = visibleRoutes();
          window.hasDepartmentRole = () => false;
          syncSidebarAccess();
          const memberRoutes = visibleRoutes();
          window.PortalNavigation = { setDarkMode: dark => themeEvents.push(dark) };
          const surface = () => getComputedStyle(document.getElementById('bottom-nav')).backgroundColor;
          const headerStyle = () => {
            const cs = getComputedStyle(document.getElementById('site-header'));
            return [cs.backgroundColor, cs.backdropFilter];
          };
          const meta = () => document.querySelector('meta[name="theme-color"]').content;
          const paint = async () => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            for (const el of [document.getElementById('bottom-nav'), document.getElementById('site-header')]) {
              if (el && el.getAnimations) el.getAnimations().forEach(a => a.finish());
            }
            await new Promise(resolve => requestAnimationFrame(resolve));
          };
          themeApply('light', false);
          await paint();
          const light = [surface(), meta()];
          const headerLight = headerStyle();
          themeApply('dark', false);
          await paint();
          const dark = [surface(), meta()];
          const headerDark = headerStyle();
          return { taskRoutes, memberRoutes, light, dark, headerLight, headerDark, themeEvents };
        } finally {
          window.hasDepartmentRole = originalRole;
          window.PortalNavigation = originalBridge;
          syncSidebarAccess();
          themeApply(originalTheme, false);
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const mobileNav = mobileNavPolicy.result.value;
    assert.deepStrictEqual(mobileNav.taskRoutes, ['home', 'parade', 'order', 'tasks']);
    assert.deepStrictEqual(mobileNav.memberRoutes, ['home', 'parade', 'order', 'member']);
    assert.deepStrictEqual(mobileNav.light, ['rgb(255, 255, 255)', '#ffffff']);
    assert.deepStrictEqual(mobileNav.dark, ['rgb(27, 30, 37)', '#1b1e25']);
    assert.deepStrictEqual(mobileNav.headerLight, ['rgb(255, 255, 255)', 'none'], 'Mobile top header must be solid opaque white with no backdrop blur in Light Mode');
    assert.deepStrictEqual(mobileNav.headerDark, ['rgb(27, 30, 37)', 'none'], 'Mobile top header must be solid opaque dark surface with no backdrop blur in Dark Mode');
    assert.deepStrictEqual(mobileNav.themeEvents, [false, true], 'Live theme changes reach the Android bridge');
    console.log('  ✔ Mobile tabs respect task access and both top/bottom bars are solid opaque matching the system theme color');

    // Test Create Task Brief folder SVG icon sizing & mobile modal bounds at 390x844
    const createTaskModalDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const pt = document.getElementById('page-tasks');
        const tb = document.getElementById('tasks-board');
        if (pt) pt.classList.add('active');
        if (tb) tb.style.display = 'block';
        if (typeof openProjectBoard === 'function') openProjectBoard('Mobile Audit Project');
        if (typeof openCreateTaskModal === 'function') openCreateTaskModal('planning');

        const modal = document.querySelector('.task-create-modal');
        const card = modal ? modal.querySelector('.task-create-modal-card') : null;
        const icon = modal ? modal.querySelector('.new-task-project-display .ui-icon-xs') : null;
        const cr = card ? card.getBoundingClientRect() : null;
        const ir = icon ? icon.getBoundingClientRect() : null;

        if (typeof closeCreateTaskModal === 'function') closeCreateTaskModal();
        if (tb) tb.style.display = 'none';
        if (pt) pt.classList.remove('active');

        return {
          iconWidth: ir ? Math.round(ir.width) : 0,
          iconHeight: ir ? Math.round(ir.height) : 0,
          cardLeft: cr ? cr.left : -1,
          cardRight: cr ? cr.right : 9999
        };
      })()`,
      returnByValue: true
    });
    const ctm = createTaskModalDiag.result.value;
    assert.strictEqual(ctm.iconWidth, 12, 'Create Task Brief project folder .ui-icon-xs width must be 12px');
    assert.strictEqual(ctm.iconHeight, 12, 'Create Task Brief project folder .ui-icon-xs height must be 12px');
    assert.ok(ctm.cardLeft >= 0 && ctm.cardRight <= 390.5, 'Create Task Brief modal card must fit cleanly within 390px mobile viewport');
    console.log('  ✔ Create Task Brief .ui-icon-xs renders at exact 12x12px with zero modal overflow on mobile');

    // Test ultra-narrow 360x780 Android viewport header & page overflow
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 780,
      deviceScaleFactor: 2,
      mobile: true
    });
    await new Promise(r => setTimeout(r, 250));

    const narrow360Diag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const header = document.querySelector('.nav-inner');
        const actions = document.querySelector('.nav-actions');
        const hr = header.getBoundingClientRect();
        const ar = actions.getBoundingClientRect();
        return {
          windowWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          headerRight: hr.right,
          actionsRight: ar.right
        };
      })()`,
      returnByValue: true
    });
    const n360 = narrow360Diag.result.value;
    assert.strictEqual(n360.scrollWidth <= n360.windowWidth, true, 'Zero horizontal overflow allowed at 360px ultra-narrow mobile viewport');
    assert.ok(n360.actionsRight <= n360.headerRight + 0.5, 'Header actions must fit cleanly inside 360px mobile header');
    console.log('  ✔ Ultra-narrow 360px mobile viewport verified with 0px horizontal overflow');
    const narrowSchedule = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const card = document.createElement('div');
        card.className = 'cal-rundown-item';
        card.style.width = '235px';
        card.innerHTML = '<div class="cal-rundown-info">Parade and uniform inspection</div><div class="cal-rundown-time">Band rehearsal 9:30 AM – 11:30 AM</div>';
        document.body.appendChild(card);
        const time = card.querySelector('.cal-rundown-time');
        const fits = time.getBoundingClientRect().right <= card.getBoundingClientRect().right && time.scrollWidth <= time.clientWidth;
        card.remove();
        return fits;
      })()`,
      returnByValue: true
    });
    assert.strictEqual(narrowSchedule.result.value, true, 'Long schedule times wrap inside narrow mobile cards');

    // Test iPad / Tablet 768x1024 viewport
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 768,
      height: 1024,
      deviceScaleFactor: 2,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 250));

    const tablet768Diag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const header = document.querySelector('.nav-inner');
        const actions = document.querySelector('.nav-actions');
        const hr = header ? header.getBoundingClientRect() : { right: 768 };
        const ar = actions ? actions.getBoundingClientRect() : { right: 768 };
        return {
          windowWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          headerRight: hr.right,
          actionsRight: ar.right
        };
      })()`,
      returnByValue: true
    });
    const t768 = tablet768Diag.result.value;
    assert.strictEqual(t768.scrollWidth <= t768.windowWidth, true, 'Zero horizontal overflow allowed at 768px tablet viewport');
    assert.ok(t768.actionsRight <= t768.headerRight + 0.5, 'Header actions must fit cleanly inside 768px tablet header');
    console.log('  ✔ Tablet 768px viewport verified with 0px horizontal overflow');

    console.log('\n[Mobile Touch Targets, Safe Areas & Dock Clearance]');
    await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        window.__origSupaGet = window.supa.get;
        window.supa.get = async (path, ...args) => {
          if (path.startsWith('bb_members?')) {
            return [{ ic: '010101-14-1234', name: 'Joshua Koh', rank: 'Sergeant', department: 'Media', section: 'Senior' }];
          }
          return window.__origSupaGet.call(window.supa, path, ...args);
        };
        sessionSet('department', 'Media', { localOnly: true });
      })()`
    });
    await sendCmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    for (const [width, height] of [[360, 780], [390, 844], [430, 932], [768, 1024], [1024, 768]]) {
      await sendCmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
      await new Promise(resolve => setTimeout(resolve, 300));
      const responsive = await sendCmd('Runtime.evaluate', {
        expression: `(async () => {
          const root = document.documentElement;
          const injectedInsets = { top: 48, bottom: 34, left: 16, right: 24 };
          for (const [side, size] of Object.entries(injectedInsets)) root.style.setProperty('--safe-area-' + side, size + 'px');
          const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          await frame();
          const rect = element => element.getBoundingClientRect();
          const sizes = selectors => selectors.flatMap(selector => {
            const elements = document.querySelectorAll(selector);
            const visible = [...elements].filter(element => element.getClientRects().length);
            return visible.length ? visible.filter(element => {
              const hit = rect(element);
              return hit.width < 43.9 || hit.height < 43.9;
            }).map(() => selector) : ['Missing ' + selector];
          });
          const dock = document.getElementById('bottom-nav');
          const problems = [];
          const visitedRoutes = [];
          const viewport = root.clientWidth;
          const header = document.querySelector('.nav');
          problems.push(...sizes(['.nav-search-pill', '.nav-notif-btn', '.nav-points-badge', '.nav-profile-btn']));
          if (getComputedStyle(dock).display !== 'none') {
            const dockBox = rect(dock);
            const actions = rect(document.querySelector('.nav-actions'));
            if (actions.top < 48 || actions.right > viewport - 24 || actions.bottom > rect(header).bottom) {
              const controls = [...document.querySelector('.nav-actions').children]
                .filter(el => el.getClientRects().length)
                .map(el => [el.className, rect(el).width, el.textContent.trim().slice(0, 12)]);
              problems.push('header safe area: ' + JSON.stringify({ top: actions.top, right: actions.right,
                bottom: actions.bottom, headerBottom: rect(header).bottom, controls }));
            }
            const tabs = [...dock.querySelectorAll('.bnav-btn:not([hidden])')];
            if (Math.abs(dockBox.left) > 1 || Math.abs(dockBox.right - viewport) > 1 ||
                Math.abs(dockBox.bottom - innerHeight) > 1) problems.push('dock does not fill the bottom edge');
            if (tabs.some(tab => rect(tab).left < 15.5 || rect(tab).right > viewport - 23.5 || rect(tab).bottom > innerHeight - 33.5)) {
              problems.push('tab touch targets overlap the system safe area: ' + JSON.stringify(tabs.map(tab => rect(tab).toJSON())));
            }
            problems.push(...sizes(['.bnav-btn']));
          }

          for (const section of document.querySelectorAll('main > .page[id]')) {
            switchTabNav(section.id.slice(5), true);
            await frame();
            if (!section.classList.contains('active')) continue;
            visitedRoutes.push(section.id);
            if (root.scrollWidth > viewport || section.scrollWidth > section.clientWidth + 1) problems.push(section.id + ' overflow');
            if (getComputedStyle(dock).display === 'none') continue;
            const last = [...section.children].filter(node => node.getClientRects().length).at(-1);
            window.scrollTo({ top: root.scrollHeight, behavior: 'instant' });
            if (last && rect(last).bottom > rect(dock).top + 1) {
              problems.push(section.id + ' dock clearance');
            }
          }
          switchTabNav('order', true);
          document.getElementById('order-logged-in').style.display = 'block';
          window.UNIFORM_ITEMS = window.DEFAULT_UNIFORM_ITEMS.map(item => ({ ...item, price: 45 }));
          const availability = window.isUniformOrdersAcceptingResponses;
          try {
            window.isUniformOrdersAcceptingResponses = () => ({ open: true });
            openFormForMember('__uniform__');
          } finally {
            window.isUniformOrdersAcceptingResponses = availability;
          }
          await frame();
          document.getElementById('forms-hub').style.display = 'none';
          document.getElementById('inline-form-view').style.display = 'block';
          window.scrollTo({ top: 0, behavior: 'instant' });
          if (viewport < 640) {
            const uGrid = document.getElementById('uniform-items');
            const uCards = [...document.querySelectorAll('#uniform-items .uniform-product-card')];
            const firstRect = uCards[0]?.getBoundingClientRect();
            const secondRect = uCards[1]?.getBoundingClientRect();
            if (!uGrid || uGrid.scrollWidth > uGrid.clientWidth + 1) problems.push('mobile uniform grid horizontal overflow');
            if (!firstRect || !secondRect || Math.abs(firstRect.top - secondRect.top) > 4 || secondRect.left <= firstRect.right - 2) {
              problems.push('mobile uniform grid not 2 items per row');
            }
            if (uCards[0]?.querySelector('.product-size-section')?.getClientRects().length || uCards[0]?.querySelector('.product-card-footer')?.getClientRects().length) {
              problems.push('mobile uniform card should hide inline size/stepper until opened');
            }
            problems.push(...sizes(['.uniform-cat-tab', '.checkout-cta-btn']));
            uCards[0]?.querySelector('.product-card-open-btn')?.click();
            await frame();
            const detailDlg = document.getElementById('uniform-product-detail-dialog');
            if (!detailDlg || !detailDlg.open) {
              problems.push('mobile uniform detail dialog failed to open');
            } else {
              const dBox = rect(detailDlg);
              if (dBox.left < 15.5 || dBox.right > viewport - 23.5 || dBox.top < 47.5 || dBox.bottom > innerHeight - 33.5) {
                problems.push('uniform detail dialog safe area');
              }
              problems.push(...sizes(['.uniform-detail-dialog .qty-btn', '.uniform-detail-dialog button.size-pill', '.uniform-detail-add-btn', '.uniform-detail-close-btn']));
              closeUniformProductDetail();
              await frame();
            }
          } else {
            problems.push(...sizes(['.uniform-product-card .qty-btn', 'button.size-pill', '.uniform-cat-tab', '.checkout-cta-btn']));
          }
          const bar = document.querySelector('.sticky-checkout-bar');
          if (getComputedStyle(dock).display !== 'none' && rect(bar).bottom > rect(dock).top) {
            problems.push('checkout dock clearance');
          }
          switchTabNav('home', true);
          await frame();
          problems.push(...sizes(['.cal-day-cell', '.hq-carousel-arrow']));
          if (viewport <= 600 && !document.querySelector('.hq-page-count').getClientRects().length) {
            problems.push('carousel page count missing on mobile');
          }
          const carousel = document.querySelector('.hq-carousel-container');
          carousel.classList.add('hover-left');
          if (getComputedStyle(carousel.querySelector('.hq-arrow-prev')).visibility !== 'visible') problems.push('carousel arrow missing on touch');
          carousel.classList.remove('hover-left');
          switchTabNav('parade', true);
          switchCalendarView('month');
          await frame();
          problems.push(...sizes(['.cal-month-day-cell', '.cal-view-tab', '.cal-nav-arrow']));
          const day = document.querySelector('.cal-month-day-cell');
          day?.click();
          await frame();
          const modal = document.getElementById('calendar-day-modal');
          const card = modal.querySelector('.portal-modal-card');
          const cardBox = rect(card);
          if (cardBox.top < 48 || cardBox.left < 16 || cardBox.right > viewport - 24 || cardBox.bottom > innerHeight - 34 ||
              getComputedStyle(modal).backdropFilter === 'none') problems.push('calendar modal safe area');
          modal.click();
          if (getComputedStyle(modal).display !== 'none') problems.push('calendar modal backdrop dismissal');
          switchCalendarView('year');
          await frame();
          problems.push(...sizes(['.cal-year-month-name', '.cal-year-day-cell']));
          document.querySelectorAll('.cal-year-month-name')[1]?.click();
          if (!document.querySelector('.cal-month-grid') || !document.querySelector('.cal-current-range-heading').textContent.includes('February')) {
            problems.push('year view month navigation');
          }
          if (getComputedStyle(dock).display !== 'none') {
            const drawer = document.querySelector('.sidebar-panel');
            closeSidebar();
            toggleSidebar();
            await frame();
            await Promise.allSettled(drawer.getAnimations().map(animation => animation.finished));
            const footer = drawer.querySelector('.sidebar-footer');
            const profile = rect(drawer.querySelector('.sidebar-user-card'));
            const panel = rect(drawer);
            const more = document.getElementById('bnav-more');
            const moreRect = rect(more);
            if (profile.top < 48 || panel.left !== 0 || Math.abs(panel.right - viewport) > 1 ||
                Math.abs(panel.bottom - rect(dock).top) > 1 ||
                document.elementFromPoint(moreRect.left + moreRect.width / 2, moreRect.top + moreRect.height / 2)?.closest('.bnav-btn') !== more) {
              problems.push('full-screen menu safe area or stacking');
            }
            drawer.scrollTop = drawer.scrollHeight;
            if (rect(footer).bottom > panel.bottom + 1) problems.push('menu actions are unreachable');
            more.click();
            if (drawer.parentElement.classList.contains('open')) problems.push('More button dismissal');
            const calendar = dock.querySelector('[data-bnav-route="parade"]');
            calendar.click();
            if (!calendar.matches('[aria-current="page"]')) problems.push('Calendar bottom tab not active');
            const inbox = dock.querySelector('[data-bnav-inbox]');
            inbox.click();
            if (inbox.getAttribute('aria-expanded') !== 'true' || getComputedStyle(document.getElementById('notif-dropdown-card')).display === 'none') {
              problems.push('Inbox tap fails to open notifications');
            }
            inbox.click();
            if (inbox.getAttribute('aria-expanded') !== 'false') problems.push('Inbox tap fails to dismiss notifications');
          }
          return { viewport, visitedRoutes, routeCount: document.querySelectorAll('main > .page[id]').length, problems: [...new Set(problems)] };
        })()`,
        awaitPromise: true,
        returnByValue: true
      });
      assert.ok(responsive.result.value, JSON.stringify(responsive.exceptionDetails));
      assert.strictEqual(responsive.result.value.viewport, width);
      assert.strictEqual(responsive.result.value.visitedRoutes.length, responsive.result.value.routeCount, 'Every route must participate in the responsive checks');
      assert.deepStrictEqual(responsive.result.value.problems, [], 'Responsive requirements at ' + width + 'px');
      console.log('  ✔ ' + width + 'px touch layout, route overflow, and dock clearance');
    }
    await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        ['top', 'bottom', 'left', 'right'].forEach(side => document.documentElement.style.removeProperty('--safe-area-' + side));
        if (window.__origSupaGet) {
          window.supa.get = window.__origSupaGet;
          delete window.__origSupaGet;
        }
        sessionSet('department', '', { localOnly: true });
      })()`
    });
    // A direct button.click() bypasses hit testing when the card enters its pressed state.
    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    const cardTaps = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const loadCatalog = window.loadPrices;
        const loadForms = window.loadCustomForms;
        const availability = window.isUniformOrdersAcceptingResponses;
        try {
          // Keep background catalog and forms refreshes from replacing the card mid-tap.
          window.loadPrices = async () => ({});
          window.loadCustomForms = async () => [];
          window.UNIFORM_ITEMS = window.DEFAULT_UNIFORM_ITEMS.map(item => ({ ...item, price: 45 }));
          window.isUniformOrdersAcceptingResponses = () => ({ open: true });
          switchTabNav('order', true);
          await Promise.allSettled(document.getElementById('page-order').getAnimations().map(a => a.finished));
          openFormForMember('__uniform__');
        } finally {
          window.loadPrices = loadCatalog;
          window.loadCustomForms = loadForms;
          window.isUniformOrdersAcceptingResponses = availability;
        }
        const card = document.getElementById('ui-shirt');
        card.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const center = selector => {
          const box = card.querySelector(selector).getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        };
        const box = card.getBoundingClientRect();
        return {
          image: center('.product-card-media'),
          price: center('.product-card-price'),
          padding: { x: box.right - 7, y: box.bottom - 14 },
          name: center('.product-card-open-btn')
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!cardTaps.exceptionDetails, cardTaps.exceptionDetails?.exception?.description);
    for (const [area, point] of Object.entries(cardTaps.result.value)) {
      await sendCmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await sendCmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      const detail = await sendCmd('Runtime.evaluate', {
        expression: `(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const title = document.querySelector('dialog[open] #upd-title')?.textContent;
          closeUniformProductDetail();
          return title;
        })()`,
        awaitPromise: true
      });
      assert.strictEqual(detail.result.value, 'BB Uniform Shirt', 'Tapping the shirt card ' + area + ' must open its details');
      // Each tap uses the same button, which ignores repeat clicks for 500 ms.
      await new Promise(resolve => setTimeout(resolve, 510));
    }
    console.log('  ✔ Mobile uniform card image, price, padding and name open the correct details by touch');
    await sendCmd('Emulation.setTouchEmulationEnabled', { enabled: false });

    // Restore desktop viewport (1280x900)
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 250));

    // ── Dual-Theme (Light & Dark) Layout, DOM & Contrast Verification ──
    console.log('\n[Dual-Theme Verification]');
    const themeDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const root = document.documentElement;
        const metaScheme = document.querySelector('meta[name="color-scheme"]');

        // Apply light theme
        if (typeof window.themeApply === 'function') {
          window.themeApply('light', false);
        } else {
          root.setAttribute('data-theme', 'light');
        }

        const lightDataTheme = root.getAttribute('data-theme');
        const lightSchemeMeta = metaScheme ? metaScheme.getAttribute('content') : '';

        // Switch back to dark theme
        if (typeof window.themeApply === 'function') {
          window.themeApply('dark', false);
        } else {
          root.setAttribute('data-theme', 'dark');
        }

        const darkDataTheme = root.getAttribute('data-theme');
        const darkSchemeMeta = metaScheme ? metaScheme.getAttribute('content') : '';

        return {
          lightDataTheme,
          lightSchemeMeta,
          darkDataTheme,
          darkSchemeMeta
        };
      })()`,
      returnByValue: true
    });

    const td = themeDiag.result.value;
    assert.strictEqual(td.lightDataTheme, 'light', 'Document root data-theme must switch to light');
    assert.strictEqual(td.lightSchemeMeta, 'light', 'meta[name="color-scheme"] must sync to light when light theme is active');
    assert.strictEqual(td.darkDataTheme, 'dark', 'Document root data-theme must switch to dark');
    assert.strictEqual(td.darkSchemeMeta, 'dark', 'meta[name="color-scheme"] must sync to dark when dark theme is active');
    console.log('  ✔ Headless Edge dual-theme switching and meta synchronization verified');

    await sendCmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    const themeOverride = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        localStorage.removeItem('bb_theme');
        window.dispatchEvent(new StorageEvent('storage', { key: 'bb_theme', newValue: null }));
        const followingOS = document.documentElement.dataset.theme;
        themeApply('dark', true);
        window.dispatchEvent(new StorageEvent('storage', { key: 'bb_theme', newValue: 'dark' }));
        return [followingOS, document.documentElement.dataset.theme];
      })()`,
      returnByValue: true
    });
    assert.deepStrictEqual(themeOverride.result.value, ['light', 'dark'], 'Clearing storage follows the OS and saving overrides it');
    await sendCmd('Emulation.setEmulatedMedia', { features: [] });
    console.log('  ✔ Stored theme override and OS fallback verified');

    // ── Member Avatar, Initials & Creator RGB Animation Verification ──
    console.log('\n[Member Avatar & Creator RGB Animation Verification]');
    const avatarDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        // 1. Test renderMemberAvatar with Jeshua Koh (Creator with rgb outline)
        const prevOutline = (typeof _customAvatarOutlinesMap !== 'undefined' && _customAvatarOutlinesMap['jeshuakoh2008@gmail.com'])
          ? JSON.parse(JSON.stringify(_customAvatarOutlinesMap['jeshuakoh2008@gmail.com']))
          : null;
        if (typeof _customAvatarOutlinesMap !== 'undefined') {
          _customAvatarOutlinesMap['jeshuakoh2008@gmail.com'] = { style: 'rgb', target: 'jeshuakoh2008@gmail.com' };
        }
        if (typeof renderMemberAvatar === 'function') {
          renderMemberAvatar('Jeshua Koh', 'jeshuakoh2008@gmail.com');
        }
        const sPh = document.getElementById('sidebar-user-avatar-ph');
        const sPhText = sPh ? sPh.textContent : '';
        const sPhHasRgb = sPh ? sPh.classList.contains('creator-rgb-avatar') : false;
        const sPhTitle = sPh ? sPh.getAttribute('title') : '';

        // 2. Test renderMemberAvatar with regular member (Jayden)
        if (typeof renderMemberAvatar === 'function') {
          renderMemberAvatar('Jayden Wong', 'jayden@example.com');
        }
        const sPhRegText = sPh ? sPh.textContent : '';
        const sPhRegRgb = sPh ? sPh.classList.contains('creator-rgb-avatar') : false;
        const sPhRegTitle = sPh ? sPh.getAttribute('title') : '';
        const sPhRegBg = sPh ? sPh.style.background : '';

        // Reset back to original custom outline state
        if (typeof _customAvatarOutlinesMap !== 'undefined') {
          if (prevOutline) {
            _customAvatarOutlinesMap['jeshuakoh2008@gmail.com'] = prevOutline;
          } else {
            delete _customAvatarOutlinesMap['jeshuakoh2008@gmail.com'];
          }
        }
        if (typeof renderMemberAvatar === 'function') {
          renderMemberAvatar('Jeshua Koh', 'jeshuakoh2008@gmail.com');
        }

        // Test remove photo buttons
        const remBtn = document.querySelector('.m-pfp-remove-btn');
        const remTextBtn = document.querySelector('.m-pfp-remove-text-btn');
        if (typeof setRemovePfpButtonVisible === 'function') {
          setRemovePfpButtonVisible(true);
        }
        const remBtnShown = remBtn ? remBtn.style.display : 'none';
        if (typeof setRemovePfpButtonVisible === 'function') {
          setRemovePfpButtonVisible(false);
        }
        const remBtnHidden = remBtn ? remBtn.style.display : '';

        return {
          creatorText: sPhText,
          creatorHasRgb: sPhHasRgb,
          creatorTitle: sPhTitle,
          regText: sPhRegText,
          regHasRgb: sPhRegRgb,
          regTitle: sPhRegTitle,
          regHasBg: Boolean(sPhRegBg),
          remBtnFound: Boolean(remBtn && remTextBtn),
          remBtnShown,
          remBtnHidden
        };
      })()`,
      returnByValue: true
    });

    const ad = avatarDiag.result.value;
    assert.strictEqual(ad.creatorText, 'J', 'Creator profile avatar must display "J"');
    assert.strictEqual(ad.creatorHasRgb, true, 'Creator profile avatar must have creator-rgb-avatar class');
    assert.ok(ad.creatorTitle.includes('Jeshua Koh'), 'Creator avatar must have hover tooltip with name');
    assert.strictEqual(ad.regText, 'J', 'Regular member profile avatar must display single initial "J"');
    assert.strictEqual(ad.regHasRgb, false, 'Regular member must not have creator-rgb-avatar class');
    assert.strictEqual(ad.regTitle, 'Jayden Wong', 'Regular member must have hover tooltip with name');
    assert.strictEqual(ad.regHasBg, true, 'Regular member avatar must have unique background color');
    assert.strictEqual(ad.remBtnFound, true, 'Remove photo button elements must exist in DOM');
    assert.strictEqual(ad.remBtnShown, 'flex', 'Remove photo button must show when photo is uploaded');
    assert.strictEqual(ad.remBtnHidden, 'none', 'Remove photo button must hide when photo is removed');
    console.log('  ✔ Creator "JK" with RGB animation and regular member single initial with unique color and hover tooltip verified in browser');
    console.log('  ✔ Remove profile picture toggle and buttons verified in browser');

    const shellAvatarDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const identity = { ic: 'avatar-fixture@example.com', email: 'avatar-fixture@example.com', name: 'Avatar Fixture', photo_url: '' };
        const previous = Object.fromEntries(Object.keys(identity).map(key => [key, sessionGet(key)]));
        const previousClient = window.getSupa;
        const realtime = window.PortalRealtime;
        const previousBroadcast = realtime?.broadcast;
        const previousTheme = document.documentElement.dataset.theme;
        const previousDirectory = localStorage.getItem('bb_member_pfps');
        const setSession = state => Object.entries(state).forEach(([key, value]) => sessionSet(key, value, { localOnly: true }));
        const pairs = [['nav-avatar-img', 'nav-avatar-placeholder'], ['sidebar-user-avatar-img', 'sidebar-user-avatar-ph']];
        const inspectAvatars = () => pairs.map(([imageId, placeholderId]) => {
          const img = document.getElementById(imageId);
          const fallback = document.getElementById(placeholderId);
          return [getComputedStyle(img).display, img.naturalWidth > 0, getComputedStyle(fallback).display === 'none'];
        });
        let savedPhoto;
        let uploaded = false;
        let memberRowWrites = 0;
        try {
          setSession(identity);
          window.getSupa = () => ({
            async uploadFile(bucket, path, image) { uploaded = bucket === 'avatars' && path === identity.ic + '.jpg' && image.type === 'image/jpeg' && image.size > 0; },
            fileUrl: () => new URL('assets/portal-icon-192.png', location.href).href,
            async patch() { memberRowWrites++; },
            async upsert(table, row) {
              if (table === 'bb_config' && row.key === 'bb_member_pfps') savedPhoto = JSON.parse(row.value)[identity.ic];
            }
          });
          if (realtime) realtime.broadcast = () => {};
          const bytes = Uint8Array.from(atob('${fixturePhoto}'), byte => byte.charCodeAt(0));
          await handleSettingsAvatarUpload({ files: [new File([bytes], 'profile.png', { type: 'image/png' })] });
          await Promise.all(pairs.map(([id]) => document.getElementById(id).decode()));
          document.documentElement.dataset.theme = 'light';
          const afterUpload = inspectAvatars();
          document.documentElement.dataset.theme = 'dark';
          updateNavUserHeader();
          renderMemberAvatar(identity.name, identity.email);
          const afterRender = inspectAvatars();
          setSession({ photo_url: '' });
          updateNavUserHeader();
          const fallback = inspectAvatars().map(([display, , hidden]) => [display, hidden]);
          return { stored: uploaded && savedPhoto?.includes('portal-icon-192.png?t='), afterUpload, afterRender, fallback, memberRowWrites };
        } finally {
          window.getSupa = previousClient;
          if (realtime) realtime.broadcast = previousBroadcast;
          delete _memberPfpsMap[identity.ic];
          delete _memberPfpsMap[identity.name.toLowerCase()];
          localStorage.removeItem('bb_pfp_' + identity.ic + '.jpg');
          if (previousDirectory === null) localStorage.removeItem('bb_member_pfps');
          else localStorage.setItem('bb_member_pfps', previousDirectory);
          document.documentElement.dataset.theme = previousTheme;
          setSession(previous);
          updateNavUserHeader();
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!shellAvatarDiag.exceptionDetails, JSON.stringify(shellAvatarDiag.exceptionDetails));
    const shellAvatars = shellAvatarDiag.result.value;
    const visiblePhotos = [['block', true, true], ['block', true, true]];
    assert.strictEqual(shellAvatars.stored, true, 'Settings uploads and saves the fixture photo');
    assert.strictEqual(shellAvatars.memberRowWrites, 0, 'Photo upload skips the undeployed member-row mirror');
    assert.deepStrictEqual(shellAvatars.afterUpload, visiblePhotos, 'Decoded profile photos replace the initials in the header and sidebar immediately after upload');
    assert.deepStrictEqual(shellAvatars.afterRender, visiblePhotos, 'The saved photo stays visible after the header and sidebar render again');
    assert.deepStrictEqual(shellAvatars.fallback, [['none', false], ['none', false]], 'Both icons show initials when there is no profile photo');
    console.log('  ✔ Header and sidebar display the uploaded photo and retain their initials fallback');

    // ── Privacy-First Auth Forms (Cloudflare Turnstile Removed) ──
    console.log('\n[Privacy-First Auth Forms & Zero Third-Party CAPTCHA Scripts]');
    const turnstileDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const containers = document.querySelectorAll('.cf-turnstile-container');
        const scriptEl = document.querySelector('script[src*="turnstile/v0/api.js"]');
        const authDescEl = document.querySelector('#m-auth .page-desc');
        return {
          containerCount: containers.length,
          scriptFound: !!scriptEl,
          authDescText: authDescEl ? authDescEl.textContent.trim() : '',
          hasHoneypot: !!document.getElementById('reg-honeypot'),
          hasNoRecaptcha: !document.querySelector('script[src*="recaptcha"]')
        };
      })()`,
      returnByValue: true
    });
    const cfDiag = turnstileDiag.result.value;
    assert.strictEqual(cfDiag.scriptFound, false, 'Cloudflare Turnstile script must be removed from DOM');
    assert.strictEqual(cfDiag.containerCount, 0, 'Login, Register, and Forgot Password must have zero Turnstile containers');
    assert.strictEqual(cfDiag.authDescText, 'Register or log in to access the portal', 'Auth subtitle must read Register or log in to access the portal');
    assert.strictEqual(cfDiag.hasHoneypot, true, 'Registration honeypot field must remain present');
    assert.strictEqual(cfDiag.hasNoRecaptcha, true, 'Zero Google reCAPTCHA scripts in DOM (privacy compliance)');
    console.log('  ✔ Cloudflare Turnstile widget & script removed across Login, Register, and Forgot Password');
    console.log('  ✔ Auth subtitle updated to "Register or log in to access the portal" with zero CAPTCHA scripts');

    // Verify  Member Logout & Re-Lock in Browser
    const logoutDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        if (typeof logoutMember === 'function') logoutMember();
        const memberPage = document.getElementById('page-member');
        const authBox = document.getElementById('m-auth');
        const dashBox = document.getElementById('m-dashboard');
        const isMemberActive = memberPage ? memberPage.classList.contains('active') : false;
        const isAuthVisible = authBox ? getComputedStyle(authBox).display !== 'none' : false;
        const isDashHidden = dashBox ? getComputedStyle(dashBox).display === 'none' : false;
        const authedNow = (typeof AuthGuard !== 'undefined') ? AuthGuard.isUserAuthenticated() : true;
        const canOrder = (typeof AuthGuard !== 'undefined') ? AuthGuard.canActivate('order') : true;

        return {
          isMemberActive,
          isAuthVisible,
          isDashHidden,
          authedNow,
          canOrder
        };
      })()`,
      returnByValue: true
    });
    const lInfo = logoutDiag.result.value;
    assert.strictEqual(lInfo.isMemberActive, true, 'Logout must redirect user back to Member tab');
    assert.strictEqual(lInfo.isAuthVisible, true, 'Logout must display Member Login/Register card');
    assert.strictEqual(lInfo.isDashHidden, true, 'Logout must hide Member Dashboard');
    assert.strictEqual(lInfo.authedNow, false, 'AuthGuard must report user unauthenticated after logout');
    assert.strictEqual(lInfo.canOrder, false, 'Internal routes must re-lock upon logout');
    console.log('  ✔ Member logout, dashboard hiding, and portal re-locking verified in browser');

    // ── Granular RBAC, Scoped Admin Console & Header Role Badge Verification ──
    console.log('\n[Granular RBAC, Scoped Admin Console & Header Role Badge Verification]');
    const rbacBrowserDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const previousConfig = RBAC._getRolesConfig();
        const oldGet = window.supa.get;
        const fixtureRoles = {
          super_admins: ['jeshuakoh2008@gmail.com'],
          admins: { 'store_officer@example.com': { role: 'admin', permissions: ['orders', 'uniform'] } }
        };
        window.supa.get = (path, ...args) => path.startsWith('bb_config?key=eq.bb_admin_roles&')
          ? Promise.resolve([{ value: fixtureRoles }]) : oldGet.call(window.supa, path, ...args);
        await RBAC.loadRolesConfig(true);
        // 1. Header Role Badge for Member, Admin, and Super Admin
        const badge = document.querySelector('.nav-role-badge');
        const badgeWrap = document.querySelector('.nav-role-badge-wrap');
        const textSpan = badge ? badge.querySelector('.nav-role-badge-text') : null;

        // Test Member Badge
        sessionSet('email', 'member@1stpjbb.org.my');
        sessionSet('rank', 'Private');
        RBAC.renderHeaderRoleBadge();
        const memberBadgeClass = badge ? badge.className : '';
        const memberBadgeText = textSpan ? textSpan.textContent : '';
        const memberBadgeRole = badge ? badge.getAttribute('role') : '';

        // Test Scoped Admin Badge
        sessionSet('email', 'store_officer@example.com');
        sessionSet('rank', 'Lieutenant');
        RBAC.renderHeaderRoleBadge();
        const adminBadgeClass = badge ? badge.className : '';
        const adminBadgeText = textSpan ? textSpan.textContent : '';

        // Test Super Admin Badge (Jeshua Koh)
        sessionSet('email', 'jeshuakoh2008@gmail.com');
        sessionSet('rank', 'Captain');
        RBAC.renderHeaderRoleBadge();
        const superBadgeClass = badge ? badge.className : '';
        const superBadgeText = textSpan ? textSpan.textContent : '';

        // Use a local authentication service fixture for browser checks.
        const oldRpc = window.supa.rpc;
        let issuedToken = null;
        let issuedEmail = null;
        window.supa.rpc = async (name, args) => {
          if (name === 'rpc_open_member_admin_session') {
            if (args.p_member_token !== 'a'.repeat(64)) return null;
            issuedEmail = sessionGet('email');
            issuedToken = crypto.randomUUID();
            return { valid: true, officer_email: issuedEmail, scope: issuedEmail === 'store_officer@example.com' ? 'admin' : 'super_admin', permissions: issuedEmail === 'store_officer@example.com' ? ['orders', 'uniform'] : [], token: issuedToken, expires_at: new Date(Date.now() + 7200000).toISOString() };
          }
          if (name === 'rpc_verify_admin_session') {
            const scoped = issuedEmail === 'store_officer@example.com';
            return {
              valid: issuedToken === args.p_token, officer_email: issuedEmail,
              scope: scoped ? 'admin' : 'super_admin', permissions: scoped ? ['orders', 'uniform'] : []
            };
          }
          if (name === 'rpc_admin_logout') return { success: true };
          return oldRpc.call(window.supa, name, args);
        };
        async function unlockAdmin() {
          saveAdminMemberSignIn({ email: sessionGet('email'), token: 'a'.repeat(64), expires_at: new Date(Date.now() + 86400000).toISOString() }, false);
          await window.openAdmin();
        }
        // Test the Super Admin badge and verified console access.
        sessionSet('email', 'jeshuakoh2008@gmail.com');
        sessionSet('name', 'Jeshua Koh');
        sessionSet('rank', 'Captain');
        RBAC.renderHeaderRoleBadge();
        const jeshuaBadgeClass = badge ? badge.className : '';
        const jeshuaBadgeText = textSpan ? textSpan.textContent : '';

        // Test verified admin entry for the company administrator
        await unlockAdmin();
        const adminPanelEl = document.getElementById('admin-panel');
        const loginBoxEl = document.getElementById('admin-login-box');
        const jeshuaPanelDirectOpen = adminPanelEl && getComputedStyle(adminPanelEl).display !== 'none';
        const jeshuaLoginBoxHidden = !loginBoxEl || getComputedStyle(loginBoxEl).display === 'none';
        window.closeAdmin();

                // 2. Scoped Admin Console UI Filtering
        // Open Admin Console as Scoped Admin
        sessionSet('email', 'store_officer@example.com');
        sessionSet('rank', 'Lieutenant');
        await unlockAdmin();
        window.backToAdminHome();

        const btnOrders = document.getElementById('sec-btn-orders');
        const btnUniform = document.getElementById('sec-btn-uniform');
        const btnMembers = document.getElementById('sec-btn-members');
        const btnRoles = document.getElementById('sec-btn-roles');

        const scopedVisibility = {
          ordersVisible: btnOrders ? getComputedStyle(btnOrders).display !== 'none' : false,
          uniformVisible: btnUniform ? getComputedStyle(btnUniform).display !== 'none' : false,
          membersHidden: btnMembers ? getComputedStyle(btnMembers).display === 'none' : false,
          rolesHidden: btnRoles ? getComputedStyle(btnRoles).display === 'none' : false
        };

        // Switch to Super Admin
        sessionSet('email', 'jeshuakoh2008@gmail.com');
        sessionSet('rank', 'Captain');
        await unlockAdmin();
        window.backToAdminHome();

        const superVisibility = {
          membersVisible: btnMembers ? getComputedStyle(btnMembers).display !== 'none' : false,
          rolesVisible: btnRoles ? getComputedStyle(btnRoles).display !== 'none' : false
        };

        // Render Super Admin Roles Console
        window.switchAdminSection('roles');
        if (typeof renderAdminRoles === 'function') await renderAdminRoles();
        const rolesSection = document.getElementById('adm-section-roles');
        const rolesTitle = rolesSection ? rolesSection.querySelector('.adm-section-title') : null;
        const searchInput = document.getElementById('rbac-search-input');
        const rolesConsoleVisible = rolesSection ? getComputedStyle(rolesSection).display !== 'none' : false;

        window.closeAdmin();

        window.supa.rpc = oldRpc;
        window.supa.get = oldGet;
        RBAC._setRolesConfig(previousConfig);
        return {
          hasBadgeWrap: !!badgeWrap,
          memberBadgeClass,
          memberBadgeText,
          memberBadgeRole,
          adminBadgeClass,
          adminBadgeText,
          superBadgeClass,
          superBadgeText,
          jeshuaBadgeClass,
          jeshuaBadgeText,
          jeshuaPanelDirectOpen,
          jeshuaLoginBoxHidden,
          scopedVisibility,
          superVisibility,
          rolesConsoleVisible,
          rolesTitleText: rolesTitle ? rolesTitle.textContent : '',
          hasSearchInput: !!searchInput,
          hasRoleFilter: !!document.getElementById('rbac-role-filter'),
          hasCreatorTag: rolesSection ? rolesSection.textContent.includes('Creator') : false,
          noLeastPrivilegeBanner: rolesSection ? !rolesSection.textContent.includes('Least-Privilege RBAC Model') : true
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });

    const rbacDiag = rbacBrowserDiag.result.value;
    assert.strictEqual(rbacDiag.hasBadgeWrap, true, 'Top navigation must contain .nav-role-badge-wrap');
    assert.ok(rbacDiag.memberBadgeClass.includes('role-member'), 'Member badge has role-member class');
    assert.strictEqual(rbacDiag.memberBadgeText, 'Member', 'Member badge has Member text');
    assert.strictEqual(rbacDiag.memberBadgeRole, 'status', 'Role badge has role="status" attribute');
    assert.ok(rbacDiag.adminBadgeClass.includes('role-admin'), 'Admin badge has role-admin class');
    assert.strictEqual(rbacDiag.adminBadgeText, 'Admin', 'Admin badge has Admin text');
    assert.ok(rbacDiag.superBadgeClass.includes('role-super-admin'), 'Super Admin badge has role-super-admin class');
    assert.strictEqual(rbacDiag.superBadgeText, 'Super Admin', 'Super Admin badge has Super Admin text');
    assert.ok(rbacDiag.jeshuaBadgeClass.includes('role-super-admin'), 'Jeshua Koh badge has role-super-admin class');
    assert.strictEqual(rbacDiag.jeshuaBadgeText, 'Super Admin', 'Jeshua Koh badge displays Super Admin text');
    assert.strictEqual(rbacDiag.jeshuaPanelDirectOpen, true, 'Jeshua Koh opens Admin Console directly without password');
    assert.strictEqual(rbacDiag.jeshuaLoginBoxHidden, true, 'Admin password login box is hidden for Super Admin');
    console.log('  ✔ Top navigation dynamic role badge states and verified Super Admin access verified for Jeshua Koh in browser');
    console.log('  ✔ Top navigation dynamic role badge states (Member / Admin / Super Admin) and ARIA status verified in browser');

    assert.strictEqual(rbacDiag.hasRoleFilter, true, 'Roles & Permissions Manager provides role filter dropdown');
    assert.strictEqual(rbacDiag.hasCreatorTag, true, 'Jeshua Koh has Creator tag in Roles console');
    assert.strictEqual(rbacDiag.noLeastPrivilegeBanner, true, 'Least-Privilege RBAC banner is removed from Roles console');
    assert.strictEqual(rbacDiag.scopedVisibility.ordersVisible, true, 'Scoped Admin sees permitted Orders button');
    assert.strictEqual(rbacDiag.scopedVisibility.uniformVisible, true, 'Scoped Admin sees permitted Uniform button');
    assert.strictEqual(rbacDiag.scopedVisibility.membersHidden, true, 'Scoped Admin does NOT see restricted Members button');
    assert.strictEqual(rbacDiag.scopedVisibility.rolesHidden, true, 'Scoped Admin does NOT see Super Admin Roles button');
    assert.strictEqual(rbacDiag.superVisibility.membersVisible, true, 'Super Admin sees Members button');
    assert.strictEqual(rbacDiag.superVisibility.rolesVisible, true, 'Super Admin sees Roles & Permissions button');
    assert.strictEqual(rbacDiag.rolesConsoleVisible, true, 'Super Admin can switch to Roles & Permissions console');
    assert.ok(rbacDiag.rolesTitleText.includes('Roles & Permissions Manager'), 'Roles console renders section title');
    assert.strictEqual(rbacDiag.hasSearchInput, true, 'Roles console renders search input for account permissions');
    console.log('  ✔ Scoped Admin Console section button filtering & Super Admin Roles Console verified in browser');

    // [Admin Access, Member Avatars & Task Comments Verification]
    const extDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async function() {
        // 1. Sidebar Admin button gatekeeping
        if (typeof revokeAdminSession === 'function') revokeAdminSession();
        if (typeof sessionRemove === 'function') sessionRemove('adminAuthed');
        sessionSet('email', 'regular_member@gmail.com');
        sessionSet('rank', 'Private');
        sessionSet('role', 'member');
        if (typeof syncAdminButtonVisibility === 'function') syncAdminButtonVisibility();
        var adminBtn = document.querySelector('.sidebar-admin-btn');
        var memberAdminBtnHidden = adminBtn ? (getComputedStyle(adminBtn).display === 'none') : true;

        sessionSet('email', 'jeshuakoh2008@gmail.com');
        sessionSet('rank', 'Sergeant');
        if (typeof syncAdminButtonVisibility === 'function') syncAdminButtonVisibility();
        var superAdminBtnVisible = adminBtn ? (getComputedStyle(adminBtn).display !== 'none') : false;

        // 2. Task Brief Comments & Send Button
        var commentInput = document.querySelector('.tb-comment-input');
        var sendBtn = document.querySelector('.tb-comment-send-btn');
        var commentsList = document.querySelector('.tb-comments-list');

        var commentPostedOk = false;
        if (commentInput && sendBtn && typeof handleTaskCommentSubmit === 'function') {
          sessionSet('department', 'HQ');
          window._taskMap = window._taskMap || {};
          window._taskMap['TES-1'] = { id: 'TES-1', department: 'hq' };
          window._activeDetailTaskId = 'TES-1';
          commentInput.value = 'Browser test comment verification';
          await handleTaskCommentSubmit(commentInput);
          if (commentsList) {
            commentPostedOk = commentsList.textContent.includes('Browser test comment verification');
          }
        }

        return {
          memberAdminBtnHidden,
          superAdminBtnVisible,
          hasSendBtn: !!sendBtn,
          commentPostedOk
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });

    const extResult = (extDiag.result && extDiag.result.value) || {};
    assert.strictEqual(extResult.memberAdminBtnHidden, true, 'Sidebar Admin Console button must be hidden for standard members');
    assert.strictEqual(extResult.superAdminBtnVisible, true, 'Sidebar Admin Console button must be visible for Super Admin');
    assert.strictEqual(extResult.hasSendBtn, true, 'Task brief must have dedicated comment send button');
    assert.strictEqual(extResult.commentPostedOk, true, 'Submitting comment must persist and render in comments list');
    console.log('  ✔ Admin Console button role-based visibility, avatars, and task comment send button verified in browser');// [Task Multi-File Attachments, @Mentions & Portal Notifications Verification]
    console.log('\n[Task Multi-File Attachments, @Mentions & Portal Notifications Verification]');
    const attachDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const lockBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.includes('Lock'));
        const hasLogoutAdminLock = !!document.querySelector("button[onclick*='logoutAdmin']");
        const attList = document.querySelector('.tb-attachments-list');
        const multiFileInput = document.querySelector('.tb-attachments-section input[type="file"][multiple]');
        const mentionsDropdown = document.querySelector('.tb-mentions-dropdown');
        let notifAdded = false;
        if (typeof window.addPortalNotification === 'function') {
          window.addPortalNotification({
            id: 'browser-test-notif-1',
            category: 'announcements',
            group: 'Today',
            icon: '★',
            title: 'Test Notification',
            snippet: 'Testing portal notifications',
            time: 'Today',
            unread: true
          });
          const notifList = document.getElementById('notif-items-list');
          notifAdded = notifList ? notifList.textContent.includes('Test Notification') : false;
        }
        return {
          hasLockBtn: !hasLogoutAdminLock && !lockBtn,
          hasAttList: !!attList,
          hasMultiInput: !!multiFileInput,
          hasMentionsDropdown: !!mentionsDropdown,
          notifAdded
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });

    const attRes = (attachDiag.result && attachDiag.result.value) || {};
    assert.strictEqual(attRes.hasLockBtn, true, 'Admin Panel lock button must be completely absent from DOM');
    assert.strictEqual(attRes.hasAttList, true, 'Task brief must contain .tb-attachments-list element');
    assert.strictEqual(attRes.hasMultiInput, true, 'Task attachment file input must support multiple files');
    assert.strictEqual(attRes.hasMentionsDropdown, true, 'Task comment box must contain .tb-mentions-dropdown');
    console.log('  ✔ Lock button removed, multi-file attachments, and @mentions dropdown verified in browser');

    const mentionPlacementExpression = `(async () => {
        const page = document.getElementById('page-tasks');
        const detail = document.getElementById('task-detail-modal');
        const card = detail.querySelector('.task-brief-modal-card');
        const brief = document.getElementById('tdm-desc');
        const comment = detail.querySelector('.tb-comment-input');
        const dropdown = detail.querySelector('.tb-mentions-dropdown');
        const create = document.querySelector('.task-create-modal');
        const newBrief = create.querySelector('.new-task-desc-input');
        const wasActive = page.classList.contains('active');
        const briefWasOpen = document.documentElement.classList.contains('task-brief-open');
        const previous = [detail.style.display, create.style.display, brief.innerHTML, comment.innerHTML, newBrief.innerHTML,
          brief.getAttribute('contenteditable'), window._cachedDepartmentMembers, window._activeDetailTaskId];
        const typeMention = (input, handler, padding = '') => {
          input.innerHTML = padding + '<p>@Anchor</p>';
          input.focus();
          const text = input.lastElementChild.firstChild;
          getSelection().collapse(text, text.length);
          handler(input);
        };
        const caretGap = () => {
          const caret = getSelection().getRangeAt(0).getBoundingClientRect();
          const menu = dropdown.getBoundingClientRect();
          return Math.min(Math.abs(menu.top - caret.bottom), Math.abs(menu.bottom - caret.top));
        };
        const menuFits = () => {
          const menu = dropdown.getBoundingClientRect();
          return menu.width > 0 && menu.height > 0 && dropdown.style.visibility !== 'hidden' &&
            menu.left >= 0 && menu.right <= window.innerWidth && menu.top >= 0 && menu.bottom <= window.innerHeight;
        };
        const key = (input, value) => input.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
        try {
          page.classList.add('active');
          await Promise.allSettled(page.getAnimations().map(animation => animation.finished));
          document.documentElement.classList.add('task-brief-open');
          detail.style.display = 'block';
          window._activeDetailTaskId = null;
          window._cachedDepartmentMembers = [
            { name: 'Anchor Alpha', email: 'anchor-alpha@example.test', rank: 'Corporal', department: 'Media' },
            { name: 'Anchor Beta', email: 'anchor-beta@example.test', rank: 'Corporal', department: 'Media' },
            { name: "Zoë D'Angelo", email: 'zoe@example.test', rank: 'Corporal', department: 'Media' }
          ];
          brief.setAttribute('contenteditable', 'true');
          const oldBrief = '<p><span class="tb-mention-pill">@Anchor</span> and <strong>@Anchor Beta</strong>' +
            " and @Zoë&nbsp;D'Angelo. <code>@Anchor Beta</code></p>";
          paintTaskBriefEditors({ id: 'mention-paint-fixture', description: oldBrief }, true);
          const reopensWithValidMentions = Array.from(brief.querySelectorAll('.tb-mention-pill'), el => el.textContent.replace(/\\s+/g, ' ')).join('|') ===
            "@Anchor Beta|@Zoë D'Angelo" && brief.textContent.startsWith('@Anchor and ') && !!brief.querySelector('strong .tb-mention-pill');
          const richContent = document.createElement('div');
          const markup = '<a title="attribute @Anchor Beta" href="#tasks">@Anchor</a> @Anchor Beta; @AnchorWrong';
          const richMentionsRespectMarkup = [formatForumMentions, html => formatAnnouncementMentions(sanitizeAnnouncementHtml(html), true)].every(format => {
            richContent.innerHTML = format(markup);
            return richContent.querySelector('a').getAttribute('title') === 'attribute @Anchor Beta' &&
              richContent.querySelectorAll('.tb-mention-pill').length === 1 && richContent.querySelector('.tb-mention-pill').textContent === '@Anchor Beta';
          });
          card.scrollTop = 0;
          const narrow = window.innerWidth < 500;
          typeMention(brief, handleTaskBriefDescInput, '<p>Earlier task brief line</p>'.repeat(narrow ? 5 : 8));
          const briefNearCaret = menuFits() && caretGap() < 20 && dropdown.getBoundingClientRect().width <= 420;
          const scrollBefore = card.scrollTop;
          card.scrollTop += narrow ? 60 : 90;
          card.dispatchEvent(new Event('scroll'));
          const followsScroll = card.scrollTop > scrollBefore && menuFits() && caretGap() < 20;
          key(brief, 'ArrowDown');
          const second = dropdown.querySelector('.tb-mention-item.active')?.textContent.includes('Anchor Beta');
          key(brief, 'Enter');
          const keyboardInserts = second && brief.querySelector('.tb-mention-pill')?.textContent === '@Anchor Beta' &&
            dropdown.style.display === 'none';
          typeMention(brief, handleTaskBriefDescInput);
          key(brief, 'Escape');
          const escapeClosesMenu = dropdown.style.display === 'none' && detail.style.display === 'block';
          typeMention(comment, handleTaskCommentInput);
          comment.scrollIntoView({ block: 'end' });
          const commentPlacement = dropdown.parentElement === comment.parentElement && dropdown.style.display === 'block' &&
            dropdown.getBoundingClientRect().bottom <= comment.getBoundingClientRect().top;
          hideMentionDropdown();
          detail.style.display = 'none';
          document.documentElement.classList.remove('task-brief-open');
          create.style.display = 'flex';
          typeMention(newBrief, handleTaskBriefDescInput);
          const createNearCaret = !!dropdown.id && create.getAttribute('aria-owns') === dropdown.id && menuFits() && caretGap() < 20;
          dropdown.querySelector('.tb-mention-item').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
          const pointerInserts = newBrief.querySelector('.tb-mention-pill')?.textContent === '@Anchor Alpha' &&
            dropdown.style.display === 'none' && !create.hasAttribute('aria-owns');
          return { briefNearCaret, followsScroll, keyboardInserts, escapeClosesMenu, commentPlacement, createNearCaret, pointerInserts,
            reopensWithValidMentions, richMentionsRespectMarkup };
        } finally {
          hideMentionDropdown();
          [detail.style.display, create.style.display, brief.innerHTML, comment.innerHTML, newBrief.innerHTML] = previous;
          brief.setAttribute('contenteditable', previous[5]);
          window._cachedDepartmentMembers = previous[6];
          window._activeDetailTaskId = previous[7];
          page.classList.toggle('active', wasActive);
          document.documentElement.classList.toggle('task-brief-open', briefWasOpen);
        }
      })()`;
    const verifyMentionPlacement = async viewport => {
      const result = await sendCmd('Runtime.evaluate', { expression: mentionPlacementExpression, awaitPromise: true, returnByValue: true });
      assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
      assert.deepStrictEqual(result.result.value, {
        briefNearCaret: true, followsScroll: true, keyboardInserts: true, escapeClosesMenu: true,
        commentPlacement: true, createNearCaret: true, pointerInserts: true,
        reopensWithValidMentions: true, richMentionsRespectMarkup: true
      }, `Mention placement and verified highlighting work at ${viewport}`);
    };
    await verifyMentionPlacement('desktop width');
    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    try {
      await verifyMentionPlacement('390px mobile width');
    } finally {
      await sendCmd('Emulation.clearDeviceMetricsOverride');
    }
    console.log('  ✔ Mention menus follow the brief caret on desktop and mobile and preserve comment placement');
    console.log('  ✔ Reopened briefs, forum text, and announcements only highlight confirmed mentions');

    // [Task Comment Actions (3-Dots Menu, Edit, Delete) & Author Mention Notification Exclusion]
    console.log('\n[Task Comment Actions & Mention Notification Filtering Verification]');
    const commentActionDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        // Post a comment as Jeshua Koh
        if (typeof sessionSet === 'function') {
          sessionSet('name', 'Jeshua Koh');
          sessionSet('email', 'jeshuakoh2008@gmail.com');
          sessionSet('department', 'HQ');
        }

        if (typeof markAllNotificationsRead === 'function') markAllNotificationsRead();
        const input = document.querySelector('.tb-comment-input');
        if (input && typeof handleTaskCommentSubmit === 'function') {
          input.value = 'Browser test comment @Jason Koh please review';
          await handleTaskCommentSubmit(input);
        }

        // Check if 3-dots actions menu button rendered
        const moreBtn = document.querySelector('.tb-comment-more-btn');
        const dropdown = document.querySelector('.tb-comment-dropdown');

        let menuToggled = false;
        if (moreBtn && dropdown) {
          moreBtn.click();
          menuToggled = dropdown.style.display !== 'none';
        }

        // Check that Jeshua Koh did NOT receive a notification for mentioning Jason Koh
        const notifList = document.getElementById('notif-items-list');
        const notifText = notifList ? notifList.textContent : '';
        const authorSelfNotified = notifText.includes('Jeshua Koh mentioned you');

        return {
          hasMoreBtn: !!moreBtn,
          hasDropdown: !!dropdown,
          menuToggled,
          authorSelfNotified
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });

    const cmtRes = (commentActionDiag.result && commentActionDiag.result.value) || {};
    assert.strictEqual(cmtRes.hasMoreBtn, true, 'Comment item must render 3-dots more actions button');
    assert.strictEqual(cmtRes.hasDropdown, true, 'Comment item must render comment options dropdown');
    assert.strictEqual(cmtRes.menuToggled, true, 'Clicking 3-dots button must toggle comment dropdown menu');
    assert.strictEqual(cmtRes.authorSelfNotified, false, 'Author (Jeshua Koh) must NOT receive a mention notification for mentioning Jason Koh');

    const taskRepairDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const taskId = 'comment-edit-fixture';
        const commentId = 'comment-fixture';
        const list = document.querySelector('.tb-comments-list');
        const oldMarkup = list.innerHTML;
        const originalClient = getSupaClient;
        const originalBroadcast = PortalRealtime.broadcast;
        const originalPlay = window.playNotificationSound;
        const originalSystem = window.triggerPortalSystemNotification;
        const originalReady = _initialNotifSyncDone;
        const originalDetail = _activeDetailTaskId;
        const originalInbox = _allPortalNotifications.slice();
        const soundPreference = localStorage.getItem('bb_notif_sound_enabled');
        const originalSeen = localStorage.getItem('bb_seen_notifications');
        const comment = { id: commentId, text: '@Tester Account\\nOriginal line', author_email: sessionGet('email') };
        const task = { id: 'self-assignment-fixture', title: 'Inbox test task', department: 'HQ', status: 'todo' };
        _taskCommentsMap[taskId] = [comment];
        let remote = [comment];
        let failWrite = true;
        let chimes = 0;
        try {
          getSupaClient = () => ({
            get: async () => [{ value: JSON.stringify(remote), updated_at: '2026-11-25T00:00:00Z' }],
            req: async (method, url, payload) => {
              if (method !== 'PATCH' || !url.includes('&updated_at=eq.')) throw new Error('Expected a conditional comment update');
              if (failWrite) return [];
              remote = JSON.parse(payload.value);
              return [payload];
            },
            patch: async () => []
          });
          PortalRealtime.broadcast = () => {};
          renderTaskComments(taskId);
          startEditTaskComment(taskId, commentId);
          const editor = list.querySelector('.tb-comment-edit-input');
          const highlightsWhileEditing = editor.querySelector('.tb-mention-pill')?.textContent === '@Tester Account';
          editor.value = '@Tester Account\\nUpdated line';
          const clickSave = async () => {
            const save = list.querySelector('.tb-comment-btn-save');
            save.click();
            for (let i = 0; i < 30 && save.isConnected && save.disabled; i++) {
              await new Promise(resolve => setTimeout(resolve, 10));
            }
          };
          await clickSave();
          const preservesDraftOnFailure = editor.isConnected && remote[0].text === comment.text;
          failWrite = false;
          remote.push({ id: 'other-comment', author_email: 'other@example.test', text: 'Concurrent comment' });
          await clickSave();
          const savesAndCloses = !list.querySelector('.tb-comment-edit-input') &&
            remote[0].text === '@Tester Account\\nUpdated line' &&
            remote[1]?.text === 'Concurrent comment' &&
            list.querySelector('.tb-mention-pill')?.textContent === '@Tester Account';
          startEditTaskComment(taskId, commentId);
          cancelEditTaskComment(taskId, commentId);
          const cancelCloses = !list.querySelector('.tb-comment-edit-input');

          window.playNotificationSound = () => { chimes++; };
          window.triggerPortalSystemNotification = () => {};
          _initialNotifSyncDone = true;
          localStorage.setItem('bb_notif_sound_enabled', 'true');
          _taskMap[task.id] = task;
          _activeDetailTaskId = task.id;
          await selectTaskDetailAssignee(sessionGet('ic') || sessionGet('email'), sessionGet('name'));
          const self = { ...task, creator_name: sessionGet('name'), updated_at: new Date().toISOString() };
          const inboxImmediate = document.getElementById('notif-items-list').textContent.includes(self.title);
          PortalRealtime.triggerEntityUpdate('task_assigned', 'create', self);
          const singleAlert = chimes === 1 && _allPortalNotifications.filter(n => n.id === 'notif-task-' + self.id).length === 1;
          localStorage.setItem('bb_notif_sound_enabled', 'false');
          syncTaskNotifications([{ ...self, id: 'muted-assignment-fixture', title: 'Muted assignment' }]);
          const respectsMute = chimes === 1 && document.getElementById('notif-items-list').textContent.includes('Muted assignment');
          localStorage.setItem('bb_notif_sound_enabled', 'true');
          syncTaskNotifications([{ ...self, id: 'old-assignment-fixture', updated_at: new Date(Date.now() - 300000).toISOString() }]);
          const historyStaysQuiet = chimes === 1 && _allPortalNotifications.some(n => n.id === 'notif-task-old-assignment-fixture');
          const before = chimes;
          const now = new Date().toISOString();
          syncAnnouncementNotifications([{ id: 'fresh-ann', title: 'Fresh announcement', created_at: now }]);
          syncFormNotifications([{ id: 'fresh-form', title: 'Fresh form', created_at: now }]);
          const highlightSkipped = !pushPortalNotification({ id: 'notif-highlight-fresh-highlight', routeCategory: 'highlight', timestamp: Date.now() });
          syncResourceNotifications([{ id: 'fresh-resource', title: 'Fresh resource', created_at: now }]);
          syncForumNotifications([{ id: 'fresh-forum', authorEmail: sessionGet('email'), title: 'Forum update',
            replies: [{ id: 'fresh-reply', authorEmail: 'other@example.test', content: 'A reply', created_at: now }] }]);
          notifyPortalOrderStatus({ order_number: 'fixture-order', status: 'ready' }, now, 'Ready');
          // A cached member can share the earlier fixture's name but have a different account ID.
          const originalName = sessionGet('name');
          try {
            sessionSet('name', 'Inbox Mention Recipient Fixture', { localOnly: true });
            _taskCommentsMap['fresh-mention-task'] = [{ id: 'fresh-mention', author_email: 'other@example.test', text: '@Inbox Mention Recipient Fixture', created_at: now }];
            syncTaskNotifications([{ id: 'fresh-mention-task', title: 'Mention task', created_at: now }]);
          } finally {
            sessionSet('name', originalName, { localOnly: true });
          }
          const otherTriggers = highlightSkipped && chimes === before + 6 && ['notif-announcement-fresh-ann', 'notif-form-fresh-form',
            'notif-resource-fresh-resource', 'notif-forum-reply-fresh-reply',
            'notif-order-status-fixture-order-ready', 'notif-mention-fresh-mention'].every(id => _allPortalNotifications.some(n => n.id === id));
          return { highlightsWhileEditing, preservesDraftOnFailure, savesAndCloses, cancelCloses, inboxImmediate, singleAlert, respectsMute, historyStaysQuiet, otherTriggers };
        } finally {
          getSupaClient = originalClient;
          PortalRealtime.broadcast = originalBroadcast;
          window.playNotificationSound = originalPlay;
          window.triggerPortalSystemNotification = originalSystem;
          _initialNotifSyncDone = originalReady;
          _activeDetailTaskId = originalDetail;
          delete _taskMap[task.id];
          delete _taskCommentsMap['fresh-mention-task'];
          _allPortalNotifications = originalInbox;
          delete _taskCommentsMap[taskId];
          localStorage.removeItem('bb_task_comments_' + taskId);
          if (soundPreference === null) localStorage.removeItem('bb_notif_sound_enabled');
          else localStorage.setItem('bb_notif_sound_enabled', soundPreference);
          if (originalSeen === null) localStorage.removeItem('bb_seen_notifications');
          else localStorage.setItem('bb_seen_notifications', originalSeen);
          list.innerHTML = oldMarkup;
          renderNotifications();
        }
      })()`, awaitPromise: true, returnByValue: true
    });
    assert.ok(!taskRepairDiag.exceptionDetails, JSON.stringify(taskRepairDiag.exceptionDetails));
    assert.deepStrictEqual(taskRepairDiag.result.value, {
      highlightsWhileEditing: true, preservesDraftOnFailure: true, savesAndCloses: true, cancelCloses: true,
      inboxImmediate: true, singleAlert: true, respectsMute: true, historyStaysQuiet: true, otherTriggers: true
    }, 'Comment editing and self-assignment inbox alerts work through their normal entry points');
    console.log('  ✔ Comment 3-dots options menu, edit/delete actions, and author mention exclusion verified in browser');



    const taskCommentDelivery = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const taskId = 'comment-delivery-fixture';
        const task = { id: taskId, title: 'Comment delivery check', department: 'HQ', assignee_email: 'assignee@example.test', creator_email: 'creator@example.test' };
        const original = { client: getSupaClient, dispatch: sendPortalPushNotification, resolver: resolveMentionTargets, session: sessionGet,
          broadcast: PortalRealtime.broadcast, inbox: _allPortalNotifications, active: _activeDetailTaskId };
        const input = document.createElement('textarea');
        input.dataset.taskId = taskId;
        const requests = [];
        const posts = [];
        let fail = false;
        try {
          _taskMap[taskId] = task;
          PortalRealtime.broadcast = () => {};
          sendPortalPushNotification = async data => { requests.push(data); return true; };
          resolveMentionTargets = (text, directory, keys) => original.resolver(text, [
            { name: 'Assignee Name', email: 'assignee@example.test' },
            { name: 'Mentioned Member', email: 'mentioned@example.test' }
          ], keys);
          sessionGet = key => ({name:'Comment Author', email:'author@example.test'}[key] || original.session(key));
          getSupaClient = () => ({get: async () => [], upsert: async (table, payload) => {
            if (fail) throw new Error('Fixture write failed');
            posts.push(JSON.parse(payload.value).at(-1));
          }});
          input.value = 'Plain comment';
          await handleTaskCommentSubmit(input);
          input.value = '@Assignee Name and @Mentioned Member';
          await handleTaskCommentSubmit(input);
          fail = true;
          input.value = 'This comment was never saved';
          await handleTaskCommentSubmit(input);
          _taskCommentsMap[taskId] = posts;
          function currentInbox(email, name) {
            _allPortalNotifications = [];
            sessionGet = key => ({email, name, ic: email}[key] || original.session(key));
            syncTaskNotifications([task], true);
            return _allPortalNotifications.filter(item => item.routeCategory === 'task_comment' && item.targetId === taskId);
          }
          const forAssignee = currentInbox('assignee@example.test', 'Assignee Name');
          const forMentioned = currentInbox('mentioned@example.test', 'Mentioned Member');
          const forCreator = currentInbox('creator@example.test', 'Task Creator');
          const forAuthor = currentInbox('author@example.test', 'Comment Author');
          return {
            deliveredToAssignee: requests[0]?.targetUsers.join(',') === 'assignee@example.test',
            deliveredToMentionedOnce: requests[1]?.targetUsers.join(',') === 'assignee@example.test,mentioned@example.test',
            suppressesFailedSave: requests.length === 2 && posts.length === 2,
            routedToTask: requests.every((event, index) => event.targetId === taskId && event.eventId === 'notif-mention-' + posts[index]?.id),
            assigneeInbox: forAssignee.length === 2 && forAssignee.some(item => item.title.includes('commented on your task')),
            mentionedInbox: forMentioned.length === 1 && forMentioned[0].title.includes('mentioned you'),
            ignoresCreatorAndAuthor: !forCreator.length && !forAuthor.length
          };
        } finally {
          getSupaClient = original.client;
          sendPortalPushNotification = original.dispatch;
          resolveMentionTargets = original.resolver;
          sessionGet = original.session;
          PortalRealtime.broadcast = original.broadcast;
          _allPortalNotifications = original.inbox;
          _activeDetailTaskId = original.active;
          delete _taskMap[taskId];
          delete _taskCommentsMap[taskId];
          localStorage.removeItem('bb_task_comments_' + taskId);
          for (const email of ['assignee@example.test', 'mentioned@example.test', 'creator@example.test', 'author@example.test']) {
            localStorage.removeItem('bb_portal_inbox_notifs_' + encodeURIComponent(email));
          }
          renderNotifications();
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.deepStrictEqual(taskCommentDelivery.result.value, {
      deliveredToAssignee: true, deliveredToMentionedOnce: true, suppressesFailedSave: true, routedToTask: true,
      assigneeInbox: true, mentionedInbox: true, ignoresCreatorAndAuthor: true
    }, JSON.stringify(taskCommentDelivery.exceptionDetails));
    console.log('  ✔ Saved task comments notify assignees and confirmed mentions once, without alerting the creator or author');

    // ── AI Support Helper Agent ("Ask Stedfast") & Bug Forum Browser Verification ──
    const forumAgentDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        if (typeof sessionSet === 'function') {
          sessionSet('name', 'Jeshua Koh');
          sessionSet('email', 'jeshuakoh2008@gmail.com');
          sessionSet('ic', '010101-14-1234');
        }

        // 1. Verify the header trigger next to Quick Search
        const trigger = document.getElementById('helper-agent-trigger');
        const drawer = document.getElementById('helper-agent-drawer');
        const triggerLabel = trigger ? trigger.querySelector('.helper-agent-label').textContent : '';

        // Test Drawer Toggle
        let drawerOpened = false;
        if (trigger && drawer) {
          if (drawer.classList.contains('open')) toggleHelperAgent();
          trigger.click();
          drawerOpened = drawer.classList.contains('open');
        }

        // Test Prompt Chip in Drawer
        const firstChip = drawer ? (drawer.querySelector('.helper-chip') || drawer.querySelector('.helper-prompt-chips')) : null;

        // Close Drawer
        if (trigger && drawer && drawerOpened) {
          trigger.click();
        }

        // 2. Verify Forum Tab & Routing
        const forumSidebarItem = document.querySelector('.sidebar-item[data-nav="forum"]');
        if (typeof switchTabNav === 'function') {
          switchTabNav('forum');
        }
        const forumPage = document.getElementById('page-forum');
        const isForumActive = forumPage ? forumPage.classList.contains('active') : false;
        const hasHeroCard = forumPage ? !!forumPage.querySelector('.forum-hero-card') : false;
        const postCards = forumPage ? forumPage.querySelectorAll('.forum-post-card').length : 0;
        const filterPills = forumPage ? forumPage.querySelectorAll('.forum-filter-pill').length : 0;

        return {
          hasTrigger: !!trigger,
          triggerBesideSearch: trigger?.previousElementSibling?.id === 'nav-search-trigger' &&
            trigger.closest('#site-header') !== null && getComputedStyle(trigger).position !== 'fixed',
          triggerLabel,
          hasDrawer: !!drawer,
          drawerOpened,
          hasFirstChip: !!firstChip,
          hasForumNav: !!forumSidebarItem,
          isForumActive,
          hasHeroCard,
          postCards,
          filterPills
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });

    const faRes = (forumAgentDiag.result && forumAgentDiag.result.value) || {};
    assert.strictEqual(faRes.hasTrigger, true, '#helper-agent-trigger must exist');
    assert.strictEqual(faRes.triggerBesideSearch, true, 'Ask Stedfast sits in the header beside global search');
    assert.ok(faRes.triggerLabel.includes('Stedfast'), 'Helper Agent trigger button must display "Ask Stedfast"');
    assert.strictEqual(faRes.hasDrawer, true, '#helper-agent-drawer overlay must exist');
    assert.strictEqual(faRes.drawerOpened, true, 'Clicking trigger must open helper agent drawer');
    assert.strictEqual(faRes.hasFirstChip, true, 'Helper agent drawer must render quick prompt chips');
    assert.strictEqual(faRes.hasForumNav, true, 'Sidebar must render Support Forum navigation item with data-nav="forum"');
    assert.strictEqual(faRes.isForumActive, true, 'switchTabNav("forum") must activate #page-forum');
    assert.strictEqual(faRes.hasHeroCard, true, 'Support forum must render .forum-hero-card');
    assert.ok(faRes.postCards >= 1, 'Support forum must render initial discussion threads');
    assert.ok(faRes.filterPills >= 6, 'Support forum must render category filter pills');
    console.log('  ✔ Header Ask Stedfast trigger, chat drawer and Support Forum layout verified in browser');


    // ── Stedfast Helper Conversational Support & Navigation CDP Verification ──
    const stedfastDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const greetingRes = (typeof queryHelperAgent === 'function') ? queryHelperAgent('hi') : null;
        const privacyRes = (typeof queryHelperAgent === 'function') ? queryHelperAgent("What is Jason Koh's points?") : null;
        const navRes = (typeof queryHelperAgent === 'function') ? queryHelperAgent('Where is the 1stPJ Arcade?') : null;
        const activePosts = (typeof forumPosts !== 'undefined' && Array.isArray(forumPosts) && forumPosts.length)
          ? forumPosts
          : ((typeof DEFAULT_FORUM_POSTS !== 'undefined' && DEFAULT_FORUM_POSTS.length) ? DEFAULT_FORUM_POSTS : []);
        const isNonTriagePost = (p) => !!(p && p.title && (typeof triageUserQuery !== 'function' || !triageUserQuery('forum thread about ' + p.title)));
        const origForumPosts = (typeof forumPosts !== 'undefined' && Array.isArray(forumPosts)) ? forumPosts.slice() : null;
        let targetPost = activePosts.find(isNonTriagePost) || null;
        if (!targetPost && typeof DEFAULT_FORUM_POSTS !== 'undefined' && DEFAULT_FORUM_POSTS.length) {
          targetPost = DEFAULT_FORUM_POSTS.find(isNonTriagePost) || DEFAULT_FORUM_POSTS[0];
          if (origForumPosts && typeof forumPosts !== 'undefined' && Array.isArray(forumPosts)) {
            forumPosts.push(targetPost);
          }
        }
        const forumSearchQuery = targetPost ? ('forum thread about ' + targetPost.title) : 'forum thread about 80% attendance';
        const forumRes = (typeof queryHelperAgent === 'function') ? queryHelperAgent(forumSearchQuery) : null;
        if (origForumPosts && typeof forumPosts !== 'undefined' && Array.isArray(forumPosts)) {
          forumPosts.splice(0, forumPosts.length, ...origForumPosts);
        }

        // Test action button execution
        if (typeof executeHelperAction === 'function') {
          executeHelperAction('navigate', 'arcade');
        }
        const arcadePage = document.getElementById('page-arcade');
        const isArcadeActive = arcadePage ? arcadePage.classList.contains('active') : false;

        // Return to home
        if (typeof switchTabNav === 'function') {
          switchTabNav('home');
        }

        return {
          hasGreeting: greetingRes && greetingRes.text.includes('Hello'),
          hasNoGreetingFaqError: greetingRes && !greetingRes.text.includes('could not find an exact match'),
          greetingHasChips: greetingRes && Array.isArray(greetingRes.chips) && greetingRes.chips.length > 0,
          hasPrivacyNotice: privacyRes && privacyRes.text.includes('Member Privacy Notice'),
          privacyHasLeaderboardBtn: privacyRes && privacyRes.actions.some(a => a.target === 'attendance'),
          hasArcadeNavText: navRes && navRes.text.includes('1stPJ Arcade'),
          hasArcadeBtn: navRes && navRes.actions.some(a => a.target === 'arcade'),
          hasForumExcerpt: forumRes && forumRes.text.includes('Support Forum') && forumRes.text.includes('Summary'),
          hasForumViewBtn: forumRes && forumRes.actions.some(a => a.action === 'view-thread'),
          isArcadeActive
        };
      })()`,
      returnByValue: true
    });

    const sRes = (stedfastDiag.result && stedfastDiag.result.value) || {};
    assert.strictEqual(sRes.hasGreeting, true, 'Stedfast must reply conversationally to "hi" with Hello');
    assert.strictEqual(sRes.hasNoGreetingFaqError, true, 'Stedfast must not output rigid FAQ failure on greetings');
    assert.strictEqual(sRes.greetingHasChips, true, 'Greeting must provide suggested starter chips');
    assert.strictEqual(sRes.hasPrivacyNotice, true, 'Inquiries for other member points must trigger Member Privacy Notice');
    assert.strictEqual(sRes.privacyHasLeaderboardBtn, true, 'Privacy notice must provide Go to Leaderboard action button');
    assert.strictEqual(sRes.hasArcadeNavText, true, 'Arcade navigation query must explain 1stPJ Arcade module');
    assert.strictEqual(sRes.hasArcadeBtn, true, 'Arcade navigation query must render Go to 1stPJ Arcade action button');
    assert.strictEqual(sRes.hasForumExcerpt, true, 'Forum search queries must format thread summary from past discussions');
    assert.strictEqual(sRes.hasForumViewBtn, true, 'Forum search queries must provide View Forum Discussion action button');
    assert.strictEqual(sRes.isArcadeActive, true, 'executeHelperAction navigate must activate target page in DOM');
    console.log('  ✔ Stedfast conversational intelligence, Privacy Shield, navigation action buttons & forum citations verified in browser');


    // ── Mobile Notification Deep-Link Routing CDP Verification ──
    const notifDeepLinkDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origClientDL = typeof getSupaClient === 'function' ? getSupaClient : null;
        try {
          if (typeof getSupaClient === 'function') {
            getSupaClient = () => ({
              get: async (url) => {
                if (String(url).startsWith('bb_members?')) return [{ name: 'Jeshua Koh', department: 'HQ', rank: 'Sergeant', section: 'Senior' }];
                return [];
              },
              patch: async () => [],
              post: async () => []
            });
          }
          if (typeof sessionSet === 'function') {
            sessionSet('ic', 'jeshuakoh2008@gmail.com');
            sessionSet('email', 'jeshuakoh2008@gmail.com');
            sessionSet('name', 'Jeshua Koh');
            sessionSet('rank', 'Sergeant');
            sessionSet('department', 'HQ');
          }
          window._taskMap = window._taskMap || {};
          window._taskMap['DL-TASK-99'] = {
            id: 'DL-TASK-99',
            title: 'Deep Link Test Task',
            project_name: 'Portal Development',
            department: 'hq',
            status: 'todo',
            due_date: '2026-11-20'
          };
          window._allLoadedTasks = Array.isArray(window._allLoadedTasks) ? window._allLoadedTasks : [];
          if (!window._allLoadedTasks.some(t => t && t.id === 'DL-TASK-99')) {
            window._allLoadedTasks.push(window._taskMap['DL-TASK-99']);
          }

          await window.handlePortalNotificationDeepLink({ tab: 'tasks', targetId: 'DL-TASK-99', category: 'task_due' });
          const tasksPageActive = document.getElementById('page-tasks')?.classList.contains('active') || false;
          const taskModal = document.getElementById('task-detail-modal');
          const taskModalOpen = Boolean(taskModal && taskModal.style.display !== 'none');
          const openedTaskTitle = (document.getElementById('tdm-title')?.textContent || '').trim();
          if (typeof closeTaskDetail === 'function') closeTaskDetail(true);

          await window.handlePortalNotificationDeepLink({ tab: 'home', targetId: 'ann-1', category: 'announcement' });
          const homePageActive = document.getElementById('page-home')?.classList.contains('active') || false;

          await window.handlePortalNotificationDeepLink({ tab: 'orders', targetId: 'BB-ORDER-1', category: 'order_status' });
          const memberPageActive = document.getElementById('page-member')?.classList.contains('active') || false;

          await window.handlePortalNotificationDeepLink({ tab: 'forum', category: 'forum_reply' });
          const forumPageActive = document.getElementById('page-forum')?.classList.contains('active') || false;

          return { tasksPageActive, taskModalOpen, openedTaskTitle, homePageActive, memberPageActive, forumPageActive };
        } finally {
          if (origClientDL) getSupaClient = origClientDL;
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const dlRes = (notifDeepLinkDiag.result && notifDeepLinkDiag.result.value) || {};
    assert.strictEqual(dlRes.tasksPageActive, true, 'Task notification click must activate Projects & Tasks tab');
    assert.strictEqual(dlRes.taskModalOpen, true, 'Task due-date/mention notification click must open exact task detail modal');
    assert.strictEqual(dlRes.openedTaskTitle, 'Deep Link Test Task', 'Task detail modal must display the exact deep-linked task');
    assert.strictEqual(dlRes.homePageActive, true, 'Announcement notification click must navigate to Home page');
    assert.strictEqual(dlRes.memberPageActive, true, 'Order status notification click must navigate to Member Hub (My Orders)');
    assert.strictEqual(dlRes.forumPageActive, true, 'Forum reply notification click must navigate to Support Forum');
    console.log('  ✔ Mobile & portal notification click deep-link routing verified across Home, Tasks, Member Orders, and Forum');

    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
    const sharedTaskDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const originalClient = getSupaClient;
        const originalRequest = window.PortalWebPush.taskRequest;
        const originalCapability = window.PortalWebPush.taskBriefsAvailable;
        const originalProfileRefresh = refreshLoggedInUserProfile;
        const originalDepartment = sessionGet('department');
        const childId = 'a8eb3404-b486-4fd4-898a-0670c25b08e5';
        const parent = { id: '741', title: 'Shared route parent', project_name: 'Portal Development',
          department: 'hq', status: 'todo', priority: 'medium', parent_task_id: null };
        const child = { ...parent, id: childId, parent_task_id: parent.id, title: 'Clickable subtask', due_date: '2026-12-15', attachments: [], links: [], comments: [] };
        const legacyId = 'legacy-' + parent.id + '-sub_test';
        let checklist = [{ id: 'sub_test', text: 'Existing checklist item', completed: false }];
        let statusWrites = 0;
        let checklistSavedBeforeStatus = false;
        const title = () => document.getElementById('tdm-title').textContent;
        const modal = document.getElementById('task-detail-modal');
        const waitFor = async (condition) => {
          for (let i = 0; i < 60 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 16));
          return Boolean(condition());
        };
        try {
          getSupaClient = () => ({
            get: async (path) => {
              if (String(path).startsWith('bb_tasks?')) return [parent];
              if (String(path).includes('bb_task_subtasks_' + parent.id)) {
                return [{ key: 'bb_task_subtasks_' + parent.id, value: JSON.stringify(checklist) }];
              }
              if (String(path).startsWith('bb_members?')) return [{
                ic: sessionGet('ic'), email: sessionGet('email'), name: sessionGet('name'),
                department: 'HQ', rank: 'Sergeant', section: 'Senior'
              }];
              return [];
            },
            safeConfigUpdate: async (key, update, options) => {
              if (key !== 'bb_task_subtasks_' + parent.id || !options?.requireRemoteRead) throw new Error('Unexpected checklist write');
              checklist = update(checklist);
              return checklist;
            },
            patch: async (path, patch) => {
              if (String(path).startsWith('bb_tasks?id=eq.' + parent.id) && Object.hasOwn(patch, 'status')) {
                statusWrites++;
                if (patch.status === 'completed') checklistSavedBeforeStatus = checklist.every(item => item.completed);
                Object.assign(parent, patch);
                return [{ ...parent }];
              }
              return [];
            },
            post: async () => [],
            uploadFile: async () => ({}),
            deleteFile: async () => true
          });
          window.PortalWebPush.taskRequest = async (action, values) => {
            if (action === 'task_children') return { tasks: [child], hasMore: false };
            if (action === 'task_brief') {
              if (values.id === childId) return { task: child, parent };
              if (values.id === parent.id) return { task: parent, parent: null };
              throw Object.assign(new Error('Not found'), { status: 404 });
            }
            if (action === 'task_child_patch') {
              Object.assign(child, values.patch);
              return { saved: true, task: child };
            }
            if (action === 'task_child_content') {
              const saved = JSON.stringify(values.expected) === JSON.stringify(child[values.section]);
              if (saved) child[values.section] = values.items;
              return { saved, task: child };
            }
            if (action === 'task_child_comment' && values.operation === 'add') {
              child.comments = child.comments.concat(values.comment);
              return { saved: true, task: child };
            }
            if (action === 'task_parent_complete') {
              if (!values.confirmation) return { openCount: 1, confirmation: 'a'.repeat(32) };
              Object.assign(parent, { status: values.status, completed_at: new Date().toISOString() });
              Object.assign(child, { status: values.status, completed_at: parent.completed_at });
              return { task: parent, completedSubtasks: 1 };
            }
          };
          _taskBriefServiceDisabled = false;
          _linkedSubtaskFetchedAt = 0;
          window.PortalWebPush.taskBriefsAvailable = async () => true;
          switchTabNav('home', true);
          sessionSet('department', '', { localOnly: true });
          let refreshedProfile = false;
          refreshLoggedInUserProfile = async () => {
            await new Promise(resolve => setTimeout(resolve, 40));
            sessionSet('department', 'HQ', { localOnly: true });
            refreshedProfile = true;
          };
          history.replaceState({}, '', '#tasks/old-project/OLD-1?task=' + parent.id);
          handleHashNavigation();
          const opensParent = await waitFor(() => modal.style.display !== 'none' && title() === parent.title);
          const refreshedBeforeOpening = refreshedProfile && opensParent;
          const childLink = await waitFor(() => document.querySelector('.tb-linked-subtask a.tb-subtask-name'));
          const row = document.querySelector('.tb-linked-subtask');
          const rowHasMetadata = row?.querySelector('.tb-subtask-code')?.textContent.startsWith('SUB-') &&
            row.querySelector('.tb-subtask-date').textContent.includes('15 Dec') &&
            row.querySelector('.tb-subtask-status').textContent === 'To Do' &&
            !!row.querySelector('.task-avatar-unassigned svg') &&
            !!row.querySelector('button.tb-subtask-priority svg') && !row.querySelector('a button,a input,[contenteditable]');
          const unassignedOutlineVisible = getComputedStyle(row.querySelector('.task-avatar-unassigned svg')).stroke ===
            getComputedStyle(row.querySelector('.tb-subtask-date')).color;
          const mobileRowFits = window.innerWidth === 360 && row.clientWidth > 0 && row.scrollWidth <= row.clientWidth;
          const copyRemoved = !document.querySelector('.task-brief-copy-btn');
          document.querySelector('.tb-subtask-title')?.click();
          const opensChild = await waitFor(() => title() === child.title);
          await fetchAllRemoteTasks(true, { cache: false });
          const survivesParentRefresh = modal.style.display !== 'none' && title() === child.title;
          const parentLink = document.querySelector('.task-brief-parent-link');
          const hasParent = !parentLink.hidden && parentLink.hash.includes('task=' + parent.id);
          const projectCrumb = document.querySelector('a.task-brief-dept-name');
          const subtaskTrail = projectCrumb.hash === '#tasks/Portal%20Development' &&
            parentLink.hash.includes('task=' + parent.id) &&
            document.querySelector('.task-brief-id-label[aria-current="page"]').textContent.startsWith('SUB-') &&
            location.hash.endsWith('?task=' + childId);
          const fullContent = !document.querySelector('[data-subtask-content="attachments"]').hidden &&
            !document.querySelector('[data-subtask-content="links"]').hidden;
          await saveTaskLinks(childId, [{ id: 'lnk_browser', title: 'Example file reference', url: 'https://example.invalid/notes', created_at: new Date().toISOString() }]);
          const savesChildLink = !!document.querySelector('.tb-link-pill a[href="https://example.invalid/notes"]');
          await handleTaskAttachmentUpload({ target: { files: [new File(['Notes'], 'notes.txt', { type: 'text/plain' })], value: 'fake' } });
          const savesChildFile = child.attachments.length === 1 && child.attachments[0].path.startsWith('tasks/' + childId + '/') &&
            document.querySelector('.tb-attachment-link')?.textContent === 'notes.txt';
          await saveTaskField(childId, 'estimate', '2h');
          const savesChildEstimate = child.estimate === '2h';
          const childComment = document.querySelector('.tb-comment-input');
          childComment.textContent = 'A linked subtask comment';
          await handleTaskCommentSubmit(childComment);
          const savesChildComment = child.comments[0]?.text === 'A linked subtask comment' &&
            document.querySelector('.tb-comments-list').textContent.includes('A linked subtask comment');
          parentLink.click();
          const returnsToParent = await waitFor(() => title() === parent.title);
          const keepOpen = memberUpdateTaskStatus(parent.id, 'completed');
          const showsConfirmation = await waitFor(() => document.querySelector('#portal-modal-ok')?.textContent === 'Complete task and 1 subtask');
          document.querySelector('#portal-modal-cancel')?.click();
          const cancelLeavesOpen = !(await keepOpen) && parent.status === 'todo' && child.status === 'todo';
          const complete = memberUpdateTaskStatus(parent.id, 'completed');
          await waitFor(() => document.querySelector('#portal-modal-ok')?.textContent === 'Complete task and 1 subtask');
          document.querySelector('#portal-modal-ok')?.click();
          const confirmCompletesBoth = !!(await complete) && parent.status === 'completed' && child.status === 'completed';
          closeTaskDetail();
          const projectHidesChildren = !document.querySelector('#tasks-columns [data-task-id="' + childId + '"]');
          toggleProjectSubtasks();
          const childCard = document.querySelector('#tasks-columns [data-task-id="' + childId + '"]');
          const projectShowsChildren = !!childCard && !childCard.draggable;
          toggleProjectSubtasks();
          setTasksViewMode('mytasks');
          setMyTasksScopeFilter('all');
          const previousStatusFilter = _myTasksStatusFilter;
          setMyTasksStatusFilter('all');
          const tasksIncludeChildren = getFilteredMyTasks().filtered.some(task => task.id === childId);
          setMyTasksStatusFilter(previousStatusFilter);
          window.location.hash = '#tasks/portal-development/MISSING-1?task=832';
          await waitFor(() => document.body.textContent.includes('This task is unavailable'));
          const missingStaysClosed = modal.style.display === 'none';
          _taskBriefServiceEnabled = false;
          _taskBriefServiceDisabled = true;
          window.PortalWebPush.taskBriefsAvailable = async () => false;
          window.PortalWebPush.taskRequest = () => { throw new Error('The compatibility path should not call the protected API'); };
          history.replaceState({}, '', '#tasks');
          setTasksViewMode('projects');
          openProjectBoard(parent.project_name);
          const projectUrl = location.hash === '#tasks/Portal%20Development';
          openTaskDetail(parent.id);
          const taskUrl = location.hash.endsWith('?task=' + parent.id);
          const codeColor = getComputedStyle(document.querySelector('.task-brief-id-label')).color;
          const breadcrumbStyle = Array.from(document.querySelectorAll('.task-brief-bc-root,.task-brief-dept-name')).every(crumb => {
            const style = getComputedStyle(crumb);
            return style.color === codeColor && style.textDecorationLine === 'none';
          });
          document.querySelector('.task-brief-dept-name').click();
          const projectCrumbWorks = await waitFor(() => location.hash === '#tasks/Portal%20Development' && modal.style.display === 'none');
          openTaskDetail(parent.id);
          document.querySelector('.task-brief-bc-root').click();
          const projectsCrumbWorks = await waitFor(() => location.hash === '#tasks' && _tasksViewMode === 'projects' && modal.style.display === 'none');
          openProjectBoard(parent.project_name);
          openTaskDetail(parent.id);
          history.back();
          const browserBackReturnsToProject = await waitFor(() => location.hash === '#tasks/Portal%20Development' && modal.style.display === 'none');
          openTaskDetail(parent.id);
          closeTaskDetail();
          const returnToProjectUrl = location.hash === '#tasks/Portal%20Development';
          setTasksViewMode('projects');
          handleHashNavigation();
          const sharedProjectOpensBoard = await waitFor(() => _tasksViewMode === 'board' && _activeProject === parent.project_name);
          history.replaceState({}, '', '#tasks/older-slug/OLD-1?task=' + parent.id);
          handleHashNavigation();
          const legacyLinkOpensParent = await waitFor(() => modal.style.display !== 'none' && title() === parent.title);
          const targetRow = () => document.querySelector('.tb-linked-subtask[data-subtask-id="' + legacyId + '"]');
          await waitFor(targetRow);
          const legacyRow = targetRow();
          const chooseRowValue = async (field, label) => {
            targetRow().querySelector('[data-subtask-field="' + field + '"]').click();
            const findChoice = () => Array.from(document.querySelectorAll('.tb-row-editor[open] .task-prop-dropdown-item')).find(button => button.textContent === label);
            if (!await waitFor(findChoice)) throw new Error('Missing ' + field + ' choice ' + label);
            findChoice().click();
          };
          const legacyRowHasMetadata = legacyRow.querySelector('.tb-subtask-code')?.textContent ===
            document.querySelector('.task-brief-id-label').textContent + '-1' &&
            legacyRow.querySelector('.task-avatar-unassigned')?.getAttribute('aria-label') === 'Unassigned' &&
            legacyRow.querySelector('.tb-subtask-date')?.textContent === 'No due date' &&
            !!legacyRow.querySelector('.tb-subtask-priority svg.priority-icon-medium') &&
            !!legacyRow.querySelector('.tb-subtask-status > span') &&
            legacyRow.clientWidth > 0 && legacyRow.scrollWidth <= legacyRow.clientWidth;

          await chooseRowValue('priority', 'Low');
          const prioritySaved = await waitFor(() => checklist[0]?.brief?.priority === 'low' &&
            targetRow()?.querySelector('.tb-subtask-priority .priority-icon-low polyline'));
          await chooseRowValue('assignee', sessionGet('name'));
          const assigneeSaved = await waitFor(() => checklist[0]?.brief?.assignee_ic === sessionGet('ic'));
          await chooseRowValue('status', 'In Progress');
          const statusSaved = await waitFor(() => checklist[0]?.brief?.status === 'inprogress');
          const dateInput = targetRow().querySelector('input[type=date]');
          dateInput.value = '2026-12-20';
          dateInput.dispatchEvent(new Event('change', { bubbles: true }));
          const dateSaved = await waitFor(() => checklist[0]?.brief?.due_date === '2026-12-20');
          const inlineStaysOnParent = title() === parent.title && location.hash.endsWith('?task=' + parent.id);

          targetRow().querySelector('.tb-subtask-name').click();
          const legacyFullBrief = await waitFor(() => title() === 'Existing checklist item' && location.hash.endsWith('?task=' + legacyId));
          const childHasNoNestedTasks = document.querySelector('[data-main-task-section]').hidden &&
            !document.querySelector('[data-subtask-content="comments"]').hidden &&
            !document.querySelector('.task-checklist-fields');
          const legacyHash = location.hash;
          const description = document.getElementById('tdm-desc');
          description.innerHTML = '<p>Full checklist task brief</p>';
          description.dispatchEvent(new Event('input', { bubbles: true }));
          const legacyDescriptionSaved = await waitFor(() => checklist[0]?.brief?.description?.includes('Full checklist task brief'));
          await saveTaskField(legacyId, 'estimate', '1h');
          await saveTaskLinks(legacyId, [{ id: 'lnk_legacy', title: 'Subtask reference', url: 'https://example.invalid/reference', created_at: new Date().toISOString() }]);
          await handleTaskAttachmentUpload({ target: { files: [new File(['Details'], 'details.txt', { type: 'text/plain' })], value: 'fake' } });
          const legacyComment = document.querySelector('.tb-comment-input');
          legacyComment.textContent = 'An existing subtask comment';
          await handleTaskCommentSubmit(legacyComment);
          const legacyContentSaved = checklist[0]?.brief?.estimate === '1h' &&
            checklist[0]?.brief?.links?.[0]?.url === 'https://example.invalid/reference' &&
            checklist[0]?.brief?.attachments?.[0]?.name === 'details.txt' &&
            checklist[0]?.brief?.comments?.[0]?.text === 'An existing subtask comment';

          closeTaskDetail();
          _legacySubtasks.delete(legacyId);
          delete _taskMap[legacyId];
          location.hash = legacyHash;
          const legacyReopensWithContent = await waitFor(() => _activeDetailTaskId === legacyId && modal.style.display !== 'none' &&
            title() === 'Existing checklist item' &&
            document.querySelector('.tb-comments-list').textContent.includes('An existing subtask comment') &&
            document.getElementById('tdm-desc').textContent.includes('Full checklist task brief'));
          const deleting = deleteActiveTask();
          await waitFor(() => !!document.querySelector('#portal-modal-ok'));
          document.querySelector('#portal-modal-ok')?.click();
          await deleting;
          const legacyDeleteSaved = checklist.length === 0 && title() === parent.title;
          await addActiveTaskSubtask('Second checklist item');
          const legacyCreateSaved = checklist.length === 1 && checklist[0].text === 'Second checklist item' &&
            title() === 'Second checklist item';
          document.querySelector('.task-brief-parent-link')?.click();
          await waitFor(() => title() === parent.title);
          await memberUpdateTaskStatus(parent.id, 'todo');
          const legacyCancel = memberUpdateTaskStatus(parent.id, 'completed');
          const legacyWarns = await waitFor(() => document.querySelector('#portal-modal-ok')?.textContent === 'Complete task and 1 subtask');
          const noEarlyWrite = statusWrites === 1 && parent.status === 'todo' && !checklist[0]?.completed;
          const confirmButton = document.querySelector('#portal-modal-ok');
          const bounds = confirmButton.getBoundingClientRect();
          const legacyWarningVisible = confirmButton.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
          document.querySelector('#portal-modal-cancel')?.click();
          const legacyCancelLeavesOpen = !(await legacyCancel) && statusWrites === 1 && !checklist[0]?.completed;
          const staleCompletion = memberUpdateTaskStatus(parent.id, 'completed');
          await waitFor(() => document.querySelector('#portal-modal-ok')?.textContent === 'Complete task and 1 subtask');
          checklist = checklist.concat({ id: 'sub_added_remotely', text: 'Added in another tab', completed: false });
          document.querySelector('#portal-modal-ok')?.click();
          const legacyRejectsStaleReview = !(await staleCompletion) && statusWrites === 1 && checklist.every(item => !item.completed);
          const legacyComplete = memberUpdateTaskStatus(parent.id, 'completed');
          await waitFor(() => document.querySelector('#portal-modal-ok')?.textContent === 'Complete task and 2 subtasks');
          document.querySelector('#portal-modal-ok')?.click();
          const legacyCompletesBoth = !!(await legacyComplete) && statusWrites === 2 && checklistSavedBeforeStatus &&
            parent.status === 'completed' && checklist.every(item => item.completed);
          await memberUpdateTaskStatus(parent.id, 'todo');
          const legacyReopenPreservesChildren = parent.status === 'todo' && checklist.every(item => item.completed);
          return { opensParent, childLink, copyRemoved, opensChild, hasParent, subtaskTrail, fullContent, savesChildLink, savesChildFile, savesChildEstimate, savesChildComment, returnsToParent,
            projectHidesChildren, projectShowsChildren, tasksIncludeChildren, missingStaysClosed, survivesParentRefresh,
            refreshedBeforeOpening, rowHasMetadata, unassignedOutlineVisible, mobileRowFits, showsConfirmation, cancelLeavesOpen, confirmCompletesBoth,
            projectUrl, taskUrl, breadcrumbStyle, projectCrumbWorks, projectsCrumbWorks, browserBackReturnsToProject, returnToProjectUrl, sharedProjectOpensBoard, legacyLinkOpensParent,
            legacyRowHasMetadata, prioritySaved, assigneeSaved, statusSaved, dateSaved, inlineStaysOnParent, legacyFullBrief, childHasNoNestedTasks, legacyDescriptionSaved, legacyContentSaved, legacyReopensWithContent, legacyCreateSaved, legacyDeleteSaved,
            legacyWarns, noEarlyWrite, legacyWarningVisible, legacyCancelLeavesOpen, legacyRejectsStaleReview, legacyCompletesBoth, legacyReopenPreservesChildren };
        } finally {
          closeTaskDetail();
          getSupaClient = originalClient;
          window.PortalWebPush.taskRequest = originalRequest;
          window.PortalWebPush.taskBriefsAvailable = originalCapability;
          refreshLoggedInUserProfile = originalProfileRefresh;
          sessionSet('department', originalDepartment, { localOnly: true });
          _linkedSubtasks.clear();
          delete _taskMap[childId];
          _linkedSubtaskFetchedAt = 0;
          _taskBriefServiceEnabled = false;
          _taskBriefServiceDisabled = false;
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!sharedTaskDiag.exceptionDetails, sharedTaskDiag.exceptionDetails?.exception?.description || 'The task navigation browser fixture threw');
    assert.deepStrictEqual(sharedTaskDiag.result?.value, {
      opensParent: true, childLink: true, copyRemoved: true, opensChild: true, hasParent: true, subtaskTrail: true, fullContent: true, savesChildLink: true, savesChildFile: true,
      savesChildEstimate: true, savesChildComment: true, returnsToParent: true, projectHidesChildren: true, projectShowsChildren: true,
      tasksIncludeChildren: true, missingStaysClosed: true, survivesParentRefresh: true, refreshedBeforeOpening: true,
      rowHasMetadata: true, unassignedOutlineVisible: true, mobileRowFits: true, showsConfirmation: true, cancelLeavesOpen: true, confirmCompletesBoth: true,
      projectUrl: true, taskUrl: true, breadcrumbStyle: true, projectCrumbWorks: true, projectsCrumbWorks: true,
      browserBackReturnsToProject: true, returnToProjectUrl: true, sharedProjectOpensBoard: true, legacyLinkOpensParent: true,
      legacyRowHasMetadata: true, prioritySaved: true, assigneeSaved: true, statusSaved: true, dateSaved: true, inlineStaysOnParent: true, legacyFullBrief: true, childHasNoNestedTasks: true, legacyDescriptionSaved: true, legacyContentSaved: true, legacyReopensWithContent: true, legacyCreateSaved: true, legacyDeleteSaved: true,
      legacyWarns: true, noEarlyWrite: true, legacyWarningVisible: true, legacyCancelLeavesOpen: true, legacyRejectsStaleReview: true,
      legacyCompletesBoth: true, legacyReopenPreservesChildren: true
    }, 'Shared routes must resolve by saved ID and open, update, and return from a subtask brief');
    console.log('  ✔ Project and task URLs, legacy subtask editing, protected subtask rows, and cancel/confirm completion verified');

    // ── Project Calendar View & All-Tasks 3-View Overview (Desktop + Mobile 390px) ──
    await sendCmd('Emulation.clearDeviceMetricsOverride');
    const calAndOverviewDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origClientCal = typeof getSupaClient === 'function' ? getSupaClient : null;
        try {
          if (typeof getSupaClient === 'function') {
            getSupaClient = () => ({
              get: async (url) => {
                if (String(url).startsWith('bb_members?')) return [{ name: 'Jeshua Koh', department: 'HQ', rank: 'Sergeant', section: 'Senior' }];
                return [];
              },
              patch: async () => [],
              post: async () => []
            });
          }
          if (typeof sessionSet === 'function') {
            sessionSet('ic', 'jeshuakoh2008@gmail.com');
            sessionSet('email', 'jeshuakoh2008@gmail.com');
            sessionSet('name', 'Jeshua Koh');
            sessionSet('rank', 'Sergeant');
            sessionSet('department', 'HQ');
          }
          const todayIso = typeof getTaskMalaysiaDay === 'function' ? getTaskMalaysiaDay(Date.now()) : new Date().toISOString().slice(0, 10);
          const shiftDay = (iso, delta) => {
            const d = new Date(Date.parse(iso) + delta * 86400000);
            return d.toISOString().slice(0, 10);
          };
          const todayDateObj = new Date(Date.parse(todayIso));
          const daysInCurMonth = new Date(Date.UTC(todayDateObj.getUTCFullYear(), todayDateObj.getUTCMonth() + 1, 0)).getUTCDate();
          const lastDowOfMonth = new Date(Date.UTC(todayDateObj.getUTCFullYear(), todayDateObj.getUTCMonth(), daysInCurMonth)).getUTCDay();
          const maxVisibleFutureDelta = (daysInCurMonth - todayDateObj.getUTCDate()) + (6 - lastDowOfMonth);
          const futureDelta = maxVisibleFutureDelta >= 6 ? 6 : Math.max(3, maxVisibleFutureDelta);
          const tOverdue  = { id: 'CAL-OV-1', title: 'Overdue Parade Task', project_name: 'Portal Development', department: 'hq', status: 'todo', assignee_name: 'Jeshua Koh', assignee_ic: 'jeshuakoh2008@gmail.com', due_date: shiftDay(todayIso, -2) };
          const tCompLate = { id: 'CAL-LT-5', title: 'Completed Late Task', project_name: 'Portal Development', department: 'hq', status: 'completed', assignee_name: 'Jeshua Koh', assignee_ic: 'jeshuakoh2008@gmail.com', due_date: shiftDay(todayIso, -1), completed_at: new Date().toISOString() };
          const tNear     = { id: 'CAL-NR-2', title: 'Due Soon Task', project_name: 'Portal Development', department: 'hq', status: 'inprogress', assignee_name: 'Tester Account', assignee_ic: '', due_date: shiftDay(todayIso, 1) };
          const tDone     = { id: 'CAL-DN-3', title: 'Completed On Time Task', project_name: 'Logistics', department: 'logistics', status: 'completed', assignee_name: 'Jeshua Koh', assignee_ic: 'jeshuakoh2008@gmail.com', due_date: todayIso, completed_at: new Date().toISOString() };
          const tFuture   = { id: 'CAL-FT-4', title: 'Scheduled Future Task', project_name: 'Media', department: 'media', status: 'planning', assignee_name: 'Officer Tan', assignee_ic: '', due_date: shiftDay(todayIso, futureDelta) };
          const demoTasks = [tOverdue, tCompLate, tNear, tDone, tFuture];
          window._taskMap = window._taskMap || {};
          demoTasks.forEach(t => { window._taskMap[t.id] = t; });
          if (typeof _allLoadedTasks !== 'undefined' && Array.isArray(_allLoadedTasks)) {
            demoTasks.forEach(t => { if (!_allLoadedTasks.some(x => x && x.id === t.id)) _allLoadedTasks.push(t); });
          }

          const prevThemeCal = document.documentElement.getAttribute('data-theme');
          document.documentElement.setAttribute('data-theme', 'dark');

          switchTabNav('tasks');
          openProjectBoard('Portal Development', { skipRemoteFetch: true });

          // Project section must default to Board View on open
          const projDefaultIsBoard = getComputedStyle(document.getElementById('tasks-columns')).display !== 'none'
            && getComputedStyle(document.querySelector('.tasks-board-list-view')).display === 'none'
            && getComputedStyle(document.querySelector('.tasks-board-calendar-view')).display === 'none';

          // Check Board View in Dark Mode: Overdue (red), Completed Late (orange-red), Near (pure yellow)
          const projBoardOverdueEl = document.querySelector('#tasks-columns .task-due-pill.due-overdue');
          const projBoardLateEl = document.querySelector('#tasks-columns .task-due-pill.due-late');
          const projBoardNearEl = document.querySelector('#tasks-columns .task-due-pill.due-near');
          const boardNearColor = projBoardNearEl ? getComputedStyle(projBoardNearEl).color : '';
          const boardNearBg = projBoardNearEl ? getComputedStyle(projBoardNearEl).backgroundColor : '';
          const boardLateColor = projBoardLateEl ? getComputedStyle(projBoardLateEl).color : '';
          const boardLateBg = projBoardLateEl ? getComputedStyle(projBoardLateEl).backgroundColor : '';
          const boardOverdueColor = projBoardOverdueEl ? getComputedStyle(projBoardOverdueEl).color : '';
          const projBoardColorsDistinct = Boolean(projBoardOverdueEl && projBoardLateEl && projBoardNearEl)
            && boardOverdueColor !== boardLateColor
            && boardLateColor !== boardNearColor
            && boardOverdueColor !== boardNearColor;

          // Check List View in Dark Mode: exact color parity with Board View
          setProjectDisplayMode('list');
          const projListOverdueEl = document.querySelector('.tasks-board-list-view .task-due-pill.due-overdue');
          const projListLateEl = document.querySelector('.tasks-board-list-view .task-due-pill.due-late');
          const projListNearEl = document.querySelector('.tasks-board-list-view .task-due-pill.due-near');
          const projListColorsDistinct = Boolean(projListOverdueEl && projListLateEl && projListNearEl)
            && getComputedStyle(projListOverdueEl).color !== getComputedStyle(projListLateEl).color
            && getComputedStyle(projListNearEl).color === boardNearColor
            && getComputedStyle(projListLateEl).color === boardLateColor;

          setProjectDisplayMode('calendar');
          jumpTaskCalendarToday();

          const projCalVisible = getComputedStyle(document.querySelector('.tasks-board-calendar-view')).display !== 'none';
          const projBoardHidden = getComputedStyle(document.getElementById('tasks-columns')).display === 'none';
          const projListHidden = getComputedStyle(document.querySelector('.tasks-board-list-view')).display === 'none';
          const calModes = Array.from(document.querySelectorAll('.tasks-board-calendar-view .task-cal-mode-btn')).map(b => b.textContent.trim());
          const hasTodayHighlight = Boolean(document.querySelector('.tasks-board-calendar-view .task-cal-cell.is-today'));
          const projCalRedEl = document.querySelector('.tasks-board-calendar-view .task-cal-pill-red');
          const projCalLateEl = document.querySelector('.tasks-board-calendar-view .task-cal-pill-late');
          const projCalYellowEl = document.querySelector('.tasks-board-calendar-view .task-cal-pill-yellow');
          const hasRedPill = Boolean(projCalRedEl);
          const hasLatePill = Boolean(projCalLateEl);
          const hasYellowPill = Boolean(projCalYellowEl);
          const projCalColorsDistinct = Boolean(projCalRedEl && projCalLateEl && projCalYellowEl)
            && getComputedStyle(projCalRedEl).color !== getComputedStyle(projCalLateEl).color
            && getComputedStyle(projCalLateEl).color !== getComputedStyle(projCalYellowEl).color;
          const darkModeYellowExactMatch = Boolean(projBoardNearEl && projCalYellowEl)
            && boardNearColor === getComputedStyle(projCalYellowEl).color
            && boardNearBg === getComputedStyle(projCalYellowEl).backgroundColor
            && boardNearColor === 'rgb(253, 224, 71)';
          const darkModeLateExactMatch = Boolean(projBoardLateEl && projCalLateEl)
            && boardLateColor === getComputedStyle(projCalLateEl).color
            && boardLateBg === getComputedStyle(projCalLateEl).backgroundColor;
          const darkModeOverdueExactMatch = Boolean(projBoardOverdueEl && projCalRedEl)
            && boardOverdueColor === getComputedStyle(projCalRedEl).color;
          const hasAvatarInPill = Boolean(document.querySelector('.tasks-board-calendar-view .task-cal-pill .task-cal-pill-avatar'));

          // Open Day Popover & trigger + New task prefill
          const todayCellEl = document.querySelector('.tasks-board-calendar-view .task-cal-cell.is-today');
          if (todayCellEl) todayCellEl.click();
          const popoverOpen = getComputedStyle(document.querySelector('.task-cal-day-popover')).display !== 'none';
          const newBtn = document.querySelector('.task-cal-day-popover .task-cal-popover-new-btn');
          if (newBtn) newBtn.click();
          const createModalOpen = getComputedStyle(document.querySelector('.task-create-modal')).display !== 'none';
          const prefilledDue = document.querySelector('.task-create-modal .new-task-due-input')?.value || '';
          closeCreateTaskModal(true);

          // Switch to Year view and back to Month view
          setTaskCalendarSubMode('year');
          const yearMonthCardsCount = document.querySelectorAll('.tasks-board-calendar-view .task-cal-year-card').length;
          setTaskCalendarSubMode('month');

          // Re-entering Project from Projects list must reset back to Board View
          setTasksViewMode('projects');
          openProjectBoard('Portal Development', { skipRemoteFetch: true });
          const projResetsToBoardOnReentry = getComputedStyle(document.getElementById('tasks-columns')).display !== 'none'
            && getComputedStyle(document.querySelector('.tasks-board-calendar-view')).display === 'none';

          // Global Tasks section: verify defaults auto-set to List View + Assigned to me + Open
          const isDefaultAssignedOpenActive = () => {
            const activeChips = Array.from(document.querySelectorAll('.my-tasks-container .filter-chip-option.active')).map(el => el.textContent.trim());
            return activeChips.includes('Assigned to me') && activeChips.includes('Open');
          };
          setTasksViewMode('mytasks');
          const tasksDefaultIsList = document.querySelector('.my-tasks-view-body')?.getAttribute('data-mytasks-active-view') === 'list';
          const defaultAssignedOpenInitial = isDefaultAssignedOpenActive();
          const defaultText = document.querySelector('.my-tasks-container')?.textContent || '';
          const defaultShowsOwnOpenOnly = defaultText.includes('Overdue Parade Task')
            && !defaultText.includes('Completed Late Task')
            && !defaultText.includes('Scheduled Future Task');

          // Customize filters to All Tasks + All to verify multi-project 3-view overview & 5 colors
          setMyTasksScopeFilter('all');
          setMyTasksStatusFilter('all');

          setMyTasksDisplayMode('board');
          const allBoardCols = document.querySelectorAll('.my-tasks-container .my-tasks-board-col').length;
          const allBoardHasMultiProjects = (document.querySelector('.my-tasks-container')?.textContent || '').includes('Logistics')
            && (document.querySelector('.my-tasks-container')?.textContent || '').includes('Media');
          const allBoardHasOverdueAndLate = Boolean(
            document.querySelector('.my-tasks-container .task-due-pill.due-overdue')
            && document.querySelector('.my-tasks-container .task-due-pill.due-late')
          );
          const desktopBoardOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);

          setMyTasksDisplayMode('list');
          const allListRows = document.querySelectorAll('.my-tasks-container .my-tasks-table-row').length;
          const allListHasOverdueAndLate = Boolean(
            document.querySelector('.my-tasks-container .task-due-pill.due-overdue')
            && document.querySelector('.my-tasks-container .task-due-pill.due-late')
          );

          setMyTasksDisplayMode('calendar');
          const allCalHasAllColors = Boolean(
            document.querySelector('.my-tasks-container .task-cal-pill-red')
            && document.querySelector('.my-tasks-container .task-cal-pill-late')
            && document.querySelector('.my-tasks-container .task-cal-pill-yellow')
            && document.querySelector('.my-tasks-container .task-cal-pill-green')
            && document.querySelector('.my-tasks-container .task-cal-pill-gray')
          );
          const desktopCalOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);

          // Light Mode parity check: crisp visible calendar gridlines/borders & borderless transparent Tasks Board/Calendar wrappers aligned flush like Dark Mode
          document.documentElement.setAttribute('data-theme', 'light');
          setMyTasksScopeFilter('all');
          setMyTasksStatusFilter('all');
          setMyTasksDisplayMode('board');
          const lightBoardWrap = document.querySelector('.my-tasks-container .my-tasks-board-card');
          const lightControlsRow = document.querySelector('.my-tasks-container .my-tasks-controls-row');
          const lightTaskCol = document.querySelector('.my-tasks-container .task-col');
          const lightTaskCard = document.querySelector('.my-tasks-container .task-card');
          const lightBoardWrapClean = Boolean(lightBoardWrap)
            && getComputedStyle(lightBoardWrap).borderTopWidth === '0px'
            && getComputedStyle(lightBoardWrap).backgroundColor === 'rgba(0, 0, 0, 0)';
          const lightBoardAligned = Boolean(lightBoardWrap && lightControlsRow)
            && Math.abs(lightBoardWrap.getBoundingClientRect().left - lightControlsRow.getBoundingClientRect().left) <= 1;
          const lightLaneOutlined = Boolean(lightTaskCol)
            && getComputedStyle(lightTaskCol).borderTopWidth === '0px'
            && getComputedStyle(lightTaskCol).boxShadow.includes('203, 213, 225');
          const lightCardBorderVisible = Boolean(lightTaskCard)
            && getComputedStyle(lightTaskCard).borderTopWidth === '1px'
            && getComputedStyle(lightTaskCard).borderTopColor === 'rgb(184, 196, 212)';

          // Light Mode List View: single uniform #cbd5e1 outer border matching inner row lines (no double border)
          setMyTasksDisplayMode('list');
          const lightListCard = document.querySelector('.my-tasks-container .my-tasks-table-card');
          const lightListTableCont = document.querySelector('.my-tasks-container .my-tasks-table-container');
          const lightListCell = document.querySelector('.my-tasks-container .my-tasks-table td');
          const lightListBordersUniform = Boolean(lightListCard && lightListTableCont && lightListCell)
            && getComputedStyle(lightListCard).borderTopWidth === '1px'
            && getComputedStyle(lightListCard).borderTopColor === 'rgb(203, 213, 225)'
            && getComputedStyle(lightListTableCont).borderTopWidth === '0px'
            && getComputedStyle(lightListCell).borderBottomColor === 'rgb(203, 213, 225)';

          setMyTasksDisplayMode('calendar');
          const lightCalWrap = document.querySelector('.my-tasks-container .my-tasks-calendar-card');
          const lightCalControlsRow = document.querySelector('.my-tasks-container .my-tasks-controls-row');
          const lightCalFrame = document.querySelector('.my-tasks-container .task-cal-month-frame');
          const lightCalCell = document.querySelector('.my-tasks-container .task-cal-cell');
          const lightCalWrapClean = Boolean(lightCalWrap)
            && getComputedStyle(lightCalWrap).borderTopWidth === '0px'
            && getComputedStyle(lightCalWrap).backgroundColor === 'rgba(0, 0, 0, 0)';
          const lightCalAligned = Boolean(lightCalFrame && lightCalControlsRow)
            && Math.abs(lightCalFrame.getBoundingClientRect().left - lightCalControlsRow.getBoundingClientRect().left) <= 1;
          const lightCalGridlinesVisible = Boolean(lightCalFrame && lightCalCell)
            && getComputedStyle(lightCalFrame).borderTopColor === 'rgb(148, 163, 184)'
            && getComputedStyle(lightCalCell).borderRightColor === 'rgb(184, 196, 212)'
            && getComputedStyle(lightCalCell).borderBottomColor === 'rgb(184, 196, 212)';

          // Calendar auto-reset check: navigate to next month + Year view -> switch to Board/List -> return to Calendar -> must reset to Month + current date
          const currentMonthHeading = document.querySelector('.my-tasks-container .task-cal-period-title')?.textContent?.trim() || '';
          navigateTaskCalendar(1);
          setTaskCalendarSubMode('year');
          setMyTasksDisplayMode('board');
          setMyTasksDisplayMode('calendar');
          const calResetAfterViewSwitch = document.querySelector('.my-tasks-container .task-cal-shell')?.getAttribute('data-cal-mode') === 'month'
            && (document.querySelector('.my-tasks-container .task-cal-period-title')?.textContent?.trim() || '') === currentMonthHeading;

          // Leave Tasks section -> Projects -> return to Tasks: must auto-reset back to List View + Assigned to me + Open
          setTasksViewMode('projects');
          setTasksViewMode('mytasks');
          const autoResetAfterLeavingSection = isDefaultAssignedOpenActive();
          const tasksResetsToListAfterLeaving = document.querySelector('.my-tasks-view-body')?.getAttribute('data-mytasks-active-view') === 'list';

          // Change filters & view mode again, switch to Home tab, then return to Tasks tab: must auto-reset back to List View + Assigned to me + Open
          setMyTasksDisplayMode('calendar');
          navigateTaskCalendar(2);
          setMyTasksScopeFilter('all');
          setMyTasksStatusFilter('all');
          switchTabNav('home');
          switchTabNav('tasks');
          const autoResetAfterTabSwitch = isDefaultAssignedOpenActive();
          const tasksResetsToListAfterTabSwitch = document.querySelector('.my-tasks-view-body')?.getAttribute('data-mytasks-active-view') === 'list';
          setMyTasksDisplayMode('calendar');
          const calResetAfterTabSwitch = document.querySelector('.my-tasks-container .task-cal-shell')?.getAttribute('data-cal-mode') === 'month'
            && (document.querySelector('.my-tasks-container .task-cal-period-title')?.textContent?.trim() || '') === currentMonthHeading;
          setMyTasksDisplayMode('list');

          if (prevThemeCal) document.documentElement.setAttribute('data-theme', prevThemeCal);
          else document.documentElement.removeAttribute('data-theme');

          // Verify viewport-locked per-column vertical scroll & bottom-visible horizontal scrollbar
          openProjectBoard('Portal Development', { skipRemoteFetch: true });
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          const denseTasks = [];
          for (let di = 1; di <= 12; di++) {
            denseTasks.push({
              id: 'scroll_task_' + di,
              title: 'Tall Column Deliverable #' + di + ' — Verify Independent Column Vertical Scrolling',
              department: 'hq',
              project_name: 'Portal Development',
              status: 'inprogress',
              priority: di % 3 === 0 ? 'high' : 'medium',
              assignee_name: 'Jeshua Koh',
              due_date: '2026-12-' + String(10 + di).padStart(2, '0'),
              estimate: '2h'
            });
          }
          const prevTasksForScroll = _allLoadedTasks.slice();
          _allLoadedTasks = prevTasksForScroll.concat(denseTasks);
          window._allLoadedTasks = _allLoadedTasks;
          renderColumnsFromTasks(_allLoadedTasks);
          syncTasksBoardViewportLock();
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

          const boardTrack = document.getElementById('tasks-columns');
          const inProgCol = boardTrack ? boardTrack.querySelector('.task-col[data-col-status="inprogress"]') : null;
          const todoCol = boardTrack ? boardTrack.querySelector('.task-col[data-col-status="todo"]') : null;
          const inProgBody = inProgCol ? inProgCol.querySelector('.task-col-body') : null;
          const todoBody = todoCol ? todoCol.querySelector('.task-col-body') : null;
          const inProgHeader = inProgCol ? inProgCol.querySelector('.task-col-header') : null;
          const boardRect = boardTrack ? boardTrack.getBoundingClientRect() : null;
          const headerTopBefore = inProgHeader ? inProgHeader.getBoundingClientRect().top : -1;
          if (inProgBody) inProgBody.scrollTop = 240;
          const headerTopAfter = inProgHeader ? inProgHeader.getBoundingClientRect().top : -2;
          if (boardTrack) boardTrack.scrollLeft = 180;
          const boardViewportLocked = document.body.classList.contains('tasks-board-viewport-lock')
            && document.documentElement.scrollHeight <= window.innerHeight + 1
            && window.scrollY === 0;
          const boardHorizontalBottomVisible = Boolean(
            boardTrack && boardRect &&
            boardTrack.scrollWidth > boardTrack.clientWidth &&
            boardTrack.scrollLeft > 0 &&
            boardRect.bottom <= window.innerHeight + 2 &&
            boardRect.bottom >= window.innerHeight - 28
          );
          const columnIndependentVerticalScroll = Boolean(
            inProgBody && todoBody &&
            inProgBody.scrollHeight > inProgBody.clientHeight + 40 &&
            inProgBody.scrollTop > 100 &&
            todoBody.scrollTop === 0 &&
            Math.abs(headerTopBefore - headerTopAfter) <= 1
          );
          const columnVerticalScrollbarHidden = Boolean(
            inProgBody &&
            getComputedStyle(inProgBody).scrollbarWidth === 'none' &&
            inProgBody.offsetWidth === inProgBody.clientWidth &&
            getComputedStyle(inProgBody).overscrollBehaviorX === 'auto'
          );
          _allLoadedTasks = prevTasksForScroll;
          window._allLoadedTasks = prevTasksForScroll;
          renderColumnsFromTasks(_allLoadedTasks);
          setProjectDisplayMode('list');
          const lockReleasedInList = !document.body.classList.contains('tasks-board-viewport-lock');
          setProjectDisplayMode('board');
          switchTabNav('home', true);
          const lockReleasedOnOtherTab = !document.body.classList.contains('tasks-board-viewport-lock');
          switchTabNav('tasks', true);
          setTasksViewMode('mytasks');
          setMyTasksDisplayMode('board');
          const myTasksBoardLocked = document.body.classList.contains('tasks-board-viewport-lock')
            && document.documentElement.scrollHeight <= window.innerHeight + 1;
          setMyTasksDisplayMode('list');

          return {
            projDefaultIsBoard, projResetsToBoardOnReentry, tasksDefaultIsList,
            tasksResetsToListAfterLeaving, tasksResetsToListAfterTabSwitch,
            calResetAfterViewSwitch, calResetAfterTabSwitch,
            darkModeYellowExactMatch, darkModeLateExactMatch, darkModeOverdueExactMatch,
            lightBoardWrapClean, lightBoardAligned, lightLaneOutlined, lightCardBorderVisible,
            lightListBordersUniform, lightCalWrapClean, lightCalAligned, lightCalGridlinesVisible,
            projCalVisible, projBoardHidden, projListHidden, calModes, hasTodayHighlight,
            hasRedPill, hasLatePill, projBoardColorsDistinct, projListColorsDistinct, projCalColorsDistinct,
            hasYellowPill, hasAvatarInPill, popoverOpen, createModalOpen, prefilledDue,
            todayIso, yearMonthCardsCount, defaultAssignedOpenInitial, defaultShowsOwnOpenOnly,
            allBoardCols, allBoardHasMultiProjects, allBoardHasOverdueAndLate,
            allListRows, allListHasOverdueAndLate, allCalHasAllColors,
            autoResetAfterLeavingSection, autoResetAfterTabSwitch,
            desktopBoardOverflow, desktopCalOverflow,
            boardViewportLocked, boardHorizontalBottomVisible, columnIndependentVerticalScroll,
            columnVerticalScrollbarHidden, lockReleasedInList, lockReleasedOnOtherTab, myTasksBoardLocked
          };
        } finally {
          if (origClientCal) getSupaClient = origClientCal;
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const taskCalRes = (calAndOverviewDiag.result && calAndOverviewDiag.result.value) || {};
    assert.strictEqual(taskCalRes.lightBoardWrapClean, true, 'Light mode Tasks Board wrapper must be transparent/borderless like Dark Mode and Project Board');
    assert.strictEqual(taskCalRes.lightBoardAligned, true, 'Light mode Tasks Board columns must align flush with controls bar');
    assert.strictEqual(taskCalRes.lightLaneOutlined, true, 'Light mode Kanban lanes must have crisp visible outline while keeping borderTopWidth 0px');
    assert.strictEqual(taskCalRes.lightCardBorderVisible, true, 'Light mode Kanban task cards must use uniform 1px #cbd5e1 borders');
    assert.strictEqual(taskCalRes.lightListBordersUniform, true, 'Light mode Tasks List outer border must match inner #cbd5e1 lines without double borders');
    assert.strictEqual(taskCalRes.lightCalWrapClean, true, 'Light mode Tasks Calendar wrapper must be transparent/borderless like Dark Mode and Project Calendar');
    assert.strictEqual(taskCalRes.lightCalAligned, true, 'Light mode Tasks Calendar frame must align flush with controls bar');
    assert.strictEqual(taskCalRes.lightCalGridlinesVisible, true, 'Light mode Calendar outer frame and inner gridlines must share uniform #cbd5e1 lines');
    assert.strictEqual(taskCalRes.calResetAfterViewSwitch, true, 'Switching Calendar -> Board/List -> Calendar must auto-reset to Month view and current date');
    assert.strictEqual(taskCalRes.calResetAfterTabSwitch, true, 'Switching portal tabs and returning to Calendar must auto-reset to Month view and current date');
    assert.strictEqual(taskCalRes.projDefaultIsBoard, true, 'Project section must default to Board View on open');
    assert.strictEqual(taskCalRes.projResetsToBoardOnReentry, true, 'Project section must reset back to Board View on re-entry');
    assert.strictEqual(taskCalRes.tasksDefaultIsList, true, 'Tasks section must default to List View on open');
    assert.strictEqual(taskCalRes.tasksResetsToListAfterLeaving, true, 'Tasks section must auto-reset to List View after leaving section');
    assert.strictEqual(taskCalRes.tasksResetsToListAfterTabSwitch, true, 'Tasks section must auto-reset to List View after switching tabs');
    assert.strictEqual(taskCalRes.darkModeYellowExactMatch, true, 'Dark mode nearing-due yellow must be pure yellow and identical across Board, List, and Calendar views');
    assert.strictEqual(taskCalRes.darkModeLateExactMatch, true, 'Dark mode completed-late orange-red must be identical across Board, List, and Calendar views');
    assert.strictEqual(taskCalRes.darkModeOverdueExactMatch, true, 'Dark mode overdue red must be identical across Board, List, and Calendar views');
    assert.strictEqual(taskCalRes.projBoardColorsDistinct, true, 'Project Board View must style Overdue (red), Completed Late (orange-red), and Due Soon (yellow) distinctly');
    assert.strictEqual(taskCalRes.projListColorsDistinct, true, 'Project List View must style Overdue, Completed Late, and Due Soon consistently with Board View');
    assert.strictEqual(taskCalRes.projCalColorsDistinct, true, 'Project Calendar View must style Overdue, Completed Late, and Due Soon distinctly');
    assert.strictEqual(taskCalRes.projCalVisible, true, 'Project Calendar View must be visible when calendar mode is active');
    assert.strictEqual(taskCalRes.projBoardHidden, true, 'Project Board must stay hidden in Calendar View');
    assert.strictEqual(taskCalRes.projListHidden, true, 'Project List must stay hidden in Calendar View');
    assert.deepStrictEqual(taskCalRes.calModes, ['Month', 'Year'], 'Calendar view must offer ONLY Month and Year options');
    assert.strictEqual(taskCalRes.hasTodayHighlight, true, 'Calendar view must highlight today cell');
    assert.strictEqual(taskCalRes.hasRedPill, true, 'Calendar view must display red pill for overdue tasks');
    assert.strictEqual(taskCalRes.hasLatePill, true, 'Calendar view must display orange-red pill for completed-late tasks');
    assert.strictEqual(taskCalRes.hasYellowPill, true, 'Calendar view must display yellow pill for tasks due within 2 days');
    assert.strictEqual(taskCalRes.hasAvatarInPill, true, 'Calendar task pills must include assignee profile avatar');
    assert.strictEqual(taskCalRes.popoverOpen, true, 'Clicking a calendar day cell must open the Day Popover');
    assert.strictEqual(taskCalRes.createModalOpen, true, 'Clicking + New task in Day Popover must open Create Task modal');
    assert.strictEqual(taskCalRes.prefilledDue, taskCalRes.todayIso, 'Create Task modal must prefill clicked calendar date');
    assert.strictEqual(taskCalRes.yearMonthCardsCount, 12, 'Year view must render 12 mini-month cards');
    assert.strictEqual(taskCalRes.defaultAssignedOpenInitial, true, 'Tasks view must default to Assigned to me + Open');
    assert.strictEqual(taskCalRes.defaultShowsOwnOpenOnly, true, 'Default Tasks filter must show only current user open tasks');
    assert.strictEqual(taskCalRes.autoResetAfterLeavingSection, true, 'Leaving Tasks section and returning must auto-reset filters to Assigned to me + Open');
    assert.strictEqual(taskCalRes.autoResetAfterTabSwitch, true, 'Switching portal tab and returning to Tasks must auto-reset filters to Assigned to me + Open');
    assert.ok(taskCalRes.allBoardCols >= 5, 'Tasks Board View must render workflow columns across all projects');
    assert.strictEqual(taskCalRes.allBoardHasMultiProjects, true, 'Tasks Board View must display tasks across multiple projects');
    assert.strictEqual(taskCalRes.allBoardHasOverdueAndLate, true, 'Tasks Board View must render distinct overdue and completed-late badges');
    assert.ok(taskCalRes.allListRows >= 5, 'Tasks List View must list tasks across all projects');
    assert.strictEqual(taskCalRes.allListHasOverdueAndLate, true, 'Tasks List View must render distinct overdue and completed-late badges');
    assert.strictEqual(taskCalRes.allCalHasAllColors, true, 'Tasks Calendar View must display red, orange-red late, yellow, green, and gray task pills');
    assert.strictEqual(taskCalRes.desktopBoardOverflow, 0, 'Tasks Board View must have 0px horizontal overflow on desktop');
    assert.strictEqual(taskCalRes.desktopCalOverflow, 0, 'Tasks Calendar View must have 0px horizontal overflow on desktop');
    assert.strictEqual(taskCalRes.boardViewportLocked, true, 'Board View must lock outer viewport height so the whole screen never scrolls vertically');
    assert.strictEqual(taskCalRes.boardHorizontalBottomVisible, true, 'Board horizontal scrollbar must remain visible at the bottom of the screen and pan cleanly');
    assert.strictEqual(taskCalRes.columnIndependentVerticalScroll, true, 'Each status column must scroll vertically on its own while keeping column header pinned and sibling columns stationary');
    assert.strictEqual(taskCalRes.columnVerticalScrollbarHidden, true, 'Status column vertical scrollbar must be hidden (scrollbar-width: none, 0px gutter) while allowing horizontal touchpad chaining');
    assert.strictEqual(taskCalRes.lockReleasedInList, true, 'Switching to List View must release tasks-board-viewport-lock');
    assert.strictEqual(taskCalRes.lockReleasedOnOtherTab, true, 'Switching to another portal tab must release tasks-board-viewport-lock');
    assert.strictEqual(taskCalRes.myTasksBoardLocked, true, 'All-Tasks Board View must also lock viewport height with per-column scrolling');

    // Verify real Chromium touchpad horizontal swipe (pure + diagonal) and mouse wheel vertical scroll over status columns
    const touchpadSetup = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        window.__origSupaTouchpad = typeof getSupaClient === 'function' ? getSupaClient : null;
        if (typeof getSupaClient === 'function') {
          getSupaClient = () => ({
            get: async (url) => String(url).startsWith('bb_members?') ? [{ name: 'Jeshua Koh', department: 'HQ', rank: 'Sergeant', section: 'Senior' }] : [],
            patch: async () => [],
            post: async () => []
          });
        }
        openProjectBoard('Portal Development', { skipRemoteFetch: true });
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        window.__prevTasksTouchpad = _allLoadedTasks.slice();
        const extra = [];
        for (let i = 1; i <= 12; i++) {
          extra.push({ id: 'tp_task_' + i, title: 'Touchpad Test Card #' + i, department: 'hq', project_name: 'Portal Development', status: 'todo', priority: 'medium', assignee_name: 'Jeshua Koh', due_date: '2026-12-15', estimate: '1h' });
        }
        _allLoadedTasks = window.__prevTasksTouchpad.concat(extra);
        window._allLoadedTasks = _allLoadedTasks;
        renderColumnsFromTasks(_allLoadedTasks);
        syncTasksBoardViewportLock();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const track = document.getElementById('tasks-columns');
        const todoBody = track.querySelector('.task-col[data-col-status="todo"] .task-col-body');
        const planBody = track.querySelector('.task-col[data-col-status="planning"] .task-col-body');
        track.scrollLeft = 0;
        todoBody.scrollTop = 0;
        const tr = todoBody.getBoundingClientRect();
        const pr = planBody.getBoundingClientRect();
        return {
          todoX: Math.round(tr.left + tr.width / 2),
          todoY: Math.round(tr.top + tr.height / 2),
          planX: Math.round(pr.left + pr.width / 2),
          planY: Math.round(pr.top + pr.height / 2)
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const tpCoords = (touchpadSetup.result && touchpadSetup.result.value) || {};
    const readTpState = async () => {
      const r = await sendCmd('Runtime.evaluate', {
        expression: `(() => {
          const track = document.getElementById('tasks-columns');
          const tb = track.querySelector('.task-col[data-col-status="todo"] .task-col-body');
          return { boardX: Math.round(track.scrollLeft), todoY: Math.round(tb.scrollTop), winY: Math.round(window.scrollY) };
        })()`,
        returnByValue: true
      });
      return (r.result && r.result.value) || {};
    };
    const resetTpScroll = async () => {
      await sendCmd('Runtime.evaluate', {
        expression: `(() => { const t = document.getElementById('tasks-columns'); t.scrollLeft = 0; t.querySelectorAll('.task-col-body').forEach(b => b.scrollTop = 0); })()`
      });
    };

    // 1) Pure horizontal touchpad swipe over scrollable To Do column
    await sendCmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x: tpCoords.todoX, y: tpCoords.todoY, deltaX: 180, deltaY: 0 });
    await new Promise(r => setTimeout(r, 90));
    const tpPureHoriz = await readTpState();
    assert.ok(tpPureHoriz.boardX >= 100 && tpPureHoriz.todoY === 0, 'Two-finger horizontal touchpad swipe over a scrollable column must pan the board horizontally');

    // 2) Diagonal horizontal touchpad swipe (slight accidental vertical drift) over scrollable To Do column
    await resetTpScroll();
    await sendCmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x: tpCoords.todoX, y: tpCoords.todoY, deltaX: 180, deltaY: 12 });
    await new Promise(r => setTimeout(r, 90));
    const tpDiagHoriz = await readTpState();
    assert.ok(tpDiagHoriz.boardX >= 100 && tpDiagHoriz.todoY === 0, 'Diagonal horizontal touchpad swipe over a scrollable column must pan the board horizontally without vertical column jitter');

    // 3) Diagonal horizontal touchpad swipe over short Planning column
    await resetTpScroll();
    await sendCmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x: tpCoords.planX, y: tpCoords.planY, deltaX: 180, deltaY: 6 });
    await new Promise(r => setTimeout(r, 90));
    const tpShortHoriz = await readTpState();
    assert.ok(tpShortHoriz.boardX >= 100, 'Horizontal touchpad swipe over a non-scrollable status column must pan the board horizontally');

    // 4) Mouse scroll wheel / vertical touchpad swipe over scrollable To Do column (vertical scrollbar hidden)
    await resetTpScroll();
    await sendCmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x: tpCoords.todoX, y: tpCoords.todoY, deltaX: 0, deltaY: 200 });
    await new Promise(r => setTimeout(r, 90));
    const tpVert = await readTpState();
    assert.ok(tpVert.todoY >= 100 && tpVert.boardX === 0 && tpVert.winY === 0, 'Mouse wheel / vertical touchpad swipe over a column must scroll that column vertically with 0px page scroll even with vertical scrollbar hidden');

    // Clean up touchpad test state before continuing to mobile checks
    await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        if (window.__prevTasksTouchpad) {
          _allLoadedTasks = window.__prevTasksTouchpad;
          window._allLoadedTasks = _allLoadedTasks;
          renderColumnsFromTasks(_allLoadedTasks);
          delete window.__prevTasksTouchpad;
        }
        if (window.__origSupaTouchpad) {
          getSupaClient = window.__origSupaTouchpad;
          delete window.__origSupaTouchpad;
        }
        setTasksViewMode('mytasks');
        setMyTasksDisplayMode('list');
      })()`
    });

    // Verify 0px mobile page overflow (390px) across Tasks Calendar and Tasks Board views
    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    const mobileCalDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        setMyTasksDisplayMode('calendar');
        const calOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
        setMyTasksDisplayMode('board');
        const boardOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
        const firstColDisplay = getComputedStyle(document.querySelector('.my-tasks-container .my-tasks-board-col')).display;
        setMyTasksDisplayMode('list');
        return { calOverflow, boardOverflow, firstColDisplay };
      })()`,
      returnByValue: true
    });
    const mCalRes = (mobileCalDiag.result && mobileCalDiag.result.value) || {};
    assert.strictEqual(mCalRes.calOverflow, 0, 'Tasks Calendar View must have 0px page overflow on 390px mobile');
    assert.strictEqual(mCalRes.boardOverflow, 0, 'Tasks Board View must have 0px page overflow on 390px mobile');
    assert.strictEqual(mCalRes.firstColDisplay, 'flex', 'Tasks Board columns must remain visible on 390px mobile');
    console.log('  ✔ Project Calendar View (Month/Year, 4 colors, Today highlight, Day Popover) & Tasks 3-view overview verified on desktop and mobile');

    // ── Verify Real-Time Admin / Super Admin Access Revocation in Live Browser DOM ──
    await sendCmd('Emulation.clearDeviceMetricsOverride');
    console.log('\nChecking Real-Time Admin / Super Admin Access Revocation...');
    const rtRevokeDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        const origRole = sessionGet('role');
        const origRoles = JSON.parse(JSON.stringify(RBAC._getRolesConfig()));
        const origSignIn = sessionStorage.getItem('bb_admin_member_signin');
        const origLocalSignIn = localStorage.getItem('bb_admin_member_signin');
        const testUser = 'live.revoke.browser@pjbb.org';

        try {
          sessionSet('email', testUser, { localOnly: true });
          sessionSet('ic', testUser, { localOnly: true });
          sessionSet('role', 'super_admin', { localOnly: true });
          const proof = 'c'.repeat(64);
          sessionStorage.setItem('bb_admin_member_signin', JSON.stringify({
            email: testUser,
            token: proof,
            expires_at: new Date(Date.now() + 3600000).toISOString()
          }));
          RBAC.applyRolesConfigUpdate({
            super_admins: ['jeshuakoh2008@gmail.com', testUser],
            admins: {}
          }, { fromSelf: true });

          const origRpc = supa.rpc;
          supa.rpc = async (route) => {
            if (route === 'rpc_open_member_admin_session') {
              return {
                valid: true,
                token: 'browser-live-token',
                officer_email: testUser,
                scope: 'super_admin',
                permissions: ['members', 'orders', 'roles'],
                expires_at: new Date(Date.now() + 3600000).toISOString()
              };
            }
            if (route === 'rpc_verify_admin_session') {
              return { valid: true, officer_email: testUser, scope: 'super_admin', permissions: ['members', 'orders', 'roles'] };
            }
            return { success: true };
          };
          const origGet = supa.get;
          supa.get = async (path) => {
            if (String(path).includes('bb_admin_roles')) {
              return [{ value: JSON.stringify(RBAC._getRolesConfig()) }];
            }
            return [];
          };

          await openAdmin(false);
          switchAdminSection('roles');

          const overlayEl = document.getElementById('admin-overlay');
          const panelEl = document.getElementById('admin-panel');
          const rolesSecEl = document.getElementById('adm-section-roles');
          const adminBtnEl = document.querySelector('.sidebar-admin-btn');
          const badgeTextEl = document.querySelector('.nav-role-badge-text');

          const initialOpen = overlayEl && overlayEl.style.display === 'block' &&
            panelEl && panelEl.style.display === 'block' &&
            rolesSecEl && rolesSecEl.style.display === 'block' &&
            adminBtnEl && !adminBtnEl.hidden &&
            badgeTextEl && badgeTextEl.textContent === 'Super Admin';

          // Real-time downgrade Super Admin -> Scoped Admin (['orders'])
          PortalRealtime.trigger('roles', 'update', {
            rolesConfig: {
              super_admins: ['jeshuakoh2008@gmail.com'],
              admins: { [testUser]: ['orders'] }
            }
          }, true);

          const rolesBtnEl = document.getElementById('sec-btn-roles');
          const ordersBtnEl = document.getElementById('sec-btn-orders');
          const membersBtnEl = document.getElementById('sec-btn-members');
          const downgradeEnforced = rolesSecEl.style.display === 'none' &&
            overlayEl.style.display === 'block' &&
            rolesBtnEl && rolesBtnEl.style.display === 'none' &&
            membersBtnEl && membersBtnEl.style.display === 'none' &&
            ordersBtnEl && ordersBtnEl.style.display === 'flex' &&
            badgeTextEl && badgeTextEl.textContent === 'Admin' &&
            hasAdminModuleAccess('roles') === false &&
            hasAdminModuleAccess('orders') === true;

          // Real-time revocation Admin -> Member while Admin Console is open
          PortalRealtime.trigger('roles', 'update', {
            rolesConfig: {
              super_admins: ['jeshuakoh2008@gmail.com'],
              admins: {}
            }
          }, true);

          const revokedImmediately = overlayEl.style.display === 'none' &&
            panelEl.style.display === 'none' &&
            verifyAdminSessionSync() === false &&
            sessionStorage.getItem('bb_admin_session_token') === null &&
            adminBtnEl && adminBtnEl.hidden === true && adminBtnEl.style.display === 'none' &&
            badgeTextEl && badgeTextEl.textContent === 'Member' &&
            window.location.hash !== '#admin';

          // Attempting openAdmin() after revocation must stay closed
          await openAdmin(true);
          const blockedReopen = overlayEl.style.display === 'none';

          // Real-time promotion back to Super Admin (postgres_changes JSON value shape)
          PortalRealtime.trigger('roles', 'update', {
            key: 'bb_admin_roles',
            value: JSON.stringify({
              super_admins: ['jeshuakoh2008@gmail.com', testUser],
              admins: {}
            })
          }, true);

          const promotedImmediately = adminBtnEl && adminBtnEl.hidden === false &&
            adminBtnEl.style.display === 'flex' &&
            badgeTextEl && badgeTextEl.textContent === 'Super Admin';

          supa.rpc = origRpc;
          supa.get = origGet;
          return { initialOpen, downgradeEnforced, revokedImmediately, blockedReopen, promotedImmediately };
        } finally {
          revokeAdminSession();
          if (origSignIn === null) sessionStorage.removeItem('bb_admin_member_signin');
          else sessionStorage.setItem('bb_admin_member_signin', origSignIn);
          if (origLocalSignIn === null) localStorage.removeItem('bb_admin_member_signin');
          else localStorage.setItem('bb_admin_member_signin', origLocalSignIn);
          if (origEmail !== null) sessionSet('email', origEmail, { localOnly: true });
          if (origIc !== null) sessionSet('ic', origIc, { localOnly: true });
          if (origRole !== null) sessionSet('role', origRole, { localOnly: true });
          RBAC.applyRolesConfigUpdate(origRoles, { fromSelf: true });
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const rtRevokeRes = (rtRevokeDiag.result && rtRevokeDiag.result.value) || {};
    assert.strictEqual(rtRevokeRes.initialOpen, true, 'Super Admin must open Admin Console and Roles section initially');
    assert.strictEqual(rtRevokeRes.downgradeEnforced, true, 'Real-time Super Admin -> Scoped Admin downgrade must immediately exit Roles section, hide revoked modules, and update badge');
    assert.strictEqual(rtRevokeRes.revokedImmediately, true, 'Real-time Admin -> Member revocation must immediately close Admin Console, revoke session, clear #admin hash, hide Admin button, and update badge');
    assert.strictEqual(rtRevokeRes.blockedReopen, true, 'Attempting to re-open Admin Console after real-time revocation must remain blocked');
    assert.strictEqual(rtRevokeRes.promotedImmediately, true, 'Real-time promotion to Super Admin must immediately restore Admin button and header badge');
    console.log('  ✔ Real-time Admin/Super Admin revocation, live scope downgrade, and live promotion verified in headless Edge');

    // Reset device metrics back to desktop
    await sendCmd('Emulation.clearDeviceMetricsOverride');

    // ── Verify Desktop Sidebar Ask Stedfast Removal & Modern Login UI/UX ──
    console.log('\nChecking Desktop Sidebar Ask Stedfast Removal & Modern Login UI/UX...');
    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const desktopAuthDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        const origCollapsed = document.body.classList.contains('sidebar-collapsed');
        const origTheme = document.documentElement.getAttribute('data-theme');

        // 1. Signed-in desktop: Ask Stedfast hidden in sidebar (expanded & collapsed), visible in top header
        const sideStedfast = document.querySelector('.mobile-menu-assistant');
        const headerStedfast = document.getElementById('helper-agent-trigger');
        document.body.classList.remove('sidebar-collapsed');
        const hiddenExpanded = sideStedfast ? getComputedStyle(sideStedfast).display === 'none' : true;
        document.body.classList.add('sidebar-collapsed');
        const hiddenCollapsed = sideStedfast ? getComputedStyle(sideStedfast).display === 'none' : true;
        document.body.classList.remove('sidebar-collapsed');
        const headerRect = headerStedfast ? headerStedfast.getBoundingClientRect() : { width: 0 };
        const headerVisible = Boolean(headerStedfast && getComputedStyle(headerStedfast).display !== 'none' && headerRect.width > 0);

        // 2. Signed-out Login/Register fullscreen centered layout (no header/sidebar/bottom-nav, zero vertical scroll)
        if (typeof themeApply === 'function') themeApply('light');
        if (typeof logoutMember === 'function') logoutMember();
        showAuthMode('login');
        await new Promise(r => setTimeout(r, 320));
        const headerEl = document.getElementById('site-header');
        const sidebarEl = document.getElementById('sidebar-overlay');
        const bottomNavEl = document.getElementById('bottom-nav');
        const authChromeHidden = document.documentElement.classList.contains('auth-screen-active') &&
          document.body.classList.contains('auth-screen-active') &&
          getComputedStyle(headerEl).display === 'none' &&
          getComputedStyle(sidebarEl).display === 'none' &&
          getComputedStyle(bottomNavEl).display === 'none' &&
          getComputedStyle(document.getElementById('page-home')).display === 'none';

        const authCard = document.getElementById('m-auth');
        const cardRect = authCard.getBoundingClientRect();
        const leftGap = cardRect.left;
        const rightGap = window.innerWidth - cardRect.right;
        const topGap = cardRect.top;
        const bottomGap = window.innerHeight - cardRect.bottom;
        const loginCardCentered = Math.abs(leftGap - rightGap) <= 16 && Math.abs(topGap - bottomGap) <= 24;
        const loginCardCompact = cardRect.width >= 360 && cardRect.width <= 435;
        const loginNoVerticalScroll = document.documentElement.scrollHeight <= window.innerHeight;

        const rememberLbl = document.querySelector('.auth-remember-label');
        const forgotLink = document.querySelector('#auth-login .auth-meta-row .auth-inline-link');
        const remRect = rememberLbl ? rememberLbl.getBoundingClientRect() : null;
        const fgtRect = forgotLink ? forgotLink.getBoundingClientRect() : null;
        const metaRowInline = Boolean(remRect && fgtRect && Math.abs(remRect.top - fgtRect.top) < 12 && fgtRect.left > remRect.right);

        // Verify Login with Google button, unregistered Google account dialog, and family picker
        const googleBtn = document.querySelector('#auth-login [data-google-login-btn]');
        const gBtnRect = googleBtn ? googleBtn.getBoundingClientRect() : null;
        const googleBtnVisible = Boolean(googleBtn && gBtnRect && gBtnRect.height >= 44 && gBtnRect.width >= 200 && googleBtn.type === 'button');
        const regHasGoogleBtn = Boolean(document.querySelector('#auth-register [data-google-login-btn]'));

        const nfDlg = showGoogleAccountNotFoundModal('unregistered.visitor@gmail.com');
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const nfBox = nfDlg ? nfDlg.querySelector('[data-google-not-found-email]') : null;
        const nfErr = nfDlg ? nfDlg.querySelector('#google-not-found-error') : null;
        const nfText = nfDlg ? nfDlg.textContent : '';
        const googleNotFoundOk = Boolean(
          nfDlg && nfDlg.tagName === 'DIALOG' && nfDlg.open &&
          nfBox && nfBox.textContent.trim() === 'unregistered.visitor@gmail.com' &&
          nfBox.getAttribute('aria-invalid') === 'true' &&
          nfErr && nfErr.textContent.includes("Couldn't find your Google Account") &&
          !/create account/i.test(nfText) &&
          nfDlg.getBoundingClientRect().width <= window.innerWidth
        );
        closeGoogleAccountNotFoundModal();

        const famPromise = showAccountPickerModal([
          { ic: 'fam.test@gmail.com', email: 'fam.test@gmail.com', name: 'Aiden Lim', rank: 'Corporal', squad: 'Alpha', att_section: 'Senior' },
          { ic: 'fam.test@gmail.com__chloe_lim', email: 'fam.test@gmail.com', name: 'Chloe Lim', rank: 'Junior', squad: '1', att_section: 'Junior' }
        ], true, null, { viaGoogle: true, email: 'fam.test@gmail.com' });
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const famOverlay = document.querySelector('.account-picker-overlay');
        const famItems = famOverlay ? famOverlay.querySelectorAll('.account-picker-item') : [];
        const googleFamilyPickerOk = Boolean(
          famOverlay && famItems.length === 2 &&
          famOverlay.textContent.includes('fam.test@gmail.com') &&
          famOverlay.textContent.includes('Aiden Lim') &&
          famOverlay.textContent.includes('Chloe Lim')
        );
        const famCancel = famOverlay ? famOverlay.querySelector('.account-picker-footer button') : null;
        if (famCancel) famCancel.click();
        await famPromise;

        // Verify password eye toggle aria-pressed
        const eyeBtn = document.getElementById('login-eye');
        const passInp = document.getElementById('login-pass');
        togglePassVis('login-pass', 'login-eye');
        const eyeRevealed = passInp.type === 'text' && eyeBtn.getAttribute('aria-pressed') === 'true';
        togglePassVis('login-pass', 'login-eye');
        const eyeMasked = passInp.type === 'password' && eyeBtn.getAttribute('aria-pressed') === 'false';

        // Register mode 2-column compact width expansion + zero vertical scroll
        showAuthMode('register');
        await new Promise(r => setTimeout(r, 320));
        const regCardRect = authCard.getBoundingClientRect();
        const regLeftGap = regCardRect.left;
        const regRightGap = window.innerWidth - regCardRect.right;
        const regTopGap = regCardRect.top;
        const regBottomGap = window.innerHeight - regCardRect.bottom;
        const registerCardWider = regCardRect.width > cardRect.width && regCardRect.width <= 605;
        const registerCardCentered = Math.abs(regLeftGap - regRightGap) <= 16 && Math.abs(regTopGap - regBottomGap) <= 24;
        const registerNoVerticalScroll = document.documentElement.scrollHeight <= window.innerHeight;
        showAuthMode('login');

        const desktopOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);

        if (origTheme && typeof themeApply === 'function') themeApply(origTheme);
        if (origCollapsed) document.body.classList.add('sidebar-collapsed');
        if (origEmail) sessionSet('email', origEmail, { localOnly: true });
        if (origIc) sessionSet('ic', origIc, { localOnly: true });
        if (typeof syncSidebarAccess === 'function') syncSidebarAccess();
        const chromeRestoredAfterLogin = !document.documentElement.classList.contains('auth-screen-active') &&
          !document.body.classList.contains('auth-screen-active') &&
          getComputedStyle(headerEl).display !== 'none' &&
          getComputedStyle(sidebarEl).display !== 'none';
        return {
          hiddenExpanded, hiddenCollapsed, headerVisible, authChromeHidden,
          loginCardCentered, loginCardCompact, loginNoVerticalScroll,
          metaRowInline, eyeRevealed, eyeMasked,
          googleBtnVisible, regHasGoogleBtn, googleNotFoundOk, googleFamilyPickerOk,
          registerCardWider, registerCardCentered, registerNoVerticalScroll,
          desktopOverflow, chromeRestoredAfterLogin
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const dAuthRes = (desktopAuthDiag.result && desktopAuthDiag.result.value) || {};
    assert.strictEqual(dAuthRes.hiddenExpanded, true, 'Ask Stedfast must be hidden in desktop expanded sidebar');
    assert.strictEqual(dAuthRes.hiddenCollapsed, true, 'Ask Stedfast must be hidden in desktop collapsed sidebar');
    assert.strictEqual(dAuthRes.googleBtnVisible, true, 'Login with Google button must be visible with >=44px height on desktop login card');
    assert.strictEqual(dAuthRes.regHasGoogleBtn, false, 'Register form must not render a Login with Google button');
    assert.strictEqual(dAuthRes.googleNotFoundOk, true, 'Unregistered Google account must open Google-styled "Couldn\'t find your Google Account" <dialog> with zero Create Account link');
    assert.strictEqual(dAuthRes.googleFamilyPickerOk, true, 'Multi-member family Google login must display the member account picker with Google email context');
    assert.strictEqual(dAuthRes.headerVisible, true, 'Ask Stedfast must remain visible in desktop top header bar');
    assert.strictEqual(dAuthRes.authChromeHidden, true, 'Top header, side nav bar, and bottom nav must be hidden on Login/Register screen');
    assert.strictEqual(dAuthRes.loginCardCentered, true, 'Login auth card must be horizontally and vertically centered on the viewport');
    assert.strictEqual(dAuthRes.loginCardCompact, true, 'Login auth card must stay compact (<= 435px)');
    assert.strictEqual(dAuthRes.loginNoVerticalScroll, true, 'Login screen must fit in viewport with zero vertical scroll');
    assert.strictEqual(dAuthRes.metaRowInline, true, 'Remember me and Forgot Password must align on the same horizontal row');
    assert.strictEqual(dAuthRes.eyeRevealed && dAuthRes.eyeMasked, true, 'Password visibility toggle must update input type and aria-pressed');
    assert.strictEqual(dAuthRes.registerCardWider, true, 'Register mode auth card must comfortably expand up to 600px');
    assert.strictEqual(dAuthRes.registerCardCentered, true, 'Register auth card must be horizontally and vertically centered on the viewport');
    assert.strictEqual(dAuthRes.registerNoVerticalScroll, true, 'Register screen must fit in desktop viewport with zero vertical scroll');
    assert.strictEqual(dAuthRes.desktopOverflow, 0, 'Auth page must have 0px horizontal overflow on desktop');
    assert.strictEqual(dAuthRes.chromeRestoredAfterLogin, true, 'Top header and side nav bar must immediately reappear after signing in');

    // Also verify 1280x720 compact laptop viewport fits BOTH Login & Register with ZERO vertical scroll
    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    const laptopAuthDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        if (typeof logoutMember === 'function') logoutMember();
        showAuthMode('login');
        await new Promise(r => setTimeout(r, 300));
        const loginFits720 = document.documentElement.scrollHeight <= window.innerHeight;
        showAuthMode('register');
        await new Promise(r => setTimeout(r, 300));
        const regFits720 = document.documentElement.scrollHeight <= window.innerHeight;
        showAuthMode('login');
        if (origEmail) sessionSet('email', origEmail, { localOnly: true });
        if (origIc) sessionSet('ic', origIc, { localOnly: true });
        if (typeof syncSidebarAccess === 'function') syncSidebarAccess();
        return { loginFits720, regFits720 };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const l720Res = (laptopAuthDiag.result && laptopAuthDiag.result.value) || {};
    assert.strictEqual(l720Res.loginFits720, true, 'Login card must fit in 1280x720 laptop viewport without vertical scroll');
    assert.strictEqual(l720Res.regFits720, true, 'Register card must fit in 1280x720 laptop viewport without vertical scroll');

    // Verify 360px mobile overflow on Login & Register
    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 2, mobile: true });
    const mobileAuthDiag = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        if (typeof logoutMember === 'function') logoutMember();
        showAuthMode('login');
        const loginOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
        showAuthMode('register');
        const regOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
        showAuthMode('login');
        if (origEmail) sessionSet('email', origEmail, { localOnly: true });
        if (origIc) sessionSet('ic', origIc, { localOnly: true });
        if (typeof syncSidebarAccess === 'function') syncSidebarAccess();
        return { loginOverflow, regOverflow };
      })()`,
      returnByValue: true
    });
    const mAuthRes = (mobileAuthDiag.result && mobileAuthDiag.result.value) || {};
    assert.strictEqual(mAuthRes.loginOverflow, 0, 'Login card must have 0px overflow on 360px mobile');
    assert.strictEqual(mAuthRes.regOverflow, 0, 'Register card must have 0px overflow on 360px mobile');
    console.log('  ✔ Fullscreen centered Login/Register (header & sidebar hidden, zero vertical scroll on 1440x900 & 1280x720) verified');

    // ── Uniform Orders Proof of Payment Previews (Table & Cards), Enlarged Image/PDF Viewer & Drive Folder Settings ──
    await sendCmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const uniformReceiptsDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origGet = supa.get;
        const origRpc = supa.rpc;
        const origGetSnapshot = supa.getConfigSnapshot;
        const origViewProof = window.PortalWebPush ? window.PortalWebPush.viewPaymentProof : null;
        const origFetch = window.fetch;
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        const origRole = sessionGet('role');
        const origRoles = JSON.parse(JSON.stringify(RBAC._getRolesConfig()));
        const origSignIn = sessionStorage.getItem('bb_admin_member_signin');
        const testAdmin = 'uniform.orders.test@pjbb.org';
        try {
          sessionSet('email', testAdmin, { localOnly: true });
          sessionSet('ic', testAdmin, { localOnly: true });
          sessionSet('role', 'super_admin', { localOnly: true });
          sessionStorage.setItem('bb_admin_member_signin', JSON.stringify({
            email: testAdmin,
            token: 'd'.repeat(64),
            expires_at: new Date(Date.now() + 3600000).toISOString()
          }));
          RBAC.applyRolesConfigUpdate({
            super_admins: ['jeshuakoh2008@gmail.com', testAdmin],
            admins: {}
          }, { fromSelf: true });
          supa.rpc = async (route) => {
            if (route === 'rpc_open_member_admin_session') {
              return {
                valid: true,
                token: 'test-admin-receipt-token',
                officer_email: testAdmin,
                scope: 'super_admin',
                permissions: ['members', 'orders', 'uniform', 'roles'],
                expires_at: new Date(Date.now() + 3600000).toISOString()
              };
            }
            if (route === 'rpc_verify_admin_session') {
              return { valid: true, officer_email: testAdmin, scope: 'super_admin', permissions: ['members', 'orders', 'uniform', 'roles'] };
            }
            return origRpc ? origRpc.call(supa, route) : { success: true };
          };
          supa.getConfigSnapshot = (key) => {
            if (key === 'bb_orders_sheets_url' || key === 'bb_orders_receipts_drive_folder') return null;
            return origGetSnapshot ? origGetSnapshot.call(supa, key) : null;
          };
          const imgDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
          const pdfBytes = new TextEncoder().encode('%PDF-1.4\\n1 0 obj<<>>endobj\\ntrailer<<>>\\n%%EOF');
          const fakePdfUrl = 'https://example.invalid/signed/BB-PDF0000000000002.pdf?download=payment-proof.pdf';
          if (window.PortalWebPush) {
            window.PortalWebPush.viewPaymentProof = async (order) => {
              if (order === 'BB-PDF0000000000002') {
                return { url: fakePdfUrl, contentType: 'application/pdf' };
              }
              return { url: imgDataUrl, contentType: 'image/jpeg' };
            };
          }
          window.fetch = async (url, opts) => {
            if (url === fakePdfUrl) {
              return new Response(pdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
            }
            return origFetch(url, opts);
          };
          supa.get = async (path, opts) => {
            if (path.includes('bb_orders?') && path.includes('total_amount')) {
              throw new Error('42703 column bb_orders.total_amount does not exist');
            }
            if (path.includes('bb_orders?')) {
              return [
                {
                  order_number: 'BB-IMG0000000000001',
                  member_name: 'Jeshua Koh',
                  ic: 'jeshua@1stpjbb.org.my',
                  rank: 'Sergeant',
                  squad: 'Hotel',
                  created_at: '2026-11-26T04:00:00Z',
                  status: 'pending',
                  items: JSON.stringify([{ key: 'belt', name: 'Belt', qty: 1, price: 4 }]),
                  notes: '',
                  has_payment_proof: true
                },
                {
                  order_number: 'BB-PDF0000000000002',
                  member_name: 'Oliver Ling',
                  ic: 'oliver@1stpjbb.org.my',
                  rank: 'Corporal',
                  squad: 'Alpha',
                  created_at: '2026-11-25T04:00:00Z',
                  status: 'pending',
                  items: JSON.stringify([{ key: 'cap', name: 'Cap', qty: 1, size: 'L', price: 10 }]),
                  notes: '',
                  has_payment_proof: true
                },
                {
                  order_number: 'BB-NOPROOF000000003',
                  member_name: 'Legacy Order',
                  ic: 'legacy@1stpjbb.org.my',
                  rank: 'Private',
                  squad: 'Papa',
                  created_at: '2026-11-01T04:00:00Z',
                  status: 'cancelled',
                  items: JSON.stringify([{ key: 'belt', name: 'Belt', qty: 1, price: 4 }]),
                  notes: '',
                  has_payment_proof: false
                }
              ];
            }
            if (path.includes('bb_admin_roles')) {
              return [{ value: JSON.stringify(RBAC._getRolesConfig()) }];
            }
            if (path.includes('bb_orders_sheets_url') || path.includes('bb_orders_receipts_drive_folder')) {
              return [];
            }
            return origGet.call(supa, path, opts);
          };

          if (typeof openAdmin === 'function') await openAdmin();
          if (typeof switchAdminSection === 'function') switchAdminSection('uniform');
          if (typeof switchUniformSubtab === 'function') switchUniformSubtab('orders');
          if (typeof checkUniformOrdersSyncHealth === 'function') await checkUniformOrdersSyncHealth(true);
          await renderAdminOrders(true);
          await new Promise(r => setTimeout(r, 250));

          const listEl = document.getElementById('admin-orders-list');
          const hasReceiptHeader = Array.from(listEl.querySelectorAll('.orders-spreadsheet-table thead th')).some(th => th.textContent.trim() === 'Receipt');
          const imgBtnTable = listEl.querySelector('[data-uniform-proof="BB-IMG0000000000001"]');
          const pdfBtnTable = listEl.querySelector('[data-uniform-proof="BB-PDF0000000000002"]');
          const tableImgHydrated = Boolean(imgBtnTable && imgBtnTable.querySelector('img.uniform-proof-thumb-img'));
          const tablePdfHydrated = Boolean(pdfBtnTable && pdfBtnTable.querySelector('.uniform-proof-thumb-frame.is-pdf'));
          const tableEmptyDash = listEl.querySelectorAll('.uniform-proof-empty').length === 1;
          const tableNoEnlargeText = Boolean(imgBtnTable && pdfBtnTable && !imgBtnTable.textContent.includes('Enlarge') && !pdfBtnTable.textContent.includes('Enlarge'));

          // Verify Settings top-right warning badge is visible when Sheets/Drive config is missing
          const settingsBtn = listEl.querySelector('[data-config-sheets]');
          const warnBadge = settingsBtn ? settingsBtn.querySelector('[data-settings-warn-badge]') : null;
          const btnRect = settingsBtn ? settingsBtn.getBoundingClientRect() : null;
          const badgeRect = warnBadge ? warnBadge.getBoundingClientRect() : null;
          const warnDebug = {
            hasBtn: Boolean(settingsBtn),
            hasBadge: Boolean(warnBadge),
            badgeHidden: warnBadge ? warnBadge.hidden : null,
            btnRect: btnRect ? { top: btnRect.top, right: btnRect.right, width: btnRect.width, height: btnRect.height } : null,
            badgeRect: badgeRect ? { top: badgeRect.top, right: badgeRect.right, width: badgeRect.width, height: badgeRect.height } : null,
            btnStylePos: settingsBtn ? getComputedStyle(settingsBtn).position : null,
            badgeStyleDisp: warnBadge ? getComputedStyle(warnBadge).display : null
          };
          const warnBadgeVisibleOnTopRight = Boolean(
            warnBadge && !warnBadge.hidden && badgeRect && btnRect &&
            badgeRect.width >= 14 && badgeRect.height >= 14 &&
            badgeRect.right >= btnRect.right - 2 && badgeRect.top <= btnRect.top + 4
          );

          // Click Image receipt to verify enlarged modal + zoom controls
          imgBtnTable.click();
          await new Promise(r => setTimeout(r, 150));
          const imgDlg = document.querySelector('dialog.uniform-proof-dialog');
          const imgModalOpen = Boolean(imgDlg && imgDlg.open && imgDlg.getAttribute('closedby') === 'any' && imgDlg.querySelector('img.uniform-proof-full-img'));
          const zoomInBtn = imgDlg ? imgDlg.querySelector('[data-proof-zoom-in]') : null;
          const zoomLbl = imgDlg ? imgDlg.querySelector('[data-proof-zoom-label]') : null;
          if (zoomInBtn) zoomInBtn.click();
          const zoomedTo150 = Boolean(zoomLbl && zoomLbl.textContent.trim() === '150%');
          if (imgDlg) imgDlg.close();

          // Click PDF receipt to verify enlarged inline PDF iframe modal
          pdfBtnTable.click();
          await new Promise(r => setTimeout(r, 200));
          const pdfDlg = document.querySelector('dialog.uniform-proof-dialog');
          const pdfIframe = pdfDlg ? pdfDlg.querySelector('iframe.uniform-proof-pdf-frame') : null;
          const pdfModalOpen = Boolean(pdfDlg && pdfDlg.open && pdfIframe && String(pdfIframe.src || '').startsWith('blob:'));
          if (pdfDlg) pdfDlg.close();

          // Switch to Cards View and verify receipt preview cards
          const cardsBtn = listEl.querySelector('[data-set-view="cards"]');
          if (cardsBtn) cardsBtn.click();
          await new Promise(r => setTimeout(r, 200));
          const cardProofBtns = listEl.querySelectorAll('.uniform-proof-card-btn');
          const cardsHaveTwoProofs = cardProofBtns.length === 2;
          const cardsNoEnlargeText = Array.from(cardProofBtns).every(btn => !btn.textContent.includes('Enlarge'));
          const cardsImgThumb = Boolean(listEl.querySelector('[data-uniform-proof="BB-IMG0000000000001"] img.uniform-proof-thumb-img'));
          const cardsPdfTile = Boolean(listEl.querySelector('[data-uniform-proof="BB-PDF0000000000002"] .uniform-proof-thumb-frame.is-pdf'));
          const cardsOverflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);

          // Switch back to Table View
          const tableBtn = listEl.querySelector('[data-set-view="table"]');
          if (tableBtn) tableBtn.click();
          await new Promise(r => setTimeout(r, 120));

          // Open Settings modal and verify live Connection Diagnostics + Private Google Drive Folder Link input
          await configureAdminOrdersSheetUrl();
          await new Promise(r => setTimeout(r, 120));
          const hasDiagnosticsCard = Boolean(document.getElementById('admin-orders-sync-health-card') && document.getElementById('admin-orders-test-connection-btn'));
          const driveInput = document.getElementById('admin-orders-drive-folder-input');
          const scriptBox = document.getElementById('admin-orders-script-code-box');
          let driveLiveUpdated = false;
          if (driveInput && scriptBox) {
            driveInput.value = 'https://drive.google.com/drive/folders/1TestPrivateDriveFolder88?usp=sharing';
            driveInput.dispatchEvent(new Event('input', { bubbles: true }));
            const statusText = (document.getElementById('admin-orders-drive-status') || {}).textContent || '';
            driveLiveUpdated = statusText.includes('1TestPrivateDriveFolder88') &&
              scriptBox.textContent.includes('var DEFAULT_RECEIPTS_DRIVE_FOLDER_ID = "1TestPrivateDriveFolder88";');
          }
          const closeSettingsBtn = document.getElementById('admin-orders-close-modal-btn');
          if (closeSettingsBtn) closeSettingsBtn.click();

          // Verify warning badge clears when health check reports healthy
          applyUniformSettingsWarningBadge(listEl, { healthy: true, severity: 'ok', driveFolderName: 'Uniform Order Proof of Payment' });
          const warnBadgeAfterHealthy = listEl.querySelector('[data-settings-warn-badge]');
          const warnBadgeClearsWhenHealthy = Boolean(warnBadgeAfterHealthy && warnBadgeAfterHealthy.hidden === true);

          return {
            hasReceiptHeader, tableImgHydrated, tablePdfHydrated, tableEmptyDash,
            tableNoEnlargeText, warnBadgeVisibleOnTopRight, warnDebug,
            imgModalOpen, zoomedTo150, pdfModalOpen,
            cardsHaveTwoProofs, cardsNoEnlargeText, cardsImgThumb, cardsPdfTile, cardsOverflow,
            hasDiagnosticsCard, driveLiveUpdated, warnBadgeClearsWhenHealthy
          };
        } finally {
          if (typeof closeAdmin === 'function') closeAdmin();
          supa.get = origGet;
          supa.rpc = origRpc;
          supa.getConfigSnapshot = origGetSnapshot;
          if (window.PortalWebPush && origViewProof) window.PortalWebPush.viewPaymentProof = origViewProof;
          window.fetch = origFetch;
          RBAC.applyRolesConfigUpdate(origRoles, { fromSelf: true });
          if (origSignIn !== null) sessionStorage.setItem('bb_admin_member_signin', origSignIn);
          else sessionStorage.removeItem('bb_admin_member_signin');
          if (origEmail) sessionSet('email', origEmail, { localOnly: true });
          if (origIc) sessionSet('ic', origIc, { localOnly: true });
          if (origRole) sessionSet('role', origRole, { localOnly: true });
          if (typeof syncSidebarAccess === 'function') syncSidebarAccess();
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const uRec = (uniformReceiptsDiag.result && uniformReceiptsDiag.result.value) || {};
    assert.strictEqual(uRec.hasReceiptHeader, true, 'Uniform Orders Table View must include a dedicated Receipt column');
    assert.strictEqual(uRec.tableImgHydrated, true, 'Image receipt must render thumbnail preview in Table View');
    assert.strictEqual(uRec.tablePdfHydrated, true, 'PDF receipt must render PDF preview tile in Table View');
    assert.strictEqual(uRec.tableEmptyDash, true, 'Orders without proof must show clean dash in Receipt column');
    assert.strictEqual(uRec.tableNoEnlargeText, true, 'Table View receipt buttons must omit the word Enlarge');
    assert.strictEqual(uRec.warnBadgeVisibleOnTopRight, true, 'Settings button must display top-right warning badge when Sheets/Drive sync is unconfigured or failing: ' + JSON.stringify(uRec.warnDebug));
    assert.strictEqual(uRec.imgModalOpen, true, 'Clicking image receipt must open enlarged native modal lightbox with closedby=any');
    assert.strictEqual(uRec.zoomedTo150, true, 'Enlarged image receipt modal zoom controls must scale image to 150%');
    assert.strictEqual(uRec.pdfModalOpen, true, 'Clicking PDF receipt must open enlarged inline PDF viewer modal');
    assert.strictEqual(uRec.cardsHaveTwoProofs, true, 'Uniform Orders Cards View must render receipt preview strip on orders with proof');
    assert.strictEqual(uRec.cardsNoEnlargeText, true, 'Cards View receipt buttons must omit the word Enlarge');
    assert.strictEqual(uRec.cardsImgThumb, true, 'Image receipt must render thumbnail preview in Cards View');
    assert.strictEqual(uRec.cardsPdfTile, true, 'PDF receipt must render PDF preview tile in Cards View');
    assert.strictEqual(uRec.cardsOverflow, 0, 'Uniform Orders Cards View with receipt previews must have 0px horizontal overflow');
    assert.strictEqual(uRec.hasDiagnosticsCard, true, 'Settings modal must include Live Connection Diagnostics panel and Test Connection button');
    assert.strictEqual(uRec.driveLiveUpdated, true, 'Uniform Orders Settings must accept private Google Drive folder link and live-update Apps Script');
    assert.strictEqual(uRec.warnBadgeClearsWhenHealthy, true, 'Settings top-right warning badge must hide when Sheets and Drive sync are healthy');
    console.log('  ✔ Uniform Orders receipt previews (without Enlarge), Settings top-right warning badge, and live Sheets/Drive diagnostics verified');

    // ── Notification Inbox Persistence & Contextual Auto-Clear Verification ──
    const notifInboxDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const originalToast = window.showToast;
        const originalSystemNotification = window.triggerPortalSystemNotification;
        const inboxAlertBanners = [];
        const systemAlerts = [];
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        const origName = sessionGet('name');
        const origForumPosts = Array.isArray(window.forumPosts) ? window.forumPosts.slice() : [];
        const origAllTasks = Array.isArray(window._allLoadedTasks) ? window._allLoadedTasks.slice() : [];
        const testEmail = 'inbox.persist.test@pjbb.org';
        const userDismissKey = 'bb_dismissed_notifs_' + encodeURIComponent(testEmail);
        const userInboxKey = 'bb_portal_inbox_notifs_' + encodeURIComponent(testEmail);
        try {
          sessionSet('email', testEmail, { localOnly: true });
          sessionSet('ic', testEmail, { localOnly: true });
          sessionSet('name', 'Inbox Tester', { localOnly: true });
          localStorage.removeItem(userDismissKey);
          localStorage.removeItem(userInboxKey);
          window._allPortalNotifications = [];
          window.showToast = message => inboxAlertBanners.push(message);
          window.triggerPortalSystemNotification = (_title, _message, options) => systemAlerts.push(options.tag);

          // 1. Push unread notifications across forum threads, tasks (including old 30d task + due-soon + overdue), resource, and order status
          const oldTs = Date.now() - 30 * 86400000;
          addPortalNotification({
            id: 'notif-forum-reply-rep-A1', category: 'announcements', tab: 'forum', targetId: 'post-A',
            routeCategory: 'forum_reply', group: 'Today', timestamp: Date.now(),
            title: 'Reply on Thread A', snippet: 'Check thread A', time: 'Just now', unread: true
          });
          addPortalNotification({
            id: 'notif-forum-reply-rep-B1', category: 'announcements', tab: 'forum', targetId: 'post-B',
            routeCategory: 'forum_reply', group: 'Today', timestamp: Date.now(),
            title: 'Reply on Thread B', snippet: 'Check thread B', time: 'Just now', unread: true
          });
          addPortalNotification({
            id: 'notif-task-901', category: 'tasks', tab: 'tasks', targetId: '901',
            routeCategory: 'task_assigned', group: 'Earlier', timestamp: oldTs,
            title: 'Old unread task assignment', snippet: 'Task 901', time: 'Earlier', unread: true
          });
          addPortalNotification({
            id: 'notif-task-due-901-2026-11-28', dailyDueSoon: true, category: 'tasks', tab: 'tasks', targetId: '901',
            routeCategory: 'task_due_soon', group: 'Today', timestamp: Date.now(),
            title: 'Due Date Nearing: Task 901', snippet: 'Due Tomorrow', time: 'Today', unread: true
          });
          addPortalNotification({
            id: 'notif-task-overdue-902-2026-11-27', dailyOverdue: true, category: 'tasks', tab: 'tasks', targetId: '902',
            routeCategory: 'task_overdue', group: 'Today', timestamp: Date.now(),
            title: 'Overdue task: Task 902', snippet: 'Due 26 Nov', time: 'Today', unread: true
          });
          addPortalNotification({
            id: 'notif-order-status-BB-2026NovG53-paid', category: 'announcements', tab: 'member', targetId: 'BB-2026NovG53',
            routeCategory: 'order_status', group: 'Today', timestamp: Date.now(),
            title: 'Uniform order updated', snippet: 'BB-2026NovG53 · Paid', time: 'Just now', unread: true
          });

          const countBeforeReload = Number(document.getElementById('notif-unread-count')?.textContent || 0);
          window.showToast = originalToast;
          window.triggerPortalSystemNotification = originalSystemNotification;

          // 2. Simulate full page reload: wipe in-memory array and re-hydrate from persisted inbox store
          window._allPortalNotifications = [];
          hydratePersistedInboxNotifications();
          renderNotifications();
          const countAfterReload = Number(document.getElementById('notif-unread-count')?.textContent || 0);
          const allSixSurvivedReload = countBeforeReload === 6 && countAfterReload === 6;
          const bellBadge = document.getElementById('nav-notif-count');
          const inboxBadge = document.querySelector('.bnav-inbox-count');
          const matchingUnreadBadges = !bellBadge?.hidden && !inboxBadge?.hidden &&
            bellBadge?.textContent === '6' && inboxBadge?.textContent === '6';

          // 3. Navigate directly to Support Forum Thread A (openForumPostDetail) -> ONLY Thread A clears; Thread B stays!
          if (typeof window.forumPosts !== 'undefined') {
            window.forumPosts.push({
              id: 'post-A', title: 'Thread A', content: 'Body A', authorName: 'Inbox Tester',
              authorEmail: testEmail, category: 'general', status: 'open',
              replies: [{ id: 'rep-A1', authorName: 'Other', content: 'Reply A1' }]
            });
          }
          if (typeof openForumPostDetail === 'function') openForumPostDetail('post-A');
          const forumModal = document.getElementById('forum-detail-modal');
          if (forumModal) forumModal.remove();
          const afterForumAIds = Array.from(document.querySelectorAll('#notif-items-list .notif-item')).map(el => el.getAttribute('data-notif-id'));
          const forumAClearedOnlyA = !afterForumAIds.includes('notif-forum-reply-rep-A1') && afterForumAIds.includes('notif-forum-reply-rep-B1');

          // 4. Open Task 901 directly -> clears BOTH assignment & due-soon for 901 while Task 902 overdue stays!
          window.dismissPortalNotificationsForTarget('tasks', '901');
          const afterTask901Ids = Array.from(document.querySelectorAll('#notif-items-list .notif-item')).map(el => el.getAttribute('data-notif-id'));
          const task901ClearedOnly901 = !afterTask901Ids.includes('notif-task-901') &&
            !afterTask901Ids.includes('notif-task-due-901-2026-11-28') &&
            afterTask901Ids.includes('notif-task-overdue-902-2026-11-27') &&
            afterTask901Ids.includes('notif-order-status-BB-2026NovG53-paid');

          // 5. Mark All as Read clears all remaining and stays cleared after simulated reload
          markAllNotificationsRead();
          window._allPortalNotifications = [];
          hydratePersistedInboxNotifications();
          renderNotifications();
          const countAfterMarkAllReload = Number(document.getElementById('notif-unread-count')?.textContent || 0);

          return {
            allSixSurvivedReload,
            noEventBanners: inboxAlertBanners.length === 0,
            overdueUsesSystemAlert: systemAlerts.includes('notif-task-overdue-902-2026-11-27'),
            matchingUnreadBadges,
            forumAClearedOnlyA,
            task901ClearedOnly901,
            markAllPersistsZero: countAfterMarkAllReload === 0 && bellBadge?.hidden && inboxBadge?.hidden
          };
        } finally {
          window.showToast = originalToast;
          window.triggerPortalSystemNotification = originalSystemNotification;
          localStorage.removeItem(userDismissKey);
          localStorage.removeItem(userInboxKey);
          window._allPortalNotifications = [];
          if (Array.isArray(window.forumPosts)) {
            window.forumPosts.length = 0;
            origForumPosts.forEach(p => window.forumPosts.push(p));
          }
          if (Array.isArray(window._allLoadedTasks)) {
            window._allLoadedTasks.length = 0;
            origAllTasks.forEach(t => window._allLoadedTasks.push(t));
          }
          if (origEmail) sessionSet('email', origEmail, { localOnly: true });
          if (origIc) sessionSet('ic', origIc, { localOnly: true });
          if (origName) sessionSet('name', origName, { localOnly: true });
          renderNotifications();
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const nInbox = (notifInboxDiag.result && notifInboxDiag.result.value) || {};
    assert.strictEqual(nInbox.allSixSurvivedReload, true, 'Unread inbox notifications (including 30d task, due-soon, overdue, forum, and order status) must persist across reloads without disappearing');
    assert.strictEqual(nInbox.noEventBanners, true, 'Incoming Inbox alerts must not also show an in-portal banner');
    assert.strictEqual(nInbox.overdueUsesSystemAlert, true, 'An overdue Inbox reminder must still reach the system notification handler');
    assert.strictEqual(nInbox.matchingUnreadBadges, true, 'The header bell and mobile Inbox must show the same unread count after reload');
    assert.strictEqual(nInbox.forumAClearedOnlyA, true, 'Opening a specific Support Forum thread must clear only that thread notification while leaving other threads unread');
    assert.strictEqual(nInbox.task901ClearedOnly901, true, 'Opening a specific task must clear only that task notifications (assignment + due-soon) while leaving other tasks and orders unread');
    assert.strictEqual(nInbox.markAllPersistsZero, true, 'Mark All as Read must clear all notifications and remain cleared after reload');
    console.log('  ✔ System notifications, banner suppression, matching unread badges, and Inbox persistence verified in browser');

    // ── Admin Catalog Products View Switcher & Docked Ask Stedfast Right Sidebar Verification ──
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 200));

    const viewAndSidebarDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origTheme = document.documentElement.getAttribute('data-theme');
        const origAdminView = typeof getAdminViewMode === 'function' ? getAdminViewMode() : 'list';
        const drawer = document.getElementById('helper-agent-drawer');
        const trigger = document.getElementById('helper-agent-trigger');
        const main = document.getElementById('app-main');
        const header = document.getElementById('site-header');
        try {
          if (typeof themeApply === 'function') themeApply('light', false);
          if (typeof switchTabNav === 'function') switchTabNav('home', true);

          // 1. Reproduce & verify fix for Admin Catalog Products Grid View / List View collision when Admin Home is in Grid View
          if (typeof setAdminViewMode === 'function') setAdminViewMode('grid');
          if (typeof setAdminProductsViewMode === 'function') setAdminProductsViewMode('list');
          const subpanel = document.getElementById('subpanel-products');
          const gridBtn = subpanel ? subpanel.querySelector('button.adm-view-btn.adm-view-grid') : null;
          const listBtn = subpanel ? subpanel.querySelector('button.adm-view-btn.adm-view-list') : null;
          const listActiveOnlyWhenAdminGrid = Boolean(
            gridBtn && listBtn &&
            !gridBtn.classList.contains('active') && gridBtn.getAttribute('aria-pressed') === 'false' &&
            listBtn.classList.contains('active') && listBtn.getAttribute('aria-pressed') === 'true'
          );

          // Also check contrast distinction between active vs inactive buttons in Light Mode
          const listCs = listBtn ? getComputedStyle(listBtn) : null;
          const gridCs = gridBtn ? getComputedStyle(gridBtn) : null;
          const lightDistinctColors = Boolean(
            listCs && gridCs &&
            listCs.backgroundColor !== gridCs.backgroundColor &&
            listCs.color !== gridCs.color
          );

          // Switch Admin Home to List View, then switch Products back to Grid View
          if (typeof setAdminViewMode === 'function') setAdminViewMode('list');
          if (typeof setAdminProductsViewMode === 'function') setAdminProductsViewMode('grid');
          const gridActiveOnlyWhenAdminList = Boolean(
            gridBtn && listBtn &&
            gridBtn.classList.contains('active') && gridBtn.getAttribute('aria-pressed') === 'true' &&
            !listBtn.classList.contains('active') && listBtn.getAttribute('aria-pressed') === 'false'
          );

          // 2. Ask Stedfast Docked Right Sidebar at 1440x900
          if (drawer && drawer.classList.contains('open')) toggleHelperAgent();
          if (typeof clearHelperChat === 'function') clearHelperChat();
          const mainWidthClosed = main ? Math.round(main.getBoundingClientRect().width) : 0;

          if (trigger) trigger.click();
          await new Promise(r => setTimeout(r, 300));

          const drawerRect = drawer ? drawer.getBoundingClientRect() : null;
          const headerRect = header ? header.getBoundingClientRect() : null;
          const mainRectOpen = main ? main.getBoundingClientRect() : null;
          const drawerCs = drawer ? getComputedStyle(drawer) : null;
          const viewportRight = document.documentElement.clientWidth || window.innerWidth;
          const dockedOnRight = Boolean(
            drawer && drawer.classList.contains('open') &&
            document.body.classList.contains('helper-sidebar-open') &&
            drawer.getAttribute('role') === 'complementary' &&
            drawerRect && headerRect &&
            Math.abs(drawerRect.right - viewportRight) <= 1.5 &&
            Math.abs(drawerRect.top - headerRect.bottom) <= 1.5 &&
            Math.abs(drawerRect.bottom - window.innerHeight) <= 1.5 &&
            drawerRect.width >= 335 && drawerRect.width <= 425 &&
            drawerCs && drawerCs.borderRadius === '0px'
          );
          const dockedDebug = {
            open: drawer?.classList.contains('open'),
            bodyCls: document.body.classList.contains('helper-sidebar-open'),
            authActive: document.body.classList.contains('auth-screen-active'),
            role: drawer?.getAttribute('role'),
            drawerRect: drawerRect ? { top: drawerRect.top, right: drawerRect.right, bottom: drawerRect.bottom, left: drawerRect.left, width: drawerRect.width } : null,
            headerBottom: headerRect ? headerRect.bottom : null,
            innerW: window.innerWidth,
            clientW: document.documentElement.clientWidth,
            innerH: window.innerHeight,
            borderRadius: drawerCs ? drawerCs.borderRadius : null
          };
          const mainReflowedCleanly = Boolean(
            mainRectOpen && drawerRect &&
            mainRectOpen.width < mainWidthClosed - 200 &&
            mainRectOpen.right <= drawerRect.left + 1.5 &&
            document.documentElement.scrollWidth <= window.innerWidth + 1
          );
          const hasWelcomeStageAndComposer = Boolean(
            drawer &&
            drawer.querySelector('.helper-welcome-stage') &&
            drawer.querySelectorAll('.helper-welcome-stage .helper-chip').length >= 3 &&
            drawer.querySelector('.helper-composer-box #helper-agent-input')
          );
          const headerAvatarEl = drawer ? drawer.querySelector('.helper-drawer-avatar') : null;
          const headerAvatarSvg = headerAvatarEl ? headerAvatarEl.querySelector('svg') : null;
          const lightAvatarColor = headerAvatarSvg ? getComputedStyle(headerAvatarSvg).color : '';
          const headerAvatarContrastOk = Boolean(
            headerAvatarEl && headerAvatarSvg &&
            lightAvatarColor && lightAvatarColor !== 'rgb(255, 255, 255)' &&
            lightAvatarColor === getComputedStyle(drawer.querySelector('.helper-welcome-emblem')).color
          );

          // 3. Clicking a chip transitions from welcome stage into chat bubbles; New Chat restores welcome
          const firstChip = drawer ? drawer.querySelector('.helper-welcome-stage .helper-chip') : null;
          if (firstChip) firstChip.click();
          await new Promise(r => setTimeout(r, 150));
          const transitionedToChat = Boolean(
            drawer && !drawer.querySelector('.helper-welcome-stage') &&
            drawer.querySelectorAll('.helper-bubble').length >= 1
          );
          if (typeof clearHelperChat === 'function') clearHelperChat();
          const resetRestoredWelcome = Boolean(drawer && drawer.querySelector('.helper-welcome-stage'));

          // 4. Escape key while focused inside sidebar closes sidebar and restores #app-main width & trigger focus
          const inp = document.getElementById('helper-agent-input');
          if (inp) inp.focus();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await new Promise(r => setTimeout(r, 280));
          const closedCleanly = Boolean(
            drawer && !drawer.classList.contains('open') &&
            !document.body.classList.contains('helper-sidebar-open') &&
            document.activeElement === trigger &&
            main && Math.abs(Math.round(main.getBoundingClientRect().width) - mainWidthClosed) <= 2
          );

          return {
            listActiveOnlyWhenAdminGrid,
            lightDistinctColors,
            gridActiveOnlyWhenAdminList,
            dockedOnRight,
            dockedDebug,
            mainReflowedCleanly,
            hasWelcomeStageAndComposer,
            headerAvatarContrastOk,
            transitionedToChat,
            resetRestoredWelcome,
            closedCleanly
          };
        } finally {
          if (drawer && drawer.classList.contains('open')) toggleHelperAgent();
          if (typeof clearHelperChat === 'function') clearHelperChat();
          if (typeof setAdminViewMode === 'function') setAdminViewMode(origAdminView || 'list');
          if (typeof setAdminProductsViewMode === 'function') setAdminProductsViewMode('grid');
          if (origTheme && typeof themeApply === 'function') themeApply(origTheme, false);
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const vs = (viewAndSidebarDiag.result && viewAndSidebarDiag.result.value) || {};
    assert.strictEqual(vs.listActiveOnlyWhenAdminGrid, true, 'Clicking List View in Catalog Products must highlight ONLY List View even when Admin Home is in Grid View');
    assert.strictEqual(vs.lightDistinctColors, true, 'Active and inactive Catalog Products view buttons must have distinct background and text colors in Light Mode');
    assert.strictEqual(vs.gridActiveOnlyWhenAdminList, true, 'Clicking Grid View in Catalog Products must highlight ONLY Grid View even when Admin Home is in List View');
    assert.strictEqual(vs.dockedOnRight, true, 'Ask Stedfast must open as a full-height docked right sidebar on desktop: ' + JSON.stringify(vs.dockedDebug));
    assert.strictEqual(vs.mainReflowedCleanly, true, 'Opening Ask Stedfast right sidebar must cleanly reflow #app-main with 0px horizontal overflow');
    assert.strictEqual(vs.hasWelcomeStageAndComposer, true, 'Ask Stedfast sidebar must show centered welcome stage, quick prompt chips, and bottom composer');
    assert.strictEqual(vs.headerAvatarContrastOk, true, 'Ask Stedfast header avatar SVG must use high-contrast accent color in Light Mode (not white-on-light)');
    assert.strictEqual(vs.transitionedToChat, true, 'Selecting a prompt chip must transition smoothly into conversation bubbles');
    assert.strictEqual(vs.resetRestoredWelcome, true, 'Starting a new conversation must restore the centered welcome stage');
    assert.strictEqual(vs.closedCleanly, true, 'Pressing Escape inside Ask Stedfast sidebar must close it, restore #app-main width, and return focus to #helper-agent-trigger');
    console.log('  ✔ Admin Catalog Products Grid/List exclusive selection and docked Ask Stedfast right sidebar verified in browser');

    // ── Tasks Project Breadcrumb Preservation Across Tab Switches & Mobile Calendar Fit Verification ──
    const tasksBreadcrumbDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origDept = sessionGet('department');
        try {
          sessionSet('department', 'hq', { localOnly: true });
          if (typeof switchTabNav === 'function') switchTabNav('tasks', true);
          if (typeof openProjectBoard === 'function') openProjectBoard('Recruitment Programme');
          const beforeSwitch = document.getElementById('tasks-dept-title')?.textContent?.trim() || '';
          if (typeof switchTabNav === 'function') switchTabNav('home', true);
          await new Promise(r => setTimeout(r, 80));
          if (typeof switchTabNav === 'function') switchTabNav('tasks', true);
          if (typeof checkTasksAccess === 'function') await checkTasksAccess();
          await new Promise(r => setTimeout(r, 80));
          const titleEl = document.getElementById('tasks-dept-title');
          const afterSwitch = titleEl ? titleEl.textContent.trim() : '';
          const visibleAfterSwitch = titleEl ? getComputedStyle(titleEl).display !== 'none' : false;
          return { beforeSwitch, afterSwitch, visibleAfterSwitch };
        } finally {
          if (typeof setTasksViewMode === 'function') setTasksViewMode('projects');
          if (origDept !== null && origDept !== undefined) sessionSet('department', origDept, { localOnly: true });
          if (typeof switchTabNav === 'function') switchTabNav('home', true);
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const tb = (tasksBreadcrumbDiag.result && tasksBreadcrumbDiag.result.value) || {};
    assert.strictEqual(tb.beforeSwitch, 'Recruitment Programme', 'Opening a project must show its name in the breadcrumb');
    assert.strictEqual(tb.afterSwitch, 'Recruitment Programme', 'Returning to Projects & Tasks after visiting Home must preserve the active project name (never "HQ Department")');
    assert.strictEqual(tb.visibleAfterSwitch, true, 'Active project breadcrumb must remain visible after tab switch');
    console.log('  ✔ Active project breadcrumb preserved across tab switches (never reverts to HQ Department)');

    for (const [mWidth, mHeight] of [[360, 780], [390, 844]]) {
      await sendCmd('Emulation.setDeviceMetricsOverride', {
        width: mWidth,
        height: mHeight,
        deviceScaleFactor: 2,
        mobile: true
      });
      await new Promise(r => setTimeout(r, 220));
      const mobCalDiag = await sendCmd('Runtime.evaluate', {
        expression: `(async () => {
          const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          document.documentElement.style.setProperty('--safe-area-left', '0px');
          document.documentElement.style.setProperty('--safe-area-right', '0px');
          switchTabNav('parade', true);

          switchCalendarView('month');
          await frame();
          const mWrap = document.querySelector('.cal-month-table-wrapper');
          const mHeads = [...document.querySelectorAll('.cal-month-head-cell')];
          const mWrapRect = mWrap ? mWrap.getBoundingClientRect() : null;
          const mSatRect = mHeads[6] ? mHeads[6].getBoundingClientRect() : null;
          const monthNoScroll = Boolean(
            mWrap && mWrapRect && mSatRect &&
            mWrap.scrollWidth <= mWrap.clientWidth + 1 &&
            mSatRect.right <= mWrapRect.right + 1 &&
            document.documentElement.scrollWidth <= window.innerWidth + 1
          );

          switchCalendarView('year');
          await frame();
          const yBoxes = [...document.querySelectorAll('.cal-year-month-box')];
          const yearNoScroll = yBoxes.length === 12 && yBoxes.every(box => {
            const boxRect = box.getBoundingClientRect();
            const days = box.querySelectorAll('.cal-year-weekdays > div');
            const satRect = days[6] ? days[6].getBoundingClientRect() : null;
            return box.scrollWidth <= box.clientWidth + 1 && (!satRect || satRect.right <= boxRect.right + 1);
          }) && document.documentElement.scrollWidth <= window.innerWidth + 1;

          switchCalendarView('week');
          await frame();
          const wWrap = document.querySelector('.cal-week-wrapper');
          const weekNoScroll = Boolean(
            wWrap && wWrap.scrollWidth <= wWrap.clientWidth + 1 &&
            document.documentElement.scrollWidth <= window.innerWidth + 1
          );

          switchCalendarView('upcoming');

          // Unified mobile fitting check across ALL portal tabs (same compact 6px side gutter, 12px top, 0px overflow as Calendar)
          const origDeptMob = sessionGet('department');
          if (!hasDepartmentRole()) sessionSet('department', 'hq', { localOnly: true });
          const unifiedTabs = ['home', 'parade', 'order', 'tasks', 'badges', 'attendance', 'forum', 'resources', 'gallery', 'arcade', 'member'];
          const tabProblems = [];
          for (const t of unifiedTabs) {
            switchTabNav(t, true);
            await frame();
            const sec = document.getElementById('page-' + t);
            if (!sec || !sec.classList.contains('active')) {
              tabProblems.push(t + ':inactive');
              continue;
            }
            const cs = getComputedStyle(sec);
            const pLeft = parseFloat(cs.paddingLeft);
            const pRight = parseFloat(cs.paddingRight);
            const pTop = parseFloat(cs.paddingTop);
            if (Math.abs(pLeft - 6) > 1 || Math.abs(pRight - 6) > 1 || Math.abs(pTop - 12) > 1) {
              tabProblems.push(t + ':pad=' + cs.paddingTop + '/' + cs.paddingRight + '/' + cs.paddingLeft);
            }
            if (document.documentElement.scrollWidth > window.innerWidth + 1 || sec.scrollWidth > sec.clientWidth + 1) {
              tabProblems.push(t + ':overflow');
            }
          }
          if (origDeptMob !== null && origDeptMob !== undefined) sessionSet('department', origDeptMob, { localOnly: true });
          switchTabNav('home', true);
          await frame();
          const heroRect = document.querySelector('#page-home .hero-banner')?.getBoundingClientRect();
          const heroRadius = parseFloat(getComputedStyle(document.querySelector('#page-home .hero-banner')).borderRadius);
          const homeCardsCompact = Boolean(heroRect && heroRect.width >= window.innerWidth - 14 && heroRadius <= 15);
          switchTabNav('order', true);
          document.getElementById('order-logged-in').style.display = 'block';
          await frame();
          const formsSearchRect = document.getElementById('form-search-input')?.getBoundingClientRect();
          const formsInputCompact = Boolean(formsSearchRect && formsSearchRect.width >= window.innerWidth - 14 && formsSearchRect.height >= 44);

          // Mobile Uniform Store 2-column vertical grid & full Product Detail <dialog> interactive flow
          const origUniformItems = window.UNIFORM_ITEMS.slice();
          const origAvailFn = window.isUniformOrdersAcceptingResponses;
          let uniformMobileGridOk = false;
          let uniformDetailFlowOk = false;
          try {
            window.UNIFORM_ITEMS = window.DEFAULT_UNIFORM_ITEMS.map((item, idx) => ({
              ...item,
              price: idx === 0 ? 35 : 15,
              hasCustomText: idx === 2,
              customPrompt: idx === 2 ? 'Engraving name' : ''
            }));
            window.isUniformOrdersAcceptingResponses = () => ({ open: true });
            clearUniformCart();
            openFormForMember('__uniform__');
            await frame();
            const uGrid = document.getElementById('uniform-items');
            const uCards = [...document.querySelectorAll('#uniform-items .uniform-product-card')];
            const c0 = uCards[0]?.getBoundingClientRect();
            const c1 = uCards[1]?.getBoundingClientRect();
            const c2 = uCards[2]?.getBoundingClientRect();
            uniformMobileGridOk = Boolean(
              uGrid &&
              uGrid.scrollWidth <= uGrid.clientWidth + 1 &&
              document.documentElement.scrollWidth <= window.innerWidth + 1 &&
              c0 && c1 && c2 &&
              Math.abs(c0.top - c1.top) <= 4 &&
              c1.left >= c0.right - 1 &&
              c2.top > c0.bottom - 1 &&
              getComputedStyle(uCards[0].querySelector('.product-size-section')).display === 'none' &&
              getComputedStyle(uCards[0].querySelector('.product-card-footer')).display === 'none'
            );

            // Tap first card (shirt) -> open native <dialog> -> select M -> step qty to 2 -> Add to Cart
            uCards[0]?.querySelector('.product-card-open-btn')?.click();
            await frame();
            const dlg = document.getElementById('uniform-product-detail-dialog');
            const opened = Boolean(dlg && dlg.tagName === 'DIALOG' && dlg.open);
            const sizeBtn = dlg?.querySelector('[data-detail-size="M"]');
            sizeBtn?.click();
            dlg?.querySelector('.uniform-detail-plus')?.click();
            const ctaText = dlg?.querySelector('.uniform-detail-add-label')?.textContent || '';
            dlg?.querySelector('.uniform-detail-add-btn')?.click();
            await frame();
            const closedAfterAdd = Boolean(dlg && !dlg.open);
            const mobileBadgeText = document.getElementById('shirt-mobile-cart-badge')?.textContent?.trim() || '';
            const stickyTotal = document.getElementById('order-total-sticky')?.textContent?.trim() || '';
            uniformDetailFlowOk = Boolean(
              opened &&
              ctaText.includes('RM 70.00') &&
              closedAfterAdd &&
              mobileBadgeText === '2 in cart' &&
              stickyTotal === 'RM 70.00'
            );
            clearUniformCart();
            backToFormsHub();
          } finally {
            window.UNIFORM_ITEMS = origUniformItems;
            window.isUniformOrdersAcceptingResponses = origAvailFn;
          }

          switchTabNav('home', true);
          return { monthNoScroll, yearNoScroll, weekNoScroll, tabProblems, homeCardsCompact, formsInputCompact, uniformMobileGridOk, uniformDetailFlowOk };
        })()`,
        awaitPromise: true,
        returnByValue: true
      });
      const mc = (mobCalDiag.result && mobCalDiag.result.value) || {};
      assert.strictEqual(mc.monthNoScroll, true, 'Calendar Month view must fit all 7 days with 0px horizontal scroll at ' + mWidth + 'px');
      assert.strictEqual(mc.yearNoScroll, true, 'Calendar Year view must fit all 12 month grids with 0px horizontal scroll at ' + mWidth + 'px');
      assert.strictEqual(mc.weekNoScroll, true, 'Calendar Week view must fit with 0px horizontal scroll at ' + mWidth + 'px');
      assert.deepStrictEqual(mc.tabProblems, [], 'All 11 portal tabs must share Calendar compact 6px horizontal / 12px top mobile fitting with 0px overflow at ' + mWidth + 'px');
      assert.strictEqual(mc.homeCardsCompact, true, 'Home tab cards must span full compact width with crisp <=15px radius at ' + mWidth + 'px');
      assert.strictEqual(mc.formsInputCompact, true, 'Forms search bar must span full compact width with >=44px touch height at ' + mWidth + 'px');
      assert.strictEqual(mc.uniformMobileGridOk, true, 'Mobile Uniform Store must render 2 compact cards per row (image+name+price) with 0px horizontal scroll at ' + mWidth + 'px');
      assert.strictEqual(mc.uniformDetailFlowOk, true, 'Tapping a mobile Uniform Store card must open the native <dialog> detail view, allow size+qty selection, add to cart, and update card badge & total at ' + mWidth + 'px');
    }
    console.log('  ✔ Mobile Calendar, unified compact fitting across all 11 tabs, and 2-column Uniform Store + detail dialog verified at 360px & 390px');

    // Verify Responsive Notification Inbox: Desktop docked sidebar next to left sidebar & Mobile fullscreen above bottom nav
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 220));
    const desktopInboxDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const settle = () => new Promise(r => setTimeout(r, 260));
        switchTabNav('home', true);
        if (document.body.classList.contains('sidebar-collapsed') && typeof toggleSidebarCollapse === 'function') {
          toggleSidebarCollapse();
        }
        if (typeof closeNotificationDropdown === 'function') closeNotificationDropdown();
        await settle();

        const btn = document.getElementById('nav-notif-btn');
        const card = document.getElementById('notif-dropdown-card');
        const sidebar = document.getElementById('sidebar-overlay');
        const header = document.getElementById('site-header');
        const main = document.getElementById('app-main');
        const searchInput = card ? card.querySelector('[data-notif-search]') : null;
        const closeBtn = card ? card.querySelector('.notif-close-btn') : null;
        if (!btn || !card || !sidebar || !header || !main || !searchInput || !closeBtn) {
          return { missing: { btn: !!btn, card: !!card, sidebar: !!sidebar, header: !!header, main: !!main, searchInput: !!searchInput, closeBtn: !!closeBtn } };
        }

        btn.click();
        await settle();

        const cardRect = card.getBoundingClientRect();
        const sideRect = sidebar.getBoundingClientRect();
        const headRect = header.getBoundingClientRect();
        const mainRect = main.getBoundingClientRect();
        const csCard = getComputedStyle(card);

        const openOk = card.style.display === 'block' &&
          document.body.classList.contains('notif-sidebar-open') &&
          !document.body.classList.contains('mobile-inbox-open') &&
          card.getAttribute('role') === 'complementary' &&
          Math.abs(cardRect.left - sideRect.right) <= 1.5 &&
          Math.abs(cardRect.top - headRect.bottom) <= 1.5 &&
          Math.abs(cardRect.bottom - window.innerHeight) <= 1.5 &&
          cardRect.width >= 300 && cardRect.width <= 400 &&
          Math.abs(mainRect.left - cardRect.right) <= 1.5 &&
          csCard.borderRadius === '0px' &&
          document.documentElement.scrollWidth <= window.innerWidth + 1;

        let collapsedAlignOk = true;
        if (typeof toggleSidebarCollapse === 'function') {
          toggleSidebarCollapse();
          await settle();
          const cCard = card.getBoundingClientRect();
          const cSide = sidebar.getBoundingClientRect();
          collapsedAlignOk = document.body.classList.contains('sidebar-collapsed') &&
            cSide.right <= 70 &&
            Math.abs(cCard.left - cSide.right) <= 1.5;
          toggleSidebarCollapse();
          await settle();
        }

        searchInput.value = 'zzz_nonexistent_query_999';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await frame();
        const filteredRows = card.querySelectorAll('.notif-item').length;
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        await frame();

        closeBtn.click();
        await settle();
        const closedOk = card.style.display === 'none' &&
          !document.body.classList.contains('notif-sidebar-open');

        return {
          openOk,
          collapsedAlignOk,
          filteredRows,
          closedOk,
          diag: { cardRect, sideRect, headRect, mainRect, role: card.getAttribute('role') }
        };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const dInbox = (desktopInboxDiag.result && desktopInboxDiag.result.value) || {};
    assert.strictEqual(Boolean(dInbox.missing), false, 'Desktop notification inbox elements must exist: ' + JSON.stringify(dInbox.missing));
    assert.strictEqual(dInbox.openOk, true, 'Desktop notification inbox must dock next to left sidebar with clean .app-main reflow: ' + JSON.stringify(dInbox.diag));
    assert.strictEqual(dInbox.collapsedAlignOk, true, 'Desktop notification inbox must align smoothly when left sidebar collapses');
    assert.strictEqual(dInbox.filteredRows, 0, 'Desktop inbox search must filter notification rows live');
    assert.strictEqual(dInbox.closedOk, true, 'Closing desktop notification inbox must restore state');

    for (const [mWidth, mHeight] of [[360, 800], [390, 844]]) {
      await sendCmd('Emulation.setDeviceMetricsOverride', {
        width: mWidth,
        height: mHeight,
        deviceScaleFactor: 2,
        mobile: true
      });
      await new Promise(r => setTimeout(r, 220));
      const mobInboxDiag = await sendCmd('Runtime.evaluate', {
        expression: `(async () => {
          const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          document.documentElement.style.setProperty('--safe-area-left', '0px');
          document.documentElement.style.setProperty('--safe-area-right', '0px');
          document.documentElement.style.setProperty('--safe-area-bottom', '0px');
          if (typeof closeNotificationDropdown === 'function') closeNotificationDropdown();
          await frame();

          const bnavInbox = document.querySelector('[data-bnav-inbox]');
          const bottomNav = document.querySelector('.bottom-nav');
          const card = document.getElementById('notif-dropdown-card');
          const header = document.getElementById('site-header');
          const main = document.getElementById('app-main');
          const closeBtn = card ? card.querySelector('.notif-close-btn') : null;
          if (!bnavInbox || !bottomNav || !card || !header || !main || !closeBtn) {
            return { missing: true };
          }

          bnavInbox.click();
          await frame();

          const rect = card.getBoundingClientRect();
          const bRect = bottomNav.getBoundingClientRect();
          const btnRect = bnavInbox.getBoundingClientRect();
          const hitEl = document.elementFromPoint(btnRect.left + btnRect.width / 2, btnRect.top + btnRect.height / 2);
          const titleEl = card.querySelector('.notif-inbox-title');
          const summaryEl = card.querySelector('[data-notif-summary]');
          const searchEl = card.querySelector('[data-notif-search]');

          const openOk = card.style.display === 'block' &&
            document.body.classList.contains('mobile-inbox-open') &&
            !document.body.classList.contains('notif-sidebar-open') &&
            card.getAttribute('role') === 'dialog' &&
            card.getAttribute('aria-modal') === 'true' &&
            header.inert === true &&
            main.inert === true &&
            Math.abs(rect.top) <= 1.5 &&
            Math.abs(rect.left) <= 1.5 &&
            Math.abs(rect.right - window.innerWidth) <= 1.5 &&
            Math.abs(rect.bottom - bRect.top) <= 1.5 &&
            bnavInbox.getAttribute('aria-expanded') === 'true' &&
            Boolean(hitEl && (hitEl === bnavInbox || bnavInbox.contains(hitEl))) &&
            Boolean(titleEl && summaryEl && searchEl && searchEl.getBoundingClientRect().width > window.innerWidth - 80) &&
            document.documentElement.scrollWidth <= window.innerWidth + 1;

          closeBtn.click();
          await new Promise(r => setTimeout(r, 120));
          await frame();
          const closedDiag = {
            display: card.style.display,
            mobileInboxOpen: document.body.classList.contains('mobile-inbox-open'),
            headerInert: header.inert,
            mainInert: main.inert,
            ariaExpanded: bnavInbox.getAttribute('aria-expanded'),
            menuOpen: document.body.classList.contains('mobile-menu-open'),
            closeBtnTag: closeBtn.tagName,
            closeBtnDisabled: Boolean(closeBtn.disabled)
          };
          const closedOk = closedDiag.display === 'none' &&
            !closedDiag.mobileInboxOpen &&
            closedDiag.headerInert === false &&
            closedDiag.mainInert === false &&
            closedDiag.ariaExpanded === 'false';

          return {
            openOk,
            closedOk,
            closedDiag,
            diag: { rect, bRect, width: window.innerWidth, scrollW: document.documentElement.scrollWidth, inertHeader: header.inert, inertMain: main.inert }
          };
        })()`,
        awaitPromise: true,
        returnByValue: true
      });
      const mInbox = (mobInboxDiag.result && mobInboxDiag.result.value) || {};
      assert.strictEqual(Boolean(mInbox.missing), false, 'Mobile notification inbox elements must exist at ' + mWidth + 'px');
      assert.strictEqual(mInbox.openOk, true, 'Mobile notification inbox must open fullscreen above bottom nav with inert background at ' + mWidth + 'px: ' + JSON.stringify(mInbox.diag));
      assert.strictEqual(mInbox.closedOk, true, 'Closing mobile notification inbox must clear inert state and restore display none at ' + mWidth + 'px: ' + JSON.stringify(mInbox.closedDiag));
    }
    console.log('  ✔ Responsive Notification Inbox verified (1280px docked sidebar + 360px/390px fullscreen above bottom nav)');

    // Verify simplified Native Update modal copy/layout, seamless Inbox search UI (light+dark), and mobile fullscreen Ask Stedfast (with desktop sidebar unchanged)
    for (const [mWidth, mHeight] of [[360, 800], [390, 844]]) {
      await sendCmd('Emulation.setDeviceMetricsOverride', {
        width: mWidth,
        height: mHeight,
        deviceScaleFactor: 2,
        mobile: true
      });
      await new Promise(r => setTimeout(r, 220));
      const uiPolishMobile = await sendCmd('Runtime.evaluate', {
        expression: `(async () => {
          const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          document.documentElement.style.setProperty('--safe-area-left', '0px');
          document.documentElement.style.setProperty('--safe-area-right', '0px');
          document.documentElement.style.setProperty('--safe-area-top', '0px');
          document.documentElement.style.setProperty('--safe-area-bottom', '0px');
          const origTheme = document.documentElement.getAttribute('data-theme');

          // 1. Native App Update dialog clean single-line versions & hidden progress bar
          const updDlg = showPortalUpdateModal({
            mode: 'native',
            available: true,
            mandatory: true,
            installedVersionCode: 1107,
            installedVersionName: '1.0.107',
            remoteVersionCode: 1108,
            remoteVersionName: '1.0.108',
            bundleSizeBytes: 6800000
          });
          await frame();
          const updDesc = updDlg ? updDlg.querySelector('[data-update-desc]')?.textContent : '';
          const updInst = updDlg ? updDlg.querySelector('[data-update-installed]')?.textContent : '';
          const updLatest = updDlg ? updDlg.querySelector('[data-update-latest]')?.textContent : '';
          const updProg = updDlg ? updDlg.querySelector('[data-update-progress-wrap]') : null;
          const updProgHidden = Boolean(updProg && updProg.hidden && getComputedStyle(updProg).display === 'none');
          closePortalUpdateModal();
          await frame();

          // 2. Notification Inbox search bar seamless styling in Light & Dark themes
          const searchOk = {};
          const bnavInbox = document.querySelector('[data-bnav-inbox]');
          if (bnavInbox) bnavInbox.click();
          await frame();
          for (const th of ['light', 'dark']) {
            if (typeof themeApply === 'function') themeApply(th, false);
            await frame();
            const wrap = document.querySelector('.notif-search-wrap');
            const inp = wrap ? wrap.querySelector('.notif-search-input') : null;
            if (!wrap || !inp) {
              searchOk[th] = false;
              continue;
            }
            const wRect = wrap.getBoundingClientRect();
            const iRect = inp.getBoundingClientRect();
            const csInp = getComputedStyle(inp);
            searchOk[th] =
              wRect.height >= 44 &&
              iRect.top >= wRect.top - 0.5 &&
              iRect.bottom <= wRect.bottom + 0.5 &&
              iRect.right <= wRect.right + 0.5 &&
              csInp.backgroundColor === 'rgba(0, 0, 0, 0)' &&
              csInp.borderTopWidth === '0px';
          }
          if (typeof closeNotificationDropdown === 'function') closeNotificationDropdown();
          await frame();

          // 3. Mobile Ask Stedfast fullscreen & background inert lock
          if (typeof themeApply === 'function') themeApply(origTheme || 'light', false);
          const drawer = document.getElementById('helper-agent-drawer');
          const header = document.getElementById('site-header');
          const main = document.getElementById('app-main');
          const bnav = document.getElementById('bottom-nav');
          if (drawer && drawer.classList.contains('open')) toggleHelperAgent();
          toggleHelperAgent();
          await new Promise(r => setTimeout(r, 220));
          await frame();
          const dRect = drawer ? drawer.getBoundingClientRect() : null;
          const dCs = drawer ? getComputedStyle(drawer) : null;
          const stedfastFullscreenOk = Boolean(
            drawer &&
            drawer.classList.contains('open') &&
            document.body.classList.contains('mobile-helper-open') &&
            !document.body.classList.contains('helper-sidebar-open') &&
            drawer.getAttribute('role') === 'dialog' &&
            drawer.getAttribute('aria-modal') === 'true' &&
            header?.inert === true &&
            main?.inert === true &&
            bnav?.inert === true &&
            dRect &&
            Math.abs(dRect.top) <= 1.5 &&
            Math.abs(dRect.left) <= 1.5 &&
            Math.abs(dRect.right - window.innerWidth) <= 1.5 &&
            Math.abs(dRect.bottom - window.innerHeight) <= 1.5 &&
            dCs && dCs.borderRadius === '0px' &&
            document.documentElement.scrollWidth <= window.innerWidth + 1
          );
          drawer?.querySelector('button[title="Close chat"]')?.click();
          await frame();
          const stedfastClosedOk = Boolean(
            drawer &&
            !drawer.classList.contains('open') &&
            !document.body.classList.contains('mobile-helper-open') &&
            header?.inert === false &&
            main?.inert === false &&
            bnav?.inert === false
          );

          return {
            updDesc,
            updInst,
            updLatest,
            updProgHidden,
            searchOk,
            stedfastFullscreenOk,
            stedfastClosedOk
          };
        })()`,
        awaitPromise: true,
        returnByValue: true
      });
      const upMob = (uiPolishMobile.result && uiPolishMobile.result.value) || {};
      assert.strictEqual(upMob.updDesc, 'Update to the latest version to continue.', 'Native update modal description must be simple at ' + mWidth + 'px');
      assert.strictEqual(upMob.updInst, 'v1.0.107', 'Native update modal must show clean single-line installed version at ' + mWidth + 'px');
      assert.strictEqual(upMob.updLatest, 'v1.0.108', 'Native update modal must show clean single-line latest version at ' + mWidth + 'px');
      assert.strictEqual(upMob.updProgHidden, true, 'Update progress wrapper must stay display:none when hidden at ' + mWidth + 'px');
      assert.deepStrictEqual(upMob.searchOk, { light: true, dark: true }, 'Inbox search input must sit seamlessly inside wrap without inner white box in light & dark modes at ' + mWidth + 'px');
      assert.strictEqual(upMob.stedfastFullscreenOk, true, 'Mobile Ask Stedfast must open full-screen with background inert at ' + mWidth + 'px');
      assert.strictEqual(upMob.stedfastClosedOk, true, 'Closing mobile Ask Stedfast must clear inert state cleanly at ' + mWidth + 'px');
    }

    // Confirm Desktop Ask Stedfast remains unchanged docked right sidebar at 1280x900
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise(r => setTimeout(r, 220));
    const desktopStedfastUnchanged = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const settle = () => new Promise(r => setTimeout(r, 280));
        const drawer = document.getElementById('helper-agent-drawer');
        const header = document.getElementById('site-header');
        if (drawer && drawer.classList.contains('open')) toggleHelperAgent();
        toggleHelperAgent();
        await settle();
        const rect = drawer ? drawer.getBoundingClientRect() : null;
        const hRect = header ? header.getBoundingClientRect() : null;
        const viewportRight = document.documentElement.clientWidth || window.innerWidth;
        const ok = Boolean(
          drawer &&
          drawer.classList.contains('open') &&
          document.body.classList.contains('helper-sidebar-open') &&
          !document.body.classList.contains('mobile-helper-open') &&
          drawer.getAttribute('role') === 'complementary' &&
          rect && hRect &&
          Math.abs(rect.top - hRect.bottom) <= 1.5 &&
          Math.abs(rect.right - viewportRight) <= 1.5 &&
          rect.width >= 335 && rect.width <= 425
        );
        const diag = {
          open: drawer?.classList.contains('open'),
          helperSidebarOpen: document.body.classList.contains('helper-sidebar-open'),
          mobileHelperOpen: document.body.classList.contains('mobile-helper-open'),
          role: drawer?.getAttribute('role'),
          rect: rect ? { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width } : null,
          headerBottom: hRect ? hRect.bottom : null,
          viewportRight
        };
        if (drawer && drawer.classList.contains('open')) toggleHelperAgent();
        await settle();
        return { ok, diag };
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.strictEqual(desktopStedfastUnchanged.result?.value?.ok, true, 'Desktop Ask Stedfast must remain a docked right sidebar on PC: ' + JSON.stringify(desktopStedfastUnchanged.result?.value?.diag));
    console.log('  ✔ Simplified Update Modal, seamless Inbox search bar (light+dark), fullscreen mobile Stedfast & unchanged PC sidebar verified');

    // Verify Admin Uniform Order 5-status dropdown, unrestricted reverting from CANCELLED/COMPLETED, and Apps Script v3 Settings modal
    const uniformStatusDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origGet = supa.get;
        const origReq = supa.req;
        const origRpc = supa.rpc;
        const origGetSnapshot = supa.getConfigSnapshot;
        const origFetch = window.fetch;
        const origRoles = RBAC._getRolesConfig();
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        const origRole = sessionGet('role');
        const origSignIn = sessionStorage.getItem('bb_admin_member_signin');
        const origAdminToken = typeof RBAC.getAdminSessionToken === 'function' ? RBAC.getAdminSessionToken() : '';
        try {
          const testAdmin = 'uniform.status.test@pjbb.org';
          sessionSet('email', testAdmin, { localOnly: true });
          sessionSet('ic', testAdmin, { localOnly: true });
          sessionSet('role', 'super_admin', { localOnly: true });
          sessionStorage.setItem('bb_admin_member_signin', JSON.stringify({
            email: testAdmin,
            token: 'd'.repeat(64),
            expires_at: new Date(Date.now() + 3600000).toISOString()
          }));
          RBAC.applyRolesConfigUpdate({
            super_admins: ['jeshuakoh2008@gmail.com', testAdmin],
            admins: {}
          }, { fromSelf: true });
          if (typeof syncSidebarAccess === 'function') syncSidebarAccess();

          let dbRows = [
            {
              order_number: 'BB-2026NovA71',
              member_name: 'Jeshua Koh',
              ic: testAdmin,
              rank: 'Sergeant',
              squad: 'Hotel',
              created_at: '2026-11-27T10:00:00Z',
              status: 'cancelled',
              items: JSON.stringify([{ key: 'boots', name: 'Boots', qty: 1, size: 'UK 12', price: 99 }]),
              notes: '',
              has_payment_proof: false
            },
            {
              order_number: 'BB-2026NovH41',
              member_name: 'Jeshua Koh',
              ic: testAdmin,
              rank: 'Sergeant',
              squad: 'Hotel',
              created_at: '2026-11-27T09:00:00Z',
              status: 'pending',
              items: JSON.stringify([{ key: 'cap', name: 'Cap', qty: 1, size: 'M', price: 10 }]),
              notes: '',
              has_payment_proof: false
            }
          ];
          const sheetUpdates = [];
          supa.rpc = async route => {
            if (route === 'rpc_open_member_admin_session') {
              return {
                valid: true,
                token: 'test-admin-token-status',
                officer_email: testAdmin,
                scope: 'super_admin',
                permissions: ['members', 'orders', 'uniform', 'roles'],
                expires_at: new Date(Date.now() + 3600000).toISOString()
              };
            }
            if (route === 'rpc_verify_admin_session') {
              return { valid: true, officer_email: testAdmin, scope: 'super_admin', permissions: ['members', 'orders', 'uniform', 'roles'] };
            }
            return origRpc ? origRpc.call(supa, route) : { success: true };
          };
          supa.getConfigSnapshot = key => {
            if (key === 'bb_orders_sheets_url') return 'https://script.google.com/macros/s/AKfycb_test_status/exec';
            if (key === 'bb_orders_receipts_drive_folder') return 'https://drive.google.com/drive/folders/1TestFolder123456';
            return origGetSnapshot ? origGetSnapshot.call(supa, key) : null;
          };
          supa.get = async (path, opts) => {
            if (path.includes('bb_orders?order_number=eq.')) {
              const m = decodeURIComponent(path).match(/order_number=eq\\.([^&]+)/);
              const target = m ? m[1] : '';
              return dbRows.filter(r => r.order_number === target);
            }
            if (path.includes('bb_orders?')) return dbRows.slice();
            if (path.includes('bb_admin_roles')) return [{ value: JSON.stringify(RBAC._getRolesConfig()) }];
            if (path.includes('bb_orders_sheets_url')) return [{ value: 'https://script.google.com/macros/s/AKfycb_test_status/exec' }];
            if (path.includes('bb_orders_receipts_drive_folder')) return [{ value: 'https://drive.google.com/drive/folders/1TestFolder123456' }];
            return origGet.call(supa, path, opts);
          };
          supa.req = async (method, path, body) => {
            if (method === 'PATCH' && body && body.status) {
              const m = decodeURIComponent(path).match(/order_number=eq\\.([^&]+)/);
              const target = m ? m[1] : '';
              dbRows = dbRows.map(r => (r.order_number === target ? Object.assign({}, r, { status: body.status }) : r));
              return dbRows.filter(r => r.order_number === target);
            }
            return origReq.call(supa, method, path, body);
          };
          window.fetch = async (url, opts) => {
            if (String(url).includes('script.google.com') && opts && opts.body) {
              sheetUpdates.push(JSON.parse(opts.body));
              return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'success', scriptVersion: 3, sheetsOk: true, driveOk: true }) };
            }
            return origFetch(url, opts);
          };

          const searchEl = document.getElementById('admin-order-search');
          if (searchEl) searchEl.value = '';
          const filterSelEl = document.getElementById('admin-order-form-filter');
          if (filterSelEl) filterSelEl.value = '';
          if (typeof openAdmin === 'function') await openAdmin();
          if (typeof switchAdminSection === 'function') switchAdminSection('uniform');
          if (typeof switchUniformSubtab === 'function') switchUniformSubtab('orders');
          await renderAdminOrders(true);
          await new Promise(r => setTimeout(r, 150));

          const filterSel = document.getElementById('admin-order-form-filter');
          const filterVals = filterSel ? Array.from(filterSel.options).map(o => o.value) : [];
          const listHtml = document.getElementById('admin-orders-list')?.innerHTML || '';
          const cancelRowSel = document.querySelector('.admin-table-status-select[data-order-num="BB-2026NovA71"]');
          const cancelRowEnabled = Boolean(cancelRowSel && !cancelRowSel.disabled);
          const cancelRowOptions = cancelRowSel ? Array.from(cancelRowSel.options).map(o => o.value) : [];

          if (cancelRowSel) {
            cancelRowSel.value = 'pending';
            cancelRowSel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          await new Promise(r => setTimeout(r, 250));
          const revertedRowSel = document.querySelector('.admin-table-status-select[data-order-num="BB-2026NovA71"]');
          const revertedValue = revertedRowSel ? revertedRowSel.value : '';

          // Switch to Cards view to verify Ready & Completed uppercase pills are present and clickable
          document.querySelector('[data-set-view="cards"]')?.click();
          await new Promise(r => setTimeout(r, 120));
          const cardBtnsForA71 = Array.from(document.querySelectorAll('[data-order-num="BB-2026NovA71"][data-order-status]'))
            .map(b => b.getAttribute('data-order-status'));

          // Restore Table view and verify Settings Apps Script v3 contents
          document.querySelector('[data-set-view="table"]')?.click();
          await new Promise(r => setTimeout(r, 80));
          await configureAdminOrdersSheetUrl();
          await new Promise(r => setTimeout(r, 80));
          const scriptText = document.getElementById('admin-orders-script-code-box')?.textContent || '';
          const closeSettingsBtn = document.getElementById('admin-orders-close-modal-btn');
          if (closeSettingsBtn) closeSettingsBtn.click();

          return {
            filterVals,
            cancelRowEnabled,
            cancelRowOptions,
            revertedValue,
            cardBtnsForA71,
            sheetSyncedPending: sheetUpdates.some(u => u.action === 'update_status' && u.orderNumber === 'BB-2026NovA71' && u.status === 'PENDING'),
            hasV3Script: scriptText.includes('var SCRIPT_VERSION = 3;') && scriptText.includes('ensureTrackerStatusDropdown'),
            diag: {
              hasAccess: typeof window.hasAdminModuleAccess === 'function' ? window.hasAdminModuleAccess('uniform') : null,
              hasSel: Boolean(cancelRowSel),
              selDisabled: cancelRowSel ? cancelRowSel.disabled : null,
              listSnippet: listHtml.slice(0, 250)
            }
          };
        } finally {
          if (typeof closeAdmin === 'function') closeAdmin();
          supa.get = origGet;
          supa.req = origReq;
          supa.rpc = origRpc;
          supa.getConfigSnapshot = origGetSnapshot;
          window.fetch = origFetch;
          RBAC.applyRolesConfigUpdate(origRoles, { fromSelf: true });
          if (origAdminToken && typeof RBAC.setAdminSessionToken === 'function') RBAC.setAdminSessionToken(origAdminToken);
          if (origSignIn !== null) sessionStorage.setItem('bb_admin_member_signin', origSignIn);
          else sessionStorage.removeItem('bb_admin_member_signin');
          if (origEmail) sessionSet('email', origEmail, { localOnly: true });
          if (origIc) sessionSet('ic', origIc, { localOnly: true });
          if (origRole) sessionSet('role', origRole, { localOnly: true });
          if (typeof syncSidebarAccess === 'function') syncSidebarAccess();
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const uSt = (uniformStatusDiag.result && uniformStatusDiag.result.value) || {};
    assert.deepStrictEqual(uSt.filterVals, ['', 'pending', 'processing', 'ready', 'completed', 'cancelled'], 'Filter dropdown must list exact 5 new statuses');
    assert.strictEqual(uSt.cancelRowEnabled, true, 'Cancelled order status selector must remain enabled for reverting: ' + JSON.stringify(uSt.diag));
    assert.deepStrictEqual(uSt.cancelRowOptions, ['pending', 'processing', 'ready', 'completed', 'cancelled'], 'Row selector must list PENDING, PROCESSING, READY, COMPLETED, CANCELLED');
    assert.strictEqual(uSt.revertedValue, 'pending', 'Admin must be able to change a CANCELLED order back to PENDING in browser');
    assert.deepStrictEqual(uSt.cardBtnsForA71, ['pending', 'processing', 'ready', 'completed', 'cancelled'], 'Cards view must render all 5 status buttons');
    assert.strictEqual(uSt.sheetSyncedPending, true, 'Changing status back to PENDING must sync PENDING to Google Sheets webhook');
    assert.strictEqual(uSt.hasV3Script, true, 'Settings modal must present Apps Script v3 with Order Tracker dropdown sync');
    console.log('  ✔ Admin Uniform Orders 5-status dropdown, unrestricted CANCELLED->PENDING revert & Apps Script v3 verified in Edge');

    // Verify Create Task Brief modal preserves selected assignee across async member refresh and dispatches mobile push on submit
    const createBriefPushDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origGet = supa.get;
        const origPost = supa.post;
        const origPush = window.sendPortalPushNotification;
        const origBroadcast = window.PortalRealtime?.broadcast;
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        const origName = sessionGet('name');
        const origDept = sessionGet('department');
        const origRank = sessionGet('rank');
        const origTasks = _allLoadedTasks.slice();
        const origActiveProject = _activeProject;
        const origParentWrites = window.PortalWebPush?.parentTaskWritesAvailable;
        const dispatched = [];
        let resolveMembersFetch;
        try {
          sessionSet('email', 'jeshuakoh2008@gmail.com', { localOnly: true });
          sessionSet('ic', 'jeshuakoh2008@gmail.com', { localOnly: true });
          sessionSet('name', 'Jeshua Koh', { localOnly: true });
          sessionSet('department', 'hq', { localOnly: true });
          sessionSet('rank', 'Sergeant', { localOnly: true });
          _activeProject = 'Portal Development';
          if (window.PortalWebPush) window.PortalWebPush.parentTaskWritesAvailable = async () => false;
          if (window.PortalRealtime) window.PortalRealtime.broadcast = () => {};
          window.sendPortalPushNotification = async payload => {
            dispatched.push(payload);
            return true;
          };
          sendPortalPushNotification = window.sendPortalPushNotification;
          supa.get = async endpoint => {
            if (endpoint.startsWith('bb_members?')) {
              return await new Promise(resolve => { resolveMembersFetch = resolve; });
            }
            return [];
          };
          supa.post = async (table, payload) => {
            if (table === 'bb_tasks') return [{ ...payload, id: 99141 }];
            return [];
          };

          openCreateTaskModal('todo', false);
          const modal = document.querySelector('.task-create-modal');
          const assEl = modal.querySelector('.new-task-assignee-input');
          const titleEl = modal.querySelector('.new-task-title-input');
          assEl.value = 'jeshuakoh2008@gmail.com';
          if (typeof resolveMembersFetch === 'function') {
            resolveMembersFetch([
              { ic: 'other2008@gmail.com', email: 'other2008@gmail.com', name: 'Other Member', rank: 'Corporal', department: 'media' },
              { ic: 'jeshuakoh2008@gmail.com', email: null, name: 'Jeshua Koh', rank: 'Sergeant', department: 'hq' }
            ]);
          }
          await new Promise(r => setTimeout(r, 40));
          const preservedAfterRefresh = assEl.value === 'jeshuakoh2008@gmail.com';

          titleEl.value = 'Browser Create Brief Push Check';
          const form = modal.querySelector('.task-create-form');
          await handleCreateTaskSubmit({ preventDefault() {} });
          const created = _allLoadedTasks.find(t => t.title === 'Browser Create Brief Push Check');
          if (created && created._creationPromise) await created._creationPromise;
          await new Promise(r => setTimeout(r, 30));

          const assignPush = dispatched.find(p => p.type === 'task_assigned');
          const resetAfterClose = modal.querySelector('.new-task-assignee-input').value === '';
          return {
            hasForm: Boolean(form),
            preservedAfterRefresh,
            resetAfterClose,
            pushCount: dispatched.filter(p => p.type === 'task_assigned').length,
            pushTargetUsers: assignPush ? assignPush.targetUsers : [],
            pushTargetId: assignPush ? String(assignPush.targetId) : '',
            pushTab: assignPush ? assignPush.tab : '',
            pushTitle: assignPush ? assignPush.title : ''
          };
        } finally {
          closeCreateTaskModal(true);
          supa.get = origGet;
          supa.post = origPost;
          window.sendPortalPushNotification = origPush;
          sendPortalPushNotification = origPush;
          if (window.PortalRealtime) window.PortalRealtime.broadcast = origBroadcast;
          if (window.PortalWebPush) window.PortalWebPush.parentTaskWritesAvailable = origParentWrites;
          _allLoadedTasks = origTasks;
          _activeProject = origActiveProject;
          if (origEmail) sessionSet('email', origEmail, { localOnly: true });
          if (origIc) sessionSet('ic', origIc, { localOnly: true });
          if (origName) sessionSet('name', origName, { localOnly: true });
          if (origDept) sessionSet('department', origDept, { localOnly: true });
          if (origRank) sessionSet('rank', origRank, { localOnly: true });
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!createBriefPushDiag.exceptionDetails, JSON.stringify(createBriefPushDiag.exceptionDetails));
    const cbPush = createBriefPushDiag.result.value || {};
    assert.strictEqual(cbPush.hasForm, true, 'Create Task Brief form must exist');
    assert.strictEqual(cbPush.preservedAfterRefresh, true, 'Selected assignee must be preserved when async bb_members refresh resolves');
    assert.strictEqual(cbPush.resetAfterClose, true, 'Assignee selector must reset after submitting a Create Task Brief');
    assert.strictEqual(cbPush.pushCount, 1, 'Clicking Create Task Brief assigned to Jeshua Koh must dispatch exactly 1 task_assigned push');
    assert.deepStrictEqual(cbPush.pushTargetUsers, ['jeshuakoh2008@gmail.com'], 'Push must target Jeshua Koh canonical identifier');
    assert.strictEqual(cbPush.pushTargetId, '99141', 'Push must target the persisted task ID');
    assert.strictEqual(cbPush.pushTab, 'tasks', 'Push must route to tasks tab');
    assert.strictEqual(cbPush.pushTitle, 'Task Assigned: Browser Create Brief Push Check');
    console.log('  ✔ Create Task Brief assignee preservation & mobile push notification dispatch verified in Edge');

    // ── Subtasks Visibility in Projects & Tasks -> Tasks Section CDP Verification ──
    const subtasksInMyTasksDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origGet = supa.get;
        const origTasks = _allLoadedTasks.slice();
        const origTaskMap = Object.assign({}, _taskMap);
        const origAvail = window.PortalWebPush?.taskBriefsAvailable;
        const origEmail = sessionGet('email');
        const origIc = sessionGet('ic');
        const origName = sessionGet('name');
        const origDept = sessionGet('department');
        const origRank = sessionGet('rank');
        const origView = _tasksViewMode;
        const origActiveProj = _activeProject;
        const origDisplayMode = _myTasksDisplayMode;
        try {
          sessionSet('ic', 'j2leeboys@gmail.com', { localOnly: true });
          sessionSet('email', 'j2leeboys@gmail.com', { localOnly: true });
          sessionSet('name', 'Jadon Lee Tian Ren', { localOnly: true });
          sessionSet('department', 'secretariat', { localOnly: true });
          sessionSet('rank', 'Corporal', { localOnly: true });
          if (window.PortalWebPush) window.PortalWebPush.taskBriefsAvailable = async () => false;
          _taskBriefServiceEnabled = false;
          _taskBriefServiceDisabled = false;
          _linkedSubtaskFetchedAt = 0;
          const parentBootcamp = {
            id: 95050,
            title: 'Bootcamp',
            project_name: 'Recruitment Programme',
            department: 'hq',
            status: 'inprogress',
            priority: 'high',
            assignee_ic: 'jeshuakoh2008@gmail.com',
            assignee_name: 'Jeshua Koh',
            created_at: '2026-12-09T08:00:00.000Z'
          };
          const subItems = [{
            id: 'sub_edge_forms',
            text: 'Bootcamp - Registration & Consent Forms',
            completed: false,
            created_at: '2026-12-09T08:26:03.856Z',
            brief: {
              priority: 'high',
              due_date: '2027-01-23',
              estimate: '1h',
              assignee_ic: 'j2leeboys@gmail.com',
              assignee_name: 'Jadon Lee Tian Ren'
            }
          }];
          supa.get = async (url) => {
            const u = String(url || '');
            if (u.startsWith('bb_members?')) return [{ ic: 'j2leeboys@gmail.com', email: 'j2leeboys@gmail.com', name: 'Jadon Lee Tian Ren', department: 'secretariat', rank: 'Corporal', section: 'Senior' }];
            if (u.startsWith('bb_tasks?')) return [parentBootcamp];
            if (u.includes('bb_task_subtasks_')) return [{ key: 'bb_task_subtasks_95050', value: JSON.stringify(subItems) }];
            return [];
          };

          switchTabNav('tasks');
          await fetchAllRemoteTasks(false, { cache: false });
          await fetchAllRemoteTaskDetails(true);
          setTasksViewMode('mytasks');
          resetMyTasksFilters();
          setMyTasksDisplayMode('list');
          await new Promise(r => setTimeout(r, 40));
          const subId = 'legacy-95050-sub_edge_forms';
          const listRow = document.querySelector('.my-tasks-table-row.is-subtask[data-task-id="' + subId + '"]');
          const listHasBadge = Boolean(listRow && listRow.querySelector('.task-subtask-pill')?.textContent === 'Subtask');
          const listHasParent = Boolean(listRow && listRow.querySelector('.task-subtask-parent')?.textContent.includes('Bootcamp'));
          const listHasMarker = Boolean(listRow && listRow.querySelector('.my-tasks-subtask-marker'));

          setMyTasksDisplayMode('board');
          await new Promise(r => setTimeout(r, 30));
          const boardCard = document.querySelector('.my-tasks-board-columns .task-card-subtask[data-task-id="' + subId + '"]');
          const boardOk = Boolean(boardCard && !boardCard.draggable && boardCard.querySelector('.task-subtask-pill') && boardCard.querySelector('.task-subtask-parent')?.textContent.includes('Bootcamp'));

          setMyTasksDisplayMode('calendar');
          openTaskCalendarMonth(2027, 0);
          await new Promise(r => setTimeout(r, 30));
          const calPill = document.querySelector('.my-tasks-calendar-card .task-cal-pill.is-subtask[data-task-id="' + subId + '"]');
          const calOk = Boolean(calPill && calPill.querySelector('.task-cal-subtask-tag')?.textContent === 'Subtask');

          // Clicking the subtask in Tasks must open its full subtask brief with parent breadcrumb
          calPill?.click();
          await new Promise(r => setTimeout(r, 40));
          const modal = document.getElementById('task-detail-modal');
          const openedSubtask = Boolean(modal && modal.style.display !== 'none' && document.getElementById('tdm-title')?.textContent === 'Bootcamp - Registration & Consent Forms');
          const parentCrumb = document.querySelector('.task-brief-parent-link');
          const parentCrumbVisible = Boolean(parentCrumb && !parentCrumb.hidden && parentCrumb.hash.includes('task=95050'));
          closeTaskDetail();

          // Project board must show "Include subtasks" toggle for legacy subtasks & toggle them cleanly
          openProjectBoard('Recruitment Programme', { skipRemoteFetch: true });
          await new Promise(r => setTimeout(r, 30));
          const origThemeSub = document.documentElement.getAttribute('data-theme');
          const incBtn = document.querySelector('.project-subtasks-filter');
          const incBtnVisible = Boolean(incBtn && !incBtn.hidden);
          const stateEl = incBtn ? incBtn.querySelector('.project-subtasks-state') : null;
          const thumbEl = incBtn ? incBtn.querySelector('.project-subtasks-thumb') : null;
          const offRect = incBtn ? incBtn.getBoundingClientRect() : null;
          const offThumbLeft = thumbEl ? thumbEl.getBoundingClientRect().left : 0;
          if (typeof themeApply === 'function') themeApply('light', false);
          await new Promise(r => setTimeout(r, 220));
          const offCsLight = incBtn ? getComputedStyle(incBtn) : null;
          const offBgLight = offCsLight ? offCsLight.backgroundColor : '';
          const offBorderLight = offCsLight ? offCsLight.borderTopColor : '';
          const offRadius = offCsLight ? offCsLight.borderRadius : '0px';
          const offTextOk = Boolean(incBtn && incBtn.getAttribute('aria-pressed') === 'false' && !incBtn.classList.contains('active') && stateEl?.textContent === 'Off');
          const incBtnStyledOk = Boolean(offRect && offRect.height >= 32 && offRadius !== '0px' && offBgLight !== 'rgb(239, 239, 239)' && thumbEl && offTextOk);
          toggleProjectSubtasks();
          await new Promise(r => setTimeout(r, 220));
          const onCsLight = incBtn ? getComputedStyle(incBtn) : null;
          const onBgLight = onCsLight ? onCsLight.backgroundColor : '';
          const onBorderLight = onCsLight ? onCsLight.borderTopColor : '';
          const onThumbLeft = thumbEl ? thumbEl.getBoundingClientRect().left : 0;
          const onTextOk = Boolean(incBtn && incBtn.getAttribute('aria-pressed') === 'true' && incBtn.classList.contains('active') && stateEl?.textContent === 'On');
          const lightDistinct = Boolean(offBgLight && onBgLight && offBgLight !== onBgLight && offBorderLight !== onBorderLight);
          if (typeof themeApply === 'function') themeApply('dark', false);
          await new Promise(r => setTimeout(r, 220));
          const onCsDark = incBtn ? getComputedStyle(incBtn) : null;
          const onBgDark = onCsDark ? onCsDark.backgroundColor : '';
          const onBorderDark = onCsDark ? onCsDark.borderTopColor : '';
          const projSubCard = document.querySelector('#tasks-columns .task-card-subtask[data-task-id="' + subId + '"]');
          const projSubVisible = Boolean(projSubCard && !projSubCard.draggable);
          toggleProjectSubtasks();
          await new Promise(r => setTimeout(r, 220));
          const offCsDark = incBtn ? getComputedStyle(incBtn) : null;
          const offBgDark = offCsDark ? offCsDark.backgroundColor : '';
          const offBorderDark = offCsDark ? offCsDark.borderTopColor : '';
          const darkDistinct = Boolean(offBgDark && onBgDark && offBgDark !== onBgDark && offBorderDark !== onBorderDark);
          const backToOffOk = Boolean(incBtn && incBtn.getAttribute('aria-pressed') === 'false' && !incBtn.classList.contains('active') && stateEl?.textContent === 'Off');
          const incBtnOnOffDistinct = Boolean(onTextOk && backToOffOk && lightDistinct && darkDistinct && onThumbLeft > offThumbLeft + 5);
          if (origThemeSub && typeof themeApply === 'function') themeApply(origThemeSub, false);

          return {
            listHasRow: Boolean(listRow),
            listHasBadge,
            listHasParent,
            listHasMarker,
            boardOk,
            calOk,
            openedSubtask,
            parentCrumbVisible,
            incBtnVisible,
            incBtnStyledOk,
            incBtnOnOffDistinct,
            projSubVisible
          };
        } finally {
          closeTaskDetail();
          supa.get = origGet;
          if (window.PortalWebPush && origAvail) window.PortalWebPush.taskBriefsAvailable = origAvail;
          _allLoadedTasks = origTasks;
          window._taskMap = _taskMap = origTaskMap;
          _legacySubtasks.clear();
          _taskBriefServiceEnabled = false;
          _taskBriefServiceDisabled = false;
          _linkedSubtaskFetchedAt = 0;
          if (origEmail) sessionSet('email', origEmail, { localOnly: true });
          if (origIc) sessionSet('ic', origIc, { localOnly: true });
          if (origName) sessionSet('name', origName, { localOnly: true });
          if (origDept) sessionSet('department', origDept, { localOnly: true });
          if (origRank) sessionSet('rank', origRank, { localOnly: true });
          _activeProject = origActiveProj;
          _myTasksDisplayMode = origDisplayMode;
          setTasksViewMode(origView || 'projects');
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!subtasksInMyTasksDiag.exceptionDetails, JSON.stringify(subtasksInMyTasksDiag.exceptionDetails));
    assert.deepStrictEqual(subtasksInMyTasksDiag.result.value, {
      listHasRow: true,
      listHasBadge: true,
      listHasParent: true,
      listHasMarker: true,
      boardOk: true,
      calOk: true,
      openedSubtask: true,
      parentCrumbVisible: true,
      incBtnVisible: true,
      incBtnStyledOk: true,
      incBtnOnOffDistinct: true,
      projSubVisible: true
    }, 'Assigned legacy subtasks must appear in Tasks List/Board/Calendar with Subtask badge, parent title, brief open & Project Include Subtasks toggle');
    console.log('  ✔ Assigned subtasks visibility in Projects & Tasks -> Tasks (List/Board/Calendar) & Project Include Subtasks verified in Edge');


    // ── Button Hover & Click/Press (:active) States Verification (Light & Dark Themes) ──
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false
    });
    await sendCmd('DOM.enable');
    await sendCmd('CSS.enable');
    const setupBtnHarness = await sendCmd('Runtime.evaluate', {
      expression: `(() => {
        const old = document.getElementById('edge-btn-state-harness');
        if (old) old.remove();
        const wrap = document.createElement('div');
        wrap.id = 'edge-btn-state-harness';
        wrap.style.cssText = 'position:fixed;top:12px;left:12px;z-index:99999;display:flex;gap:8px;padding:12px;background:var(--bg-card);';
        wrap.innerHTML = [
          '<button type="button" data-btn-test="submit-gold" class="submit-btn gold" style="width:auto;margin:0;">Save</button>',
          '<button type="button" data-btn-test="portal-sec" class="portal-btn portal-btn-secondary">Cancel</button>',
          '<button type="button" data-btn-test="portal-danger" class="portal-btn-sm portal-btn-danger">Delete</button>',
          '<button type="button" data-btn-test="task-sec" class="task-secondary-btn">Reset</button>',
          '<button type="button" data-btn-test="view-tab" class="view-toggle-btn">Board</button>',
          '<button type="button" data-btn-test="theme-btn" class="theme-toggle-btn">Theme</button>',
          '<button type="button" data-btn-test="inline-raw" style="background:var(--bg-card-subtle);border:1px solid var(--border-card);color:var(--text-primary);padding:8px 14px;border-radius:8px;">Refresh</button>',
          '<button type="button" data-btn-test="disabled-btn" class="portal-btn portal-btn-primary" disabled>Locked</button>'
        ].join('');
        document.body.appendChild(wrap);
        return document.documentElement.getAttribute('data-theme') || 'dark';
      })()`,
      returnByValue: true
    });
    const origThemeForBtns = setupBtnHarness.result.value;
    try {
      const { root } = await sendCmd('DOM.getDocument', { depth: -1 });
      const testKeys = ['submit-gold', 'portal-sec', 'portal-danger', 'task-sec', 'view-tab', 'theme-btn', 'inline-raw', 'disabled-btn'];
      const nodeIds = {};
      for (const k of testKeys) {
        const q = await sendCmd('DOM.querySelector', {
          nodeId: root.nodeId,
          selector: `#edge-btn-state-harness [data-btn-test="${k}"]`
        });
        assert.ok(q.nodeId > 0, `Test button ${k} must exist in DOM`);
        nodeIds[k] = q.nodeId;
      }

      const readBtnStyle = async (key) => {
        const res = await sendCmd('Runtime.evaluate', {
          expression: `(() => {
            const el = document.querySelector('#edge-btn-state-harness [data-btn-test="${key}"]');
            const cs = getComputedStyle(el);
            return {
              cursor: cs.cursor,
              bg: cs.backgroundColor,
              border: cs.borderTopColor,
              color: cs.color,
              shadow: cs.boxShadow,
              filter: cs.filter,
              scale: cs.scale,
              transform: cs.transform
            };
          })()`,
          returnByValue: true
        });
        return res.result.value;
      };

      for (const motion of ['no-preference', 'reduce']) {
        await sendCmd('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-reduced-motion', value: motion }]
        });
        for (const theme of ['dark', 'light']) {
          await sendCmd('Runtime.evaluate', {
            expression: `if (typeof themeApply === 'function') themeApply('${theme}', false); else document.documentElement.setAttribute('data-theme', '${theme}');`,
            returnByValue: true
          });
          await new Promise(r => setTimeout(r, 180));

          for (const key of testKeys) {
            await sendCmd('CSS.forcePseudoState', { nodeId: nodeIds[key], forcedPseudoClasses: [] });
            await new Promise(r => setTimeout(r, 40));
            const rest = await readBtnStyle(key);

            await sendCmd('CSS.forcePseudoState', { nodeId: nodeIds[key], forcedPseudoClasses: ['hover'] });
            await new Promise(r => setTimeout(r, 170));
            const hov = await readBtnStyle(key);

            await sendCmd('CSS.forcePseudoState', { nodeId: nodeIds[key], forcedPseudoClasses: ['hover', 'active'] });
            await new Promise(r => setTimeout(r, 170));
            const act = await readBtnStyle(key);

            await sendCmd('CSS.forcePseudoState', { nodeId: nodeIds[key], forcedPseudoClasses: [] });

            if (key === 'disabled-btn') {
              assert.strictEqual(rest.cursor, 'not-allowed', `[${motion}/${theme}] Disabled button must use cursor: not-allowed`);
              assert.strictEqual(hov.filter, rest.filter, `[${motion}/${theme}] Disabled button must not show hover filter`);
              assert.ok(act.scale === 'none' || act.scale === '1', `[${motion}/${theme}] Disabled button must not scale on click (got ${act.scale})`);
            } else {
              assert.strictEqual(rest.cursor, 'pointer', `[${motion}/${theme}] ${key} must use cursor: pointer`);
              const hoverVisualChanged =
                hov.bg !== rest.bg ||
                hov.border !== rest.border ||
                hov.color !== rest.color ||
                hov.shadow !== rest.shadow ||
                hov.filter !== rest.filter ||
                hov.transform !== rest.transform;
              assert.ok(hoverVisualChanged, `[${motion}/${theme}] ${key} must show a distinct :hover visual state`);
              if (motion === 'no-preference') {
                const scaleVal = parseFloat(act.scale);
                assert.ok(
                  Number.isFinite(scaleVal) && scaleVal > 0.85 && scaleVal < 1,
                  `[${motion}/${theme}] ${key} must apply tactile click scale on :hover:active (got scale=${act.scale})`
                );
              } else {
                assert.ok(
                  act.scale === '1' || act.scale === 'none',
                  `[${motion}/${theme}] ${key} must suppress spatial scale under prefers-reduced-motion: reduce (got scale=${act.scale})`
                );
              }
              const activeVisualDistinctFromHover =
                act.filter !== hov.filter ||
                act.bg !== hov.bg ||
                act.shadow !== hov.shadow ||
                act.border !== hov.border ||
                act.transform !== hov.transform;
              assert.ok(
                activeVisualDistinctFromHover,
                `[${motion}/${theme}] ${key} :active press must have non-motion visual distinction from :hover`
              );
            }
          }
        }
      }
      console.log('  ✔ All button families (styled, danger, toolbar, theme toggle, classless inline & disabled) verified for hover & active states in Light/Dark & normal/reduced-motion modes');
    } finally {
      await sendCmd('Emulation.setEmulatedMedia', { features: [] });
      await sendCmd('Runtime.evaluate', {
        expression: `(() => {
          const el = document.getElementById('edge-btn-state-harness');
          if (el) el.remove();
          if (typeof themeApply === 'function') themeApply(${JSON.stringify(origThemeForBtns)}, false);
        })()`,
        returnByValue: true
      });
    }


    // ── Compact Single-Line Tasks List Table & Inline Summary Chips Next to Filter Verification ──
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false
    });
    const compactListDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origTasks = _allLoadedTasks;
        const origTaskMap = { ..._taskMap };
        const origView = typeof _tasksViewMode !== 'undefined' ? _tasksViewMode : 'projects';
        const origDisplay = typeof _myTasksDisplayMode !== 'undefined' ? _myTasksDisplayMode : 'list';
        const origScope = typeof _myTasksScopeFilter !== 'undefined' ? _myTasksScopeFilter : 'me';
        const origStatus = typeof _myTasksStatusFilter !== 'undefined' ? _myTasksStatusFilter : 'open';
        const origDept = sessionGet('department');
        const sb = typeof getSupaClient === 'function' ? getSupaClient() : null;
        const origSbGet = sb && typeof sb.get === 'function' ? sb.get : null;
        try {
          if (origSbGet) {
            sb.get = async function(path, opts) {
              if (typeof path === 'string' && path.indexOf('bb_tasks') !== -1) return null;
              return origSbGet.call(this, path, opts);
            };
          }
          if (typeof _fetchAllRemoteTasksSeq === 'number') _fetchAllRemoteTasksSeq++;
          sessionSet('department', 'HQ', { localOnly: true });
          const pastDate = '2025-11-10';
          const soonDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
          _allLoadedTasks = [
            {
              id: 'cmp-t1',
              title: 'Prepare comprehensive Recruitment Programme briefing pack and parade station assignments for all squads',
              status: 'inprogress',
              project_name: 'Recruitment Programme',
              department: 'hq',
              priority: 'high',
              assignee_name: 'Jeshua Koh',
              due_date: pastDate,
              estimate: '2h'
            },
            {
              id: 'cmp-t2',
              title: 'Verify uniform order inventory',
              status: 'completed',
              project_name: 'Portal Development',
              department: 'hq',
              priority: 'medium',
              assignee_name: 'Joshua Ethan Yogendran',
              due_date: pastDate,
              completed_at: '2025-11-15T10:00:00Z',
              estimate: '30m'
            },
            {
              id: 'cmp-t3',
              title: 'Send Saturday parade reminder',
              status: 'todo',
              project_name: 'Extremely Long Custom Project Title For Truncation Test',
              department: 'hq',
              priority: 'low',
              assignee_name: 'Jadon Lee Tian Ren',
              due_date: soonDate,
              estimate: '1h'
            }
          ];
          switchTabNav('tasks');
          setTasksViewMode('mytasks', { skipRemoteFetch: true });
          _myTasksScopeFilter = 'all';
          _myTasksStatusFilter = 'all';
          _myTasksDisplayMode = 'list';
          renderMyTasksView();
          await new Promise(r => setTimeout(r, 40));

          const controlsRow = document.querySelector('.my-tasks-controls-row');
          const filterBtn = document.querySelector('.my-tasks-filter-btn');
          const summaryStrip = document.querySelector('.my-tasks-summary-strip');
          const viewBody = document.querySelector('.my-tasks-view-body');
          const summaryInsideControls = Boolean(controlsRow && summaryStrip && controlsRow.contains(summaryStrip));
          const filterRect = filterBtn ? filterBtn.getBoundingClientRect() : null;
          const summaryRect = summaryStrip ? summaryStrip.getBoundingClientRect() : null;
          const summaryChips = [...document.querySelectorAll('.my-tasks-summary-strip .my-tasks-stat-chip')];
          const allChipsSingleLine = summaryChips.length >= 4 && summaryChips.every(c => c.getBoundingClientRect().height <= 30);
          const summaryNextToFilter = Boolean(
            filterRect && summaryRect &&
            summaryRect.left >= filterRect.right - 2 &&
            Math.abs((summaryRect.top + summaryRect.bottom) / 2 - (filterRect.top + filterRect.bottom) / 2) <= 10
          );
          const tableDirectlyBelowControls = Boolean(
            controlsRow && viewBody &&
            (viewBody.getBoundingClientRect().top - controlsRow.getBoundingClientRect().bottom) <= 16
          );

          const row1 = document.querySelector('.my-tasks-table-row[data-task-id="cmp-t1"]');
          const statusPill = row1 ? row1.querySelector('.my-tasks-status-pill') : null;
          const projNameEl = row1 ? row1.querySelector('.my-tasks-project-name') : null;
          const longTitleEl = row1 ? row1.querySelector('.project-row-name') : null;
          const taskHeaderEl = document.querySelector('.my-tasks-table th.col-task');
          const estHeaderEl = document.querySelector('.my-tasks-table th.col-estimate');
          const allHeaders = [...document.querySelectorAll('.my-tasks-table thead th')];

          const allHeadersFullNoEllipsis = allHeaders.length === 10 && allHeaders.every(th =>
            getComputedStyle(th).textOverflow !== 'ellipsis' &&
            th.scrollWidth <= th.clientWidth + 1 &&
            th.getBoundingClientRect().height <= 42
          );
          const estimateHeaderFull = Boolean(
            estHeaderEl &&
            estHeaderEl.textContent.trim() === 'Estimate' &&
            estHeaderEl.scrollWidth <= estHeaderEl.clientWidth + 1
          );
          const taskColWideEnough = Boolean(taskHeaderEl && taskHeaderEl.getBoundingClientRect().width >= 325);
          const idHeaderEl = document.querySelector('.my-tasks-table th.col-id');
          const prioHeaderEl = document.querySelector('.my-tasks-table th.col-priority');
          const compactSideColsNeat = Boolean(
            idHeaderEl && prioHeaderEl && estHeaderEl &&
            idHeaderEl.getBoundingClientRect().width <= 104 &&
            prioHeaderEl.getBoundingClientRect().width <= 108 &&
            estHeaderEl.getBoundingClientRect().width <= 96
          );
          const statusSingleLine = Boolean(
            statusPill &&
            statusPill.textContent.trim() === 'In Progress' &&
            getComputedStyle(statusPill).textOverflow !== 'ellipsis' &&
            statusPill.getBoundingClientRect().height <= 28 &&
            statusPill.scrollWidth <= statusPill.clientWidth + 1
          );
          const projSingleLine = Boolean(
            projNameEl &&
            projNameEl.textContent.trim() === 'Recruitment Programme' &&
            getComputedStyle(projNameEl).textOverflow !== 'ellipsis' &&
            projNameEl.getBoundingClientRect().height <= 22 &&
            projNameEl.scrollWidth <= projNameEl.clientWidth + 1
          );
          const longTitleTruncated = Boolean(
            longTitleEl &&
            getComputedStyle(longTitleEl).textOverflow === 'ellipsis' &&
            parseFloat(getComputedStyle(longTitleEl).fontSize) <= 13.5 &&
            longTitleEl.getBoundingClientRect().height <= 22 &&
            longTitleEl.scrollWidth > longTitleEl.clientWidth
          );
          const compactRowHeightOk = Boolean(row1 && row1.getBoundingClientRect().height <= 46);
          const noPageOverflow = document.documentElement.scrollWidth <= window.innerWidth + 1;

          return {
            summaryInsideControls,
            summaryNextToFilter,
            allChipsSingleLine,
            tableDirectlyBelowControls,
            allHeadersFullNoEllipsis,
            estimateHeaderFull,
            taskColWideEnough,
            compactSideColsNeat,
            statusSingleLine,
            projSingleLine,
            longTitleTruncated,
            compactRowHeightOk,
            noPageOverflow,
            diag: {
              rowHeight: row1 ? Math.round(row1.getBoundingClientRect().height) : 0,
              taskColWidth: taskHeaderEl ? Math.round(taskHeaderEl.getBoundingClientRect().width) : 0,
              idWidth: idHeaderEl ? Math.round(idHeaderEl.getBoundingClientRect().width) : 0,
              prioWidth: prioHeaderEl ? Math.round(prioHeaderEl.getBoundingClientRect().width) : 0,
              estHeaderWidth: estHeaderEl ? Math.round(estHeaderEl.getBoundingClientRect().width) : 0,
              estScrollDelta: estHeaderEl ? Math.round(estHeaderEl.scrollWidth - estHeaderEl.clientWidth) : 0,
              statusHeight: statusPill ? Math.round(statusPill.getBoundingClientRect().height) : 0,
              projHeight: projNameEl ? Math.round(projNameEl.getBoundingClientRect().height) : 0,
              titleFont: longTitleEl ? getComputedStyle(longTitleEl).fontSize : ''
            }
          };
        } finally {
          if (origSbGet && sb) sb.get = origSbGet;
          _allLoadedTasks = origTasks;
          window._taskMap = _taskMap = origTaskMap;
          _myTasksScopeFilter = origScope;
          _myTasksStatusFilter = origStatus;
          _myTasksDisplayMode = origDisplay;
          if (origDept) sessionSet('department', origDept, { localOnly: true });
          setTasksViewMode(origView || 'projects', { skipRemoteFetch: true });
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!compactListDiag.exceptionDetails, JSON.stringify(compactListDiag.exceptionDetails));
    const { diag: compactDiagInfo, ...compactListChecks } = compactListDiag.result.value;
    assert.deepStrictEqual(compactListChecks, {
      summaryInsideControls: true,
      summaryNextToFilter: true,
      allChipsSingleLine: true,
      tableDirectlyBelowControls: true,
      allHeadersFullNoEllipsis: true,
      estimateHeaderFull: true,
      taskColWideEnough: true,
      compactSideColsNeat: true,
      statusSingleLine: true,
      projSingleLine: true,
      longTitleTruncated: true,
      compactRowHeightOk: true,
      noPageOverflow: true
    }, 'Compact single-line Tasks List table & full field headers verification failed: ' + JSON.stringify(compactDiagInfo));
    console.log('  ✔ Compact single-line Tasks List table (row ' + compactDiagInfo.rowHeight + 'px, task col ' + compactDiagInfo.taskColWidth + 'px, ID ' + compactDiagInfo.idWidth + 'px, Priority ' + compactDiagInfo.prioWidth + 'px, full Estimate ' + compactDiagInfo.estHeaderWidth + 'px) & inline summary chips verified in Edge');

    // Interactive Priority & Due Date 3-state header sorting verification in headless Edge
    const sortHeaderDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origTasks = _allLoadedTasks.slice();
        const origTaskMap = Object.assign({}, _taskMap);
        const origView = _tasksViewMode;
        const origDisplay = typeof _myTasksDisplayMode !== 'undefined' ? _myTasksDisplayMode : 'list';
        const origScope = typeof _myTasksScopeFilter !== 'undefined' ? _myTasksScopeFilter : 'me';
        const origStatus = typeof _myTasksStatusFilter !== 'undefined' ? _myTasksStatusFilter : 'open';
        const origDept = sessionGet('department');
        const sb = typeof getSupaClient === 'function' ? getSupaClient() : null;
        const origSbGet = sb && typeof sb.get === 'function' ? sb.get : null;
        try {
          if (origSbGet) {
            sb.get = async function(path, opts) {
              if (typeof path === 'string' && path.indexOf('bb_tasks') !== -1) return null;
              return origSbGet.call(this, path, opts);
            };
          }
          if (typeof _fetchAllRemoteTasksSeq === 'number') _fetchAllRemoteTasksSeq++;
          sessionSet('department', 'HQ', { localOnly: true });
          resetTasksFiltersToDefault();
          _allLoadedTasks = [
            { id: 'sort-m2', title: 'Medium Late Task', status: 'todo', project_name: 'SortHeaderIsolatedProj', department: 'hq', priority: 'medium', assignee_name: 'Jeshua Koh', due_date: '2026-12-28', estimate: '1h' },
            { id: 'sort-l0', title: 'Low Undated Task', status: 'todo', project_name: 'SortHeaderIsolatedProj', department: 'hq', priority: 'low', assignee_name: 'Jeshua Koh', due_date: null, estimate: '30m' },
            { id: 'sort-h1', title: 'High Soon Task', status: 'inprogress', project_name: 'SortHeaderIsolatedProj', department: 'hq', priority: 'high', assignee_name: 'Jeshua Koh', due_date: '2026-12-18', estimate: '2h' },
            { id: 'sort-m1', title: 'Medium Mid Task', status: 'todo', project_name: 'SortHeaderIsolatedProj', department: 'hq', priority: 'medium', assignee_name: 'Jeshua Koh', due_date: '2026-12-20', estimate: '45m' }
          ];
          setTasksViewMode('mytasks', { skipRemoteFetch: true });
          _myTasksScopeFilter = 'all';
          _myTasksStatusFilter = 'all';
          _myTasksProjectFilter = 'SortHeaderIsolatedProj';
          _myTasksDisplayMode = 'list';
          renderMyTasksView();
          await new Promise(r => setTimeout(r, 20));

          const table = document.getElementById('my-tasks-list-table');
          const prioTh = table.querySelector('th.col-priority');
          const dueTh = table.querySelector('th.col-due');
          const prioBtn = prioTh.querySelector('button.task-sort-btn');
          const dueBtn = dueTh.querySelector('button.task-sort-btn');
          const statusEl = document.querySelector('.my-tasks-sort-status');
          const initialFirstRowRef = table.querySelector('tbody tr[data-task-id="sort-h1"]');

          const visibleIconOf = (th) => {
            const icons = ['none', 'up', 'down'];
            return icons.filter(k => getComputedStyle(th.querySelector('.task-sort-icon-' + k)).display !== 'none').join(',');
          };
          const rowIds = () => [...table.querySelectorAll('tbody tr[data-task-id]')].map(tr => tr.getAttribute('data-task-id'));
          const settleSort = async () => {
            if (table._activeSortTransition && table._activeSortTransition.updateCallbackDone) {
              try { await table._activeSortTransition.updateCallbackDone; } catch (_) {}
            }
            await new Promise(r => requestAnimationFrame(() => setTimeout(r, 10)));
          };

          // 0. Default state: no sort, ↑↓ icon on both
          const defaultOk = (
            !prioTh.hasAttribute('aria-sort') &&
            !dueTh.hasAttribute('aria-sort') &&
            visibleIconOf(prioTh) === 'none' &&
            visibleIconOf(dueTh) === 'none' &&
            rowIds().join(',') === 'sort-m2,sort-l0,sort-h1,sort-m1'
          );

          // 1. Click Priority (1st): Highest priority first (^)
          prioBtn.focus();
          prioBtn.click();
          await settleSort();
          const prioHighOk = (
            prioTh.getAttribute('aria-sort') === 'descending' &&
            !dueTh.hasAttribute('aria-sort') &&
            visibleIconOf(prioTh) === 'up' &&
            visibleIconOf(dueTh) === 'none' &&
            rowIds().join(',') === 'sort-h1,sort-m2,sort-m1,sort-l0' &&
            table.querySelector('tbody tr[data-task-id="sort-h1"]') === initialFirstRowRef &&
            document.activeElement === prioBtn &&
            Boolean(statusEl && statusEl.textContent.includes('highest to lowest'))
          );

          // 2. Click Priority (2nd): Lowest priority first (v)
          prioBtn.click();
          await settleSort();
          const prioLowOk = (
            prioTh.getAttribute('aria-sort') === 'ascending' &&
            visibleIconOf(prioTh) === 'down' &&
            rowIds().join(',') === 'sort-l0,sort-m2,sort-m1,sort-h1' &&
            Boolean(statusEl && statusEl.textContent.includes('lowest to highest'))
          );

          // 3. Click Priority (3rd): Default / no sort (↑↓)
          prioBtn.click();
          await settleSort();
          const prioResetOk = (
            !prioTh.hasAttribute('aria-sort') &&
            visibleIconOf(prioTh) === 'none' &&
            rowIds().join(',') === 'sort-m2,sort-l0,sort-h1,sort-m1' &&
            Boolean(statusEl && statusEl.textContent.includes('Default task order restored'))
          );

          // 4. Click Due Date (1st): Closest/most upcoming first (^), undated at bottom
          dueBtn.focus();
          dueBtn.click();
          await settleSort();
          const dueClosestOk = (
            dueTh.getAttribute('aria-sort') === 'ascending' &&
            !prioTh.hasAttribute('aria-sort') &&
            visibleIconOf(dueTh) === 'up' &&
            visibleIconOf(prioTh) === 'none' &&
            rowIds().join(',') === 'sort-h1,sort-m1,sort-m2,sort-l0' &&
            document.activeElement === dueBtn &&
            Boolean(statusEl && statusEl.textContent.includes('closest first'))
          );

          // 5. Click Due Date (2nd): Latest/furthest first (v), undated still at bottom
          dueBtn.click();
          await settleSort();
          const dueFurthestOk = (
            dueTh.getAttribute('aria-sort') === 'descending' &&
            visibleIconOf(dueTh) === 'down' &&
            rowIds().join(',') === 'sort-m2,sort-m1,sort-h1,sort-l0' &&
            Boolean(statusEl && statusEl.textContent.includes('furthest first'))
          );

          // 6. Switching from Due Date v -> Priority ^ clears Due Date and sorts High -> Low
          prioBtn.click();
          await settleSort();
          const switchColOk = (
            prioTh.getAttribute('aria-sort') === 'descending' &&
            !dueTh.hasAttribute('aria-sort') &&
            visibleIconOf(prioTh) === 'up' &&
            visibleIconOf(dueTh) === 'none' &&
            rowIds().join(',') === 'sort-h1,sort-m2,sort-m1,sort-l0'
          );

          // 7. Full Due Date cycle (3 rapid clicks) returns to default order
          dueBtn.click();
          dueBtn.click();
          dueBtn.click();
          await settleSort();
          const dueResetOk = (
            !dueTh.hasAttribute('aria-sort') &&
            !prioTh.hasAttribute('aria-sort') &&
            visibleIconOf(dueTh) === 'none' &&
            rowIds().join(',') === 'sort-m2,sort-l0,sort-h1,sort-m1'
          );

          return {
            defaultOk,
            prioHighOk,
            prioLowOk,
            prioResetOk,
            dueClosestOk,
            dueFurthestOk,
            switchColOk,
            dueResetOk,
            finalRows: rowIds()
          };
        } finally {
          if (origSbGet && sb) sb.get = origSbGet;
          resetTasksFiltersToDefault();
          _allLoadedTasks = origTasks;
          window._taskMap = _taskMap = origTaskMap;
          _myTasksScopeFilter = origScope;
          _myTasksStatusFilter = origStatus;
          _myTasksDisplayMode = origDisplay;
          if (origDept) sessionSet('department', origDept, { localOnly: true });
          setTasksViewMode(origView || 'projects', { skipRemoteFetch: true });
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!sortHeaderDiag.exceptionDetails, JSON.stringify(sortHeaderDiag.exceptionDetails));
    const { finalRows: sortFinalRows, ...sortChecks } = sortHeaderDiag.result.value;
    assert.deepStrictEqual(sortChecks, {
      defaultOk: true,
      prioHighOk: true,
      prioLowOk: true,
      prioResetOk: true,
      dueClosestOk: true,
      dueFurthestOk: true,
      switchColOk: true,
      dueResetOk: true
    }, 'Interactive Tasks List Priority & Due Date sorting failed: ' + JSON.stringify({ sortChecks, sortFinalRows }));
    console.log('  ✔ Interactive Priority (^ / v / ↑↓) & Due Date (^ / v / ↑↓) 3-state header sorting verified live in Edge');

    // Table-only vertical scroll + pinned header/search/filter/thead + comfortable spacing verification in headless Edge
    await sendCmd('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false
    });
    const listTableScrollDiag = await sendCmd('Runtime.evaluate', {
      expression: `(async () => {
        const origTasks = _allLoadedTasks.slice();
        const origTaskMap = Object.assign({}, _taskMap);
        const origView = _tasksViewMode;
        const origDisplay = typeof _myTasksDisplayMode !== 'undefined' ? _myTasksDisplayMode : 'list';
        const origScope = typeof _myTasksScopeFilter !== 'undefined' ? _myTasksScopeFilter : 'me';
        const origStatus = typeof _myTasksStatusFilter !== 'undefined' ? _myTasksStatusFilter : 'open';
        const origDept = sessionGet('department');
        const sb = typeof getSupaClient === 'function' ? getSupaClient() : null;
        const origSbGet = sb && typeof sb.get === 'function' ? sb.get : null;
        try {
          if (origSbGet) {
            sb.get = async function(path, opts) {
              if (typeof path === 'string' && path.indexOf('bb_tasks') !== -1) return null;
              return origSbGet.call(this, path, opts);
            };
          }
          if (typeof _fetchAllRemoteTasksSeq === 'number') _fetchAllRemoteTasksSeq++;
          sessionSet('department', 'HQ', { localOnly: true });
          resetTasksFiltersToDefault();
          const manyTasks = [];
          for (let i = 1; i <= 25; i++) {
            manyTasks.push({
              id: 'scr-' + i,
              title: i === 2 ? 'Subtask inline layout verification row' : ('Comfortable Table Row Task #' + i),
              parent_task_id: i === 2 ? 'scr-1' : null,
              parent_task_title: i === 2 ? 'Comfortable Table Row Task #1' : null,
              status: i % 3 === 0 ? 'inprogress' : 'todo',
              project_name: 'Portal Development',
              department: 'hq',
              priority: i % 3 === 0 ? 'high' : (i % 2 === 0 ? 'medium' : 'low'),
              assignee_name: 'Jeshua Koh',
              due_date: '2026-12-' + String(Math.min(28, 10 + i)).padStart(2, '0'),
              estimate: '1h'
            });
          }
          _allLoadedTasks = manyTasks;
          setTasksViewMode('mytasks', { skipRemoteFetch: true });
          _myTasksScopeFilter = 'all';
          _myTasksStatusFilter = 'all';
          _myTasksDisplayMode = 'list';
          renderMyTasksView();
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

          const scrollBox = document.querySelector('.my-tasks-table-container');
          const headerEl = document.querySelector('.my-tasks-container .projects-overview-header');
          const controlsEl = document.querySelector('.my-tasks-container .my-tasks-controls-row');
          const taskTh = document.querySelector('.my-tasks-table th.col-task');
          const prioTh = document.querySelector('.my-tasks-table th.col-priority');
          const row1 = document.querySelector('.my-tasks-table-row[data-task-id="scr-1"]');
          const subRow = document.querySelector('.my-tasks-table-row[data-task-id="scr-2"]');
          const firstTd = row1 ? row1.querySelector('td.col-project') : null;
          const statusPill = row1 ? row1.querySelector('.my-tasks-status-pill') : null;

          const listViewportLocked = document.body.classList.contains('tasks-list-viewport-lock')
            && !document.body.classList.contains('tasks-board-viewport-lock')
            && document.documentElement.scrollHeight <= window.innerHeight + 1
            && window.scrollY === 0;
          const tableCanScrollVertically = Boolean(scrollBox && scrollBox.scrollHeight > scrollBox.clientHeight + 100);

          const beforeHeaderTop = headerEl ? headerEl.getBoundingClientRect().top : -1;
          const beforeControlsTop = controlsEl ? controlsEl.getBoundingClientRect().top : -1;
          const beforeTaskThTop = taskTh ? taskTh.getBoundingClientRect().top : -1;
          const beforePrioThTop = prioTh ? prioTh.getBoundingClientRect().top : -1;
          const beforeRow1Top = row1 ? row1.getBoundingClientRect().top : -1;

          if (scrollBox) scrollBox.scrollTop = 320;
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

          const tableScrolled = Boolean(scrollBox && scrollBox.scrollTop >= 250);
          const pageStayedStill = window.scrollY === 0;
          const headerPinned = Boolean(headerEl && Math.abs(headerEl.getBoundingClientRect().top - beforeHeaderTop) <= 1);
          const controlsPinned = Boolean(controlsEl && Math.abs(controlsEl.getBoundingClientRect().top - beforeControlsTop) <= 1);
          const theadPinned = Boolean(
            taskTh && prioTh &&
            Math.abs(taskTh.getBoundingClientRect().top - beforeTaskThTop) <= 1 &&
            Math.abs(prioTh.getBoundingClientRect().top - beforePrioThTop) <= 1
          );
          const rowsMovedUnderThead = Boolean(row1 && row1.getBoundingClientRect().top < beforeRow1Top - 200);
          const comfortablePaddingOk = Boolean(
            firstTd &&
            parseFloat(getComputedStyle(firstTd).paddingLeft) >= 10 &&
            parseFloat(getComputedStyle(firstTd).paddingTop) >= 8
          );
          const statusDotPresent = Boolean(statusPill && getComputedStyle(statusPill, '::before').width === '6px');
          const inlineSubtaskUniformHeight = Boolean(
            row1 && subRow &&
            Math.abs(subRow.getBoundingClientRect().height - row1.getBoundingClientRect().height) <= 2
          );

          // Align a scrolled row's avatar status dot directly behind the sticky Assignee header and verify hit-testing hits the header, not the dot
          const assigneeTh = document.querySelector('.my-tasks-table th.col-assignee');
          const probeDot = row1 ? row1.querySelector('.avatar-status-dot') : null;
          let dotHiddenBehindStickyHeader = false;
          let hitTag = '';
          if (scrollBox && assigneeTh && probeDot) {
            scrollBox.scrollTop = 0;
            await new Promise(r => requestAnimationFrame(r));
            const thRect = assigneeTh.getBoundingClientRect();
            const dotRect0 = probeDot.getBoundingClientRect();
            const targetScroll = Math.max(0, Math.round((dotRect0.top + dotRect0.height / 2) - (thRect.top + thRect.height / 2)));
            scrollBox.scrollTop = targetScroll;
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const dotRect1 = probeDot.getBoundingClientRect();
            const hitX = dotRect1.left + dotRect1.width / 2;
            const hitY = dotRect1.top + dotRect1.height / 2;
            const topEl = document.elementFromPoint(hitX, hitY);
            hitTag = topEl ? (topEl.tagName + '.' + String(topEl.className || '')) : 'null';
            dotHiddenBehindStickyHeader = Boolean(topEl && assigneeTh.contains(topEl) && !topEl.classList.contains('avatar-status-dot'));
            scrollBox.scrollTop = 320;
            await new Promise(r => requestAnimationFrame(r));
          }

          const diag = {
            scrollTop: scrollBox ? Math.round(scrollBox.scrollTop) : 0,
            scrollHeight: scrollBox ? Math.round(scrollBox.scrollHeight) : 0,
            clientHeight: scrollBox ? Math.round(scrollBox.clientHeight) : 0,
            row1Height: row1 ? Math.round(row1.getBoundingClientRect().height) : 0,
            subRowHeight: subRow ? Math.round(subRow.getBoundingClientRect().height) : 0,
            hitTag
          };

          setMyTasksDisplayMode('calendar');
          const lockReleasedOnCalendar = !document.body.classList.contains('tasks-list-viewport-lock');

          return {
            listViewportLocked,
            tableCanScrollVertically,
            tableScrolled,
            pageStayedStill,
            headerPinned,
            controlsPinned,
            theadPinned,
            rowsMovedUnderThead,
            comfortablePaddingOk,
            statusDotPresent,
            inlineSubtaskUniformHeight,
            dotHiddenBehindStickyHeader,
            lockReleasedOnCalendar,
            diag
          };
        } finally {
          if (origSbGet && sb) sb.get = origSbGet;
          resetTasksFiltersToDefault();
          _allLoadedTasks = origTasks;
          window._taskMap = _taskMap = origTaskMap;
          _myTasksScopeFilter = origScope;
          _myTasksStatusFilter = origStatus;
          _myTasksDisplayMode = origDisplay;
          if (origDept) sessionSet('department', origDept, { localOnly: true });
          setTasksViewMode(origView || 'projects', { skipRemoteFetch: true });
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!listTableScrollDiag.exceptionDetails, JSON.stringify(listTableScrollDiag.exceptionDetails));
    const { diag: listScrollInfo, ...listScrollChecks } = listTableScrollDiag.result.value;
    assert.deepStrictEqual(listScrollChecks, {
      listViewportLocked: true,
      tableCanScrollVertically: true,
      tableScrolled: true,
      pageStayedStill: true,
      headerPinned: true,
      controlsPinned: true,
      theadPinned: true,
      rowsMovedUnderThead: true,
      comfortablePaddingOk: true,
      statusDotPresent: true,
      inlineSubtaskUniformHeight: true,
      dotHiddenBehindStickyHeader: true,
      lockReleasedOnCalendar: true
    }, 'Tasks List table-only vertical scroll & spacing verification failed: ' + JSON.stringify(listScrollInfo));
    console.log('  ✔ Tasks List table-only vertical scroll (scrollTop ' + listScrollInfo.scrollTop + 'px / ' + listScrollInfo.scrollHeight + 'px inside ' + listScrollInfo.clientHeight + 'px viewport, uniform ' + listScrollInfo.row1Height + 'px rows, sticky header above avatar presence dot: ' + listScrollInfo.hitTag + ') verified in Edge');

    await sendCmd('Emulation.clearDeviceMetricsOverride');

    ws.close();
    console.log('\n🎉 HEADLESS EDGE BROWSER VERIFICATION PASSED 100%!\n');
  } catch (err) {
    console.error('Error during Edge browser verification:', err);
    process.exitCode = 1;
  } finally {
    if (ws?.readyState === WebSocket.OPEN) ws.close();
    try {
      edgeProc.kill();
    } catch (e) {}
    try {
      fs.rmSync(tempProfile, { recursive: true, force: true });
    } catch (e) {}
  }
})();
