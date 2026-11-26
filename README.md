# Clawd Code: Discord status for Claude Code

Shows what Claude Code is doing on your Discord profile, live:

| When | Line 1 | Line 2 |
|---|---|---|
| A tool is running | Working in *project* | Edit · server.lua · 48.2k tokens |
| After you send a prompt | Thinking in *project* | Opus 5.5 · 14 prompts · 61.0k tokens |
| Claude needs permission | Waiting on you · *project* | Opus 5.5 · permission needed |
| Idle | 23-day streak | Day 53 · 1,284 sessions |

Each state has its own animated Clawd picture and a coloured status badge, plus an elapsed timer.

- **Small:** about 400 lines of plain Node with no dependencies. It talks to Discord over its local IPC pipe.
- **Private:** everything is read from your local Claude Code transcripts. Nothing is sent anywhere except to the Discord app on your machine.
- **Automatic:** Claude Code's hooks start the background process, which exits by itself 5 minutes after your last session ends.

## Setup

1. **Create a Discord app** at <https://discord.com/developers/applications> → **New Application**.
   The app name is the bold title on your status (Discord blocks "Claude", so try *Clawd Code*).
   Copy the **Application ID**.
2. **Upload the badges.** In the app, go to **Rich Presence → Art Assets** and upload the four files in [`assets/`](assets/).
   Keep each file name without `.png` as its key (`status_working`, `status_thinking`, `status_waiting`, `status_idle`).
3. **Install** (needs Node 18+):
   ```sh
   git clone https://github.com/Theconesfm/clawd-code-rpc.git
   cd clawd-code-rpc
   node install.js
   ```
   Clone it anywhere you like. `install.js` adds hooks pointing at that folder to `~/.claude/settings.json` (and backs that file up first), then creates `config.json`.
   If you move the folder later, run `node install.js` again from the new location.
4. Put your Application ID in `config.json` as `clientId`, then start a new Claude Code session.

To uninstall, run `node install.js --uninstall`.

## Options (`config.json`)

| Key | What it does |
|---|---|
| `clientId` | Your Discord Application ID |
| `showFiles` | `false` hides file names while tools run |
| `projects` | `{"secret-project": "hide"}` shows that project as "a private project" |
| `defaultProjectVisibility` | `"hide"` hides every project name unless listed as `"show"` |
| `rename` | `{"my-folder": "My Game"}` shows a nicer project name |
| `scratchName` | The label for Claude desktop's temporary "No folder" workspaces |
| `buttons` | Up to two `{"label": "...", "url": "https://..."}` buttons. Discord hides your own buttons from you |

## How it works

- `hook.js` runs on each Claude Code hook event (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `Notification`, `Stop`, `SessionEnd`). It records the session's status in `state.json` and starts the daemon if it isn't running.
- `daemon.js` watches `state.json`, reads model, prompt and token counts from the session transcript (`stats.js`), and sends the status to Discord (`discord-ipc.js`). Updates are rate-limited to Discord's allowance.
- `make_dots.py` redraws the badge images using pure Python.

Run the daemon with `RPC_DEBUG=1` to log every update Discord accepts to `daemon.log`.

## Credits

The layout and the animated Clawd GIFs come from [claude-rpc](https://github.com/rar-file/claude-rpc) (MIT). The GIFs load from claude-rpc's image host, `cdn.qualit.ly`.
This project is unofficial and not affiliated with Anthropic or Discord.
