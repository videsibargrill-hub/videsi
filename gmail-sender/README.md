# Guest emails from Videsi's Gmail (one-time setup, ~5 minutes)

The staff tablet emails guests (booking confirmed, order accepted / ready, feedback) through this small
Google Apps Script. It sends FROM videsibargrill@gmail.com, so guests can reply, and every email is in Gmail → Sent.
Free: up to 100 guest emails a day.

1. Signed in as **videsibargrill@gmail.com**, open https://script.google.com → **New project**. Name it `Videsi guest emails`.
2. Delete what's there, paste everything from `Code.gs`, click **Save** (💾).
3. **Project Settings (⚙️) → Script properties → Add property**: `STAFF_PIN` = the same PIN staff use on the tablet → Save.
4. Back in the editor, pick **testSend** in the function menu → **▶ Run** → **Review permissions** → choose the Videsi account
   → Advanced → *Go to Videsi guest emails* → **Allow**. You'll get a test email.
5. **Deploy → New deployment** → type **Web app** → Execute as **Me**, Who has access **Anyone** → **Deploy**.
6. Copy the **Web app URL** (ends in `/exec`) and put it in `staff-alerts.html` as `MAIL_URL`.
