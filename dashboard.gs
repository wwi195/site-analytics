var SPREADSHEET_ID = 'PUT_YOUR_SPREADSHEET_ID_HERE'; // collector.gs と同じスプレッドシートID
var RAW_SHEET_NAME = 'raw';
var DAILY_SHEET_NAME = 'daily';
var RAW_RETENTION_DAYS = 90;
var BACKFILL_DAYS = 60;

function doGet(e) {
  return HtmlService.createHtmlOutputFromFile('dashboard')
    .setTitle('Site Analytics')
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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { countStatsForDate_: countStatsForDate_, toDeleteRuns_: toDeleteRuns_ };
}
