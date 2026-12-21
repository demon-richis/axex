# Prefix Commands

Axex accepts command names with the `$` prefix and also accepts a direct bot mention, such as `@Axex ping`. Use `$help` or `/help` to see commands available to your account.

## Command table

| Slash command | Prefix command | Aliases |
|---|---|---|
| `/setup` | `$setup` | `$install` |
| `/ping` | `$ping` | `$p`, `$latency` |
| `/eventmode` | `$eventmode on <hours>` / `$eventmode off` | `$event`, `$em` |
| `/quarantine` | `$quarantine list|inspect|release` | `$q` |
| `/verification-log` | `$vlog <case-id> [user=@user] [action=VERIFIED] [format=embed|json]` | `$log`, `$case`, `$vl` |
| `/axex settings` | `$settings` | `$policy`, `$config` |
| `/axex repair` | `$repair` | `$fix` |
| `/axex admin` | `$admin add|remove|list` | `$admins` |
| `/bot-verification` | `$botverify config|enable|disable|set-unverified-action|set-blocked-action|whitelist-list|whitelist-remove` | `$bv` |
| Existing prefix-only | `$ignore add|remove|list` | `$ign` |
| Existing prefix-only | `$honeypot stats|recent` | `$hp` |
| New `/help` | `$help [command-or-alias]` | `$h`, `$commands`, `$cmds` |

Names and aliases are case-insensitive. Registry validation rejects duplicate canonical names or aliases.

## Setup options

`$setup` accepts the exact option names used by `/setup`, supplied as `key=value`. Omitted settings use the same defaults as `/setup`.

| Option | Type / allowed values |
|---|---|
| `min-age` | integer, 0–365 |
| `raid-threshold` | integer, 3–50 |
| `raid-age` | integer, 0–365 |
| `raid-timing` | integer, 1000–5000 |
| `honeypot` | boolean |
| `honeypot-shadow` | boolean |
| `honeypot-sensitivity` | `low`, `medium`, `high` |
| `vpn-check` | boolean |
| `member-timeout-minutes` | integer, 0–10080 |
| `timeout-reminder-minutes` | integer, 1–10079 |
| `new-account-action` | `warn`, `strict`, `block` |
| `suspicious-action` | `flag`, `quarantine` |

Boolean options accept `true`, `false`, `on`, `off`, `yes`, or `no`.

Example: `$setup min-age=7 raid-threshold=10 honeypot=true honeypot-sensitivity=medium vpn-check=on`

## Arguments

Arguments may be positional in the slash-definition order or named with `key=value`; a named value overrides a positional one. Use single or double quotes for values containing spaces. User arguments accept a mention, a raw 17–20 digit ID, or a reply to a message from that user. Channel arguments accept a channel mention or ID.

Examples:
- `$eventmode on 3`
- `$quarantine inspect @member`
- `$admin add 123456789012345678`
- `$vlog 74633148 user=@member action=VERIFIED format=json`
- `$botverify set-unverified-action restrict`
- `$ignore add #announcements`

Invalid options, missing arguments, invalid choices, and integers outside the declared bounds receive an embed with usage and an example.

## Permissions and private output

Prefix commands only work in servers. Existing permission checks are retained: owner-only `$admin` operations, Axex administrator checks, and the slash command's Manage Server gates are enforced server-side.

Results from `$quarantine list|inspect`, `$vlog`, `$settings`, `$admin list`, `$botverify config|whitelist-list`, and `$honeypot recent` are sent by DM. If DMs are closed, Axex posts only a short notice asking the user to open DMs; it does not expose the private result in-channel. The configured Axex log channel is the explicit exception. Short state-change confirmations remain public.

## Repair behavior

The existing `$repair` implementation is intentionally preserved. It uses the legacy prefix `use-existing` repair path and passes a narrower set of configuration values. `/axex repair` uses the slash-command path, passes additional setup values, and has a different result flow. They are not identical; neither implementation is substituted for the other.

## Message Content Intent

The `$` prefix parser needs Discord's privileged **Message Content** intent enabled in the Developer Portal and in the bot client's gateway intents. The bot already declares `GatewayIntentBits.MessageContent` in `index.js`; the intent must also be enabled/approved for the application as required by Discord.

Mention-prefixed commands such as `@Axex ping` work without the privileged Message Content intent because Discord provides message content for messages that mention the bot. Slash commands are independent of this intent.

## Deployment

`/help` is a new slash command. After merging this branch, re-deploy slash commands with the repository's deploy script (for example, `node src/deploy-commands.js`). No database migration is expected.
