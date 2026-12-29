# Telegram owner-only agent

Owner-only Telegram agent with polling mode for persistent Node/Pterodactyl hosts and optional Vercel webhook (`/api/telegram/webhook`). The AI uses the same `AI_GEMINI_KEY_n`, `AI_GROQ_KEY_n`, and `AI_OPENROUTER_KEY_n` variables as WhatsApp `.ai`; `DKEY_API_KEY` is reserved for WhatsApp `.aim`/`.aic` and is not used by this agent.

Supported direct tools: `cek website https://...`, `baca github https://raw.githubusercontent.com/...`, and questions about current time (WIB). Other messages are sent to the selected AI provider. Only the owner chat ID is accepted. The Vercel cron endpoint checks `MONITOR_URL` every six hours and alerts the owner on failures after all environment values are set.

For polling on Pterodactyl, set `TELEGRAM_BOT_TOKEN`, numeric `OWNER_CHAT_ID`, and `TELEGRAM_MODE=polling`; root `npm start` starts it automatically. For webhook on Vercel, additionally set `TELEGRAM_MODE=webhook`, `TELEGRAM_WEBHOOK_SECRET`, `CRON_SECRET`, `MONITOR_URL`, `DEFAULT_AI_PROVIDER=auto`, and one provider key slot. Configure secrets privately in the host panel, never in Git.

After deployment, call Telegram `setWebhook` using the Bot API, with URL `https://<deployment-domain>/api/telegram/webhook` and `secret_token` equal to `TELEGRAM_WEBHOOK_SECRET`. The webhook is not registered by this repo automatically. For local tests, run `npm test`. See [Pterodactyl setup](../docs/INSTALL-PTERODACTYL.md).

This is not connected to Gmail, Chrome remote control, private GitHub actions, or full browser automation. Website fetching only reads an HTTPS public page, and GitHub reads only raw public-file URLs. No Telegram token is bundled; live pairing/deployment has not been tested.
