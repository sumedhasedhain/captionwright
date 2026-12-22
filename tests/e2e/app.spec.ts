import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { file, list, openSample, openText, rows, saved, text } from './helpers.ts';

const SRT =
  '1\r\n00:00:01,000 --> 00:00:03,000\r\nHello there\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nGood morning\r\n\r\n3\r\n00:00:08,000 --> 00:00:10,000\r\nThe end\r\n';
const selected = (page: Page) => list(page).getByRole('option', { selected: true });
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });

test('an untouched file is saved byte for byte, and an edit changes only its caption', async ({
  page,
}) => {
  await openText(page, 'talk.srt', '\uFEFF' + SRT);
  expect(await saved(page)).toBe('\uFEFF' + SRT);
  await rows(page).nth(1).click();
  await text(page).fill('Good evening');
  expect(await saved(page)).toBe('\uFEFF' + SRT.replace('morning', 'evening'));
});

test('one click fixes everything safe, shows before and after, reverts one, undoes all', async ({
  page,
}) => {
  await openSample(page);
  const original = await readFile('examples/lecture-auto.srt', 'utf8');
  await expect(page.locator('.verdict')).toContainText('26 errors');
  await page.getByRole('button', { name: /^Fix \d+ safe problems$/ }).click();
  await expect(page.locator('.verdict')).toContainText('13 errors');
  await expect(page.getByRole('button', { name: 'No safe fixes left' })).toBeDisabled();

  const second = page.locator('.changes li').nth(1);
  await expect(second.locator('.before')).toContainText('00:00:05,100');
  await expect(second.locator('.after')).toContainText('00:00:05,000');
  await page.getByRole('button', { name: 'Revert caption 2', exact: true }).click();
  await expect(second).toContainText('reverted');
  await expect(page.locator('.verdict')).toContainText('15 errors');

  const undo = page.getByRole('button', { name: 'Undo' });
  await undo.click();
  await undo.click();
  await expect(undo).toBeDisabled();
  expect(await saved(page)).toBe(original);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('.verdict')).toContainText('13 errors');
});

