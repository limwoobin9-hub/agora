import { test, expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Message, Room } from '../src/domain.ts';

let backup: unknown;
const artifacts = process.env.AGORA_SCREENSHOTS;
async function shot(page: Page, name: string) {
  if (!artifacts) return;
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: join(artifacts, name + '.png'), animations: 'disabled' });
}
const heading = (page: Page) => page.getByRole('heading', { name: 'Local-first wiki', level: 1 });
async function openRoom(page: Page) {
  await page.goto('/');
  await expect(heading(page)).toBeVisible();
  await expect(page.getByText('SQLite and FTS5', { exact: true })).toBeVisible();
}
async function write(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
}
async function roomState(request: APIRequestContext) {
  const { activeRoom } = await (await request.get('/api/state')).json() as { activeRoom: string };
  return await (await request.get('/api/rooms/' + activeRoom)).json() as { room: Room; messages: Message[] };
}

test.beforeAll(async ({ request }) => { backup = await (await request.get('/api/backup')).json(); });
test.beforeEach(async ({ request }) => {
  const restored = await request.post('/api/import?replace=true', { data: backup });
  expect(restored.status()).toBe(201);
  const { rooms } = await (await request.get('/api/state')).json() as { rooms: Room[] };
  const demo = rooms.find(room => room.name === 'Local-first wiki')!;
  await request.post('/api/rooms/' + demo.id + '/visit', { data: {} });
});

