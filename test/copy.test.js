// site-analytics の test フォルダに入れる確かめ
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

// Google の表の代わり。doPost に送った物が、どの表に何と書かれるかを見る
function collector() {
  const sheets = { raw: [] };
  const sheet = name => ({ appendRow: r => sheets[name].push(r), getRange: () => ({ setNumberFormat() {} }) });
  const ss = { getSheetByName: n => sheets[n] ? sheet(n) : null, insertSheet: n => { sheets[n] = []; return sheet(n); } };
  const box = { ContentService: { createTextOutput: t => t }, LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { openById: () => ss }, Logger: { log(e) { throw e; } }, sheets };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../collector.gs'), 'utf8'), box);
  return { sheets, post: b => box.doPost({ postData: { contents: JSON.stringify(b) } }) };
}
const body = (event, method, more) => ({ type: 'event', siteId: 'pachi-riron', event, method, path: '/riron/', ua: 'u', date: '2027-01-02', timestamp: 't', ...more });

test('コピーは機種名つきで events に入り、raw（表示回数）には入らない', () => {
  const c = collector();
  c.post(body('copy1', 'e東京喰種')); c.post(body('copy', 'e東京喰種'));
  assert.deepStrictEqual(c.sheets.events.slice(1).map(r => [...r]), [['2027-01-02', 't', 'pachi-riron', 'copy1', 'e東京喰種', '/riron/'], ['2027-01-02', 't', 'pachi-riron', 'copy', 'e東京喰種', '/riron/']]);
  assert.strictEqual(c.sheets.raw.length, 0);
});
test('変な機種名：式は文字にする・長すぎる物は切る・空は other', () => {
  const c = collector();
  ['=1+1', 'あ'.repeat(99), '', null, 'a\nb'].forEach(m => c.post(body('copy', m)));
  assert.deepStrictEqual(c.sheets.events.slice(1).map(r => r[4]), ["'=1+1", 'あ'.repeat(40), 'other', 'other', 'ab']);
});
test('共有は今までどおり。知らない操作とサイトは捨てる', () => {
  const c = collector();
  c.post(body('share', 'x')); c.post(body('share', 'e東京喰種')); c.post(body('buy', 'x')); c.post(body('copy', 'x', { siteId: 'zzz' }));
  assert.deepStrictEqual(c.sheets.events.slice(1).map(r => [r[3], r[4]]), [['share', 'x'], ['share', 'other']]);
});
test('buildCopies_ は回数と人を機種別に数え、共有と混ざらない', () => {
  const d = require('../dashboard.gs');
  const ev = { date: ['2027-01-02', '2027-01-02', '2027-01-02', '2027-01-02', 'bad'], siteId: ['r', 'r', 'r', 'r', 'r'], event: ['copy1', 'copy', 'copy1', 'share', 'copy'], method: ['A', 'A', 'B', 'x', 'A'] };
  assert.deepStrictEqual(d.buildCopies_(ev), { '2027-01-02': { r: { A: [2, 1], B: [1, 1] } } });
  assert.deepStrictEqual(d.buildShares_(ev), { '2027-01-02': { r: { x: 1 } } });
  assert.deepStrictEqual(d.buildCopies_({ date: [] }), {});
});
