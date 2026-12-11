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
