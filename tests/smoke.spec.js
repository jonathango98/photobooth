// @ts-check
const { test, expect } = require('@playwright/test');

// ---------------------------------------------------------------------------
// Shared mock helpers
// ---------------------------------------------------------------------------

// Fake origin — all event-config and upload API calls are redirected here
const FAKE_SERVER = 'http://fake-server.test';

/**
 * Minimal event config: 1 shot, fast countdown, no gesture detection.
 * Single template so the app skips template selection and goes straight to
 * the result screen after the shot.
 */
const MOCK_EVENT_CONFIG = {
  event_id: 'test-event',
  event_name: 'Test Event',
  templates: [
    {
      file: 'templates/template-1.png',
      width: 400,
      height: 711,
      slots: [
        { x: 10, y: 10 },
        { x: 10, y: 150 },
        { x: 10, y: 300 },
      ],
    },
  ],
  capture: { totalShots: 1, photoWidth: 400, photoHeight: 130 },
  // 1-second countdown with 100 ms ticks → fires after ~100 ms
  countdown: { seconds: 1, stepMs: 100 },
  gestureTrigger: { enabled: false },
};

/**
 * Playwright's bundled Chromium UA stylesheet does not carry `!important` on
 * `[hidden] { display: none }`, so the site's `.screen { display: flex }` and
 * `.landing-screen { display: flex }` rules win and the HTML hidden attribute
 * has no visual effect.  Injecting this style tag after navigation restores the
 * expected behaviour without touching the app source.
 */
async function fixHiddenAttribute(page) {
  await page.addStyleTag({ content: '[hidden] { display: none !important; }' });
}

/**
 * Set up all page-level route intercepts needed for kiosk smoke tests.
 *
 * - sw.js          → 404  (prevents the SW from intercepting requests before
 *                          our mocks are in place, which would make routes flaky)
 * - config.json    → points serverUrl at FAKE_SERVER
 * - config.dev.json→ 404  (no dev overrides in test)
 * - event-config   → MOCK_EVENT_CONFIG
 * - /api/save      → 200  (upload succeeds silently)
 */
