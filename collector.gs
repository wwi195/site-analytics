var SPREADSHEET_ID = 'PUT_YOUR_SPREADSHEET_ID_HERE'; // dashboard.gs と同じスプレッドシートID
var ALLOWED_SITE_IDS = [
  'portfolio',
  'kenzai-note',
  'pachinko-simulator-ghoul',
  'pachinko-simulator-ghouldeka',
  'pachinko-simulator-ghouldeka-rush',
  'pachinko-simulator-ghoul-idle',
  'pachinko-simulator-ghoul-rush',
  'pachinko-simulator-garo',
  'juggler-simulator',
  'okidoki-simulator',
  'million-god-simulator',
  'pachinko-simulator-sao',
  'pachinko-simulator-sao-phantom',
  'pachinko-simulator-boukyousei',
  'pachinko-simulator-bancho99',
  'pachinko-simulator-rezero2',
  'pachinko-simulator-lycoris',
  'pachinko-simulator-juoh',
  'pachinko-simulator-kishin2',
  'pachinko-simulator-youkaiwatch',
  'pachinko-simulator-hagane',
  'pachinko-simulator-karakuri',
  'pachinko-simulator-ring',
  'pachinko-simulator-ghoul-chodeka',
  'pachinko-simulator-index3',
  'pachinko-mind-check',
  'pachinko-simulator-megami',
  'pachinko-simulator-princess',
  'pachinko-simulator-shanfro',
  'pachinko-simulator-gundamseed',
  'pachinko-simulator-kinniku',
  'pachinko-simulator-oumi5sp',
  'pachinko-simulator-oumi5sp-v2',
  'pachinko-simulator-rezero2-v2',
  'pachinko-simulator-kishin2-v2',
  'pachinko-simulator-sao-v2',
  'pachinko-simulator-eva15',
  'pachinko-simulator-eva17',
  'pachinko-simulator-eva319red',
  'pachinko-simulator-okikai5',
  'pachinko-simulator-garo12',
  'pachinko-simulator-pboukyousei',
  'pachinko-simulator-tonara',
  'pachi-analysis',
  'pachi-ghouldeka-analysis',
  'pachi-fukabori-top',
  'pachi-hantei',
  'pachi-riron',
  'asobiba-gacha',
  'diet-psychology-simulator',
  'kanda-dump-site',
  'keiba-jockey-simulator',
  'keiba-jockey-simulator2',
  'health-calendar',
  'matsuri-navi'
];
var BOT_UA_PATTERN = /bot|crawler|spider/i;
var RAW_SHEET_NAME = 'raw';
var EVENTS_SHEET_NAME = 'events'; // 共有ボタンなどの操作（PVとは別のシートに入れる）
var ALLOWED_EVENTS = ['share', 'copy', 'copy1']; // copy＝理論値の「終了して記録をコピー」。copy1＝その端末で、その日の1回目
var ALLOWED_METHODS = ['menu', 'x', 'line', 'save'];

function sanitizeForSheet_(value) {
  var str = String(value == null ? '' : value);
  if (/^[=+\-@]/.test(str)) {
    return "'" + str;
  }
  return str;
}

// 共有はボタンの種類（決まった物だけ）、コピーは機種名（機種を足しても、ここは直さなくてよい）
function eventMethod_(event, method) {
  if (event === 'share') return ALLOWED_METHODS.indexOf(method) === -1 ? 'other' : method;
  return sanitizeForSheet_(String(method == null ? '' : method).replace(/[\x00-\x1f]/g, '').trim().slice(0, 40)) || 'other';
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return ContentService.createTextOutput('ok');
  }

  if (!body || ALLOWED_SITE_IDS.indexOf(body.siteId) === -1) {
    return ContentService.createTextOutput('ok');
  }

  if (BOT_UA_PATTERN.test(body.ua || '')) {
    return ContentService.createTextOutput('ok');
  }

  var lock = LockService.getScriptLock();
  var acquired = false;
  try {
    acquired = lock.tryLock(3000);
  } catch (err) {
    acquired = false;
  }

  if (!acquired) {
    return ContentService.createTextOutput('ok');
  }

  try {
    var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    if (body.type === 'event') {
      // 操作の記録。raw（PV）には入れない
      if (ALLOWED_EVENTS.indexOf(body.event) === -1) return ContentService.createTextOutput('ok');
      var ev = ss.getSheetByName(EVENTS_SHEET_NAME);
      if (!ev) {
        ev = ss.insertSheet(EVENTS_SHEET_NAME);
        ev.appendRow(['date', 'timestamp', 'siteId', 'event', 'method', 'path']);
        ev.getRange('A:A').setNumberFormat('@');
      }
      ev.appendRow([
        sanitizeForSheet_(body.date || ''),
        sanitizeForSheet_(body.timestamp || ''),
        body.siteId,
        body.event,
        eventMethod_(body.event, body.method),
        sanitizeForSheet_(String(body.path || '').slice(0, 200))
      ]);
      return ContentService.createTextOutput('ok');
    }
    var sheet = ss.getSheetByName(RAW_SHEET_NAME);
    sheet.appendRow([
      sanitizeForSheet_(body.date || ''),
      sanitizeForSheet_(body.timestamp || ''),
      body.siteId || '',
      sanitizeForSheet_(body.path || ''),
      sanitizeForSheet_(body.referrer || ''),
      sanitizeForSheet_(body.ua || ''),
      Number(body.screenWidth) || 0,
      body.isUU ? 1 : 0
    ]);
  } catch (err) {
    Logger.log(err); // visible in GAS Executions log for debugging; never surfaces to the HTTP caller
  } finally {
    lock.releaseLock();
  }

  return ContentService.createTextOutput('ok');
}
