const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
Module._extensions['.gs'] = Module._extensions['.js'];
const s = require('../search.gs');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('siteOfUrl_ は住所を siteId にする', () => {
  assert.equal(s.siteOfUrl_('https://pachi-fukabori.com/'), 'pachi-fukabori-top');
  assert.equal(s.siteOfUrl_('https://pachi-fukabori.com'), 'pachi-fukabori-top');
  assert.equal(s.siteOfUrl_('https://pachi-fukabori.com/#list'), 'pachi-fukabori-top');
  assert.equal(s.siteOfUrl_('https://pachi-fukabori.com/index.html'), 'pachi-fukabori-top');
  assert.equal(s.siteOfUrl_('http://www.pachi-fukabori.com/?a=1'), 'pachi-fukabori-top');
  assert.equal(s.siteOfUrl_('https://ghouldeka.pachi-fukabori.com/'), 'pachinko-simulator-ghoul-chodeka');
  assert.equal(s.siteOfUrl_('https://old-ghouldeka.pachi-fukabori.com/'), 'pachinko-simulator-ghouldeka');
  assert.equal(s.siteOfUrl_('https://pachi-fukabori.com/garo7500/'), 'pachinko-simulator-garo');
  assert.equal(s.siteOfUrl_('https://juggler.pachi-fukabori.com/v2/'), 'juggler-simulator');
  assert.equal(s.siteOfUrl_('https://rezero2.pachi-fukabori.com/v2/'), 'pachinko-simulator-rezero2-v2');
  assert.equal(s.siteOfUrl_('https://pachi-fukabori.com/guide/'), 'page:guide');
  assert.equal(s.siteOfUrl_('https://pachi-fukabori.com/about'), 'page:about');
  assert.equal(s.siteOfUrl_('https://pachi-fukabori.com/constructor'), 'page:constructor');
  assert.equal(s.siteOfUrl_('https://lab.pachi-fukabori.com/x/'), 'page:lab');
});

test('対応表の siteId は、受付リストとダッシュボードの名前に全部ある', () => {
  const ids = [...Object.values(s.HOST_SITES), ...Object.values(s.PATH_SITES), ...Object.values(s.V2_SITES)];
  const col = read('collector.gs'), html = read('dashboard.html');
  ids.forEach((id) => {
    assert.ok(col.includes(`'${id}'`), 'collector ' + id);
    assert.ok(html.includes(`'${id}': `), 'dashboard ' + id);
  });
  assert.equal(new Set(ids).size, ids.length);
});

test('toRows_ は同じ機種のページを足し、順位は表示回数で重みをつける', () => {
  const rows = [
    { keys: ['2026-12-20', 'https://juggler.pachi-fukabori.com/'], clicks: 1, impressions: 10, position: 5 },
    { keys: ['2026-12-20', 'https://juggler.pachi-fukabori.com/v2/'], clicks: 2, impressions: 30, position: 9 },
  ];
  assert.deepEqual(s.toRows_(rows, (k) => [k[0], s.siteOfUrl_(k[1])]), [['2026-12-20', 'juggler-simulator', 3, 40, 320]]);
});

test('mergeRows_ は from 以降を入れ替え、前の日は残す', () => {
  assert.deepEqual(s.mergeRows_([['2026-12-18', 1], ['2026-12-19', 2]], [['2026-12-20', 4], ['2026-12-19', 3]], '2026-12-19'),
    [['2026-12-18', 1], ['2026-12-19', 3], ['2026-12-20', 4]]);
});

test('safeText_ は式になる文字で始まる言葉を文字にする', () => {
  assert.equal(s.safeText_('=1+1'), "'=1+1");
  assert.equal(s.safeText_('グール999'), 'グール999');
});

test('startDate_ は一番おくれた表に合わせ、空の表があれば最初から取り直す', () => {
  const f = '2026-12-01';
  assert.equal(s.startDate_(['2026-12-27', '2026-12-27', '2026-12-27'], '2026-12-20', f), '2026-12-20');
  assert.equal(s.startDate_(['2026-12-27', '', ''], '2026-12-20', f), f); // 1回目が途中で止まった時
  assert.equal(s.startDate_(['', '2026-12-10', '2026-12-10'], '2026-12-20', f), f);
  assert.equal(s.startDate_(['2026-12-27', '2026-12-15', '2026-12-27'], '2026-12-20', f), '2026-12-15');
});
