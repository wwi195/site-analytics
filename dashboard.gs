var SPREADSHEET_ID = 'PUT_YOUR_SPREADSHEET_ID_HERE'; // collector.gs と同じスプレッドシートID
var RAW_SHEET_NAME = 'raw';
var DAILY_SHEET_NAME = 'daily';
var RAW_RETENTION_DAYS = 35; // 日別PV/UU（daily）と流入元（ref_daily）は毎晩まとめるので、生データは短くてよい
var BACKFILL_DAYS = 60;

function doGet(e) {
  return HtmlService.createHtmlOutputFromFile('dashboard')
    .setTitle('アクセス解析')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function setup() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var raw = ss.getSheetByName(RAW_SHEET_NAME) || ss.insertSheet(RAW_SHEET_NAME);
  if (raw.getLastRow() === 0) {
    raw.appendRow(['date', 'timestamp', 'siteId', 'path', 'referrer', 'ua', 'screenWidth', 'isUU']);
  }
  raw.getRange('A:A').setNumberFormat('@');
  var daily = ss.getSheetByName(DAILY_SHEET_NAME) || ss.insertSheet(DAILY_SHEET_NAME);
  if (daily.getLastRow() === 0) {
    daily.appendRow(['date', 'siteId', 'pv', 'uu']);
  }
  daily.getRange('A:A').setNumberFormat('@');
}

function createDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'aggregateDaily') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('aggregateDaily').timeBased().everyDays(1).atHour(2).create();
}

function formatDate_(d) {
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

// Sheets silently coerces date-looking strings written via the API into
// Date cells even under a '@' (plain text) number format, so any 'date'
// column value read back may be a Date instead of the 'yyyy-MM-dd' string
// that was written. Normalize before comparing.
// Utilities.formatDate is slow (~1ms) and the raw sheet has tens of thousands
// of date cells that share only a few distinct values, so cache per timestamp.
var formattedDateCache_ = {};
function normalizeDate_(value) {
  if (!(value instanceof Date)) return String(value);
  var key = value.getTime();
  if (!(key in formattedDateCache_)) formattedDateCache_[key] = formatDate_(value);
  return formattedDateCache_[key];
}

// Reads only the named columns (header row 1) as arrays of values.
// The raw sheet grows by ~500 rows a day, so reading whole rows
// (8 columns incl. long UA strings) made every call take 30-70 seconds.
function readColumns_(sheet, names) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  var out = {};
  if (lastRow < 2 || lastCol < 1) {
    names.forEach(function (name) { out[name] = []; });
    return out;
  }
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  names.forEach(function (name) {
    var col = headers.indexOf(name);
    if (col === -1) {
      out[name] = [];
      return;
    }
    out[name] = sheet.getRange(2, col + 1, lastRow - 1, 1).getValues().map(function (r) {
      return name === 'date' ? normalizeDate_(r[0]) : r[0];
    });
  });
  return out;
}

// Pure: counts pv/uu per siteId for one date. Columns are parallel arrays.
function countStatsForDate_(cols, targetDate) {
  var stats = {};
  for (var i = 0; i < cols.date.length; i++) {
    if (cols.date[i] !== targetDate) continue;
    var siteId = cols.siteId[i];
    if (!stats[siteId]) stats[siteId] = { pv: 0, uu: 0 };
    stats[siteId].pv += 1;
    if (Number(cols.isUU[i]) === 1) stats[siteId].uu += 1;
  }
  return stats;
}

function aggregateDaily() {
  var yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  aggregateForDate_(formatDate_(yesterday));
  // 流入元を日ごとにまとめて ref_daily に保存（ダッシュボードはこれを読む）。rawを消す前に
  try {
    updateRefDaily_(false);
  } catch (err) {
    Logger.log(err);
  }
  // 月別タブの更新。失敗しても日別集計・rawの整理は続ける。rawを消す前に流入元を数える
  try {
    aggregateMonthly();
  } catch (err) {
    Logger.log(err);
  }
  deleteOldRawRows_(SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RAW_SHEET_NAME));
}

