# MaoGPTTGBot

A TypeScript Telegram bot for private conversations with OpenAI. Each approved Telegram user gets a separate chat that survives restarts. The bot uses long polling, so it can run on a computer with outbound internet access.

## First run

Use Node.js 20.19 or newer and npm. Run these commands in PowerShell from the project directory.

```powershell
npm.cmd ci
if (!(Test-Path -LiteralPath .env)) {
  Copy-Item -LiteralPath .env.example -Destination .env
}
```

Open `.env` locally. Keep credentials out of chats and Git. Existing process environment variables override the file.

| Setting | Value |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Create a bot with `/newbot` in [@BotFather](https://t.me/BotFather) and copy its [bot token](https://core.telegram.org/bots/tutorial#obtain-your-bot-token). |
| `OPENAI_API_KEY` | Use an [OpenAI project key](https://platform.openai.com/api-keys). [API usage is billed separately from ChatGPT](https://developers.openai.com/api/docs/quickstart). |
| `OPENAI_MODEL` | Choose a [model](https://developers.openai.com/api/docs/models) that accepts text and images and produces text on the Responses API. The bot also uses it for summaries. |
| `ALLOWED_USER_IDS` | Comma-separated numeric Telegram user IDs. Leave this blank to start with AI access disabled. |

```powershell
npm.cmd run check
npm.cmd start
```

1. Open the bot's private chat and send `/id`. The bot returns your numeric ID without contacting OpenAI.
2. If you haven't set `ALLOWED_USER_IDS`, stop the process with Ctrl+C, add your ID to that setting, and run `npm.cmd start` again. Restart after any change to `.env`.
3. Send `/start`, then a message. Try an image with a question in its caption. Each approved user's requests draw on the same API key.

Use one running instance per token and history directory. The bot ignores groups, channel posts and edited messages. It processes each user's messages in order while allowing other users to chat concurrently.

## Chat commands

| Command | Effect |
| --- | --- |
| `/start`, `/help` | Show instructions without clearing history. |
| `/id` | Show the sender's Telegram ID, even before approval. |
| `/compact` | Summarize older exchanges if at least two are available. |
| `/reset` | Delete the sender's local conversation, including its summary and image references. Messages in Telegram remain. |

Long replies are split into plain-text messages at [Telegram's message limit](https://core.telegram.org/bots/api#sendmessage). Send photos or JPEG, PNG and static WebP documents up to 8 MiB each. With no caption, the bot describes the image. Each item in an album is handled as a separate message.

## What the bot remembers

The bot keeps one plaintext file per user at `data/history/<user-id>.json`. A successful exchange stores the user's text, the answer and, when applicable, a [Telegram file ID](https://core.telegram.org/bots/api#getfile). These files are local and unencrypted. Restrict access to this folder and to `.env`. Git ignores both.

**Images.** The bot downloads image bytes into RAM, sends a [base64 image input](https://developers.openai.com/api/docs/guides/images-vision) to OpenAI, and keeps no image files or image cache. Once a request finishes, the runtime can reclaim that memory. Garbage collection has no guaranteed deadline. A file ID has no local expiry. It disappears when its exchange is summarized or the user runs `/reset`.

For follow-ups, the bot downloads the most recent image from the previous two exchanges, if available. This can add image token charges to those requests. After that, it relies on the discussion. Resend the image if you want another close look. A Telegram token or token-bearing file URL is never needed in the OpenAI prompt.

**Long chats.** Short chats need no manual compaction. Before the next answer, the bot summarizes older text if saved history reaches 40 exchanges or exceeds 32,000 UTF-16 code units, including any previous summary. This is a cost and context budget chosen for the bot. It does not measure a model's exact token limit.

A summary costs one additional model call. The bot keeps up to six recent exchanges verbatim within a 12,000-unit budget. In a short history with six exchanges or fewer, it tries to keep the newest one. The summary replaces older turns and can omit details. It includes text about images but receives no image bytes or file IDs. An incomplete summary or answer leaves the prior file intact.

Requests use [manually supplied context](https://developers.openai.com/api/docs/guides/conversation-state) with `store: false`. Telegram and OpenAI handle data separately from this bot's local files. See [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) for service-side retention.

## Development and troubleshooting

- `npm.cmd run dev` runs the TypeScript entry point with automatic restarts on source changes.
- `npm.cmd run check` typechecks the source and tests, runs the offline suite, and builds `dist/`. The suite uses fake credentials and simulated API responses. No API billing is needed.
- `npm.cmd run build` refreshes the compiled files used by `npm.cmd start`.
- For a live check, tell the bot a short fact, restart it, and ask about that fact. Send a photo, then ask a follow-up. Run `/compact` and check continuity. Finally use `/reset` to remove that test conversation.
- For a Telegram 401, check the bot token. For a 409, check for another polling process or an existing webhook. For OpenAI errors, check the project key, model access and billing. The bot omits provider error bodies from its logs.
