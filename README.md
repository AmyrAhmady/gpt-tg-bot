# GPTTGBot

GPTTGBot is a self-hosted Telegram bot for private chats with OpenAI. Each approved user has a separate conversation that survives restarts. The bot is written in TypeScript and uses long polling, so you can run it without a public server or webhook.

- Ask questions about photos and documents, or reply to an older message to bring it back into context.
- Get answers with clickable sources when the model chooses to search the web.
- Generate images and downloadable files, or turn a photo album into a PDF locally.

## Quick start

You’ll need Node.js 20.19 or later, npm, a Telegram bot token from [@BotFather](https://t.me/BotFather) (send `/newbot`), and an [OpenAI API key](https://platform.openai.com/api-keys).

### 1. Install and configure

Run `npm ci` from the repository root, then copy [`.env.example`](.env.example) to `.env`.

- Set `TELEGRAM_BOT_TOKEN` to the token from BotFather.
- Set `OPENAI_API_KEY` to your OpenAI project key.
- Leave `ALLOWED_USER_IDS` empty for the first run. This blocks all AI requests until you approve a user.

### 2. Start the bot

```sh
npm run build
npm start
```

Open a private chat with the bot and send `/id`. It returns your numeric Telegram ID without calling OpenAI.

### 3. Grant access

Stop the bot with Ctrl+C. Set `ALLOWED_USER_IDS` in `.env`, substituting your own ID for the example.

```dotenv
ALLOWED_USER_IDS=123456789
```

Run `npm start` again, then send `/start` and your first question. To allow more users, separate their IDs with commas. Everyone on the list shares your OpenAI API budget.

## Using the bot

**Photos and documents.** Attach a file and put your question in the caption. For example, send a spreadsheet with “Which expenses increased the most this month?” The bot accepts Telegram photos up to 8 MiB and files up to 19 MiB each. Supported formats include JPEG, PNG, static WebP, PDF, TXT, Markdown, CSV, TSV, JSON, DOCX, XLSX and PPTX.

**Replies and forwards.** Use Telegram’s Reply action to ask about a specific message, quote or attachment. The bot can use the original when Telegram includes it in the reply. Forwarded messages provide context. The bot skips commands and tools on forwards, so send any instructions separately.

**Generated images.** Images arrive as Telegram photos by default. For original quality or transparency, ask for a file in your first prompt, like “Create a transparent logo and send it as a PNG file.” Switching to a file later can’t undo Telegram’s compression.

**Photo albums.** Send up to 10 photos as one album with `/pdf` in the caption. The bot creates a PDF locally with one image per page, in order, without calling OpenAI.

### Commands

| Command | Action |
| --- | --- |
| `/start`, `/help` | Show instructions and keep the current conversation. |
| `/id` | Show your Telegram user ID, even before approval. |
| `/pdf` | Convert the latest photo or album. Use `/pdf 3` for the last three photos. |
| `/resend` | Send the latest photos or files again in the same format, without regenerating them. |
| `/compact` | Summarize older messages and keep recent exchanges. |
| `/reset` | Clear your local history, summary and attachment references. Messages in Telegram remain. |

## Configuration

Restart after changing `.env`. Environment variables set by the host take precedence. Run one instance per bot token and history directory.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_MODEL` | `gpt-6.1-terra` | Chat, image analysis and tasks with medium reasoning. |
| `OPENAI_COMPACTION_MODEL` | `gpt-6-luna` | Conversation summaries without tools. |
| `OPENAI_TOOLS` | `code_interpreter,image_generation,web_search` | Hosted tools the model can use automatically. |

Choose models available to your OpenAI project that support the enabled features. Remove individual tool names to disable them, or set `OPENAI_TOOLS=` to disable all hosted tools. Local PDF creation and `/resend` still work. Tool calls, image inputs and summaries can add to [API costs](https://developers.openai.com/api/docs/pricing).

## History and privacy

- The bot stores messages, summaries and attachment metadata in plaintext at `data/history/<user-id>.json`. Keep access to `data/` and `.env` restricted. Git ignores both.
- The bot processes attachments in memory and saves only their metadata. It can use Telegram file IDs to fetch images from the last two exchanges for follow-up questions. For older images, reply to the original message.
- At 40 exchanges or over 32,000 characters, the bot automatically summarizes older text before the next model reply. Summarized exchanges lose their file references. Most chats need no manual compaction.
- The bot sends relevant messages and attachments to OpenAI with `store: false`. Telegram and OpenAI handle data separately from the bot’s local history. See [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).

## Development

Run `npm run dev` to watch the TypeScript source for changes. Run `npm run check` to type-check, run the offline tests and build `dist/`. The tests use simulated Telegram and OpenAI responses and require no credentials.

## License

GPTTGBot is licensed under the [Mozilla Public License 2.0](LICENSE).