// Re-aggregates the last BACKFILL_DAYS days (yesterday and before).
// Safe to run any time: existing daily rows are overwritten, not duplicated.
function backfillRecentDays() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var rawCols = readColumns_(ss.getSheetByName(RAW_SHEET_NAME), ['date', 'siteId', 'isUU']);
  for (var d = BACKFILL_DAYS; d >= 1; d--) {
    var day = new Date();
    day.setDate(day.getDate() - d);
    aggregateForDate_(formatDate_(day), rawCols);
  }
}

// Aggregates a single yyyy-MM-dd date from raw into daily. Used by the daily
// trigger (aggregateDaily, always "yesterday") and by backfillRecentDays.
function aggregateForDate_(targetDate, rawColsOpt) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var dailySheet = ss.getSheetByName(DAILY_SHEET_NAME);
  var rawCols = rawColsOpt || readColumns_(ss.getSheetByName(RAW_SHEET_NAME), ['date', 'siteId', 'isUU']);
  var stats = countStatsForDate_(rawCols, targetDate);

  var dailyValues = dailySheet.getDataRange().getValues();
  var dailyHeaders = dailyValues[0];
  var dateCol = dailyHeaders.indexOf('date');
  var siteCol = dailyHeaders.indexOf('siteId');
  var pvCol = dailyHeaders.indexOf('pv');
  var uuCol = dailyHeaders.indexOf('uu');

  var newRows = [];
  Object.keys(stats).forEach(function (siteId) {
    var existingRowIndex = -1;
    for (var i = 1; i < dailyValues.length; i++) {
      if (normalizeDate_(dailyValues[i][dateCol]) === targetDate && dailyValues[i][siteCol] === siteId) {
        existingRowIndex = i;
        break;
      }
    }
    var pv = stats[siteId].pv;
    var uu = stats[siteId].uu;
    if (existingRowIndex === -1) {
      newRows.push([targetDate, siteId, pv, uu]);
    } else if (dailyValues[existingRowIndex][pvCol] !== pv || dailyValues[existingRowIndex][uuCol] !== uu) {
      dailySheet.getRange(existingRowIndex + 1, pvCol + 1).setValue(pv);
      dailySheet.getRange(existingRowIndex + 1, uuCol + 1).setValue(uu);
    }
  });
  if (newRows.length > 0) {
    var start = dailySheet.getLastRow() + 1;
    dailySheet.getRange(start, 1, newRows.length, 1).setNumberFormat('@');
    dailySheet.getRange(start, 1, newRows.length, 4).setValues(newRows);
  }
}

// Pure: turns sorted 1-based row numbers into [startRow, count] runs, last run first,
// so deleting in that order never shifts a run that is still pending.
function toDeleteRuns_(rowNumbers) {
  var runs = [];
  for (var i = 0; i < rowNumbers.length; i++) {
    var last = runs[runs.length - 1];
    if (last && last[0] + last[1] === rowNumbers[i]) {
      last[1] += 1;
    } else {
      runs.push([rowNumbers[i], 1]);
    }
  }
  return runs.reverse();
}

function deleteOldRawRows_(rawSheet) {
  var cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - RAW_RETENTION_DAYS);
  var cutoffStr = formatDate_(cutoff);

  var dates = readColumns_(rawSheet, ['date']).date;
  var rowsToDelete = [];
  for (var i = 0; i < dates.length; i++) {
    if (dates[i] < cutoffStr) rowsToDelete.push(i + 2);
  }
  toDeleteRuns_(rowsToDelete).forEach(function (run) {
    rawSheet.deleteRows(run[0], run[1]);
  });
}

function getSiteList() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var seen = {};
  readColumns_(ss.getSheetByName(DAILY_SHEET_NAME), ['siteId']).siteId.forEach(function (id) {
    if (id) seen[id] = true;
  });
  readColumns_(ss.getSheetByName(RAW_SHEET_NAME), ['siteId']).siteId.forEach(function (id) {
    if (id) seen[id] = true;
  });
  return Object.keys(seen).sort();
}

