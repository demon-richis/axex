# axex
........
## License

This repository is proprietary and All Rights Reserved. See [LICENSE](LICENSE). The canonical Axex Bot documents are [Terms of Service](https://axex-guardian-portal.vercel.app/legal/bot/terms) and [Privacy Policy](https://axex-guardian-portal.vercel.app/legal/bot/privacy). See the [Axex Legal Documents](https://axex-guardian-portal.vercel.app/legal) hub or the [Data Requests and Deletion](https://axex-guardian-portal.vercel.app/legal/data-requests) process for the shared documents.

## Database polling

The bot runs background database maintenance every 15 minutes while idle. Webhooks,
commands/interactions, member joins/leaves, and queued role retries activate the
shorter polling cadence for 10 minutes. Active sweeps run every 60 seconds, role
retries every 15 seconds, and the portal outbox every 15 seconds. The guild
heartbeat shares maintenance ticks (15-minute default); due-time timers wake
verification and review sweeps sooner when their deadlines are known. Polling
intervals and the quota backoff cap can be configured with the `MAINTENANCE_INTERVAL_MS`,
`ACTIVE_WINDOW_MS`, `SWEEP_ACTIVE_INTERVAL_MS`, `ROLE_RETRY_INTERVAL_MS`,
`OUTBOX_POLL_SECONDS`, `HEARTBEAT_INTERVAL_MS`, and `DB_BACKOFF_MAX_MS` environment
variables. When Neon reports quota exhaustion, background database work pauses
with exponential backoff; commands and interactions receive a temporary
database-unavailable response.
