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

test('isSimSite_ はパチンコ・スロットのシミュレーターだけを対象にする', () => {
  const d = require('../dashboard.gs');
  assert.equal(d.isSimSite_('pachinko-simulator-ghoul'), true);
  assert.equal(d.isSimSite_('juggler-simulator'), true);
  assert.equal(d.isSimSite_('million-god-simulator'), true);
  assert.equal(d.isSimSite_('keiba-jockey-simulator'), false);
  assert.equal(d.isSimSite_('diet-psychology-simulator'), false);
  assert.equal(d.isSimSite_('portfolio'), false);
  assert.equal(d.isSimSite_('matsuri-navi'), false);
});

test('classifyReferrer_ は流入元を note／X／検索／直接／サイト内／その他 に分ける', () => {
  const d = require('../dashboard.gs');
  assert.equal(d.classifyReferrer_('https://note.com/gyanchu_09/n/abc'), 'note');
  assert.equal(d.classifyReferrer_('https://t.co/xyz'), 'X');
  assert.equal(d.classifyReferrer_('https://x.com/'), 'X');
  assert.equal(d.classifyReferrer_('https://mobile.twitter.com/a'), 'X');
  assert.equal(d.classifyReferrer_('https://www.google.co.jp/'), '検索');
  assert.equal(d.classifyReferrer_('https://search.yahoo.co.jp/search?p=a'), '検索');
  assert.equal(d.classifyReferrer_('https://www.bing.com/'), '検索');
  assert.equal(d.classifyReferrer_(''), '直接');
  assert.equal(d.classifyReferrer_(null), '直接');
  assert.equal(d.classifyReferrer_('https://wwi195.github.io/pachinko-riron/'), 'サイト内');
  assert.equal(d.classifyReferrer_('https://ghoul.pachi-fukabori.com/'), 'サイト内');
  assert.equal(d.classifyReferrer_('https://notexample.com/'), 'その他');
  assert.equal(d.classifyReferrer_('https://example.com/?u=note.com'), 'その他');
});

test('buildMonthly_ は月ごと・機種ごとに合計し、シミュレーター以外を除く', () => {
  const d = require('../dashboard.gs');
  const m = d.buildMonthly_({
    date: ['2026-11-30', '2026-12-01', '2026-12-01', '2026-12-02', 'bad'],
    siteId: ['pachinko-simulator-sao', 'pachinko-simulator-sao', 'portfolio', 'juggler-simulator', 'pachinko-simulator-sao'],
    pv: [5, 10, 99, 3, 7],
    uu: [2, 4, 50, 1, 7],
  });
  assert.deepStrictEqual(m.months, ['2026-11', '2026-12']);
  assert.equal(m.total['2026-12'].pv, 13);
  assert.equal(m.total['2026-12'].uu, 5);
  assert.equal(Object.keys(m.total['2026-12'].days).length, 2);
  assert.equal(m.bySite['pachinko-simulator-sao']['2026-11'].pv, 5);
  assert.equal(m.bySite.portfolio, undefined);
});

test('buildReferrer_ は月ごとに区分を数え、集計期間を持つ', () => {
  const d = require('../dashboard.gs');
  const r = d.buildReferrer_({
    date: ['2026-12-03', '2026-12-01', '2026-12-02', '2026-12-02'],
    siteId: ['pachinko-simulator-sao', 'pachinko-simulator-sao', 'portfolio', 'juggler-simulator'],
    referrer: ['https://note.com/a', '', 'https://note.com/b', 'https://t.co/x'],
  });
  assert.equal(r['2026-12'].total, 3);
  assert.equal(r['2026-12'].counts.note, 1);
  assert.equal(r['2026-12'].counts['直接'], 1);
  assert.equal(r['2026-12'].counts.X, 1);
  assert.equal(r['2026-12'].from, '2026-12-01');
  assert.equal(r['2026-12'].to, '2026-12-03');
});