function getDashboardData(siteId) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var daily = readColumns_(ss.getSheetByName(DAILY_SHEET_NAME), ['date', 'siteId', 'pv', 'uu']);
  var cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 30);
  var cutoffStr = formatDate_(cutoff);

  var rows = [];
  for (var i = 0; i < daily.date.length; i++) {
    if (daily.siteId[i] === siteId && daily.date[i] >= cutoffStr) {
      rows.push({ date: daily.date[i], pv: Number(daily.pv[i]), uu: Number(daily.uu[i]) });
    }
  }
  return rows.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
}

function getTodayStats(siteId) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var raw = readColumns_(ss.getSheetByName(RAW_SHEET_NAME), ['date', 'siteId', 'isUU']);
  var today = formatDate_(new Date());
  var stats = countStatsForDate_(raw, today)[siteId] || { pv: 0, uu: 0 };
  return { date: today, pv: stats.pv, uu: stats.uu };
}

// ===== 月別集計（monthly / monthly_by_site / referrer タブ） =====
// 対象はパチンコ・スロットのシミュレーターだけ。raw・daily は読むだけで書き換えない。
// aggregateDaily（毎日2時のトリガー）の中から呼ぶので、新しいデータが入ると毎日更新される。
var MONTHLY_SHEET_NAME = 'monthly';
var MONTHLY_BY_SITE_SHEET_NAME = 'monthly_by_site';
var REFERRER_SHEET_NAME = 'referrer';
var SLOT_SIM_IDS = ['juggler-simulator', 'okidoki-simulator', 'million-god-simulator'];
var REFERRER_CATEGORIES = ['note', 'X', '検索', '直接', 'サイト内', 'その他'];

function isSimSite_(siteId) {
  var id = String(siteId || '');
  return id.indexOf('pachinko-simulator-') === 0 || SLOT_SIM_IDS.indexOf(id) !== -1;
}

