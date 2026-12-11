// Sends every website form (reservations, inquiries, catering, parties, feedback)
// to the Videsi staff alert group on Telegram, in addition to the email copy.
(function () {
  var API = 'https://videsi-pay.videsibargrill.workers.dev';
  function typeOf(f) {
    if (f.id === 'rform') return 'reservation';
    if (f.id === 'rvForm' || f.id === 'fb') return 'feedback';
    var p = location.pathname;
    if (/wedding/.test(p)) return 'wedding';
    if (/corporate/.test(p)) return 'corporate';
    if (/employee/.test(p)) return 'employee';
    if (/party/.test(p)) return 'party';
    if (/catering/.test(p)) return 'catering';
    return 'inquiry';
  }
  function send(f) {
    try {
      if (f.dataset.alerted === '1') return;
      var fields = {};
      new FormData(f).forEach(function (v, k) { if (typeof v === 'string' && k !== '_next' && k !== '_template' && k !== '_subject') fields[k] = v; });
      if (fields._honey) return;
      f.dataset.alerted = '1';
      setTimeout(function () { f.dataset.alerted = ''; }, 60000);
      var body = JSON.stringify({ mode: 'form', form: typeOf(f), page: location.pathname, fields: fields });
      var blob = new Blob([body], { type: 'text/plain' });
      if (!(navigator.sendBeacon && navigator.sendBeacon(API, blob))) {
        fetch(API, { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(function () {});
      }
    } catch (e) {}
  }
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || f.tagName !== 'FORM') return;
    var a = f.getAttribute('action') || '';
    if (/formsubmit\.co/.test(a) || f.id === 'rform' || f.id === 'rvForm' || f.id === 'fb') send(f);
  }, true);
})();
