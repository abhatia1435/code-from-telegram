<p align="center">
  <img src=".github/assets/intro.png" width="100%" alt="Code from Telegram, a self-hosted Telegram bot for Codex CLI and OpenCode">
</p>

# Code from Telegram

**Code from Telegram** is a self-hosted Telegram bot for **OpenAI Codex**, **OpenCode**, **Claude Code** and **Gemini**. Send a screenshot of a bug from your phone, ask Codex to fix it on a separate Git branch and read the test results in the same chat.

Run the bot on Windows, Linux or Railway. With a server or Railway worker, your laptop can stay off. Give each project its own Telegram topic, or keep everything in a private chat and switch with `/sessions`.

[![Tests](https://github.com/abhatia1435/code-from-telegram/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/abhatia1435/code-from-telegram/actions/workflows/test.yml)
[![License](https://img.shields.io/badge/license-MIT-16806b)](LICENSE)

[Get started](#get-started) · [Try a task](#try-a-task) · [Commands](#telegram-commands) · [Contribute](#contributing)

## Try a task

Open your bot in Telegram and send these messages one at a time. Try this in a checkout of Code from Telegram, or replace the question with one about your project.

```text
/new Test coverage
Read bridge.test.js. Which tests cover interrupted tasks?
```

While you're working on another question, start a second conversation.

```text
/new Release notes
Summarize the last commit in plain English.
/sessions
```

Tap **Test coverage** and ask `What case would you add next?` The bot resumes the first conversation. Chats in the same directory see each other’s edits. Use `/worktree` to start from the last commit in a separate folder.

<p align="center">
  <img src=".github/assets/telegram-controls.png" width="386" alt="Telegram usage alert for five Codex accounts above the Simple menu with buttons for sessions, agents, models and access">
  <br>
  <sub>Account limits and the Simple menu. Screenshot edited with AI to hide account and project names.</sub>
</p>

Tap **Accounts** to check when a limit resets. Tap **Sessions** to resume a task. For a second opinion, open **Advanced mode** and choose a reviewer. The bot updates one progress message as it works.

## Get started

1. Create a dedicated bot with [BotFather](https://t.me/BotFather) using `/newbot`. Keep its token on the host. For Codex, use a ChatGPT account with Codex access.
2. [Download the source ZIP](https://github.com/abhatia1435/code-from-telegram/archive/refs/heads/main.zip) and extract it, or clone the repo.

   ```sh
   git clone https://github.com/abhatia1435/code-from-telegram.git
   cd code-from-telegram
   ```

3. Choose **one** host below. The setup wizard asks for your bot token and numeric Telegram user ID. With a new bot you can press Enter instead of entering an ID. Open the pairing link, tap **Start** and confirm your ID on the host within three minutes. Pairing reads pending updates, so use a fresh bot.
4. In a private chat, send `/setup`. Choose **ChatGPT · Codex**, then **Browser** on your computer or **Device code** on a remote host. Send `/health` to check the connection. If your workspace blocks device codes, see [Codex authentication](https://developers.openai.com/codex/auth/).

### Windows

Double-click **setup.cmd** on Windows 10 or 11. Select an existing project by entering its full path. Press Enter for an empty workspace. The installer downloads a verified copy of Node.js 24 and creates a **Code from Telegram** scheduled task that runs at sign-in. Keep the PC awake.

Run `.\setup.ps1 -Check` in PowerShell to check prerequisites without installing the bot. For a foreground installation run `.\setup.ps1`.

### Linux

Run `bash setup.sh` as an ordinary user on x64 or ARM64 Linux. You need Bash, Git, curl, tar, xz, sha256sum and a systemd user session. The installer adds its own Node.js runtime.

```sh
systemctl --user status code-from-telegram
journalctl --user -u code-from-telegram -f
```

Use `loginctl enable-linger` for startup before login. Use `bash setup.sh --check` for a temporary check or `bash setup.sh --foreground` without systemd.

### Railway

Install Node.js 24.2 or newer and the [Railway CLI](https://docs.railway.com/cli). Run `railway login` and `node deploy-railway.js --check` first. The check does not create resources.

Run `node deploy-railway.js` to create a **billable Railway project**. The wizard asks before provisioning a worker with a [persistent volume](https://docs.railway.com/volumes) at `/data`. Each run creates a new project. Check the dashboard before retrying a failed setup.

The wizard uploads the application and build files. Your PC's repositories, logins and sessions stay on your PC. Put a checkout on the volume, set `WORKSPACE` to its absolute path and sign in on the new host. Keep one replica and one active poller per bot token. A public domain is unnecessary.

For a migration, use `node deploy-railway.js --standby` instead. It provisions a worker with polling disabled. Set `CFT_GITHUB_REPOS` to a JSON map such as `{"app":"owner/repo"}`. The worker checks out missing projects under `/data/bridge/workspace` and verifies existing origins on startup. Existing copies keep their local changes. Run Git yourself to fetch updates.

For private repositories, use a read-only, repository-scoped `CFT_GITHUB_TOKEN` for initial checkout or stage the checkout on the volume yourself. Keep credentials out of remote URLs. Sign in to each CLI as the worker user (`node` with `HOME=/data/home`). Codex stores its main login in `/data/bridge/codex` and extra logins in `/data/bridge/accounts/<name>/codex`. Back up the entire volume.

Before switching hosts, set `TELEGRAM_OWNER_ID` and `TELEGRAM_BOT_TOKEN` on the new worker. Stop the old poller, change `CFT_STANDBY` to `0`, redeploy and send `/health`. To roll back, put the worker back in standby and wait for polling to stop before restarting the previous host.

### Manual installation

For macOS or a custom service, install Git and Node.js 24.2 or newer. Run `npm ci`. Copy [`.env.example`](.env.example) to `~/.code-from-telegram/.env`, restrict the file to your OS account and set your token, owner ID and workspace. Start with `npm start`.

## Access and privacy

Only your Telegram user ID can issue commands or use buttons. The installer starts in **read-only** mode. To let Codex edit a project, change the host settings and restart the bot.

```dotenv
WORKSPACE=/absolute/path/to/your/project
ACCESS=workspace-write
```

Use `/access` in a private chat to restrict the current session. **Ask me** requests approval for the entire task. Once approved, Codex can run commands without asking about each one. The approval expires after two minutes. With `ACCESS=confirm-full`, every new chat starts read-only. Open `/access` and confirm **Full access** to allow that chat to use all files and commands available to the bot’s OS account. This includes credentials and other projects. `ACCESS=danger-full-access` gives that permission by default.

Some Linux container hosts block the namespaces Codex uses for sandboxed commands. If a test read fails with a namespace error, set `CFT_READONLY_LANDLOCK=1` and test again with a disposable file. This selects the pinned Codex version’s legacy Landlock backend for read-only tasks. It does not enable sandboxed writes. Use a host that supports namespaces for workspace-only editing.

Keep secrets outside the workspace. Treat attachments and quoted messages as untrusted. Prompts and selected context go to the configured provider. Check your project's data-sharing rules before using a second provider.

**Groups.** Add the bot to a group and send `/connect@YourBotUsername`. Mention it or reply to a message with `/ask` and a question. Group members can see the replies. Each forum topic has a separate session list. See [Telegram's bot privacy settings](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get).

## Agents and reviews

| Agent | Setup | What it can do |
| --- | --- | --- |
| Codex CLI | Use `/setup` and sign in. | Inspect files, read attachments and make changes within the host's access limit. |
| OpenCode | Install [OpenCode](https://opencode.ai/docs/) under the bot's OS account. Sign in and set `OPENCODE_MODEL=provider/model` using a name from `opencode models`. | Answer text questions and inspect code. The bot blocks edits and shell commands for this provider. |
| Claude Code | Install the Claude CLI and sign in on the host. Set `CLAUDE_BIN` if needed. | Answer questions and inspect files with read, glob and grep tools. |
| Gemini | Sign in to Antigravity CLI (`agy`) and set `GEMINI_BACKEND=agy`, or use `GEMINI_BACKEND=gemini` with an authenticated Gemini CLI. | Answer text questions and inspect code. The available sign-in methods depend on your Google account. |
| Claude or Gemini through OpenCode | Set `CLAUDE_OPENCODE_MODEL` or `GEMINI_OPENCODE_MODEL` to a configured OpenCode model ID. | Use the same inspection permissions and provider billing as OpenCode. |

For an OpenCode model that needs no key, check `opencode models` for a free option. Availability changes. Check the provider’s data policy before sending private code.

Restart after changing host settings. Set `OPENCODE_BIN` if the executable is outside PATH. Use `/provider` to switch agents. Each agent keeps a separate thread. The Railway image includes Codex, OpenCode, Claude Code and Antigravity.

**Simple mode** starts with one agent. Open `/mode` and choose **Advanced** to manage the queue or enable `/workflow reviewed`. The other provider receives the request, answer and available source excerpts for an independent review. A review can include earlier edits in the same files. It covers up to ten reported files and 18,000 characters. When no source is available, the bot labels the review as answer only. Both calls may count against your usage.

### Work on more than one project

Set `WORKSPACE` to a parent directory and `PROJECTS='{"shop":"shop","api":"services/api"}'` in the host settings. Restart, send `/project` and choose a folder. Selecting it again resumes the latest available project chat. Use `/new` for another conversation or `/topic shop` inside a connected Telegram forum topic.

In Advanced mode, open `/team` to choose a classifier, developer and reviewers for the project. Review the proposed plan before approving edits. Each reviewer receives the task and supporting material. Parallel reviews can incur charges from several providers.

For example, set `PROJECT_CHECKS='{"shop":"test"}'` for a trusted npm test script. In a private chat, open `/worktree shop`, then `/checks`. Check the command and changes before confirming. Checks run project code and require full access. **Review & fix** permits one repair attempt followed by verification. Inspect the result with `/diff`.

Use `/release` for a preview from committed worktree changes. To enable draft pull requests, install and authenticate GitHub CLI on the host and configure `GITHUB_DRAFTS='{"shop":{"repo":"owner/shop","base":"main"}}'`. Push your branch separately. The bot checks the remote branches before creating a draft and asks for confirmation. You handle merging and publication.

## Telegram commands

| Task | Commands |
| --- | --- |
| Open the controls | `/menu` · `/help` · `/mode` · `/access` |
| Start or resume a conversation | `/new Tests` · `/sessions` · `/use 2` · `/search words` |
| Organize conversations | `/rename Tests` · `/archive` · `/archived` · `/restore 2` |
| Choose an agent and model | `/provider` · `/model` · `/effort` · `/compact` |
| Request a review or return to one agent | `/workflow reviewed` · `/workflow solo` |
| Check the host and Codex limits | `/status` · `/health` · `/usage` · `/alerts` |
| Manage Codex accounts in private | `/accounts` · `/addaccount work browser` · `/account work` · `/logout work` |
| Choose a workspace | `/project` · `/worktree` · `/changes` · `/diff` |
| Configure a project in private | `/team` · `/budget` · `/checks` · `/release` |
| Manage pending work | `/queue` · `/stop` · `/queue clear` · `/queue resume` |
| Send a file from the outbox in private | `/download report.pdf` |
| Use a group | `/connect` · `/ask question` · `/disconnect` |

**Accounts.** Your first Codex login is called `main`. Use `/addaccount work device` on a remote server. Each login has a separate Codex home. To display friendly names, set `CODEX_ACCOUNT_LABELS='{"main":"Primary","work":"Work team"}'` on the host. Keys identify login directories. Labels appear in private controls. The account picker shows the lower remaining percentage across usage windows. Tap an account to check its reset times in UTC before switching. A short excerpt of the last turn can follow you across agents or logins.

**Alerts.** The bot posts a new quiet private alert at 80%, 60%, 40% and 20% remaining in the 5-hour window, and at 50% and 10% remaining weekly. Alerts are deduplicated per account and window across restarts. When several milestones pass between checks, only the most urgent is posted. There are no reset notices. Use `/alerts` to turn alerts on or off. Checks run after tasks and every five minutes. Account switching defaults to manual; `/routing auto` enables experimental quota-based switching. Retries remain manual.

**Files.** Attach an image, text file, PDF, DOCX or XLSX file up to 12 MiB. Document support depends on the tools installed on your host. For voice transcription, install `faster-whisper` and set `WHISPER_PYTHON` to that environment's Python executable.

## How it works

`index.js` polls Telegram over HTTPS. `bridge.js` checks the sender and routes the request to a session. SQLite stores the queue and history. `providers.js` starts the selected CLI and, when requested, a separate reviewer. `telegram.js` updates the progress message and delivers the answer.

The queue holds up to 20 jobs. Independent accounts and workspaces can run concurrently; shared accounts and overlapping workspaces stay serial. After a restart, interrupted jobs are discarded and waiting work is paused. Inspect the working directory before using `/queue resume` in private. Stopping a task clears its waiting requests and leaves completed edits in place.

### Storage and upgrades

Local installations keep the database, settings and credentials under `~/.code-from-telegram/`. Railway uses `/data/bridge`. Protect these unencrypted files. Stop the service and back up the directory before upgrading. The installers keep a separate copy of the application under `app/` and leave existing installations untouched.

To import one desktop conversation, run `node snapshot.js` from the checkout in that Codex session. Review `~/.code-from-telegram/desktop.json` before using `/desktop`. The snapshot includes up to 20 recent text messages. Later changes stay separate.

## Contributing

Built and maintained by [@abhatia1435](https://github.com/abhatia1435). [Browse the commit history](https://github.com/abhatia1435/code-from-telegram/commits/main/) or [report a bug](https://github.com/abhatia1435/code-from-telegram/issues/new).

Run `npm ci` and `npm test` with Node.js 24.2 or newer. Tests use temporary storage and run without a Telegram token or a ChatGPT login. For fixes, include a regression test and describe the behavior you verified. Remove tokens, login codes and private chat details from reports and screenshots.

## License

[MIT](LICENSE)

## Task control and remaining limits

Every task result includes elapsed time and reported tokens. Account names and quota readings are omitted from the footer. Use `/usage` or `/accounts` for current limits.

Independent accounts and project folders can run concurrently. Shared accounts and overlapping folders stay serial. Stop interrupts the worker process tree and clears that conversation's waiting requests; use `/stopall` in private to stop all work. Sign-out interrupts the selected account's work without blocking other accounts. Inspect partial edits before retrying.

Plain messages during a running task steer it by interrupting and restarting with the original request and correction. Use `/ask next task` to queue a separate request.

**Experimental account routing.** Account selection defaults to manual. In private, use `/routing auto` or Accounts → Routing to enable quota-based switching for ordinary private Codex tasks. When the selected account is exhausted, the next connected account with confirmed capacity handles the task. A separate “Switched to [name] account” message announces account changes in private, without repeating it on subsequent tasks using the same account. Threads stay separate, with the last turn handed over. Unknown limits keep the selected account; if no account has confirmed capacity, the task does not start. Failed tasks are never replayed automatically. Approved plans, checks, compaction, desktop imports and group tasks keep the selected account. Use `/routing manual` to disable it.

**Images.** Ask Codex for an image or screenshot in a private chat with write access and the required generation tools. The bot can deliver up to four PNG, JPEG or WebP images per turn, each up to 12 MiB. PNG/JPEG previews include a Download original button; WebP and rejected previews are sent as documents. Generation depends on the agent's available tools. Group chats do not receive automatic exports.