// Pure: referrer URL → 流入元の区分
function classifyReferrer_(referrer) {
  var ref = String(referrer == null ? '' : referrer).replace(/^'/, '').trim();
  if (!ref) return '直接';
  var m = ref.match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#:]+)/i);
  var host = (m ? m[1] : ref).toLowerCase();
  var is = function (domain) { return host === domain || host.slice(-(domain.length + 1)) === '.' + domain; };
  if (is('note.com')) return 'note';
  if (is('t.co') || is('x.com') || is('twitter.com')) return 'X';
  if (/(^|\.)(google|yahoo|bing)\./.test(host)) return '検索';
  if (is('github.io') || is('pachi-fukabori.com')) return 'サイト内';
  return 'その他';
}

// Pure: daily の列 → 月別合計と月×機種
function buildMonthly_(daily) {
  var total = {};
  var bySite = {};
  for (var i = 0; i < daily.date.length; i++) {
    var siteId = daily.siteId[i];
    var date = String(daily.date[i] || '');
    if (!isSimSite_(siteId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    var month = date.slice(0, 7);
    var pv = Number(daily.pv[i]) || 0;
    var uu = Number(daily.uu[i]) || 0;
    if (!total[month]) total[month] = { pv: 0, uu: 0, days: {} };
    total[month].pv += pv;
    total[month].uu += uu;
    total[month].days[date] = true;
    if (!bySite[siteId]) bySite[siteId] = {};
    if (!bySite[siteId][month]) bySite[siteId][month] = { pv: 0, uu: 0 };
    bySite[siteId][month].pv += pv;
    bySite[siteId][month].uu += uu;
  }
  return { total: total, bySite: bySite, months: Object.keys(total).sort() };
}

// Pure: raw の列 → 月別の流入元件数（シミュレーターだけ）
function buildReferrer_(raw) {
  var out = {};
  for (var i = 0; i < raw.date.length; i++) {
    if (!isSimSite_(raw.siteId[i])) continue;
    var date = String(raw.date[i] || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    var month = date.slice(0, 7);
    if (!out[month]) {
      out[month] = { from: date, to: date, total: 0, counts: {} };
      REFERRER_CATEGORIES.forEach(function (c) { out[month].counts[c] = 0; });
    }
    var row = out[month];
    if (date < row.from) row.from = date;
    if (date > row.to) row.to = date;
    row.counts[classifyReferrer_(raw.referrer[i])] += 1;
    row.total += 1;
  }
  return out;
}

function writeTable_(ss, name, rows) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clearContents();
  var width = rows.reduce(function (w, r) { return Math.max(w, r.length); }, 0);
  var padded = rows.map(function (r) { while (r.length < width) r.push(''); return r; });
  sheet.getRange(1, 1, padded.length, width).setNumberFormat('@').setValues(padded);
  sheet.getRange(1, 1, 1, width).setFontWeight('bold');
  sheet.setFrozenRows(1);
  return sheet;
}

function pct_(n, total) {
  return total ? (Math.round(n / total * 1000) / 10) + '%' : '-';
}

function aggregateMonthly() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var daily = readColumns_(ss.getSheetByName(DAILY_SHEET_NAME), ['date', 'siteId', 'pv', 'uu']);
  var m = buildMonthly_(daily);
  var updated = '更新 ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');

  // 1. monthly：月ごとの合計
  var monthlyRows = [['月', 'PV', 'UU（日別UUの合計）', '集計日数', '1日平均PV', '※dailyシートから集計。今月は昨日まで。' + updated]];
  m.months.forEach(function (month) {
    var t = m.total[month];
    var days = Object.keys(t.days).length;
    monthlyRows.push([month, t.pv, t.uu, days, Math.round(t.pv / days)]);
  });
  writeTable_(ss, MONTHLY_SHEET_NAME, monthlyRows);

  // 2. monthly_by_site：月×機種。列は新しい月から、行は最新の月のPVが多い順
  var monthsDesc = m.months.slice().reverse();
  var latest = monthsDesc[0];
  var header = ['機種（siteId）'];
  monthsDesc.forEach(function (month) { header.push(month + ' PV', month + ' UU'); });
  var sites = Object.keys(m.bySite).sort(function (a, b) {
    var pa = (m.bySite[a][latest] || {}).pv || 0;
    var pb = (m.bySite[b][latest] || {}).pv || 0;
    return pb - pa || (a < b ? -1 : 1);
  });
  var siteRows = [header];
  sites.forEach(function (siteId) {
    var row = [siteId];
    monthsDesc.forEach(function (month) {
      var v = m.bySite[siteId][month];
      row.push(v ? v.pv : 0, v ? v.uu : 0);
    });
    siteRows.push(row);
  });
  writeTable_(ss, MONTHLY_BY_SITE_SHEET_NAME, siteRows);

  // 3. referrer：月ごとの流入元。raw は35日で消えるので、
  //    すでに書いた月は、raw に残っている期間が前回より短くなったら書き換えない
  var raw = readColumns_(ss.getSheetByName(RAW_SHEET_NAME), ['date', 'siteId', 'referrer']);
  var ref = buildReferrer_(raw);
  var refSheet = ss.getSheetByName(REFERRER_SHEET_NAME);
  var kept = {};
  if (refSheet && refSheet.getLastRow() > 1) {
    refSheet.getRange(2, 1, refSheet.getLastRow() - 1, refSheet.getLastColumn()).getDisplayValues().forEach(function (r) {
      if (/^\d{4}-\d{2}$/.test(r[0])) kept[r[0]] = r;
    });
  }
  var refHeader = ['月', '集計期間（raw）'].concat(REFERRER_CATEGORIES, ['合計'], REFERRER_CATEGORIES.map(function (c) { return c + ' %'; }));
  var refRows = {};
  Object.keys(kept).forEach(function (month) { refRows[month] = kept[month]; });
  Object.keys(ref).forEach(function (month) {
    var r = ref[month];
    var old = kept[month];
    var oldFrom = old ? String(old[1]).split('〜')[0] : null;
    if (old && oldFrom < r.from) return; // raw から一部消えた月は前回の値を残す
    var row = [month, r.from + '〜' + r.to];
    REFERRER_CATEGORIES.forEach(function (c) { row.push(r.counts[c]); });
    row.push(r.total);
    REFERRER_CATEGORIES.forEach(function (c) { row.push(pct_(r.counts[c], r.total)); });
    refRows[month] = row;
  });
  var refOut = [refHeader.concat(['※rawシートから集計（rawは35日で消える。消える前の月の値は残す）。サイト内＝github.io・pachi-fukabori.com の別ページから。' + updated])];
  Object.keys(refRows).sort().forEach(function (month) { refOut.push(refRows[month]); });
  writeTable_(ss, REFERRER_SHEET_NAME, refOut);
}

// ===== スマホ用ダッシュボード（dashboard.html）が1回で読むデータ =====
var EVENTS_SHEET_NAME = 'events';

// Pure: 流入元を細かめに分ける（ダッシュボード表示用。referrer シートの区分はそのまま）
function classifyReferrerDetail_(referrer) {
  var ref = String(referrer == null ? '' : referrer).replace(/^'/, '').trim();
  var m = ref.match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#:]+)/i);
  var host = (m ? m[1] : ref).toLowerCase();
  var is = function (domain) { return host === domain || host.slice(-(domain.length + 1)) === '.' + domain; };
  if (ref && (is('youtube.com') || is('youtu.be'))) return 'YouTube';
  if (ref && is('instagram.com')) return 'インスタ';
  return classifyReferrer_(ref);
}

// Pure: raw の列 → { pv: {date: {site: {pv, uu}}}, ref: {date: {site: {区分: 件数}}} }
function buildRawSummary_(raw, dates) {
  var want = {};
  (dates || []).forEach(function (d) { want[d] = true; });
  var pv = {};
  var ref = {};
  for (var i = 0; i < raw.date.length; i++) {
    var date = String(raw.date[i] || '');
    var site = raw.siteId[i];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !site) continue;
    if (want[date]) {
      if (!pv[date]) pv[date] = {};
      if (!pv[date][site]) pv[date][site] = { pv: 0, uu: 0 };
      pv[date][site].pv += 1;
      if (Number(raw.isUU[i]) === 1) pv[date][site].uu += 1;
    }
    var c = classifyReferrerDetail_(raw.referrer[i]);
    if (!ref[date]) ref[date] = {};
    if (!ref[date][site]) ref[date][site] = {};
    ref[date][site][c] = (ref[date][site][c] || 0) + 1;
  }
  return { pv: pv, ref: ref };
}

// Pure: events の列 → {date: {site: {method: 件数}}}（共有だけ）
function buildShares_(ev) {
  var out = {};
  for (var i = 0; i < ev.date.length; i++) {
    if (ev.event[i] !== 'share') continue;
    var date = String(ev.date[i] || '');
    var site = ev.siteId[i];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !site) continue;
    var method = String(ev.method[i] || 'other');
    if (!out[date]) out[date] = {};
    if (!out[date][site]) out[date][site] = {};
    out[date][site][method] = (out[date][site][method] || 0) + 1;
  }
  return out;
}

