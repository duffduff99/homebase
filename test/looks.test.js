import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeHoliday, easterSunday, thanksgiving, lookVars, contrast, currentLook, HOLIDAYS } from '../public/js/looks.js';

const on = (y, m, d, settings) => activeHoliday(new Date(y, m - 1, d), settings)?.key ?? null;

test('moveable holidays land on the right days', () => {
  assert.deepEqual([2025, 2026, 2027, 2028].map((y) => easterSunday(y).toDateString()),
    ['Sun Apr 20 2025', 'Sun Apr 05 2026', 'Sun Mar 28 2027', 'Sun Apr 16 2028']);
  assert.deepEqual([2025, 2026, 2027, 2028].map((y) => thanksgiving(y).getDate()), [27, 26, 25, 23]);
});

test('each holiday shows on its days and not around them', () => {
  assert.equal(on(2026, 12, 17), 'christmas');
  assert.equal(on(2026, 12, 27), null);
  assert.equal(on(2026, 12, 31), 'newyear');
  assert.equal(on(2027, 1, 2), 'newyear');
  assert.equal(on(2027, 1, 3), null);
  assert.equal(on(2026, 2, 14), 'valentines');
  assert.equal(on(2026, 3, 17), 'stpatricks');
  assert.equal(on(2027, 3, 25), 'easter');
  assert.equal(on(2027, 3, 29), null);
  assert.equal(on(2026, 7, 4), 'july4');
  assert.equal(on(2026, 10, 23), null);
  assert.equal(on(2026, 10, 31), 'halloween');
  assert.equal(on(2026, 11, 23), 'thanksgiving');
  assert.equal(on(2026, 11, 29), null);
  // Thanksgiving week never runs into December.
  for (let y = 2024; y < 2060; y++) assert.ok(thanksgiving(y).getMonth() === 10 && thanksgiving(y).getDate() + 2 <= 30);
});

test('holidays can be turned off one by one or all at once', () => {
  assert.equal(on(2026, 12, 17, { off: ['christmas'] }), null);
  assert.equal(on(2026, 12, 17, { holidays: false }), null);
  assert.equal(currentLook({ accent: '#123456', holidays: false }, new Date(2026, 11, 17)).colors.accent, '#123456');
  assert.equal(currentLook({}, new Date(2026, 5, 1), 'halloween').holiday, 'halloween');
});

test('derived colors keep text readable in both modes', () => {
  for (const accent of [...HOLIDAYS.map((h) => h.accent), '#ffff00', '#000080', '#777777']) {
    const dark = lookVars({ accent }, 'dark');
    const light = lookVars({ accent }, 'light');
    assert.ok(contrast(dark['--accent-text'], '#0d121d') >= 4.5, `dark ${accent}`);
    assert.ok(contrast(light['--accent-text'], '#ffffff') >= 4.5, `light ${accent}`);
    assert.ok(contrast(accent, dark['--on-accent']) >= 3, `button text on ${accent}`);
  }
  assert.deepEqual(lookVars({}, 'dark'), {});
});
