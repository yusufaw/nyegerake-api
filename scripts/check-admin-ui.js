'use strict';
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const MongoStore = require('connect-mongo');
const { temporaryDatabase } = require('../support/testDatabase');
const { mongoose } = require('../lib/db');
const { createApp } = require('../app');
const { hashPassword } = require('../lib/auth');
const Model = require('../model/SentencesModel');
const service = require('../service/SentencesService');
async function main() {
  const database = await temporaryDatabase();
  let server, browser, page;
  try {
    await Model.createIndexes();
    await service.addBulkSentences([
      { phrase: 'Goedemorgen', meaning: 'Good morning' }, { phrase: 'Dank je wel', meaning: 'Thank you' },
      { phrase: 'Tot ziens', meaning: 'Goodbye' }, { phrase: 'Hoe gaat het?', meaning: 'How are you?' }
    ], 'nl-en');
    const auth = { username: 'preview-admin', passwordHash: await hashPassword('preview-password-for-tests'), secret: 'a-preview-secret-at-least-32-characters-long' };
    const store = MongoStore.create({ client: mongoose.connection.getClient(), dbName: mongoose.connection.name, collectionName: 'admin_sessions' });
    const app = createApp({ auth, sessionStore: store });
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome', headless: true });
    page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    const checkFit = async () => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `Horizontal overflow at ${page.url()}`);
      const fields = page.locator('input:not([type=hidden]), textarea, select');
      for (let i = 0; i < await fields.count(); i++) assert.ok(parseFloat(await fields.nth(i).evaluate(el => getComputedStyle(el).fontSize)) >= 16, 'Fields must not trigger iPhone focus zoom');
    };
    await page.goto(`${url}/admin/login`); await checkFit();
    await page.getByLabel('Username', { exact: true }).fill('preview-admin');
    await page.getByLabel('Password', { exact: true }).fill('preview-password-for-tests');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(`${url}/admin`);
    await page.getByRole('link', { name: /Dutch English meanings/ }).click();
    await page.waitForURL('**/admin?pair=nl-en'); await checkFit();
    await page.screenshot({ path: path.join(os.tmpdir(), 'nyegerake-admin-phone.png'), fullPage: true });
    await page.getByRole('link', { name: 'Add a phrase', exact: true }).click();
    await page.waitForURL('**/admin/new?pair=nl-en'); await checkFit();
    await page.screenshot({ path: path.join(os.tmpdir(), 'nyegerake-admin-phone-form.png'), fullPage: true });
    await page.getByRole('textbox', { name: 'Dutch phrase', exact: true }).fill('Eet smakelijk');
    await page.getByRole('textbox', { name: 'English meaning', exact: true }).fill('Enjoy your meal');
    await page.getByRole('button', { name: 'Save and add another' }).click();
    await page.waitForURL('**/admin/new?pair=nl-en&saved=1');
    assert.equal(await page.getByRole('textbox', { name: 'Dutch phrase', exact: true }).inputValue(), '');
    assert.equal(await page.getByLabel('Language pair').inputValue(), 'nl-en');
    assert.match(await page.getByRole('status').innerText(), /Phrase saved/);
    await page.getByRole('link', { name: 'Back to phrase library' }).click();
    await page.getByRole('link', { name: 'Edit Eet smakelijk', exact: true }).click();
    await page.getByRole('textbox', { name: 'English meaning', exact: true }).fill('Enjoy your food');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.waitForURL('**/admin?pair=nl-en');
    await page.getByRole('link', { name: 'Add in bulk' }).click();
    await checkFit();
    await page.getByLabel('Language pair').selectOption('de-en');
    await page.waitForURL('**/admin/bulk?pair=de-en');
    await page.getByLabel('Your phrases', { exact: true }).fill('Guten Morgen - Good morning\nVielen Dank - Thank you');
    await page.getByRole('button', { name: 'Preview phrases' }).click();
    await page.getByRole('button', { name: 'Edit text' }).click();
    assert.match(await page.getByLabel('Your phrases', { exact: true }).inputValue(), /Vielen Dank/);
    await page.getByRole('button', { name: 'Preview phrases' }).click();
    await checkFit();
    await page.getByRole('button', { name: 'Save 2 phrases' }).click();
    await page.waitForURL('**/admin?pair=de-en');
    assert.equal(await Model.countDocuments({ phraseLanguage: 'de' }), 2);
    await page.getByRole('link', { name: 'Delete Guten Morgen', exact: true }).click();
    await checkFit();
    await page.getByRole('link', { name: 'Keep phrase' }).click();
    assert.equal(await Model.countDocuments({ phraseLanguage: 'de' }), 2);
    await page.getByRole('link', { name: 'Delete Guten Morgen', exact: true }).click();
    await page.getByRole('button', { name: 'Delete phrase', exact: true }).click();
    await page.waitForURL('**/admin?pair=de-en');
    assert.equal(await Model.countDocuments({ phraseLanguage: 'de' }), 1);
    await page.goto(`${url}/admin?pair=nl-en`);
    for (const width of [320, 375, 390, 768, 1440]) { await page.setViewportSize({ width, height: 900 }); await checkFit(); }
    await page.screenshot({ path: path.join(os.tmpdir(), 'nyegerake-admin-desktop.png'), fullPage: true });
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL('**/admin/login');
    assert.deepEqual(errors, []);
    console.log('Browser checks passed: login, mobile add/edit, bulk preview/save, delete confirmation, logout, and no horizontal overflow at 320/375/390/768/1440px.');
    console.log(`Screenshots: ${path.join(os.tmpdir(), 'nyegerake-admin-{phone,phone-form,desktop}.png')}`);
  } catch (error) {
    if (page) {
      console.error('Browser stopped at:', page.url());
      console.error('Visible labels:', await page.locator('label').allTextContents());
      console.error('Body:', (await page.locator('body').innerText()).slice(0, 2000));
      await page.screenshot({ path: path.join(os.tmpdir(), 'nyegerake-admin-error.png'), fullPage: true });
    }
    throw error;
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.close(resolve));
    await database.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