// Pure: events の列 → {date: {site: {機種: [押した回数, 使った人]}}}（理論値の「終了して記録をコピー」だけ）
function buildCopies_(ev) {
  var out = {};
  for (var i = 0; i < ev.date.length; i++) {
    var first = ev.event[i] === 'copy1';
    if (!first && ev.event[i] !== 'copy') continue;
    var date = String(ev.date[i] || '');
    var site = ev.siteId[i];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !site) continue;
    var machine = String(ev.method[i] || 'other').replace(/^'/, '');
    if (!out[date]) out[date] = {};
    if (!out[date][site]) out[date][site] = {};
    var v = out[date][site][machine] || (out[date][site][machine] = [0, 0]);
    v[0] += 1;
    if (first) v[1] += 1;
  }
  return out;
}

// ===== 流入元の日別まとめ（ref_daily：date, siteId, category, count） =====
var REF_DAILY_SHEET_NAME = 'ref_daily';

// raw の末尾から、minDate 以降の行だけを読む（raw は日付順に追記される）
var RECENT_CHUNK = 3000;
function readRecentRaw_(sheet, names, minDate) {
  var lastRow = sheet.getLastRow();
  var out = {};
  names.forEach(function (n) { out[n] = []; });
  if (lastRow < 2) return out;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var dateCol = headers.indexOf('date') + 1;
  var start = lastRow + 1;
  while (start > 2) {
    var from = Math.max(2, start - RECENT_CHUNK);
    var first = normalizeDate_(sheet.getRange(from, dateCol).getValue());
    start = from;
    if (first < minDate) break;
  }
  var count = lastRow - start + 1;
  names.forEach(function (name) {
    var col = headers.indexOf(name);
    if (col === -1) return;
    out[name] = sheet.getRange(start, col + 1, count, 1).getValues().map(function (r) {
      return name === 'date' ? normalizeDate_(r[0]) : r[0];
    });
  });
  return out;
}

