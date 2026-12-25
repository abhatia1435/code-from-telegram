# Code from Telegram

Code from Telegram is a self-hosted Telegram bot for OpenAI Codex CLI and OpenCode. Both agents run on your computer or server. From your phone, you can send a screenshot of a failing test, ask Codex to trace the failure, and review its answer in the same chat.

The bot saves each coding session between restarts. You can use it in a private chat or one Telegram group. Only the Telegram user ID you configure can give it instructions.

<p>
  <img src="menu.png" width="322" alt="Telegram control panel with session, model, workspace and access settings">
  <img src="choices.png" width="307" alt="Codex task summary, a copyable test command and two follow-up buttons">
</p>

These Telegram screenshots use a sample project. Send `/menu` to switch chats, change models or check usage. During a task, tap the activity summary to expand it. If Codex offers choices, tap one or type your own reply.

## Example: switch between coding sessions

Send these messages one at a time in a private chat with your bot.

```text
/new Tests
How do I run just the session tests in this repository?
/new Release
Summarize the latest commit and list the files it changed.
/sessions
```

Tap **Tests** and ask `What edge cases are missing?` Codex resumes the first conversation. Each session keeps its own history. Both sessions see the same files.

## Set up the Telegram bot

Create a dedicated bot with [BotFather](https://t.me/BotFather) using `/newbot`. Have its token ready. For Codex, you also need a ChatGPT account with Codex access. Keep the token out of chat. Only one running bot can poll a token. Use a second token to try another host while the first is online.

Download and extract the source ZIP or clone [the repository](https://github.com/dns-utilities/code-from-telegram). Choose one host. Run commands from the extracted folder. The wizard hides the token, checks the bot identity and rejects active webhooks. Enter your numeric Telegram user ID or press Enter to get a private pairing link. Open the link, tap Start and confirm your ID in the terminal within three minutes. Pairing reads pending updates, so use it only with a new bot. Enter an existing project's full path or press Enter for an empty workspace. The wizard starts Codex with read-only access.

### Windows

Double-click **setup.cmd** on Windows 10 or 11. Setup downloads a verified copy of Node 24, installs the pinned dependencies and starts the **Code from Telegram** task at sign-in. Keep the computer awake. If Git is missing, setup offers to install it through WinGet. If Windows blocks a downloaded script, review the source and unblock the trusted ZIP in Properties before extracting it again.

To check dependencies without a token or a new task, run `.\setup.ps1 -Check`. For a foreground installation use `.\setup.ps1` instead of the launcher. To run it again, open PowerShell in `$HOME\.code-from-telegram\app` and run `.\runtime\node.exe --import ./host.js index.js`.

### Linux

Run `bash setup.sh` as an ordinary user on a recent x64 or ARM64 Linux host with Bash, Git, curl, tar, xz, sha256sum and a systemd user session. Setup installs a private copy of Node 24 and starts `code-from-telegram.service`. Run `loginctl enable-linger` if the service should start before login and stay up after logout.

Check the service with `systemctl --user status code-from-telegram`. Logs are available with `journalctl --user -u code-from-telegram`. Use `bash setup.sh --check` for a temporary smoke test or `bash setup.sh --foreground` when systemd is unavailable. To resume a foreground install, set `CFT_HOME` to the data directory, change to `$CFT_HOME/app` and run `./bin/node index.js`.

### Railway

Run `node deploy-railway.js` from a computer with Node 24.2 or newer and a signed-in [Railway CLI](https://docs.railway.com/cli). Use `railway login` first. The wizard asks before it creates a billable project. Choose your Railway workspace if prompted. To check the deployment files and CLI without creating resources, run `node deploy-railway.js --check`.

The wizard uploads only the app and build files. It never includes the local data directory. It creates one worker, sets `TELEGRAM_OWNER_ID` and `TELEGRAM_BOT_TOKEN` through standard input and mounts a [persistent volume](https://docs.railway.com/volumes) at `/data`. The worker polls Telegram without a public domain. Check for `Polling @your_bot` in the deployment logs. If setup stops early, inspect the project before retrying. Each run creates a new project.

The Railway worker cannot use files on your PC. Put a separate copy of your project under `/data/bridge/workspace` through a Railway shell. Set `WORKSPACE` to the project directory in the service variables. Use Railway backups before changing hosts. Sign in to Codex on each host separately.

### First conversation

Send `/setup` privately. Tap **ChatGPT · Codex**, then **Browser** on the bot PC or **Device code** on a headless host. Sign in and check `/health`. For a second login, open **Accounts**, tap **Add account**, send a short name and choose a sign-in method. Sign in separately on each host.

### Everyday controls

New conversations use **Simple mode** by default. Open `/menu` to choose an agent, switch conversations, check usage or change reasoning. **Advanced mode** adds workflow selection and queue management. Use `/mode simple` for direct requests and `/mode advanced` to restore saved workflows. Existing reviewed conversations keep their workflow until you switch. This choice applies to this chat or topic.

Use `/access` in a private conversation to choose **Read only**, **Workspace** or **Ask me** within the host's `ACCESS` setting. Ask me pauses the task before execution. Allow workspace access once, run read-only or deny it within two minutes. Approval covers the whole task. Opening another command or restarting cancels the pending request. Full access requires `ACCESS=danger-full-access` on the host. Returning to full access from a lower setting also requires confirmation in Telegram. Groups follow host policy.

### Installation and storage

One process reads Telegram updates, writes the local queue and runs agents on that host. Running two copies against the same token can interrupt message delivery. Keep one replica and stop the old host before switching. A fresh install starts with empty sessions. It does not move existing conversations, repositories or account credentials.

The launchers share the same setup checks and bot process. Each host keeps its own SQLite database, Codex logins and `outbox/` under `~/.code-from-telegram` or `/data/bridge` on Railway. Local setup stores settings in `.env` there and installs a separate copy of the app under `app/`. Editing the downloaded source will not update this copy. Stop the service and back up the data directory before upgrading. Rerunning a local installer leaves existing settings and services untouched.

For manual installs, including macOS, use Git and Node 24.2 or newer. Run `npm ci`, copy `.env.example` to `~/.code-from-telegram/.env`, restrict access to your user and fill in the settings. Run `npm start` under a supervisor. Older source installations keep their original workspace and checkout-relative outbox. Setting `CFT_HOME` to an absolute path selects a separate data directory.

### Choose a project and access level

To work on another repository, edit `~/.code-from-telegram/.env` and restart the bot.

```dotenv
WORKSPACE=/absolute/path/to/your/project
ACCESS=read-only
```

Set `ACCESS=workspace-write` to let Codex change files. **Codex can run commands without individual confirmation.** Start with a repository you can restore. Keep credentials out of the workspace and treat files and quoted messages as untrusted input.

If your workspace blocks device codes, check the [Codex sign-in options](https://developers.openai.com/codex/auth/).

### Use a group

Add the bot to one group and send `/connect@YourBotUsername` as yourself. Mention the bot, reply to it, or reply to a message with `/ask` and a question. Telegram's [privacy settings](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get) affect which messages a bot receives.

Only your Telegram ID can start work or use the buttons. Everyone in the group can see the replies. Each chat and forum topic has a separate list of sessions.

## Accounts, agents and reviews

The account picker shows both usage windows. Each button shows the lower remaining percentage. Tap a name to refresh its limits and see the reset times before selecting **Use**. A missing reading means capacity is unknown.

The bot checks after tasks and every five minutes. At 10% and 5% remaining it updates one silent private message across accounts. Reset notices start off. Use `/alerts` to start at 25%, 10% or 5%, turn warnings off, or enable reset updates. The bot never switches logins or retries unfinished tasks on its own.

Existing sessions keep their numbers and Codex threads. Your original login is called `main`. Back up the bot's data directory while the bot is stopped before upgrading.

| Command | What it does |
| --- | --- |
| `/accounts` | Compare logins and select one in private chat. |
| `/addaccount work browser` | Sign in to a separate Codex home. Use `device` on a headless host if your workspace permits it. |
| `/account work`, `/account main` | Choose a Codex login for the active private session. Switching is manual. |
| `/logout work` | Sign out of the named login. Plain `/logout` signs out of `main`. |
| `/provider` | Choose Codex, OpenCode, Claude or Gemini. Each selection resumes its own thread. |
| `/workflow reviewed`, `/workflow solo` | Ask the other agent for an independent review or turn reviews off. Solo is the default. |

Claude and Gemini use the [OpenCode provider configuration](https://opencode.ai/docs/providers/). Set `CLAUDE_OPENCODE_MODEL` and `GEMINI_OPENCODE_MODEL` to authorized provider/model IDs from `opencode models` on this host. These choices use OpenCode for text and code inspection. They do not use native Claude Code or Gemini CLI subscriptions. Check provider billing before sending a prompt. Leave either variable empty to disable that choice.

To enable [OpenCode](https://opencode.ai/docs/), install the CLI on the host, sign in as the user running the bot and choose a model from `opencode models`. Set `OPENCODE_MODEL=provider/model` in the bot's environment and restart. Set `OPENCODE_BIN` if the executable is outside PATH. Tested with OpenCode 2.4.2. OpenCode uses its host credentials and provider billing. Check its limits with that provider.

OpenCode accepts text and can inspect files. Its tool permissions block edits and shell commands. These permissions do not provide OS isolation. Use Codex for edits, tests and attachments.

Switching agents or logins can send the new agent an excerpt of the previous request and answer. Reviewed mode sends the request, answer and available code excerpts to the other provider. It can include earlier changes in the same files. Check your data sharing rules first. A review covers up to ten reported source files and 18,000 characters of code. When no source is available, the bot labels the review as answer only. The reviewer does not run tests. Both calls can count against usage limits.

## Telegram commands

| Command | What it does |
| --- | --- |
| `/help`, `/ask question` | See available commands or send a request. |
| `/new [name]`, `/sessions`, `/use 2` | Start a conversation, list sessions or switch by number. |
| `/rename name`, `/search words` | Rename a session or search titles, requests and replies. |
| `/archive`, `/archived`, `/restore 2` | Hide a session, list archived sessions or restore one. |
| `/delete 2` | Ask for confirmation before removing the session and search history. Codex keeps its own records. |
| `/model`, `/effort`, `/compact` | Choose a model, adjust reasoning effort or compact the current thread. |
| `/status`, `/usage`, `/health` | Check the session, remaining Codex limits or host resources. Reset times use UTC. |
| `/queue`, `/queue clear`, `/stop` | List jobs, remove waiting jobs or interrupt the current task. Stopping a task leaves any changes in place. |
| `/download report.pdf` | Send a file from the bot's `outbox/` directory in a private chat. |
| `/desktop` | Start a private session from a saved desktop conversation. |
| `/disconnect`, `/logout` | Unlink the group or sign out of Codex from a private chat. |

Attach an image, text file, PDF, DOCX or XLSX file up to 12 MiB. The host needs tools that can read the document. For optional voice transcription, install `faster-whisper` in a Python environment and set `WHISPER_PYTHON` to that environment's Python executable.

## How it works

1. `index.js` polls Telegram over HTTPS. The host needs no public web server.
2. `bridge.js` checks the sender, finds the active session and queues the request in SQLite. One job runs at a time. The queue holds up to 20 jobs.
3. `providers.js` runs the selected agent and starts a separate reviewer when requested. `telegram.js` edits a progress message as the job runs and replaces it with the answer.
4. `ui.js` formats code blocks, paths and activity summaries using Telegram message entities. Choice buttons expire after 30 minutes or when you continue the conversation.
5. `codex.js` and `services.js` handle sign-in, models, compaction and usage. `usage.js` combines alerts into one private message.

The bot holds incoming requests older than 30 minutes for you to resend. After a restart, check for partial changes before sending `/queue resume` in a private chat. The bot skips the interrupted job and continues with waiting jobs.

## Local data

The bot stores its settings, queue, search history and Codex credentials under `~/.code-from-telegram/`. Protect this directory. The files are unencrypted. Signing out leaves previous conversations on disk. The bot uses a separate Codex home from the desktop app, but both processes can work on the same files.

To copy one desktop conversation, run `node snapshot.js` from the checkout inside that Codex conversation. Review `~/.code-from-telegram/desktop.json` before using `/desktop`. The snapshot contains up to 20 recent text messages. It does not sync subsequent edits.

## Development

Run `npm test` from the checkout. The tests use temporary storage and require no Telegram token or signed-in ChatGPT account. When reporting an issue, include your OS, Node version and steps to reproduce it. Remove tokens, sign-in codes and private chat content.

## License

[MIT License](LICENSE).
