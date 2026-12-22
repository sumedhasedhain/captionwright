import { expect, test } from '@playwright/test';
import { list, openSample, rows, text } from './helpers.ts';

const shot = (name: string) => `docs/screenshots/${name}.png`;

test.describe('screenshots @screenshots', () => {
  test('desktop', async ({ page }) => {
    await openSample(page);
    await expect
      .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState))
      .toBeGreaterThan(1);
    await list(page).press('ArrowDown');
    await list(page).press('ArrowDown');
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot('main') });

    await page.getByRole('button', { name: /^Fix \d+ safe problems$/ }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot('before-after') });
    await page.getByRole('button', { name: 'Dismiss message' }).click();

    await page.getByRole('tab', { name: 'Selected caption' }).click();
    await list(page).press('End');
    await page.getByRole('button', { name: 'Find and replace' }).click();
    await page.getByLabel('Find', { exact: true }).fill('the moon');
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot('find-and-split') });

    await page.getByRole('button', { name: 'Shift or fix drift' }).click();
    await page.waitForTimeout(200);
    await page.screenshot({ path: shot('timing') });
  });

  test('phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openSample(page);
    await rows(page).nth(2).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot('phone') });
    await text(page).scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot('phone-editor'), fullPage: true });
  });

  test('start', async ({ page }) => {
    await page.goto('/');
    await page.screenshot({ path: shot('start') });
  });
});