async function setupKioskMocks(page) {
  await page.route('**/sw.js', (route) => route.fulfill({ status: 404, body: '' }));

  await page.route('**/config.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ serverUrl: FAKE_SERVER }),
    })
  );

  await page.route('**/config.dev.json', (route) => route.fulfill({ status: 404, body: '' }));

  await page.route(`${FAKE_SERVER}/api/event/test-event/config`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MOCK_EVENT_CONFIG),
    })
  );

  await page.route(`${FAKE_SERVER}/api/save`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('landing page is shown when no ?event= param is present', async ({ page }) => {
  // No kiosk mocks needed — the app short-circuits before fetching config.json
  await page.route('**/sw.js', (route) => route.fulfill({ status: 404, body: '' }));

  await page.goto('/');
  await fixHiddenAttribute(page);

  // Landing section should be visible
  await expect(page.locator('#landing-screen')).toBeVisible({ timeout: 5000 });

  // Kiosk idle screen must not be active (showMissingEventId removes .active)
  await expect(page.locator('#idle-screen')).not.toHaveClass(/\bactive\b/, { timeout: 5000 });
});

test('kiosk boots with ?event= param — idle screen active, no error overlay', async ({ page }) => {
  await setupKioskMocks(page);
  await page.goto('/?event=test-event');
  await fixHiddenAttribute(page);

  // Idle screen should be active (CONFIG loaded, no fatal error)
  await expect(page.locator('#idle-screen')).toHaveClass(/\bactive\b/, { timeout: 8000 });

  // Error overlay must NOT be visible
  await expect(page.locator('#error-overlay')).not.toHaveClass(/\bvisible\b/);
});

test('capture flow: tap idle screen → countdown → result screen appears', async ({ page }) => {
  await setupKioskMocks(page);
  await page.goto('/?event=test-event');
  // Fix hidden attribute so the landing-screen overlay doesn't intercept pointer events
  await fixHiddenAttribute(page);

  // The app shows an instruction overlay immediately after init() — dismiss it
  // before interacting with the idle screen, which sits behind the overlay.
  await page.waitForFunction(
    () => document.querySelector('#instruction-overlay')?.classList.contains('visible'),
    { timeout: 8000 }
  );
  await page.click('#instruction-close-btn');
  await page.waitForFunction(
    () => !document.querySelector('#instruction-overlay')?.classList.contains('visible'),
    { timeout: 3000 }
  );

  // Wait for the camera feed to be live: press-hint loses the 'hidden' class
  // once video.onloadedmetadata fires, confirming the fake device is streaming.
  await page.waitForFunction(
    () => !document.querySelector('#press-hint')?.classList.contains('hidden'),
    { timeout: 12000 }
  );

  // Tap the idle screen to kick off capture
  await page.click('#idle-screen');

  // Countdown overlay should appear (triggerCapture → startCountdown)
  await page.waitForFunction(
    () => document.querySelector('#countdown-overlay')?.classList.contains('show'),
    { timeout: 3000 }
  );

  // After countdown (≈100 ms) + capture flash (250 ms) + freeze-frame (1000 ms)
  // the result screen becomes active.  Allow generous headroom for slow CI.
  await page.waitForFunction(
    () => document.querySelector('#result-screen')?.classList.contains('active'),
    { timeout: 10000 }
  );
});

test('QR shows while the upload is still in flight', async ({ page }) => {
  await setupKioskMocks(page);
  // Hold the upload open until the test releases it
  let releaseSave = () => {};
  const saveHeld = new Promise((resolve) =>
    page.route(`${FAKE_SERVER}/api/save`, async (route) => {
      await new Promise((r) => {
        releaseSave = r;
        resolve();
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    })
  );

  await page.goto('/?event=test-event');
  await fixHiddenAttribute(page);
  await page.waitForFunction(
    () => document.querySelector('#instruction-overlay')?.classList.contains('visible'),
    { timeout: 8000 }
  );
  await page.click('#instruction-close-btn');
  await page.waitForFunction(
    () => !document.querySelector('#press-hint')?.classList.contains('hidden'),
    { timeout: 12000 }
  );
  await page.click('#idle-screen');

  await saveHeld;
  await expect(page.locator('#result-screen')).toHaveClass(/\bactive\b/);
  await expect(page.locator('#qr-img')).toHaveAttribute('src', /^data:image\//);
  await expect(page.locator('#upload-status')).toHaveText('Uploading…');
  await expect(page.locator('#upload-status')).toHaveClass(/\bpending\b/);

  releaseSave();
  await expect(page.locator('#upload-status')).toHaveText('Ready! Scan to view.');
  await expect(page.locator('#upload-status')).not.toHaveClass(/\bpending\b/);
  await expect(page.locator('#qr-img')).toHaveAttribute('src', /^data:image\//);
});

test('GIF mode: burst capture uploads a 10s MP4 alongside the still collage', async ({ page }) => {
  await setupKioskMocks(page);
  await page.route(`${FAKE_SERVER}/api/event/test-event/config`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...MOCK_EVENT_CONFIG,
        gif: { enabled: true, frames: 5, intervalMs: 100, boomerang: true },
      }),
    })
  );
  const saved = new Promise((resolve) =>
    page.route(`${FAKE_SERVER}/api/save`, (route) => {
      resolve(route.request().postDataBuffer());
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    })
  );

  await page.goto('/?event=test-event');
  await fixHiddenAttribute(page);
  await page.waitForFunction(
    () => document.querySelector('#instruction-overlay')?.classList.contains('visible'),
    { timeout: 8000 }
  );
  await page.click('#instruction-close-btn');
  await page.waitForFunction(
    () => !document.querySelector('#press-hint')?.classList.contains('hidden'),
    { timeout: 12000 }
  );
  await page.click('#idle-screen');

  const body = /** @type {Buffer} */ (await saved);
  const text = body.toString('latin1');
  // The collage stays a JPEG still (thumbnails, fallback); no GIF is made any more
  expect(text).toMatch(/name="collage"; filename="collage\.jpg"\r\nContent-Type: image\/jpeg/);
  expect(text).not.toContain('GIF89a');
  expect(text).toMatch(/name="raw1"; filename="raw1\.jpg"\r\nContent-Type: image\/jpeg/);
  expect(text).toMatch(/name="video"; filename="video\.mp4"\r\nContent-Type: video\/mp4/);

  const videoStart = text.indexOf('\r\n\r\n', text.indexOf('name="video"')) + 4;
  const videoEnd = text.indexOf('\r\n--', videoStart);
  const mp4 = body.subarray(videoStart, videoEnd);
  if (process.env.MP4_OUT) require('fs').writeFileSync(process.env.MP4_OUT, mp4);
  expect(mp4.subarray(4, 8).toString('latin1')).toBe('ftyp');

  // Play it back in the browser: an H.264 video lasting VIDEO_SECONDS
  const duration = await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const v = document.createElement('video');
    v.muted = true;
    v.src = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    await new Promise((resolve, reject) => {
      v.onloadedmetadata = resolve;
      v.onerror = () => reject(new Error('video failed to load'));
    });
    return v.duration;
  }, mp4.toString('base64'));
  expect(duration).toBeGreaterThan(9.9);
  expect(duration).toBeLessThan(10.1);

  await expect(page.locator('#result-screen')).toHaveClass(/\bactive\b/);
});

