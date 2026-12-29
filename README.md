<p align="center">
  <img src=".github/assets/code-from-telegram.png" width="100%" alt="Code from Telegram. Run your coding agents without opening your laptop. A friendly blue bot beside a Telegram chat bubble.">
</p>

# Code from Telegram

**Give your coding assistant a task from Telegram. Get the result in the same chat.**

Fix a website bug, ask how your project works, or run its tests without sitting at your computer. Send a message from your phone, follow the progress, and come back to the conversation later.

Code from Telegram connects your own Telegram bot to a coding assistant running on your computer or server. It works with Codex, OpenCode, Claude Code and Gemini. **Codex can edit files. The other assistants currently answer questions and inspect code.**

[Get started](#get-started) · [Everyday uses](#everyday-uses) · [Help and settings](#help-and-settings)

[![Tests](https://github.com/abhatia1435/code-from-telegram/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/abhatia1435/code-from-telegram/actions/workflows/test.yml)
[![License](https://img.shields.io/badge/license-MIT-16806b)](LICENSE)

## Everyday uses

**Fix something when you notice it.** Attach a screenshot and tell Codex: “The contact form fails on mobile. Find the cause, fix it and run the tests.” Editing must be enabled first. Review the changes before putting them on your live site.

**Understand code without opening your editor.** Ask: “Where do we calculate delivery charges? Explain it in plain English.” Useful when you need a quick answer about a project.

**Keep a task moving while you do something else.** Ask Codex: “Run the tests and summarize any failures.” The bot updates its progress in Telegram and sends the result when it finishes.

Work on several projects at once. Each project keeps its own conversation, and switching chats leaves the other tasks running. Use **Sessions** to return to an earlier chat, or link an existing Telegram group topic to it.

## What it looks like in Telegram

Choose a conversation, switch assistants or change reasoning with the buttons in your chat.

<p align="center">
  <img src=".github/assets/telegram-controls.png" width="386" alt="Telegram account usage alerts and the Simple menu, with buttons for sessions, model, reasoning, accounts and projects">
  <br>
  <sub>Earlier UI example. Account and project names were obscured with AI. Usage alerts have since changed; this is not a screenshot of every v1.0 control.</sub>
</p>

## What you need

- A Telegram account and your own bot, created with [BotFather](https://t.me/BotFather).
- A computer or server with your project files. It must stay running while tasks work.
- Access to a supported coding assistant. Provider subscriptions or API charges may apply.

The bot is free and open source. You run it yourself; it is not a hosted service. A cloud server can keep it available while your laptop is off, but hosting costs extra. First-time setup involves installing software and signing in to your assistant.

## Get started

### 1. Download the project

[Download the ZIP](https://github.com/abhatia1435/code-from-telegram/archive/refs/heads/main.zip) and extract it. If you use Git:

```sh
git clone https://github.com/abhatia1435/code-from-telegram.git
cd code-from-telegram
```

### 2. Install on one computer

**Windows:** double-click `setup.cmd`. Follow the prompts and choose your project folder. The installer sets up Node.js and starts the bot when you sign in. Keep the PC awake.

**Linux:** run `bash setup.sh` as your normal user. You need Git, Bash, curl, tar, xz, sha256sum and a systemd user session. The installer supplies Node.js.

Use a new bot for setup. Create it with BotFather's `/newbot` command, then enter its token in the installer. Keep the token private. Follow the pairing link and confirm your Telegram account on the computer.

<details>
<summary>Run on Railway, macOS or a custom server</summary>

**Railway:** install Node.js 24.2 or newer and the [Railway CLI](https://docs.railway.com/cli), then run:

```sh
railway login
node deploy-railway.js --check
node deploy-railway.js
```

The last command creates a billable project after confirmation. It sets up one worker and persistent storage. Each run creates a new project, so check the dashboard before retrying. Your local files and assistant logins are not copied. Add your project and sign in on the server. Run only one bot instance per Telegram token.

**macOS or custom service:** install Git and Node.js 24.2 or newer. Run `npm ci`, copy [`.env.example`](.env.example) to `~/.code-from-telegram/.env`, fill in your bot settings, then run `npm start`. Restrict that settings file to your OS account.

</details>

### 3. Connect your assistant

Open your bot in a private Telegram chat and send `/setup`. Choose Codex and follow the sign-in instructions. Start with one assistant; you can add others later.

Send this first:

```text
Read this project and explain what it does in five sentences. Do not change any files.
```

New installations start in **read-only mode**, so this is a useful first check.

### 4. Allow edits when you are ready

To let Codex change project files, set these values in the bot's `.env` file and restart it:

```dotenv
WORKSPACE=/absolute/path/to/your/project
ACCESS=workspace-write
```

Replace the example path with your project folder. Use version control and review changes before publishing them. Stopping a task does not undo edits it has already made.

## During a task

You can use normal language. You do not need to memorize a command list.

- Send another message to correct a running task. The bot restarts that turn with your update and keeps separately queued requests.
- Use `/ask` followed by a new request to queue a separate task.
- Tap **Pause** to keep the task for later. Tap **Resume** to continue it.
- Change **Reasoning**, **Model**, **Agent** or **Account** while work is running. The bot interrupts that turn and continues the saved task with your new choice. If you paused it yourself, it stays paused until you resume.
- Tap **Stop** to terminate the worker and clear that conversation's waiting requests.
- Open **Sessions** to resume a conversation, or **Projects** to change projects.

Pausing preserves the request, conversation and partial files; it does not undo completed actions. Approved workflows and project checks require Stop before changing execution settings.

Results end with elapsed time and reported token use for that request. The count includes input context, cached input and output across the task's model calls, so it can be much larger than the final answer. Earlier requests are excluded. Missing or zero measurements show elapsed time only. Progress updates stay in the working card; the completed reply shows the result. Separate alerts tell you when account capacity is getting low. A short message tells you when the bot switches accounts.

## Help and settings

Start with `/menu`. Most people can stay in Simple mode.

- `/new` starts a conversation; `/sessions` returns to one.
- `/accounts` manages logins; `/usage` shows remaining capacity.
- `/project` chooses a project; `/diff` shows code changes.
- `/pause` saves a running task; `/resume` continues it.
- `/stopall` stops all work in private chat, including tasks in other conversations.
- `/health` checks the connection; `/help` lists commands.

<details>
<summary>Usage alerts and automatic account switching</summary>

Alerts arrive at **80%, 60%, 40% and 20% remaining** in the 5-hour window, and **50% and 10% remaining** weekly. The bot checks after tasks and every five minutes. Each milestone is reported once per account and usage window. If several milestones pass between checks, only the most urgent is posted. There are no reset messages. Use `/alerts` to turn alerts on or off.

Account selection defaults to manual. Experimental `/routing auto` switches an ordinary private Codex task to another connected account when the selected account is exhausted and another has confirmed capacity. You get a “Switched to [name] account” notice. Threads stay separate; a short excerpt of the previous turn carries over.

If Codex rejects a request for exhausted quota before work starts, the bot tries another account once per login. It skips the rejected login for five minutes even if the quota report is stale. If work already started, it explains the interruption without replaying edits; the next request checks another account. Approved plans, checks, compaction, desktop imports and group tasks keep the selected account. Use `/routing manual` to turn automatic switching off.

</details>

<details>
<summary>Other assistants, files and images</summary>

Codex supports editing and attachments. OpenCode, Claude Code and Gemini currently support questions and code inspection. Each assistant keeps its own conversation history. Use `/provider` to switch.

For OpenCode, install and sign in on the host, then set `OPENCODE_MODEL` to a provider/model from `opencode models`. For Claude Code, install its CLI and sign in. For Gemini, sign in to Antigravity CLI and set `GEMINI_BACKEND=agy`, or use `GEMINI_BACKEND=gemini` with Gemini CLI. The Railway image includes these tools, but you still need to authenticate them. Restart after changing host settings.

Attach images, text files, PDFs, DOCX or XLSX files up to 12 MiB. Document reading depends on the tools installed on the host. Voice transcription requires optional local Whisper setup.

Ask Codex for a screenshot or image in a private chat with write access and the necessary tools. The bot can return up to four PNG, JPEG or WebP files, each up to 12 MiB. PNG and JPEG previews arrive with the original image file attached automatically. Image generation depends on the assistant's available tools. Group chats do not receive automatic exports.

Ask for a report, spreadsheet, document or ZIP and it arrives as an attachment with a readable filename. Up to four requested files, each under 12 MiB, can be attached per task. The bot collects only that task’s final exports. `/download` remains available for retries and older saved files.

</details>

<details>
<summary>Multiple projects, reviews and GitHub</summary>

Set `WORKSPACE` to your projects' parent folder and add `PROJECTS='{"shop":"shop","api":"services/api"}'` to the host settings. Restart and use `/project`. Choosing a project again resumes its chat. `/new` starts another conversation in that project.

Up to five independent projects can run at once, even on the same login. Tasks sharing a conversation, provider thread or overlapping folder wait their turn. Use `/worktree` for a separate Git working copy when you need isolated changes. Account selection stays manual, and the queue holds up to 20 jobs.

After a host restart, ordinary private tasks are saved with a **Resume** button. Check partial changes before continuing. Approved workflows and checks require a fresh review. Nothing that already started is replayed automatically. Use `/queue resume` for other saved waiting work. Paused or recovered tasks do not block unrelated conversations. Completed replies that fail to send are saved and retried; `/queue` includes a **Retry replies** button when needed.

Advanced mode adds `/team` for project roles and reviewers. A second assistant can review changes, with additional provider usage. Plans require approval before edits begin.

Set `PROJECT_CHECKS='{"shop":"test"}'` for a trusted npm test script. Open `/checks` in a private worktree chat and confirm the command. Checks run project code and require full access. **Review & fix** allows one repair attempt followed by verification.

`/release` previews committed worktree changes. Draft pull requests require GitHub CLI authentication and a setting such as `GITHUB_DRAFTS='{"shop":{"repo":"owner/shop","base":"main"}}'`. Push the branch separately. The bot asks before creating a draft for an eligible private repository. You handle merging and publication.

To connect a group, add the bot and send `/connect@YourBotUsername`. Approve additional groups through `/groups` in private chat. Inside each project topic, send `/link` and choose the existing conversation. The topic then shares that conversation and its saved context with your DM. Its provider buttons apply to the linked conversation, including when the setup menu is enabled. Switching one topic does not change your DM selection. `/topics` shows the saved links.

Only the owner can issue commands, but group members can read replies. Linked topics accept ordinary messages from the owner. If Telegram privacy mode prevents those messages from reaching the bot, mention the bot or make it a group administrator. Unlinked topics keep their own conversations. Restore the bot database when changing hosts to retain links; fresh installations cannot discover old topic IDs automatically.

</details>

<details>
<summary>Permissions, backups and troubleshooting</summary>

Only your configured Telegram user can issue commands or use buttons. Project prompts and selected context go to your chosen AI provider. Keep secrets outside the workspace and check your provider's data policy.

`/access` can restrict a conversation. **Ask me** approves a whole task, not every individual command. `ACCESS=confirm-full` starts new chats read-only and lets you explicitly grant full host access in private. `ACCESS=danger-full-access` gives that access by default, including access to credentials and other projects. Use it only when that is what you intend.

Local data lives in `~/.code-from-telegram/`; Railway data lives in `/data/bridge`. These files include credentials and conversations. Stop the service and back up the directory before upgrading. Version 1.0 moves application modules into `src/` and tests into `test/`; use the complete release, not individual replacement files. Existing conversations, account logins and project folders keep their locations.

On Linux, inspect the service with `systemctl --user status code-from-telegram` and its logs with `journalctl --user -u code-from-telegram -f`. `loginctl enable-linger` allows startup before login. Windows supports `.\setup.ps1 -Check`; Linux supports `bash setup.sh --check`.

Some Linux containers block Codex's sandbox namespaces. For read-only tasks, `CFT_READONLY_LANDLOCK=1` selects the pinned Codex version's legacy backend. Test it with a disposable file. Workspace editing needs a host that supports the sandbox, or an explicit full-access setup.

For a Railway migration, use `node deploy-railway.js --standby` to prepare a worker without starting Telegram polling. `CFT_GITHUB_REPOS='{"app":"owner/repo"}'` checks out missing projects; existing copies keep local changes. Private checkout can use a read-only, repository-scoped `CFT_GITHUB_TOKEN`. Sign in to assistants on the new host, stop the old poller, then enable the new one with `CFT_STANDBY=0`.

For Codex sign-in issues, see the [authentication guide](https://developers.openai.com/codex/auth/). To import a desktop conversation, run `node snapshot.js` from that Codex session, review the saved `desktop.json`, then use `/desktop`.

Provider failures name the assistant and explain the cause when enough evidence is available. Login errors point to reconnection; model errors point to `/model`; missing provider conversations point to `/fresh`. Starting fresh does not restore the old provider context. Codex account names appear only in private failure messages. Reconnect the affected Codex account through `/accounts` in private, signing it out first if it still appears connected. Reconnect other assistants on the host.

Rate limiting asks you to wait without declaring your account exhausted. Quota errors explain whether automatic switching was attempted. Connection errors suggest checking `/health` and provider status. Unrecognized failures say the cause is unknown. Raw provider diagnostics are not copied into Telegram. A task deadline is reported as **Timed out**, separately from your Stop action. Check partial changes before retrying; a failed task is not automatically replayed after work starts.

Codex usage resets for every run, including follow-ups in the same conversation. The bot ignores unchanged metadata from the previous run, counts fresh measurements in full and avoids counting live usage twice when the final total arrives. If a provider omits usage, the bot cannot reconstruct it.

</details>

## Contributing

Found a bug or a confusing step? [Open an issue](https://github.com/abhatia1435/code-from-telegram/issues/new) with what you tried and what happened. Remove private code, tokens and account details.

For code changes, use Node.js 24.2 or newer, run `npm ci` and `npm test`, and include a regression test where useful. Tests do not require a Telegram token or assistant login.

Built by [@abhatia1435](https://github.com/abhatia1435). [MIT license](LICENSE).
