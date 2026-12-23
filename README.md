# Clawd Code: Discord status for Claude Code

Shows what Claude Code is doing on your Discord profile, live:

| When | Line 1 | Line 2 |
|---|---|---|
| A tool is running | Working in *project* | Edit · server.lua · 48.2k tokens |
| Claude's turn is over but background work is still running | Working in *project* | Background work · 48.2k tokens |
| After you send a prompt | Thinking in *project* | Opus 5.5 · 14 prompts · 61.0k tokens |
| Claude needs permission | Waiting on you · *project* | Opus 5.5 · permission needed |
| Idle | 23-day streak | Day 53 · 1,284 sessions |

Each state has its own animated Clawd picture and a coloured status badge, plus an elapsed timer.

- **Small:** about 400 lines of plain Node with no dependencies. It talks to Discord over its local IPC pipe.
- **Private:** everything is read from your local Claude Code transcripts. Nothing is sent anywhere except to the Discord app on your machine.
- **Automatic:** Claude Code's hooks start the background process, which stays on until you close Claude. If the desktop app keeps running in the tray, quit it from there. It starts again on your next prompt.

## Setup

You need [Node.js 18+](https://nodejs.org) and the Discord desktop app open.

1. Download this repo ([ZIP](https://github.com/Theconesfm/clawd-code-rpc/archive/refs/heads/main.zip) or `git clone https://github.com/Theconesfm/clawd-code-rpc.git`) and put the folder where you want to keep it.
2. Run the setup:
   - **Windows:** double-click `setup.cmd`
   - **macOS / Linux:** run `./setup.sh` (or `node setup.js`)

The setup walks you through everything and only asks for what it needs:

1. **Your Discord app.** It opens the developer portal, where you create an app (its name is the bold title on your status; Discord blocks "Claude", so try *Clawd Code*). You paste the **Application ID** and the setup checks it with Discord.
2. **Badges (optional).** It opens the `assets` folder and your app's **Art Assets** page so you can upload the four status dots.
3. **Privacy.** You choose whether to show file names and project names.
4. **Install.** It saves `config.json` and adds the Claude Code hooks to `~/.claude/settings.json`, backing that file up first and leaving your other hooks alone.
5. **Preview.** It shows a test status on your Discord profile for a few seconds.

Then start Claude Code. Run the setup again any time to change answers. If you move the folder, run it again from the new location.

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
| `afkMinutes` | Turns the status off after this many minutes without a prompt, once Claude isn't working. Off by default |
| `buttons` | Up to two `{"label": "...", "url": "https://..."}` buttons. Discord hides your own buttons from you |

## How it works

- `hook.js` runs on each Claude Code hook event (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `Notification`, `Stop`, `SessionEnd`). It records the session's status in `sessions/`, one file per session, and starts the daemon if it isn't running.
- `daemon.js` watches `sessions/`, reads model, prompt and token counts from the session transcript (`stats.js`), and sends the status to Discord (`discord-ipc.js`). Updates are rate-limited to Discord's allowance.
- `pidfile.js` makes sure only one daemon runs.
- `make_dots.py` redraws the badge images using pure Python.

Run the tests with `node --test`. Run the daemon with `RPC_DEBUG=1` to log every update Discord accepts to `daemon.log`.

## Credits

The layout and the animated Clawd GIFs come from [claude-rpc](https://github.com/rar-file/claude-rpc) (MIT). The GIFs load from claude-rpc's image host, `cdn.qualit.ly`.
This project is unofficial and not affiliated with Anthropic or Discord.
