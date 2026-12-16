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

You'll need Git, Node.js 24.2 or newer, a ChatGPT account with Codex access, and your numeric Telegram user ID.

Create a dedicated bot with [BotFather](https://t.me/BotFather) using `/newbot`. Save the full token somewhere private. The digits before the colon are the **bot ID**. Your **owner ID** is the numeric ID of your personal Telegram account.

```sh
git clone https://github.com/dns-utilities/code-from-telegram.git
cd code-from-telegram
npm ci
```

### Windows

Run `.\setup.ps1` in PowerShell. It prompts for both IDs and the token, writes `~/.code-from-telegram/.env`, and starts the bot in the foreground. Press Ctrl+C to stop it.

To start the bot whenever you sign in to Windows, stop the foreground process and run `.\setup.ps1 -AutoStart` once. You can manage the task under **Code from Telegram** in Task Scheduler.

### Linux and macOS

```sh
mkdir -p ~/.code-from-telegram
cp -n .env.example ~/.code-from-telegram/.env
chmod 600 ~/.code-from-telegram/.env
```

Fill in `TELEGRAM_OWNER_ID`, `TELEGRAM_BOT_ID` and `TELEGRAM_BOT_TOKEN` in that file. Run `npm start` from the checkout. Keep the process running and the host online. Only one process can poll a bot token.

### Choose a project and access level

By default, Codex has read-only access to this checkout. To work on another repository, edit `~/.code-from-telegram/.env` and restart the bot.

```dotenv
WORKSPACE=/absolute/path/to/your/project
ACCESS=read-only
```

Set `ACCESS=workspace-write` to let Codex change files. **The bot runs commands without asking for approval.** Start with a repository you can restore. Keep credentials out of the workspace and treat files and quoted messages as untrusted input.

### Sign in to Codex

Send `/login browser` in a private chat and finish signing in on the computer running the bot. Select the workspace you want Codex to use. On a server without a browser, use `/login device` if your account allows device codes. If you see a request for administrator approval, check the [Codex sign-in options](https://developers.openai.com/codex/auth/).

Send `/health` to check the connection, then try the [session example](#example-switch-between-coding-sessions).

### Use a group

Add the bot to one group and send `/connect@YourBotUsername` as yourself. Mention the bot, reply to it, or reply to a message with `/ask` and a question. Telegram's [privacy settings](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get) affect which messages a bot receives.

Only your Telegram ID can start work or use the buttons. Everyone in the group can see the replies. Each chat and forum topic has a separate list of sessions.

## Accounts, agents and reviews

Existing sessions keep their numbers and Codex threads. Your original login is called `main`. Back up the bot's data directory while the bot is stopped before upgrading.

| Command | What it does |
| --- | --- |
| `/accounts` | Show Codex logins, remaining usage and reset times in a private chat. |
| `/addaccount work browser` | Sign in to a separate Codex home. Use `device` on a headless host if your workspace permits it. |
| `/account work`, `/account main` | Choose a Codex login for the active private session. Switching is manual. |
| `/logout work` | Sign out of the named login. Plain `/logout` signs out of `main`. |
| `/provider opencode`, `/provider codex` | Change the agent for this session. Each agent and Codex login resumes its own thread. |
| `/workflow reviewed`, `/workflow solo` | Ask the other agent for an independent review or turn reviews off. Solo is the default. |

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
| `/download report.pdf` | Send a file from the checkout's `outbox/` directory in a private chat. |
| `/desktop` | Start a private session from a saved desktop conversation. |
| `/disconnect`, `/logout` | Unlink the group or sign out of Codex from a private chat. |

Attach an image, text file, PDF, DOCX or XLSX file up to 12 MiB. The host needs tools that can read the document. For optional voice transcription, install `faster-whisper` in a Python environment and set `WHISPER_PYTHON` to that environment's Python executable.

## How it works

1. `index.js` polls Telegram over HTTPS. The host needs no public web server.
2. `bridge.js` checks the sender, finds the active session and queues the request in SQLite. One job runs at a time. The queue holds up to 20 jobs.
3. `providers.js` runs the selected agent and starts a separate reviewer when requested. `telegram.js` edits a progress message as the job runs and replaces it with the answer.
4. `ui.js` formats code blocks, paths and activity summaries using Telegram message entities. Choice buttons expire after 30 minutes or when you continue the conversation.
5. `codex.js` and `services.js` handle sign-in, models, compaction and usage. The bot checks limits after requests and every five minutes. It sends private alerts at 10% and 5% remaining.

The bot holds incoming requests older than 30 minutes for you to resend. After a restart, check for partial changes before sending `/queue resume` in a private chat. The bot skips the interrupted job and continues with waiting jobs.

## Local data

The bot stores its settings, queue, search history and Codex credentials under `~/.code-from-telegram/`. Protect this directory. The files are unencrypted. Signing out leaves previous conversations on disk. The bot uses a separate Codex home from the desktop app, but both processes can work on the same files.

To copy one desktop conversation, run `node snapshot.js` from the checkout inside that Codex conversation. Review `~/.code-from-telegram/desktop.json` before using `/desktop`. The snapshot contains up to 20 recent text messages. It does not sync subsequent edits.

## Development

Run `npm test` from the checkout. The tests use temporary storage and require no Telegram token or signed-in ChatGPT account. When reporting an issue, include your OS, Node version and steps to reproduce it. Remove tokens, sign-in codes and private chat content.

## License

[MIT License](LICENSE).
