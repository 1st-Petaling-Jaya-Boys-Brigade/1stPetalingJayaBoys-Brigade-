const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

module.exports = async function verifyStorageImages(send, receiveRequests) {
  const image = readFileSync(resolve(__dirname, '../assets/logo.png')).toString('base64');
  const requests = [];
  const signatures = [];
  receiveRequests(params => {
    const { method, url: requestUrl } = params.request;
    const url = new URL(requestUrl);
    const headers = [
      { name: 'Access-Control-Allow-Origin', value: '*' },
      { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
      { name: 'Access-Control-Allow-Headers', value: 'apikey, authorization, content-type' }
    ];
    let responseCode = 400;
    let mime = 'application/json';
    let body = Buffer.from('{"message":"Storage fixture rejected request"}').toString('base64');
    if (method === 'OPTIONS') {
      responseCode = 204;
      body = '';
    } else if (method === 'POST') {
      signatures.push(url.pathname);
      const key = decodeURIComponent(url.pathname.replace('/storage/v1/object/sign/', ''));
      if (['gallery/nested/100% ready #1.png', 'avatars/avatar.png'].includes(key)) {
        responseCode = 200;
        body = Buffer.from(JSON.stringify({ signedURL: '/object/sign/' + key + '?token=renewed' })).toString('base64');
      } else {
        responseCode = 403;
      }
    } else {
      requests.push(url.pathname);
      if (url.searchParams.get('token') === 'renewed' || url.pathname.endsWith('/valid.png')) {
        responseCode = 200;
        mime = 'image/png';
        body = image;
      }
    }
    send('Fetch.fulfillRequest', {
      requestId: params.requestId,
      responseCode,
      responseHeaders: headers.concat({ name: 'Content-Type', value: mime }),
      body
    }).catch(() => {});
  });
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://image-recovery-fixture.supabase.co/storage/v1/*' }] });
  try {
    const check = await send('Runtime.evaluate', {
      expression: `(async () => {
        const source = 'https://image-recovery-fixture.supabase.co';
        const savedOrigin = SUPA_URL;
        const savedGallery = galleryImages.slice();
        const savedFilter = _currentGalleryFilter;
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
          const key = 'nested/100%25%20ready%20%231.png';
          const expired = base + 'sign/gallery/' + key + '?token=' + token;
          galleryImages.splice(0, galleryImages.length, {id:'image-recovery',url:expired,type:'image'});
          filterGallery('photos');
          const thumb = document.querySelector('#gallery-grid img');
          thumb.loading = 'eager';
          document.querySelector('#gallery-grid [data-lightbox-idx="0"]').click();
          const announcement = picture();
          const legacyBody = '<img data-infographic-url="' + escapeHtml(expired + '&download=') + '">';
          const storedAnnouncement = announcementImageFromBody(legacyBody);
          if (storedAnnouncement !== expired + '&download=') throw new Error('Legacy image marker lost its URL');
          loadAnnouncementImage(announcement, storedAnnouncement);
          const missing = picture();
          const missingUrl = base + 'public/gallery/missing.png';
          loadAnnouncementImage(missing, missingUrl);
          const valid = picture();
          loadAnnouncementImage(valid, base + 'public/gallery/valid.png');
          const denied = picture();
          loadAnnouncementImage(denied, base + 'authenticated/gallery/denied.png');
          const avatar = picture();
          avatar.src = base + 'sign/avatars/avatar.png?token=outdated';
          const missingAvatar = base + 'public/avatars/legacy-missing.png';
          const avatarProbes = Promise.all([probeLegacyAvatar(missingAvatar), probeLegacyAvatar(missingAvatar)]);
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
              const missingAvatars = await avatarProbes;
              return { blockedOtherBucket: !foreign.hasAttribute('src'), cachedMissing: !missingAgain.hasAttribute('src'),
                cachedDenial: !deniedAgain.hasAttribute('src'), avatarSigned: avatar.src.includes('token=renewed'),
                cachedMissingAvatar: missingAvatars.every(value => !value) && !displayAvatarUrl(missingAvatar) &&
                  !await probeLegacyAvatar(missingAvatar) };
            }
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          return { widths: [thumb.naturalWidth, announcement.naturalWidth, avatar.naturalWidth, valid.naturalWidth],
            missing: missing.style.display, denied: denied.style.display };
        } finally {
          host.remove();
          closeGalleryLightbox();
          SUPA_URL = savedOrigin;
          supa.clearSignedUrlCache();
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
    assert.equal(result.cachedMissingAvatar, true);
    assert.equal(result.blockedOtherBucket, true);
    assert.equal(result.avatarSigned, true);
    const route = '/storage/v1/object/sign/';
    assert.deepEqual(signatures.sort(), [
      route + 'avatars/avatar.png',
      route + 'gallery/denied.png',
      route + 'gallery/nested/100%25%20ready%20%231.png'
    ]);
    assert.equal(requests.filter(path => path.endsWith('/missing.png')).length, 1);
    assert.equal(requests.filter(path => path.endsWith('/legacy-missing.png')).length, 1);
    assert.ok(!requests.some(path => path.startsWith('/storage/v1/object/public/') && !/\/(missing|valid|legacy-missing)\.png$/.test(path)));
    assert.ok(!requests.some(path => path.endsWith('/denied.png')));
    assert.ok(requests.some(path => path.endsWith('/nested/100%25%20ready%20%231.png')));
    console.log('  ✔ Storage fixtures verified valid, missing, expired and denied gallery, avatar and announcement images');
  } finally {
    await send('Fetch.disable');
    receiveRequests(undefined);
  }
};
