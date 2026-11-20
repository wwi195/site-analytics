const test = require('node:test');
const assert = require('node:assert');
const { countStatsForDate_, toDeleteRuns_ } = require('../dashboard.gs');

test('countStatsForDate_ counts pv and uu per site for the date only', () => {
  const cols = {
    date: ['2026-11-19', '2026-11-20', '2026-11-20', '2026-11-20'],
    siteId: ['a', 'a', 'a', 'b'],
    isUU: [1, 1, 0, 1],
  };
  assert.deepStrictEqual(countStatsForDate_(cols, '2026-11-20'), {
    a: { pv: 2, uu: 1 },
    b: { pv: 1, uu: 1 },
  });
});

test('toDeleteRuns_ groups contiguous rows, last run first', () => {
  assert.deepStrictEqual(toDeleteRuns_([2, 3, 4, 7, 8, 10]), [[10, 1], [7, 2], [2, 3]]);
  assert.deepStrictEqual(toDeleteRuns_([]), []);
});
