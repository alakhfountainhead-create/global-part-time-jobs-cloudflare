# Global Part-Time Jobs — Cloudflare edition

This version uses a Telegram webhook, Cloudflare Workers, and Cloudflare D1. It replaces the earlier Python/aiogram + PostgreSQL deployment package.

## Included MVP flows
- Worker/employer registration with admin verification
- Employer job submission and admin approval
- Browse approved jobs and apply
- Employer applicant review and accept/reject
- Contact details shared only after acceptance
- Admin commands: `/pending`, `/approve TELEGRAM_USER_ID`, `/jobs_pending`, `/jobapprove JOB_ID`

## Deploy through Cloudflare dashboard (no local coding required)

1. Create a Cloudflare account on the Free plan.
2. Create a D1 database named `global-part-time-jobs-db`.
3. In D1, open the Console and execute all SQL in `migrations/0001_initial.sql`.
4. Create a Worker named `global-part-time-jobs`.
5. Connect it to the GitHub repository containing these files, or use Workers & Pages > Create > Worker and deploy this source through Wrangler.
6. Add Worker bindings:
   - D1 database binding variable: `DB`
   - Select database: `global-part-time-jobs-db`
7. Add Worker secrets/variables:
   - `TELEGRAM_BOT_TOKEN`: token from @BotFather (Secret)
   - `TELEGRAM_WEBHOOK_SECRET`: a random secret 32-64 chars using letters, numbers, `_` or `-` (Secret)
   - `ADMIN_IDS`: `8164597454` (Text)
8. Deploy the Worker. Copy its `workers.dev` URL, e.g. `https://global-part-time-jobs.<your-subdomain>.workers.dev`.

## Set Telegram webhook

Open this URL in a browser after replacing the placeholders (do not share it; it contains your bot token):

`https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook?url=https://<YOUR_WORKER_URL>/telegram/webhook&secret_token=<YOUR_WEBHOOK_SECRET>`

Telegram should respond with `{"ok":true,"result":true,...}`. Verify the Worker at `/health`, then send `/start` to @GlobalPartTimeJobsBot.

For safer setup, you can also set the webhook with a POST request using Telegram's Bot API rather than putting the token in browser history.

## Important limitations and production checklist

- Free-tier limits and platform terms can change. Monitor usage and confirm current Cloudflare Free plan limits before public launch.
- The MVP does not include a full web admin dashboard, robust spam/fraud moderation, appeals, job expiry, file uploads, or advanced search.
- Add rate limiting, audit logs, backup/export procedures, data retention/deletion controls, abuse reporting, and privacy/legal review for every country where the platform operates before broad public launch.
- Never commit bot tokens or webhook secrets to GitHub. Use Worker Secrets.
- This Worker acknowledges Telegram updates after handling them synchronously. For higher scale, move processing to Cloudflare Queues and add retry/dead-letter handling.
