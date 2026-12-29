// Google検索の数字（Search Console）を毎晩スプレッドシートへ書く。dashboard とは別の GAS プロジェクトに置く。
// 分けている理由：Search Console を読む許可を dashboard に足すと、許可し直すまで毎晩の集計が止まるため。
// 使い方：ウェブアプリ（自分のみ）の住所を開くと、許可のあと、その場で数字を取り、毎晩のトリガーも作る。
var SPREADSHEET_ID = 'PUT_YOUR_SPREADSHEET_ID_HERE'; // dashboard.gs と同じスプレッドシートID
var PROPERTY = 'sc-domain:pachi-fukabori.com';
var FIRST_DATE = '2026-12-01'; // これより前は取らない（ドメインの公開は12/18ごろ）
var REFETCH_DAYS = 10; // Google が後から直すので、毎晩この日数ぶんを取り直す
var ROW_LIMIT = 25000;
var TOTAL_SHEET = 'search_total';
var SITE_SHEET = 'search_site';
var QUERY_SHEET = 'search_query';

var P_ = 'pachinko-simulator-';
// サブドメイン → siteId（tracker の data-site-id と同じ）
var HOST_SITES = {
  'ghoul': P_ + 'ghoul', 'ghoul-rush': P_ + 'ghoul-rush', 'ghouldeka': P_ + 'ghoul-chodeka',
  'ghouldeka-rush': P_ + 'ghouldeka-rush', 'old-ghouldeka': P_ + 'ghouldeka', 'garo13': P_ + 'hagane',
  'karakuri2': P_ + 'karakuri', 'ring': P_ + 'ring', 'sao-alic': P_ + 'sao', 'sao-phantom': P_ + 'sao-phantom',
  'rezero2': P_ + 'rezero2', 'rezero-oni2': P_ + 'kishin2', 'lycoris': P_ + 'lycoris', 'juoh': P_ + 'juoh',
  'youkaiwatch': P_ + 'youkaiwatch', 'index3': P_ + 'index3', 'megami': P_ + 'megami', 'princess': P_ + 'princess',
  'shanfro': P_ + 'shanfro', 'gundamseed': P_ + 'gundamseed', 'oumi5sp': P_ + 'oumi5sp',
  'juggler': 'juggler-simulator', 'okidoki': 'okidoki-simulator'
};
// サブドメイン/v2/ で別に数えているもの
var V2_SITES = { 'rezero2': P_ + 'rezero2-v2', 'sao-alic': P_ + 'sao-v2' };
// pachi-fukabori.com/◯◯/ → siteId
var PATH_SITES = {
  '': 'pachi-fukabori-top', 'bancho99': P_ + 'bancho99', 'boukyousei': P_ + 'boukyousei', 'eva15': P_ + 'eva15',
  'eva17': P_ + 'eva17', 'eva319red': P_ + 'eva319red', 'garo12': P_ + 'garo12', 'garo7500': P_ + 'garo',
  'kinniku': P_ + 'kinniku', 'okikai5': P_ + 'okikai5', 'tonara': P_ + 'tonara', 'million-god': 'million-god-simulator',
  'analysis': 'pachi-analysis', 'ghouldeka-analysis': 'pachi-ghouldeka-analysis', 'hantei': 'pachi-hantei', 'riron': 'pachi-riron'
};

