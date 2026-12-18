(function () {
  'use strict';

  var ENDPOINT = 'https://script.google.com/macros/s/AKfycbyJ4LB0sFqcco6XyunfmAcOH8z-7-ShJptTw30XTceZVTR2r8PX03-yCimWTFSxuUbK/exec';
  var BOT_UA_PATTERN = /bot|crawler|spider/i;

  function isLocalHost(hostname) {
    return hostname === 'localhost' || hostname === '127.0.0.1';
  }

  function isBotUA(ua) {
    return BOT_UA_PATTERN.test(ua || '');
  }

  function formatLocalDate(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, '0');
    var d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function buildUUKey(siteId, dateStr) {
    return 'sa_uu_' + siteId + '_' + dateStr;
  }

  function checkAndMarkUU(siteId, dateStr, storage) {
    var key = buildUUKey(siteId, dateStr);
    try {
      if (storage.getItem(key)) {
        return false;
      }
      storage.setItem(key, '1');
      return true;
    } catch (e) {
      return true;
    }
  }

  // 旧URL（github.io）の転送ページが、本来の参照元を ?sa_ref= で渡してくる。
  // あればそれを使う（空なら直接アクセス）。無ければ document.referrer。
  function originalReferrer(search, docReferrer) {
    var m = /[?&]sa_ref=([^&#]*)/.exec(search || '');
    if (!m) return docReferrer;
    try { return decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) { return ''; }
  }

  function stripRefParam(loc, hist) {
    try {
      if (!/[?&]sa_ref=/.test(loc.search)) return;
      var q = loc.search.replace(/^\?/, '').split('&').filter(function (kv) { return kv.indexOf('sa_ref=') !== 0; }).join('&');
      hist.replaceState(hist.state, '', loc.pathname + (q ? '?' + q : '') + loc.hash);
    } catch (e) {}
  }

  function buildPayload(opts) {
    var dateStr = formatLocalDate(opts.now);
    var isUU = checkAndMarkUU(opts.siteId, dateStr, opts.storage);
    return {
      siteId: opts.siteId,
      path: opts.path,
      referrer: opts.referrer,
      ua: opts.ua,
      screenWidth: opts.screenWidth,
      timestamp: opts.now.toISOString(),
      date: dateStr,
      isUU: isUU
    };
  }

  function buildEventPayload(opts) {
    return {
      type: 'event',
      siteId: opts.siteId,
      event: String(opts.event || ''),
      method: String(opts.method || ''),
      path: opts.path,
      ua: opts.ua,
      timestamp: opts.now.toISOString(),
      date: formatLocalDate(opts.now)
    };
  }

  function send(payload, endpoint) {
    try {
      fetch(endpoint, {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(payload)
      }).catch(function () {});
    } catch (e) {
      // no-op: tracker must never throw into the host page
    }
  }

  function main() {
    try {
      if (isLocalHost(location.hostname)) return;
      if (isBotUA(navigator.userAgent)) return;
      var scriptEl = document.currentScript;
      var siteId = scriptEl && scriptEl.getAttribute('data-site-id');
      if (!siteId) return;
      var payload = buildPayload({
        siteId: siteId,
        path: location.pathname,
        referrer: originalReferrer(location.search, document.referrer),
        ua: navigator.userAgent,
        screenWidth: window.innerWidth,
        now: new Date(),
        storage: window.localStorage
      });
      send(payload, ENDPOINT);
      stripRefParam(location, history);
      // 共有ボタンなどの操作を数える：window.SiteAnalytics.event('share', 'x')
      window.SiteAnalytics = {
        event: function (name, method) {
          try {
            send(buildEventPayload({ siteId: siteId, event: name, method: method, path: location.pathname, ua: navigator.userAgent, now: new Date() }), ENDPOINT);
          } catch (e) {}
        }
      };
    } catch (e) {
      // no-op: tracker must never throw into the host page
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      isLocalHost: isLocalHost,
      isBotUA: isBotUA,
      formatLocalDate: formatLocalDate,
      buildUUKey: buildUUKey,
      checkAndMarkUU: checkAndMarkUU,
      buildPayload: buildPayload,
      buildEventPayload: buildEventPayload,
      originalReferrer: originalReferrer
    };
  } else {
    main();
  }
})();
