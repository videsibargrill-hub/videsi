/**
 * Videsi guest email sender (Google Apps Script, runs inside videsibargrill@gmail.com)
 * The staff tablet calls this to email guests: booking confirmed, order accepted, etc.
 * Emails go out FROM videsibargrill@gmail.com, and a copy sits in Gmail "Sent".
 * Protected by the staff PIN: it is checked against Videsi's staff server, never stored here.
 */
function doPost(e) {
  var out = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  try {
    var b = JSON.parse(e.postData.contents || '{}');
    if (!pinOk(String(b.pin || ''))) return out({ ok: false, error: 'Wrong PIN' });
    var to = String(b.to || '').trim();
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) return out({ ok: false, error: 'Bad email' });
    var subject = String(b.subject || 'Videsi Bar & Grill').slice(0, 150);
    var text = String(b.text || '').slice(0, 5000);
    if (!text) return out({ ok: false, error: 'Empty message' });
    MailApp.sendEmail({
      to: to,
      subject: subject,
      body: text,
      htmlBody: toHtml(text),
      name: 'Videsi Bar & Grill',
      replyTo: 'videsibargrill@gmail.com'
    });
    return out({ ok: true, left: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function pinOk(pin) {
  if (!pin) return false;
  var key = 'pin_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, pin));
  var cache = CacheService.getScriptCache();
  if (cache.get(key)) return true;
  var r = UrlFetchApp.fetch('https://videsi-pay.videsibargrill.workers.dev/staff/vapid',
    { method: 'get', headers: { 'X-Staff-Pin': pin }, muteHttpExceptions: true });
  if (r.getResponseCode() === 200) { cache.put(key, '1', 21600); return true; }
  return false;
}

function toHtml(t) {
  var esc = t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
             .replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" style="color:#9a7b2f">$1</a>')
             .replace(/\n/g, '<br>');
  return '<div style="font-family:Georgia,serif;max-width:560px;margin:auto;padding:24px;border:1px solid #e6dcc3;border-radius:12px">' +
    '<div style="text-align:center;margin-bottom:16px"><img src="https://videsibarandgrill.com/email/videsi-logo.png" alt="Videsi Bar &amp; Grill" width="120"></div>' +
    '<div style="font-size:16px;line-height:1.55;color:#222">' + esc + '</div></div>';
}

/** Run once from the editor (▶ Run) to approve Gmail access and send yourself a test. */
function testSend() {
  MailApp.sendEmail('videsibargrill@gmail.com', 'Videsi guest email test', 'If you see this, guest emails are working. ✅', { name: 'Videsi Bar & Grill' });
}