test('a whole session works from the keyboard', async ({ page }) => {
  await openText(page, 'talk.srt', SRT);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toContainText('Good morning');

  // Nudge both edges: at 24 fps one frame is 42 ms.
  await page.keyboard.press('.');
  await page.keyboard.press('>');
  await expect(field(page, 'In')).toHaveValue('00:00:04,042');
  await expect(field(page, 'Out')).toHaveValue('00:00:06,042');

  await page.keyboard.press('Enter');
  await expect(text(page)).toBeFocused();
  await page.keyboard.press('Control+End');
  // Letters type here; they are not shortcuts.
  await page.keyboard.type(' s and f');
  await expect(rows(page)).toHaveCount(3);
  await page.keyboard.press('Control+Enter');
  await expect(selected(page)).toContainText('The end');
  await expect(text(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeFocused();

  await page.keyboard.press('s');
  await expect(rows(page)).toHaveCount(4);
  await page.keyboard.press('m');
  await expect(rows(page)).toHaveCount(3);
  await page.keyboard.press('Delete');
  await expect(rows(page)).toHaveCount(2);

  // Typing is one undo step, not one per letter.
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(1)).toContainText('Good morning');
  await expect(rows(page).nth(1)).not.toContainText('s and f');
});

test('typing keeps line breaks and the caret where they are', async ({ page }) => {
  await openText(page, 'talk.srt', SRT);
  await text(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await expect(text(page)).toHaveValue('Hello there\n');
  await page.keyboard.type('again');
  await expect(text(page)).toHaveValue('Hello there\nagain');
  await page.keyboard.press('Control+z');
  await expect(text(page)).toHaveValue('Hello there');
});

test('captions can be dragged and resized on the timeline, one undo step each', async ({
  page,
}) => {
  await openText(page, 'talk.srt', SRT);
  const block = page.locator('.block', { hasText: 'Good morning' });
  const box = (await block.boundingBox())!;
  const y = box.y + 20;
  const pull = async (x: number, by: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by / 2, y, { steps: 4 });
    await page.waitForTimeout(1100); // longer than the typing burst window
    await page.mouse.move(x + by, y, { steps: 4 });
    await page.mouse.up();
  };
  await pull(box.x + box.width / 2, 45); // 90 px per second
  await expect(field(page, 'In')).toHaveValue('00:00:04,500');
  await expect(field(page, 'Duration')).toHaveValue('2.000');
  await pull(box.x + 45 + box.width - 3, 18);
  await expect(field(page, 'In')).toHaveValue('00:00:04,500');
  await expect(field(page, 'Out')).toHaveValue('00:00:06,700');
  await page.keyboard.press('Control+z');
  await expect(field(page, 'Out')).toHaveValue('00:00:06,500');
  await page.keyboard.press('Control+z');
  await expect(field(page, 'In')).toHaveValue('00:00:04,000');

  // Dragged near its neighbour, an edge snaps to the smallest allowed gap.
  await pull(box.x + box.width - 3, 90 * 2 - 10);
  await expect(field(page, 'Out')).toHaveValue('00:00:07,916');

  const slider = page.getByRole('slider', { name: 'Out time' });
  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuetext', '00:00:07,874');
});

test('time fields accept typed times and refuse nonsense', async ({ page }) => {
  await openText(page, 'talk.srt', SRT);
  await field(page, 'Out').fill('3.5');
  await page.keyboard.press('Enter');
  await expect(field(page, 'Out')).toHaveValue('00:00:03,500');
  await field(page, 'Out').fill('later');
  await expect(page.getByRole('alert')).toContainText('1:02.500');
  await page.keyboard.press('Tab');
  await expect(field(page, 'Out')).toHaveValue('00:00:03,500');
  await field(page, 'Out').press('ArrowUp');
  await expect(field(page, 'Out')).toHaveValue('00:00:03,542');
});

test('a time still being typed is saved, and an unreadable one stops the save', async ({
  page,
}) => {
  await openSample(page);
  const out = field(page, 'Out');
  await out.fill('2.5');
  const [download] = await Promise.all([page.waitForEvent('download'), out.press('Control+s')]);
  expect(await readFile((await download.path())!, 'utf8')).toContain('--> 00:00:02,500');
  await expect(page.getByText('Unsaved changes')).toHaveCount(0);

  let downloads = 0;
  page.on('download', () => downloads++);
  await out.fill('2.x');
  await out.press('Control+s');
  await expect(page.getByText('Not saved: finish the time you are typing first.')).toBeVisible();
  expect(downloads).toBe(0);
});

test('Ctrl+Z while typing a search or a time undoes the typing, not a caption', async ({
  page,
}) => {
  await openSample(page);
  await text(page).fill('Edited');
  await page.keyboard.press('Control+f');
  const find = field(page, 'Find');
  await find.pressSequentially('moon');
  await find.press('Control+z');
  await expect(find).not.toHaveValue('moon');
  await expect(rows(page).first()).toContainText('Edited');
  const out = field(page, 'Out');
  await out.fill('9');
  await out.press('Control+z');
  await expect(out).toHaveValue('00:00:02,900');
  await expect(rows(page).first()).toContainText('Edited');
  await out.press('Control+z');
  await expect(rows(page).first()).not.toContainText('Edited');
});

test('right-to-left captions read right to left everywhere', async ({ page }) => {
  await openText(page, 'x.srt', '1\n00:00:00,000 --> 00:00:03,000\nمرحبا بالعالم.\n');
  for (const box of [rows(page).locator('.slab'), page.locator('.overlay .slab'), text(page)])
    await expect(box).toHaveCSS('direction', 'rtl');
});

test('one enormous caption does not freeze the page', async ({ page }) => {
  const sung = '♪ '.repeat(400_000);
  await openText(
    page,
    'x.srt',
    `1\n00:00:00,000 --> 00:00:03,000\n${sung}\n\n2\n00:00:04,000 --> 00:00:06,000\nNext\n`,
  );
  await expect(rows(page)).toHaveCount(2, { timeout: 10_000 });
  await rows(page).nth(1).click();
  await expect(text(page)).toHaveValue('Next', { timeout: 5_000 });
});

test('find and replace', async ({ page }) => {
  await openText(page, 'talk.srt', SRT);
  await page.keyboard.press('Control+f');
  await page.keyboard.type('THE');
  await expect(page.locator('.find output')).toHaveText('2 captions match');
  await page.getByLabel('Whole words').check();
  await expect(page.locator('.find output')).toHaveText('1 captions match');
  await page.getByLabel('Whole words').uncheck();
  await page.getByLabel('Replace with').fill('An');
  await page.getByRole('button', { name: 'Replace all' }).click();
  await expect(page.locator('.message')).toContainText('Replaced 2 matches');
  const out = await saved(page);
  expect(out).toContain('Hello Anre');
  expect(out).toContain('An end');
});

test('shift and drift correction', async ({ page }) => {
  await openText(page, 'talk.srt', SRT);
  const open = () => page.getByRole('button', { name: 'Shift or fix drift' }).click();
  await open();
  const seconds = page.getByLabel('Seconds, negative for earlier');
  await seconds.fill('-5');
  await page.getByRole('button', { name: 'Shift', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('before the start');
  await seconds.fill('1.5');
  await page.getByRole('button', { name: 'Shift', exact: true }).click();
  expect(await saved(page)).toContain('00:00:02,500 --> 00:00:04,500');
  await page.keyboard.press('Control+z');
  await open();
  await page.getByLabel('First: should start at').fill('1');
  await page.getByLabel('Second: should start at').fill('0:08.700');
  await page.getByRole('button', { name: 'Correct drift' }).click();
  const out = await saved(page);
  expect(out).toContain('00:00:01,000 --> 00:00:03,200');
  expect(out).toContain('00:00:04,300 --> 00:00:06,500');
  expect(out).toContain('00:00:08,700');
});

test('guidelines and limits change the verdict', async ({ page }) => {
  await openText(page, 'talk.srt', SRT);
  await expect(page.locator('.verdict')).toContainText('0 errors');
  await page.getByRole('combobox', { name: 'Guideline' }).selectOption('dcmp-lower');
  await expect(rows(page).first()).toContainText('60 wpm');
  await page.getByRole('button', { name: 'Limits' }).click();
  await page.getByLabel('Words per minute, at most').fill('fast');
  await page.getByRole('button', { name: 'Use these limits' }).click();
  await expect(page.getByRole('alert')).toContainText('maxWpm must be a number');
  await page.getByLabel('Words per minute, at most').fill('50');
  await page.getByRole('button', { name: 'Use these limits' }).click();
  await expect(page.locator('.verdict')).toContainText('3 errors');
  await expect(page.getByRole('combobox', { name: 'Guideline' })).toContainText('adjusted');
});

test('caption text is never treated as HTML', async ({ page }) => {
  const evil =
    '<img src=x onerror="window.hacked=1"><script>window.hacked=1</script><i>slanted</i>';
  for (const [name, body] of [
    ['a.srt', `1\n00:00:00,000 --> 00:00:09,000\n${evil}\n`],
    ['a.vtt', `WEBVTT\n\n00:00.000 --> 00:09.000\n${evil}\n`],
  ] as const) {
    await openText(page, name, body);
    await expect(page.locator('.overlay i')).toHaveText('slanted');
    expect(
      await page.locator('.overlay img, .cues img, .overlay script, .cues script').count(),
    ).toBe(0);
    expect(await page.evaluate(() => 'hacked' in window)).toBe(false);
    expect(await saved(page)).toBe(body);
  }
});

test('a local video plays, drives the captions, and nothing leaves the page', async ({ page }) => {
  const requests: string[] = [];
  await openText(page, 'talk.srt', SRT);
  page.on('request', (r) => requests.push(r.url()));
  await page.locator('#open-video').setInputFiles('public/sample-lecture.webm');
  const video = page.locator('video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
  await expect(video).toHaveAttribute('src', /^blob:/);
  await rows(page).nth(1).click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(4, 1);
  await expect(page.locator('.overlay')).toHaveText('Good morning');
  await page.getByRole('button', { name: 'Play caption' }).click();
  await expect(page.getByLabel('Playhead')).toHaveText('00:00:06,000', { timeout: 8000 });
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  expect(requests.filter((u) => !u.startsWith('blob:'))).toEqual([]);

  // The content security policy refuses connections even if code tried to make one.
  const refused = await page.evaluate(() =>
    fetch('/icon.svg').then(
      () => false,
      () => true,
    ),
  );
  expect(refused).toBe(true);
});

test('captions play in real time without a video', async ({ page }) => {
  await openText(page, 'talk.srt', SRT);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press(' ');
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect(page.locator('.overlay')).toHaveText('', { timeout: 6000 });
  await list(page).press(' ');
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});

test('says what is wrong with files it cannot open, and keeps the current one', async ({
  page,
}) => {
  await openText(page, 'notes.txt', 'Shopping list');
  await expect(page.locator('.message')).toContainText('No captions found');
  await page.locator('#open-captions').setInputFiles(file('talk.srt', SRT));
  await expect(rows(page)).toHaveCount(3);
  await page.locator('#open-captions').setInputFiles(file('x.srt', Buffer.from([0, 255, 254, 0])));
  await expect(page.locator('.message')).toContainText('binary');
  await expect(rows(page)).toHaveCount(3);
  await page.locator('#open-captions').setInputFiles(file('empty.vtt', 'WEBVTT\n'));
  await expect(page.getByText('This file has no captions yet')).toBeVisible();
  await page.getByRole('button', { name: 'Add a caption at the playhead' }).click();
  await text(page).fill('First');
  expect(await saved(page)).toMatch(/^WEBVTT\n\n.*-->.*\nFirst\n\n$/);
});

test('a dropped file opens, F8 finds problems, and brackets set times at the playhead', async ({
  page,
}) => {
  await page.goto('/');
  const data = await page.evaluateHandle(
    (body) => {
      const d = new DataTransfer();
      d.items.add(new File([body], 'talk.srt'));
      return d;
    },
    SRT.replace('00:00:10,000', '00:00:08,100'),
  );
  await page.dispatchEvent('.app', 'drop', { dataTransfer: data });
  await expect(rows(page)).toHaveCount(3);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('F8');
  await expect(selected(page)).toContainText('The end');
  await page.keyboard.press('Home');
  await page.getByRole('button', { name: '+2 s' }).click();
  await list(page).press(']');
  await expect(page.locator('.message')).toHaveText('');
  await expect(field(page, 'Out')).toHaveValue('00:00:03,000');
  await page.getByRole('button', { name: '+2 s' }).click();
  await list(page).press('[');
  await expect(page.locator('.message')).toContainText('after the out time');
  await list(page).press(']');
  await expect(field(page, 'Out')).toHaveValue('00:00:05,000');
});

test('warns before unsaved work is lost, and not otherwise', async ({ page }) => {
  await openText(page, 'talk.srt', SRT);
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.accept();
  });
  await text(page).fill('Changed');
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
  await page.locator('#open-captions').setInputFiles(file('talk.srt', SRT));
  await expect(rows(page)).toHaveCount(3);
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('5,000 captions stay responsive', async ({ page }) => {
  const stamp = (s: number) => new Date(s * 1000).toISOString().slice(11, 19);
  const big = Array.from(
    { length: 5000 },
    (_, i) =>
      `${i + 1}\n${stamp(i * 3)},000 --> ${stamp(i * 3 + 2)},900\nCaption ${i + 1} says something of ordinary length\nover two lines\n\n`,
  ).join('');
  await openText(page, 'big.srt', big);
  await expect(rows(page).first()).toBeVisible();
  expect(await rows(page).count()).toBeLessThan(40);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('End');
  await expect(selected(page)).toContainText('Caption 5000');

  // From a text edit to the next painted frame.
  const cost = await page.evaluate(async () => {
    const box = document.querySelector<HTMLTextAreaElement>('#caption-text')!;
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      box.value += 'x';
      box.dispatchEvent(new InputEvent('input', { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
      times.push(performance.now() - t0);
    }
    return times.sort((a, b) => a - b)[10]!;
  });
  console.log(`median edit-to-paint with 5,000 captions: ${cost.toFixed(1)} ms`);
  // Shared CI machines are several times slower; there this only guards against a collapse.
  expect(cost).toBeLessThan(process.env.CI ? 500 : 100);
});

test.describe('accessibility', () => {
  const scan = async (page: Page) =>
    expect(
      (await new AxeBuilder({ page }).analyze()).violations.map((v) => [
        v.id,
        v.nodes.map((n) => n.html),
      ]),
    ).toEqual([]);

  test('no axe violations in any main state', async ({ page }) => {
    await page.goto('/');
    await scan(page);
    await openSample(page);
    await scan(page);
    await page.getByRole('button', { name: 'Find and replace' }).click();
    await page.getByRole('button', { name: /^Fix \d+ safe/ }).click();
    await scan(page);
    for (const name of ['Keyboard', 'Limits', 'Shift or fix drift']) {
      await page.getByRole('button', { name, exact: true }).click();
      await scan(page);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });

  test('works at 390 px without sideways scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openSample(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await rows(page).nth(1).click();
    await page.getByRole('button', { name: 'Fix this caption' }).click();
    await expect(field(page, 'Out')).toHaveValue('00:00:05,000');
    await scan(page);
  });
});