function readRefDailyRows_(ss) {
  var sheet = ss.getSheetByName(REF_DAILY_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues().map(function (r) {
    return [normalizeDate_(r[0]), String(r[1]), String(r[2]), Number(r[3]) || 0];
  });
}

// Pure: ref_daily の行 → {date: {site: {区分: 件数}}}
function refRowsToMap_(rows) {
  var out = {};
  rows.forEach(function (r) {
    var date = r[0], site = r[1], cat = r[2];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !site) return;
    if (!out[date]) out[date] = {};
    if (!out[date][site]) out[date][site] = {};
    out[date][site][cat] = (out[date][site][cat] || 0) + r[3];
  });
  return out;
}

// Pure: 既存の行から dates の日を除き、ref（buildRawSummary_ の .ref）のその日を足す。日付・機種・区分の順
function mergeRefDaily_(rows, dates, ref) {
  var drop = {};
  dates.forEach(function (d) { drop[d] = true; });
  var out = rows.filter(function (r) { return !drop[r[0]]; });
  dates.forEach(function (d) {
    var day = ref[d] || {};
    Object.keys(day).forEach(function (site) {
      Object.keys(day[site]).forEach(function (cat) { out.push([d, site, cat, day[site][cat]]); });
    });
  });
  return out.sort(function (a, b) {
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;
  });
}

// Pure: 書き直す日 = 昨日（毎回）＋ raw にあって ref_daily にまだ無い完了日。all なら raw にある完了日すべて
function refDatesToWrite_(rawDates, savedDates, today, yesterday, all) {
  var saved = {};
  savedDates.forEach(function (d) { saved[d] = true; });
  var want = {};
  rawDates.forEach(function (d) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d >= today) return;
    if (all || d === yesterday || !saved[d]) want[d] = true;
  });
  return Object.keys(want).sort();
}

function updateRefDaily_(all) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var raw = readColumns_(ss.getSheetByName(RAW_SHEET_NAME), ['date', 'siteId', 'referrer', 'isUU']);
  var now = new Date();
  var y = new Date(now.getTime());
  y.setDate(y.getDate() - 1);
  var rows = readRefDailyRows_(ss);
  var uniqRaw = {};
  raw.date.forEach(function (d) { uniqRaw[d] = true; });
  var dates = refDatesToWrite_(Object.keys(uniqRaw), rows.map(function (r) { return r[0]; }), formatDate_(now), formatDate_(y), all);
  if (!dates.length) return 0;
  var merged = mergeRefDaily_(rows, dates, buildRawSummary_(raw, []).ref);
  var sheet = ss.getSheetByName(REF_DAILY_SHEET_NAME) || ss.insertSheet(REF_DAILY_SHEET_NAME);
  sheet.clearContents();
  var out = [['date', 'siteId', 'category', 'count']].concat(merged);
  sheet.getRange(1, 1, out.length, 1).setNumberFormat('@');
  sheet.getRange(1, 1, out.length, 4).setValues(out);
  return dates.length;
}

// 一度だけ手で実行：raw に残っている全日の流入元を ref_daily に書く（rawを短くする前に）
function backfillRefDaily() {
  Logger.log('ref_daily: ' + updateRefDaily_(true) + ' days');
}

