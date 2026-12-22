import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';

export const file = (name: string, content: string | Buffer) => ({
  name,
  mimeType: 'text/plain',
  buffer: Buffer.from(content as string),
});

export async function openText(page: Page, name: string, content: string | Buffer) {
  await page.goto('/');
  await page.locator('#open-captions').setInputFiles(file(name, content));
}

export async function openSample(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the sample lecture' }).click();
  await expect(rows(page).first()).toBeVisible();
}

export async function saved(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save file' }).click(),
  ]);
  return readFile((await download.path())!, 'utf8');
}

export const list = (page: Page) => page.getByRole('listbox', { name: 'Captions' });
export const rows = (page: Page) => list(page).getByRole('option');
export const text = (page: Page) => page.locator('#caption-text');
