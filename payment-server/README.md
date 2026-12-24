# Videsi online payment server

Small Cloudflare Worker (free plan). It opens a Clover Hosted Checkout page for each website order,
and after an approved payment it sends the order to the Clover order (kitchen) printer.

1. Clover Dashboard → Settings → Ecommerce → Ecommerce API Tokens → create a token, type **Hosted Checkout**. Copy the **private** token.
2. Clover Dashboard → Settings → API Tokens → create a REST token with **Orders: read + write** and **Payments: read**.
3. Cloudflare → Workers & Pages → Create Worker → name `videsi-pay` → paste `worker.js` → Deploy.
4. Worker → Settings → Variables:
   - `CLOVER_TOKEN` (Secret) = Hosted Checkout private token
   - `CLOVER_REST_TOKEN` (Secret) = REST token
   - `MERCHANT_ID` = `GVS3J6RNJM581`
   - `SITE` = `https://videsibarandgrill.com`
5. Clover Dashboard → Settings → Ecommerce → Hosted Checkout → Webhook URL = `<worker URL>/webhook`; copy the Signing Secret into `WEBHOOK_SECRET` (Secret).
6. In `order.html` set `PAY_API='<worker URL>'`.

Never put any token or secret in the website files.

## Instant phone alerts for staff + owner (Telegram)

Every website order (takeout, pre-order, table QR order, paid online order), every "Call server" tap,
and every website form (table reservation, inquiry, catering, wedding, corporate, employee meals,
private room, feedback) is posted to one Telegram group on the staff's phones. Email copies still arrive.

1. On a phone, open Telegram → search **@BotFather** → send `/newbot` → name it `Videsi Alerts`,
   username e.g. `videsi_alerts_bot`. BotFather replies with a token.
2. Create a Telegram group (e.g. **Videsi Orders**), add the owner, managers, kitchen phone and the bot.
   Send "hi" in the group.
3. Cloudflare → Workers & Pages → `videsi-pay` → Edit code → paste the new `worker.js` → Deploy.
4. Worker → Settings → Variables and Secrets → add **TELEGRAM_BOT_TOKEN** (type *Secret*) = the BotFather token → Deploy.
5. Open `https://videsi-pay.videsibargrill.workers.dev/alerts-setup` → it shows the group's id (a number starting with `-`).
6. Add variable **TELEGRAM_CHAT_ID** = that number → Deploy → reload `/alerts-setup` → a test alert arrives in the group.

Never put the bot token in the website files.

## Videsi Orders app (tablet at the restaurant)

`https://videsibarandgrill.com/staff-alerts.html`, staff PIN protected. It rings and flashes until someone taps
**Got it**, has an **Orders** board (Accept with ready time → Ready → Picked up) and a **Bookings** month calendar
(website reservations, private room, catering, corporate + bookings staff add for phone calls / walk-ins).

One-time setup in Cloudflare (videsi-pay worker):
1. Workers & Pages → **KV** → Create namespace `videsi-alerts`.
2. `videsi-pay` → Settings → **Bindings** → Add → KV namespace: variable name `ALERTS`, namespace `videsi-alerts`.
3. `videsi-pay` → Settings → Variables and Secrets → add **STAFF_PIN** (Secret) — same PIN as redeem.html.
4. Edit code → paste the new `worker.js` → Deploy.
5. On the tablet (Chrome): open the page → enter PIN + device name → ⋮ menu → **Add to Home screen** →
   open it from the home screen → tap **Start alerts**. Keep it plugged in, volume up, and set the screen
   timeout to "never" while charging (Developer options → Stay awake) so it never sleeps.
Telegram (above) is optional and works alongside the app for owner/manager phones.

### Alerts when the app is closed (push)
After **Start alerts**, the app asks to allow notifications — tap **Allow**. That device (tablet or any staff/owner
phone logged in with the PIN) now gets a notification for every new reservation/order even when the app is closed or
the screen is off. Push keys are created automatically (stored in `ALERTS`); nothing extra to set up.
The header button shows "Alerts when closed: ON". Tapping **Lock** turns alerts off for that device.

### "Nobody answered" reminders (every 5 minutes)
`videsi-pay` → Settings → **Triggers → Cron Triggers → Add** → `* * * * *` (every minute) → Save.
If nobody taps "Got it" within 5 minutes, every logged-in phone/tablet gets "⏰ NOBODY ANSWERED" again
(up to 3 times: at 5, 10 and 15 minutes).

### Guests can cancel online
Every confirmation email has a private "cancel" link (`cancel.html?id=…&t=…`). When a guest uses it, the booking
turns **Cancelled** on the tablet, the tablet rings with "❌ GUEST CANCELLED RESERVATION", and the guest gets a
cancellation email. Needs the current `worker.js` deployed (no new settings).

### Videsi SOP tab (service steps + drink recipes)
Both are stored in `ALERTS` (key `sop`) behind the staff PIN. They are not in the website files, because those are public.
To change them: Videsi Orders app → **Videsi SOP** → **Load SOP file** → choose `videsi-sop.json`. The one before it is kept as `sop_prev`.

Taste feedback (`/staff/sop/feedback`, KV keys `taste:…`) stores what staff say about a drink. It never changes a recipe. The page hides it until the live server has this route.

AI suggestions (`/staff/sop/ai`) send one drink's recipe and its taste notes (no staff names) to Claude Haiku 5.5. Needs the Secret `ANTHROPIC_API_KEY` in Cloudflare (never in these files). Max 40 calls a day. It only suggests.

### Login warnings (the staff PIN used away from the restaurant)
The owner gets a Telegram message with a link to say "this is the restaurant Wi-Fi" or "I know this device". Nothing is blocked.
It also warns after 5 wrong PINs. Off until these two are set in `videsi-pay` → Settings → Variables and Secrets (type *Secret*):
- **OWNER_TG_TOKEN** = the owner's own bot, from @BotFather. Delete it to disconnect the bot.
- **OWNER_TG_CHAT** = the owner's own chat id (not the staff group). The owner must have pressed Start in the bot.

A "connected" message arrives within 5 minutes. If the restaurant's internet address changes, the next warning says so: open its link and choose "This is the restaurant Wi-Fi" again.

> Careful (Dec 2026): the `videsi-pay` code live in Cloudflare has printer code (`cloudPrnt`) that is **not** in this `worker.js`,
> (guest cancel and taste feedback were added to the live code on 2026-12-22; the `Celebration` booking note was not). Do not paste this file over the live code before joining the two.