test('shows the demo in light, dark, and narrow viewports with no critical accessibility violations', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openRoom(page);
  await expect(page.getByRole('complementary', { name: 'Room controls' })).toBeVisible();
  await shot(page, '01-demo-1366x768');
  const audit = async () => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations;
  expect(await audit()).toEqual([]);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await shot(page, '02-demo-1920x1080');
  await page.getByRole('button', { name: 'Toggle color theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await shot(page, '03-dark-1920x1080');
  expect(await audit()).toEqual([]);
  await page.getByRole('button', { name: 'Toggle color theme' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Open room sidebar' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await shot(page, '04-narrow-390x844');
  await page.getByRole('button', { name: 'Open participant sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Edit Atlas' })).toBeVisible();
  await shot(page, '05-narrow-participants');
  await page.getByRole('button', { name: 'Close participant drawer' }).click();
  expect(errors).toEqual([]);
});

test('streams group chat and targeted mentions, renders GFM and math, and shows usage', async ({ page, request }) => {
  await openRoom(page);
  await write(page, 'Let’s compare an index design');
  await expect(page.getByRole('button', { name: 'Stop generation' })).toBeVisible();
  await shot(page, '06-streaming');
  await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0);
  const state = await roomState(request);
  expect(state.messages.slice(-3).map(message => message.name)).toEqual(['Atlas', 'Sage', 'Nova']);
  const textbox = page.getByRole('textbox', { name: 'Message', exact: true });
  await textbox.fill('@At');
  await expect(page.getByRole('option', { name: 'Atlas Systems thinker' })).toBeVisible();
  await textbox.press('Tab');
  await expect(textbox).toHaveValue('@Atlas ');
  await textbox.fill('@Atlas Markdown demo');
  await textbox.press('Enter');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.locator('.katex')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy code' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0);
  await shot(page, '07-markdown');
  await page.getByRole('button', { name: 'Usage & routing' }).click();
  await expect(page.getByRole('heading', { name: 'Usage & routing' })).toBeVisible();
  await expect(page.getByText('Recorded calls')).toBeVisible();
  await shot(page, '08-usage');
});

test('creates an empty room, configures and reuses a participant, sends a file and branches messages', async ({ page, request }) => {
  await openRoom(page);
  await page.getByRole('button', { name: 'New room', exact: true }).click();
  await page.getByLabel('Room name').fill('Study table');
  await page.getByLabel('Room purpose').fill('Review short research notes.');
  await page.getByRole('button', { name: 'Create room', exact: true }).last().click();
  await expect(page.getByRole('heading', { name: 'Study table', level: 2 })).toBeVisible();
  await shot(page, '09-empty-room');
  await page.getByRole('button', { name: 'Add AI participant' }).click();
  await page.getByLabel('Display name').fill('Mira');
  await page.getByLabel('Role', { exact: true }).fill('Synthesis');
  await page.getByLabel('Use AutoRouter').check();
  await shot(page, '10-participant');
  await page.getByRole('button', { name: 'Save as preset' }).click();
  await expect.poll(async () => (await (await request.get('/api/state')).json()).presets.length).toBe(1);
  await page.getByRole('dialog').getByRole('button', { name: 'Add participant', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit Mira' })).toBeVisible();
  await page.locator('input[aria-label="Upload attachments"]').setInputFiles({ name: 'study.txt', mimeType: 'text/plain', buffer: Buffer.from('A short note.') });
  await write(page, '@Mira Read the uploaded note');
  await expect(page.getByRole('link', { name: 'study.txt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop generation' })).toHaveCount(0);
  const last = page.getByRole('article', { name: 'Mira message' }).last();
  await last.hover();
  await last.getByRole('button', { name: 'Reply to Mira' }).click();
  await expect(page.getByText('Replying to Mira')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel reply' }).click();
  await last.hover();
  await last.getByLabel('Actions for Mira message').click();
  await last.getByRole('button', { name: 'Branch from here' }).click();
  await expect(page.getByRole('heading', { name: 'Study table · branch', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Add AI participant' }).click();
  const preset = page.getByLabel('Reuse a participant').locator('optgroup[label="Presets"] option').first();
  await page.getByLabel('Reuse a participant').selectOption(await preset.getAttribute('value') ?? '');
  await expect(page.getByLabel('Role', { exact: true })).toHaveValue('Synthesis');
  await page.getByLabel('Display name').fill('Mira II');
  await page.getByRole('dialog').getByRole('button', { name: 'Add participant', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit Mira II' })).toBeVisible();
});

test('edits mock settings, shows provider errors, and can stop a slow request', async ({ page }) => {
  await openRoom(page);
  await page.getByRole('button', { name: 'Providers', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Mock Provider' })).toBeVisible();
  await shot(page, '11-providers');
  await page.getByLabel('Simulate a provider response').selectOption('auth');
  await page.getByRole('button', { name: 'Save provider' }).click();
  await expect(page.getByRole('button', { name: 'Save provider' })).toBeEnabled();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await write(page, '@Sage test an authentication error');
  await expect(page.getByText('Authentication or account access was rejected.')).toBeVisible();
  await shot(page, '12-provider-error');
  await page.getByRole('button', { name: 'Providers', exact: true }).click();
  await page.getByLabel('Simulate a provider response').selectOption('timeout');
  await page.getByRole('button', { name: 'Save provider' }).click();
  await expect(page.getByRole('button', { name: 'Save provider' })).toBeEnabled();
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await write(page, '@Atlas Stop this response');
  await page.getByRole('button', { name: 'Stop generation' }).click();
  await expect(page.getByText('Generation stopped.')).toBeVisible();
});

test('reports upload bytes, cancels a transfer, and streams a ten-file draft from the composer', async ({ page, request }) => {
  await openRoom(page);
  const input = page.getByLabel('Upload attachments');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 30, downloadThroughput: -1, uploadThroughput: 350_000,
  });
  await input.setInputFiles({ name: 'field-notes.txt', mimeType: 'text/plain', buffer: Buffer.alloc(3_000_000, 65) });
  const progress = page.getByRole('progressbar', { name: 'Upload field-notes.txt' });
  await expect(progress).toBeVisible();
  await expect.poll(async () => Number(await progress.getAttribute('value'))).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
  expect((await new AxeBuilder({ page }).include('.composer').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
  await shot(page, '13-attachment-upload');
  await page.getByRole('button', { name: 'Cancel upload of field-notes.txt' }).click();
  await expect(progress).toHaveCount(0);
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  await cdp.detach();

  await page.setViewportSize({ width: 390, height: 700 });
  const files = Array.from({ length: 10 }, (_, i) => ({
    name: i === 9 ? 'long-field-notes-' + 'a'.repeat(70) + '.txt' : 'attachment-' + i + '.txt',
    mimeType: 'text/plain', buffer: Buffer.from('Test text ' + i),
  }));
  await input.setInputFiles([...files, { name: 'overflow.txt', mimeType: 'text/plain', buffer: Buffer.from('Extra') }]);
  await expect(page.getByRole('alert')).toContainText('10 files');
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
  await input.setInputFiles(files);
  await expect(page.getByRole('button', { name: 'Remove ' + files[9].name })).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(page.getByRole('button', { name: 'Attach files' })).toBeDisabled();
  await shot(page, '14-attachment-draft-narrow');
  await write(page, '@Atlas Review these notes');
  await expect(page.getByRole('link', { name: 'attachment-0.txt' })).toBeVisible();
  expect((await roomState(request)).messages.findLast(message => message.authorId === 'you')?.attachments).toHaveLength(10);
});
