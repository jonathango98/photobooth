// @ts-check
const { test, expect } = require('@playwright/test');

const FAKE_SERVER = 'http://fake-server.test';
const EVENT = {
  event_id: 'ev',
  event_name: 'Event',
  is_active: true,
  templates: [{ file: 'templates/a.png', width: 400, height: 711, slots: [{ x: 10, y: 10 }] }],
  capture: { totalShots: 1, photoWidth: 880, photoHeight: 495 },
};

test('superadmin: layout preset fills capture and template geometry, keeps file', async ({ page }) => {
  await page.route('**/sw.js', (r) => r.fulfill({ status: 404, body: '' }));
  await page.route('**/config.json', (r) =>
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ serverUrl: FAKE_SERVER }) })
  );
  await page.route(`${FAKE_SERVER}/api/superadmin/events`, (r) =>
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ events: [EVENT] }) })
  );
  await page.addInitScript(() => sessionStorage.setItem('superadminPassword', 'pw'));
  await page.goto('/superadmin.html');
  await page.locator('.event-card', { hasText: 'Event' }).click();

  await page.selectOption('#ef-layout', '4');
  await expect(page.locator('#ef-total-shots')).toHaveValue('4');
  await expect(page.locator('#ef-photo-width')).toHaveValue('688');
  await expect(page.locator('#ef-photo-height')).toHaveValue('388');
  await expect(page.locator('.tpl-file')).toHaveValue('templates/a.png');
  await expect(page.locator('.tpl-width')).toHaveValue('1600');
  await expect(page.locator('.tpl-height')).toHaveValue('1200');
  await expect(page.locator('.tpl-slot-row')).toHaveCount(4);
  await expect(page.locator('.tpl-slot-row').nth(3).locator('.tpl-slot-x')).toHaveValue('812');
  await expect(page.locator('.tpl-slot-row').nth(3).locator('.tpl-slot-y')).toHaveValue('512');
  await page.locator('#ef-layout').scrollIntoViewIfNeeded();
  await page.screenshot({ path: process.env.SHOT || 'test-results/layout.png' });

  await page.selectOption('#ef-layout', '1v');
  await expect(page.locator('#ef-total-shots')).toHaveValue('1');
  await expect(page.locator('#ef-photo-width')).toHaveValue('880');
  await expect(page.locator('#ef-photo-height')).toHaveValue('1173');
  await expect(page.locator('.tpl-width')).toHaveValue('1080');
  await expect(page.locator('.tpl-height')).toHaveValue('1920');
  await expect(page.locator('.tpl-slot-row')).toHaveCount(1);

  // JSON mode gets the same geometry
  await page.click('#ef-templates-json-toggle');
  await page.selectOption('#ef-layout', '2');
  const json = JSON.parse(await page.locator('#ef-templates').inputValue());
  expect(json).toEqual([
    { file: 'templates/a.png', width: 1080, height: 1920, slots: [{ x: 109, y: 208 }, { x: 109, y: 793 }] },
  ]);
});