// Pure: ページの住所 → siteId。表に無いページは 'page:◯◯' にして、消さずに見えるようにする
function siteOfUrl_(url) {
  var m = String(url || '').match(/^https?:\/\/([^\/?#:]+)(?::\d+)?\/?([^\/?#]*)/i);
  if (!m) return 'page:' + url;
  var host = m[1].toLowerCase().replace(/^www\./, '');
  var seg = m[2].replace(/(index)?\.html$/, '');
  if (host === 'pachi-fukabori.com') {
    return Object.prototype.hasOwnProperty.call(PATH_SITES, seg) ? PATH_SITES[seg] : 'page:' + seg;
  }
  var sub = host.replace(/\.pachi-fukabori\.com$/, '');
  if (seg === 'v2' && V2_SITES[sub]) return V2_SITES[sub];
  return HOST_SITES[sub] || 'page:' + sub;
}

// Pure: API の行 → 同じ key の行を足した表の行 [...key, クリック, 表示, 順位×表示]
function toRows_(apiRows, keyOf) {
  var m = {};
  var order = [];
  apiRows.forEach(function (r) {
    var key = keyOf(r.keys);
    var id = JSON.stringify(key);
    if (!m[id]) { m[id] = { key: key, c: 0, i: 0, p: 0 }; order.push(id); }
    m[id].c += r.clicks;
    m[id].i += r.impressions;
    m[id].p += r.position * r.impressions;
  });
  return order.map(function (id) {
    var v = m[id];
    return v.key.concat([v.c, v.i, Math.round(v.p * 10) / 10]);
  });
}

// Pure: 前からある行のうち from より前を残し、取り直した行を足す。日付順
function mergeRows_(oldRows, newRows, from) {
  return oldRows.filter(function (r) { return r[0] < from; }).concat(newRows)
    .sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
}

// Pure: 取り直しを始める日。1つでも空の表があれば最初から、止まっていた表があればその最後の日から
function startDate_(lasts, back, first) {
  return lasts.reduce(function (from, last) {
    if (!last) return first;
    return last < from ? last : from;
  }, back);
}

// Pure: = などで始まる言葉が式にならないようにする
function safeText_(v) {
  var s = String(v == null ? '' : v);
  return /^[=+\-@']/.test(s) ? "'" + s : s;
}

function fetchRows_(dimensions, from, to) {
  var out = [];
  for (var start = 0; ; start += ROW_LIMIT) {
    var res = UrlFetchApp.fetch('https://www.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(PROPERTY) + '/searchAnalytics/query', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      payload: JSON.stringify({ startDate: from, endDate: to, dimensions: dimensions, rowLimit: ROW_LIMIT, startRow: start }),
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) {
      throw new Error('Search Console ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 600));
    }
    var rows = JSON.parse(res.getContentText()).rows || [];
    out = out.concat(rows);
    if (rows.length < ROW_LIMIT) return out;
  }
}

function dateText_(v) {
  return v instanceof Date ? Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd') : String(v);
}

function readRows_(ss, name, width) {
  var sheet = ss.getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues().map(function (r) {
    r[0] = dateText_(r[0]);
    return r;
  });
}

function writeRows_(ss, name, header, rows) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  var before = sheet.getLastRow();
  var width = header.length;
  var textCols = width - 3;
  var out = [header].concat(rows.map(function (r) {
    return r.map(function (v, i) { return i < textCols ? safeText_(v) : v; });
  }));
  if (sheet.getMaxRows() < out.length) sheet.insertRowsAfter(sheet.getMaxRows(), out.length - sheet.getMaxRows());
  sheet.getRange(1, 1, out.length, textCols).setNumberFormat('@');
  sheet.getRange(1, 1, out.length, width).setValues(out);
  if (before > out.length) sheet.getRange(out.length + 1, 1, before - out.length, width).clearContent();
}

// full が true の時は最初の日から全部取り直す（トリガーからは event が渡るので、=== true で見る）
function updateSearch(full) {
  var lock = LockService.getScriptLock();
  lock.waitLock(60000);
  try {
    var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    var oldTotal = readRows_(ss, TOTAL_SHEET, 4);
    var oldSite = readRows_(ss, SITE_SHEET, 5);
    var oldQuery = readRows_(ss, QUERY_SHEET, 6);
    var today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    var back = Utilities.formatDate(new Date(Date.now() - REFETCH_DAYS * 86400000), 'Asia/Tokyo', 'yyyy-MM-dd');
    // 書く途中で止まると表ごとに進み方がずれるので、3つとも見て一番おくれた所から取り直す
    var from = full === true ? FIRST_DATE : startDate_([oldTotal, oldSite, oldQuery].map(function (rows) {
      return rows.length ? rows[rows.length - 1][0] : '';
    }), back, FIRST_DATE);

    // 4つとも取れてから書く（途中で失敗した時に、半分だけ新しい表を残さない）
    var total = toRows_(fetchRows_(['date'], from, today), function (k) { return [k[0]]; });
    var site = toRows_(fetchRows_(['date', 'page'], from, today), function (k) { return [k[0], siteOfUrl_(k[1])]; });
    var qAll = toRows_(fetchRows_(['date', 'query'], from, today), function (k) { return [k[0], '*', k[1]]; });
    var qSite = toRows_(fetchRows_(['date', 'page', 'query'], from, today), function (k) { return [k[0], siteOfUrl_(k[1]), k[2]]; });

    var totalRows = mergeRows_(oldTotal, total, from);
    writeRows_(ss, TOTAL_SHEET, ['date', 'clicks', 'impressions', 'posWeighted'], totalRows);
    writeRows_(ss, SITE_SHEET, ['date', 'siteId', 'clicks', 'impressions', 'posWeighted'], mergeRows_(oldSite, site, from));
    writeRows_(ss, QUERY_SHEET, ['date', 'siteId', 'query', 'clicks', 'impressions', 'posWeighted'], mergeRows_(oldQuery, qAll.concat(qSite), from));
    return { days: totalRows.length, last: totalRows.length ? totalRows[totalRows.length - 1][0] : '', clicks: totalRows.reduce(function (t, r) { return t + Number(r[1]); }, 0), sites: site.length, queries: qAll.length + qSite.length };
  } finally {
    lock.releaseLock();
  }
}

// トリガーは作った時の版に固定される。版を上げたらウェブアプリを一度開き、作り直して新しい版にする
function resetTrigger_() {
  var old = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'updateSearch'; });
  ScriptApp.newTrigger('updateSearch').timeBased().everyDays(1).atHour(3).create();
  old.forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

// 住所の後ろに ?full=1 を付けて開くと、最初の日から全部取り直す
function doGet(e) {
  var text;
  try {
    var r = updateSearch(!!(e && e.parameter && e.parameter.full === '1'));
    resetTrigger_();
    text = 'できました。\n' + r.last + ' までの ' + r.days + '日分（検索から来た ' + r.clicks + '回）を入れました。\nこれからは毎晩3時ごろに自動で入ります。この画面は閉じて大丈夫です。';
  } catch (err) {
    text = 'うまくいきませんでした。この画面の文をClaudeに見せてください。\n\n' + (err && err.message ? err.message : err);
  }
  return HtmlService.createHtmlOutput('<pre style="font:16px/1.8 sans-serif;white-space:pre-wrap;padding:16px">' +
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</pre>')
    .setTitle('検索の数字を集める').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { siteOfUrl_: siteOfUrl_, toRows_: toRows_, mergeRows_: mergeRows_, startDate_: startDate_, safeText_: safeText_, HOST_SITES: HOST_SITES, PATH_SITES: PATH_SITES, V2_SITES: V2_SITES };
}