// Starts a session on an already-mocked kiosk page and waits for the upload
async function captureOneSession(page, url) {
  await page.goto(url);
  await fixHiddenAttribute(page);
  await page.waitForFunction(
    () => document.querySelector('#instruction-overlay')?.classList.contains('visible'),
    { timeout: 8000 }
  );
  await page.click('#instruction-close-btn');
  await page.waitForFunction(
    () => !document.querySelector('#press-hint')?.classList.contains('hidden'),
    { timeout: 12000 }
  );
  await page.click('#idle-screen');
}

test('uploads carry the kiosk key from the booth link', async ({ page }) => {
  await setupKioskMocks(page);
  const saveBody = new Promise((resolve) =>
    page.route(`${FAKE_SERVER}/api/save`, (route) => {
      resolve(route.request().postDataBuffer()?.toString('latin1') ?? '');
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    })
  );

  await captureOneSession(page, '/?event=test-event&key=k3y-from-link');

  expect(await saveBody).toMatch(/name="kioskKey"\r\n\r\nk3y-from-link\r\n/);
  await expect(page.locator('#upload-status')).toHaveText('Ready! Scan to view.');
});

test('a refused kiosk key tells staff the booth link is out of date', async ({ page }) => {
  await setupKioskMocks(page);
  await page.route(`${FAKE_SERVER}/api/save`, (route) =>
    route.fulfill({ status: 401, contentType: 'application/json', body: '{"ok":false}' })
  );

  await captureOneSession(page, '/?event=test-event&key=stale');

  await expect(page.locator('#upload-status')).toContainText('booth link is out of date');
  await expect(page.locator('#queue-badge')).toContainText('1 photo pending upload');
});

test('session IDs are 22-char CSPRNG base62', async ({ page }) => {
  await setupKioskMocks(page);
  const saved = new Promise((resolve) =>
    page.route(`${FAKE_SERVER}/api/save`, (route) => {
      resolve(route.request().postDataBuffer());
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    })
  );

  await page.goto('/?event=test-event');
  await fixHiddenAttribute(page);
  await page.waitForFunction(
    () => document.querySelector('#instruction-overlay')?.classList.contains('visible'),
    { timeout: 8000 }
  );
  await page.click('#instruction-close-btn');
  await page.waitForFunction(
    () => !document.querySelector('#press-hint')?.classList.contains('hidden'),
    { timeout: 12000 }
  );
  await page.click('#idle-screen');

  const text = /** @type {Buffer} */ (await saved).toString('latin1');
  const sessionId = text.match(/name="sessionId"\r\n\r\n([^\r]+)/)?.[1];
  // Short base62 ID keeps the QR URL small enough for a 33×33 grid
  expect(sessionId).toMatch(/^[0-9A-Za-z]{22}$/);
});

test('zoom button cycles crop zoom and persists it', async ({ page }) => {
  const dismissInstructions = async () => {
    await page.waitForFunction(() =>
      document.querySelector('#instruction-overlay')?.classList.contains('visible')
    );
    await page.click('#instruction-close-btn');
  };
  await setupKioskMocks(page);
  await page.goto('/?event=test-event');
  await fixHiddenAttribute(page);
  await dismissInstructions();

  const zoomBtn = page.locator('#zoom-btn');
  await expect(zoomBtn).toHaveText('1x');
  const full = await page.evaluate(() => computeCaptureCrop(1920, 1080));

  await zoomBtn.click();
  await expect(zoomBtn).toHaveText('1.25x');
  const zoomed = await page.evaluate(() => computeCaptureCrop(1920, 1080));
  expect(zoomed.sw).toBeCloseTo(full.sw / 1.25);
  expect(zoomed.sx + zoomed.sw / 2).toBeCloseTo(960); // stays centered

  await page.reload();
  await dismissInstructions();
  await expect(page.locator('#zoom-btn')).toHaveText('1.25x');
  await expect(page.locator('#idle-screen')).toHaveClass(/\bactive\b/); // tap didn't start a session

  for (const label of ['1.5x', '2x', '3x', '1x']) {
    await page.locator('#zoom-btn').click();
    await expect(page.locator('#zoom-btn')).toHaveText(label); // last step wraps around
  }
});
