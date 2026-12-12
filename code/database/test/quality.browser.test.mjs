import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {withFixture} from './fixture-server.mjs';

test('P3 quality acceptance in Chrome', t => withFixture(async ({origin, game, account}) => {
  const executablePath = process.env.CHROMIUM_PATH;
  const browser = await chromium.launch(executablePath ? {executablePath} : {channel: 'chrome'});
  try {
    const target = await game('Browser acceptance');
    const moderator = await account('moderator', 'moderator');
    const list = await moderator.request('POST', '/api/lists', 201, {name: 'Acceptance test list', gameId: target.id});

    await t.test('T04 QR-04: all 20 submitted reviews display after reloading the game page', async () => {
      const expected = Array.from({length: 20}, (_, i) => 'Persistence review ' + String(i + 1).padStart(2, '0'));
      for (const [index, text] of expected.entries()) {
        const {request} = await account('reviewer' + index);
        await request('PUT', target.path + '/playthrough', 200, {status: 'Played'});
        await request('POST', target.path + '/reviews', 201, {rating: 7, text});
      }
      const page = await browser.newPage();
      try {
        const renderedReviews = page.locator('#reviews .review-text');
        await page.goto(origin + '/game.html?id=' + target.id);
        await renderedReviews.first().waitFor();
        await page.reload();
        await renderedReviews.first().waitFor();
        assert.deepEqual((await renderedReviews.allTextContents()).sort(), expected);
      } finally {
        await page.close();
      }
    });

    for (const width of [360, 1366]) {
      await t.test(`T05 QR-02: main pages fit a viewport of ${width} px`, async () => {
        const page = await browser.newPage({viewport: {width, height: 900}});
        try {
          await page.goto(origin + '/account.html');
          await page.locator('#sign-in button').waitFor();
          await assertLayout(page, 'sign-in');
          await page.getByRole('tab', {name: 'Create account'}).click();
          await page.locator('#register button').waitFor();
          await assertLayout(page, 'registration');

          const signedIn = await page.request.post(origin + '/api/session', {
            data: {login: moderator.username, password: moderator.password}
          });
          assert.equal(signedIn.status(), 200);
          const pages = [
            ['search', '/', '#results article'],
            ['game details and reviews', '/game.html?id=' + target.id, '#reviews article'],
            ['list directory', '/lists.html', '#lists li'],
            ['list details', '/lists.html?id=' + list.id, '#games li'],
            ['profile', '/account.html', '#profile dt'],
            ['account administration', '/admin.html', '#accounts article']
          ];
          for (const [name, path, locator] of pages) {
            await page.goto(origin + path);
            await page.locator(locator).first().waitFor();
            await assertLayout(page, name);
            if (name === 'game details and reviews') {
              await page.locator('#reviews summary').getByText('Report review', {exact: true}).first().click();
              await assertLayout(page, 'review report form');
            }
          }
        } finally {
          await page.close();
        }
      });
    }
  } finally {
    await browser.close();
  }
}));

async function assertLayout(page, name) {
  const result = await page.evaluate(() => {
    const controls = [...document.querySelectorAll('main :is(input, select, textarea, button, summary)')]
      .filter(control => control.checkVisibility({visibilityProperty: true}) &&
        (control.matches('summary') || !control.closest('details:not([open])')))
      .map(control => ({label: control.getAttribute('name') ?? control.textContent, box: control.getBoundingClientRect()}));
    const clipped = controls.filter(({box}) => box.left < -1 || box.right > innerWidth + 1);
    const overlapping = controls.flatMap((left, i) => controls.slice(i + 1).filter(right =>
      Math.min(left.box.right, right.box.right) - Math.max(left.box.left, right.box.left) > 1 &&
      Math.min(left.box.bottom, right.box.bottom) - Math.max(left.box.top, right.box.top) > 1
    ).map(right => [left.label, right.label]));
    return {
      viewport: innerWidth, contentWidth: document.documentElement.scrollWidth,
      clipped: clipped.map(control => control.label), overlapping
    };
  });
  assert.ok(result.contentWidth <= result.viewport, `${name} overflows at ${result.viewport} px`);
  assert.deepEqual(result.clipped, [], `${name} has clipped controls at ${result.viewport} px`);
  assert.deepEqual(result.overlapping, [], `${name} has overlapping controls at ${result.viewport} px`);
}
