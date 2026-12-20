// Run inside either a mobile browser page or the Android APK's WebView.
module.exports = async function privateRecordFixture() {
  const saved = {
    fetch: window.fetch,
    session: window.sessionGet,
    token: window.PortalWebPush.getVerifiedMemberToken,
    loader: window.loadMemberOrders,
    adminToken: window.getAdminSessionToken
  };
  const orders = document.getElementById('member-orders-list');
  const forms = document.querySelector('.member-form-responses-list');
  const savedMarkup = [orders.innerHTML, forms.innerHTML];
  const requests = [];
  const member = 'private-fixture-member';
  const order = { order_number: 'BB-FIXTURE', ic: member, status: 'processing', items: [], created_at: '2026-12-20' };
  const response = { order_number: 'FORM-FIXTURE', ic: member, status: 'submitted',
    items: { form_name: 'Fixture registration', answers: {
      Note: 'Synthetic private answer', Attachment: 'data:application/pdf;base64,JVBERi0xLjQ='
    } } };
  let account = member;
  let refresh;
  window.sessionGet = key => key === 'ic' ? account : key === 'email' ? account + '@example.invalid' : '';
  window.PortalWebPush.getVerifiedMemberToken = () => account === member ? 'a'.repeat(64) : 'b'.repeat(64);
  window.getAdminSessionToken = () => 'c'.repeat(64);
  window.loadMemberOrders = () => { refresh = saved.loader(true); return refresh; };
  window.fetch = async (url, options) => {
    if (new URL(url).pathname !== '/rest/v1/bb_orders') return saved.fetch(url, options);
    const headers = new Headers(options.headers);
    const memberToken = headers.get('x-portal-member-token');
    const adminToken = headers.get('x-portal-admin-token');
    requests.push({ memberToken, adminToken, cache: options.cache });
    const rows = memberToken === 'a'.repeat(64) || adminToken === 'c'.repeat(64) ? [order, response] : [];
    return Response.json(rows);
  };
  try {
    window.PortalRealtime.trigger('forms', 'response', null, true);
    await refresh;
    const ownerSawForm = forms.textContent.includes('Fixture registration');
    const ownerSawOrder = orders.textContent.includes('BB-FIXTURE');
    forms.querySelector('[data-resp-id="FORM-FIXTURE"]')?.click();
    const detail = document.querySelector('.member-response-modal-overlay');
    const ownerSawAnswer = detail?.textContent.includes('Synthetic private answer') === true;
    const ownerSawAttachment = detail?.querySelector('[download="uploaded-attachment"]')?.getAttribute('href') ===
      response.items.answers.Attachment;
    window.closeMemberResponseModal();
    account = 'private-fixture-other';
    window.PortalRealtime.trigger('orders', 'update', null, true);
    await refresh;
    const otherSawNothing = !orders.textContent.includes('BB-FIXTURE') &&
      !forms.textContent.includes('Fixture registration') && !document.body.textContent.includes('Synthetic private answer') &&
      !document.querySelector('[download="uploaded-attachment"]');
    const data = await window.supa.get('bb_orders?select=order_number', { orderAccess: 'admin' });
    return {
      ownerSawForm, ownerSawOrder, ownerSawAnswer, ownerSawAttachment, otherSawNothing,
      adminReceivedRecords: data.length === 2,
      scopesIsolated: requests.length === 3 && requests.every(x => x.cache === 'no-store') &&
        requests[0].memberToken === 'a'.repeat(64) && requests[0].adminToken === null &&
        requests[1].memberToken === 'b'.repeat(64) && requests[1].adminToken === null &&
        requests[2].memberToken === null && requests[2].adminToken === 'c'.repeat(64)
    };
  } finally {
    window.fetch = saved.fetch;
    window.sessionGet = saved.session;
    window.PortalWebPush.getVerifiedMemberToken = saved.token;
    window.loadMemberOrders = saved.loader;
    window.getAdminSessionToken = saved.adminToken;
    orders.innerHTML = savedMarkup[0];
    forms.innerHTML = savedMarkup[1];
  }
};
