const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

module.exports = async function verifyStorageImages(send, receiveRequests) {
  const image = readFileSync(resolve(__dirname, '../assets/logo.png')).toString('base64');
  const requests = [];
  receiveRequests(params => {
    const url = new URL(params.request.url);
    requests.push(url.pathname);
    const token = url.searchParams.get('token');
    const valid = token === 'renewed' || url.pathname.endsWith('/valid.png');
    send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode: valid ? 200 : 400,
      responseHeaders: [{ name: 'Content-Type', value: valid ? 'image/png' : 'application/json' }],
      body: valid ? image : Buffer.from('{"message":"Storage fixture rejected request"}').toString('base64')
    }).catch(() => {});
  });
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://image-recovery-fixture.supabase.co/storage/v1/*' }] });
  try {
    const check = await send('Runtime.evaluate', {
      expression: `(async () => {
        const source = 'https://image-recovery-fixture.supabase.co';
        const savedOrigin = SUPA_URL;
        const signer = supa.createSignedUrl;
        const savedGallery = galleryImages.slice();
        const savedFilter = _currentGalleryFilter;
        const calls = [];
        const base = source + '/storage/v1/object/';
        const token = 'fixture.' + btoa(JSON.stringify({exp: 1})) + '.fixture';
        const host = document.createElement('div');
        document.body.appendChild(host);
        function picture() {
          const img = document.createElement('img');
          host.appendChild(img);
          return img;
        }
        try {
          SUPA_URL = source;
          supa.createSignedUrl = async (bucket, path) => {
            calls.push(bucket + '/' + path);
            if (path === 'denied.png') return { signedUrl: null };
            if (path !== 'nested/100% ready #1.png' && path !== 'avatar.png') return { signedUrl: null };
            const encoded = path.split('/').map(encodeURIComponent).join('/');
            return { signedUrl: base + 'sign/' + bucket + '/' + encoded + '?token=renewed' };
          };
          const key = 'nested/100%25%20ready%20%231.png';
          const expired = base + 'sign/gallery/' + key + '?token=' + token;
          galleryImages.splice(0, galleryImages.length, {id:'image-recovery',url:expired,type:'image'});
          filterGallery('photos');
          const thumb = document.querySelector('#gallery-grid img');
          thumb.loading = 'eager';
          document.querySelector('#gallery-grid [data-lightbox-idx="0"]').click();
          const announcement = picture();
          loadAnnouncementImage(announcement, expired);
          const missing = picture();
          const missingUrl = base + 'public/gallery/missing.png';
          loadAnnouncementImage(missing, missingUrl);
          const valid = picture();
          loadAnnouncementImage(valid, base + 'public/gallery/valid.png');
          const denied = picture();
          loadAnnouncementImage(denied, base + 'authenticated/gallery/denied.png');
          const avatar = picture();
          avatar.src = base + 'sign/avatars/avatar.png?token=outdated';
          const foreign = picture();
          await loadAnnouncementImage(foreign, base + 'authenticated/receipts/not-an-announcement.png');
          for (let turn = 0; turn < 80; turn++) {
            const preview = document.querySelector('.gallery-lb-img');
            if (thumb.naturalWidth && preview?.naturalWidth && announcement.naturalWidth &&
                valid.naturalWidth && avatar.naturalWidth && missing.style.display === 'none' &&
                denied.style.display === 'none') {
              const missingAgain = picture();
              const deniedAgain = picture();
              await loadAnnouncementImage(missingAgain, missingUrl);
              await loadAnnouncementImage(deniedAgain, base + 'authenticated/gallery/denied.png');
              return { calls, blockedOtherBucket: !foreign.hasAttribute('src'), cachedMissing: !missingAgain.hasAttribute('src'),
                cachedDenial: !deniedAgain.hasAttribute('src'), avatarSigned: avatar.src.includes('token=renewed') };
            }
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          return { calls, widths: [thumb.naturalWidth, announcement.naturalWidth, avatar.naturalWidth, valid.naturalWidth],
            missing: missing.style.display, denied: denied.style.display };
        } finally {
          host.remove();
          closeGalleryLightbox();
          SUPA_URL = savedOrigin;
          supa.createSignedUrl = signer;
          galleryImages.splice(0, galleryImages.length, ...savedGallery);
          filterGallery(savedFilter);
        }
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    assert.ok(!check.exceptionDetails, JSON.stringify(check.exceptionDetails));
    const result = check.result.value;
    assert.equal(result.cachedMissing, true, JSON.stringify(result));
    assert.equal(result.cachedDenial, true);
    assert.equal(result.blockedOtherBucket, true);
    assert.equal(result.avatarSigned, true);
    assert.equal(result.calls.filter(value => value === 'gallery/denied.png').length, 1);
    assert.equal(result.calls.filter(value => value === 'avatars/avatar.png').length, 1);
    assert.ok(result.calls.every(value => ['gallery/denied.png','avatars/avatar.png','gallery/nested/100% ready #1.png'].includes(value)));
    assert.equal(requests.filter(path => path.endsWith('/missing.png')).length, 1);
    assert.ok(!requests.some(path => path.startsWith('/storage/v1/object/public/') && !/\/(missing|valid)\.png$/.test(path)));
    assert.ok(!requests.some(path => path.endsWith('/denied.png')));
    assert.ok(requests.some(path => path.endsWith('/nested/100%25%20ready%20%231.png')));
    console.log('  ✔ Storage fixtures verified valid, missing, expired and denied gallery, avatar and announcement images');
  } finally {
    await send('Fetch.disable');
    receiveRequests(undefined);
  }
};