// ===== Google検索（search.gs が毎晩書く表を読むだけ） =====
var SEARCH_QUERY_DAYS = 92; // 言葉は行が多いので、画面へ送るのはこの日数ぶん

// Pure: 表の行 → [日付, 文字の列..., クリック, 表示, 順位×表示]。日付でない行・minDate より前は除く
function cleanSearchRows_(rows, textCols, minDate) {
  return rows.map(function (r) {
    return r.map(function (v, i) {
      if (i === 0) return normalizeDate_(v);
      return i < textCols ? String(v).replace(/^'/, '') : Number(v) || 0;
    });
  }).filter(function (r) { return /^\d{4}-\d{2}-\d{2}$/.test(r[0]) && (!minDate || r[0] >= minDate); });
}

function readSearch_(ss, today) {
  var read = function (name, width, textCols, minDate) {
    var sheet = ss.getSheetByName(name);
    if (!sheet || sheet.getLastRow() < 2) return [];
    return cleanSearchRows_(sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues(), textCols, minDate);
  };
  var p = today.split('-');
  var queryFrom = formatDate_(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - SEARCH_QUERY_DAYS));
  return { queryFrom: queryFrom, total: read('search_total', 4, 1), site: read('search_site', 5, 2), query: read('search_query', 6, 3, queryFrom) };
}

function getDashboard() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var tz = Session.getScriptTimeZone();
  var now = new Date();
  var today = formatDate_(now);
  var y = new Date(now.getTime());
  y.setDate(y.getDate() - 1);
  var yesterday = formatDate_(y);

  var dailyCols = readColumns_(ss.getSheetByName(DAILY_SHEET_NAME), ['date', 'siteId', 'pv', 'uu']);
  var daily = {};
  for (var i = 0; i < dailyCols.date.length; i++) {
    var d = String(dailyCols.date[i] || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !dailyCols.siteId[i]) continue;
    if (!daily[d]) daily[d] = {};
    daily[d][dailyCols.siteId[i]] = { pv: Number(dailyCols.pv[i]) || 0, uu: Number(dailyCols.uu[i]) || 0 };
  }

  // 流入元は ref_daily（毎晩まとめたもの）から
  var ref = refRowsToMap_(readRefDailyRows_(ss));

  // 今日と、まだ毎晩の集計が終わっていない昨日だけ、raw の末尾（新しい行）から数える
  var live = [today];
  if (!daily[yesterday] || !ref[yesterday]) live.push(yesterday);
  var raw = readRecentRaw_(ss.getSheetByName(RAW_SHEET_NAME), ['date', 'siteId', 'referrer', 'isUU'], live[live.length - 1]);
  var sum = buildRawSummary_(raw, live);
  live.forEach(function (d) {
    daily[d] = sum.pv[d] || {};
    ref[d] = sum.ref[d] || {};
  });

  var evSheet = ss.getSheetByName(EVENTS_SHEET_NAME);
  var events = evSheet ? readColumns_(evSheet, ['date', 'siteId', 'event', 'method']) : { date: [] };
  var shares = buildShares_(events);
  var copies = buildCopies_(events);

  // 検索の数字が読めなくても、ほかの解析は今まで通り出す
  var search = null;
  try {
    search = readSearch_(ss, today);
  } catch (err) {
    Logger.log(err);
  }

  return {
    today: today,
    search: search,
    updated: Utilities.formatDate(now, tz, 'M/d HH:mm'),
    daily: daily,
    ref: ref,
    shares: shares,
    copies: copies
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    buildCopies_: buildCopies_,
    cleanSearchRows_: cleanSearchRows_,
    countStatsForDate_: countStatsForDate_, toDeleteRuns_: toDeleteRuns_,
    isSimSite_: isSimSite_, classifyReferrer_: classifyReferrer_,
    buildMonthly_: buildMonthly_, buildReferrer_: buildReferrer_,
    classifyReferrerDetail_: classifyReferrerDetail_, buildRawSummary_: buildRawSummary_, buildShares_: buildShares_,
    refRowsToMap_: refRowsToMap_, mergeRefDaily_: mergeRefDaily_, refDatesToWrite_: refDatesToWrite_
  };
}
