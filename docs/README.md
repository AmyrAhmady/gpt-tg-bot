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
| `OPENAI_MODEL` | Defaults to [GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) with medium reasoning for conversations, visual questions and tasks. |
| `OPENAI_COMPACTION_MODEL` | Defaults to [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) for automatic summaries and `/compact`. Summaries run without tools. |
| `OPENAI_TOOLS` | Defaults to `code_interpreter,image_generation,web_search` when omitted. Remove individual names to disable those tools or set `OPENAI_TOOLS=` to disable all hosted tools. Hosted tools can incur additional charges. |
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
| `/pdf` | Combine the latest photo or album. Add a count such as `/pdf 10` to select the last ten individual pictures. |
| `/resend` | Repeat the latest batch using its Telegram file IDs. Photos stay photos and files stay files. This works for older image documents too, without an OpenAI call. |
| `/compact` | Summarize older exchanges if at least two are available. |
| `/reset` | Delete the sender's local conversation, including its summary and image references. Messages in Telegram remain. |

Long replies are split at [Telegram's message limit](https://core.telegram.org/bots/api#sendmessage). Inline source links stay clickable in each part.

## Automatic web search

Ask a question normally, such as “What's the latest stable version of TypeScript?” Terra can choose [web search](https://developers.openai.com/api/docs/guides/tools-web-search) when current information or verification would help. Tap a source domain in the reply to open it. There is no separate search command. Forwarded messages and history summaries cannot trigger searches.

Search queries may use context from the conversation. The bot asks the model to keep personal details out of queries. Remove `web_search` from `OPENAI_TOOLS` and restart to disable web access. [Search calls and retrieved content](https://developers.openai.com/api/docs/pricing) can add to API costs.

## Forwards, replies and files

- **Forward a message.** Forwarded text, captions and supported attachments are treated as material to summarize. A forwarded command such as `/reset` cannot clear history. Tools are disabled on forwarded turns. Send your own question or request separately.
- **Reply to an older message.** Use Telegram's Reply action on your message or the bot's. The bot uses the [original message and selected quote](https://core.telegram.org/bots/api#message) that Telegram includes in the update. A reply can bring a photo or supported document back into context even after compaction or a reset. If Telegram omits the original, send it again. The bot cannot browse arbitrary past messages.
- **Ask about a file.** Attach a photo (up to 8 MiB), or a JPEG, PNG, static WebP, PDF, TXT, Markdown, CSV, TSV, JSON, DOCX, XLSX or PPTX document (up to 19 MiB). For OpenAI requests the combined file budget is about 30 MiB. Add a question as the caption or reply to the file afterward. See [OpenAI file inputs](https://developers.openai.com/api/docs/guides/file-inputs).
- **Make a PDF.** Send 1–10 images as an album with `/pdf` in the caption, or send an album and then ask “Let's create a PDF of these 10 images.” The bot groups Telegram updates by album, in message order. It waits for ten items or 850 ms of quiet. Check the count if the connection is slow. An uncaptioned album gets one acknowledgement. An incomplete album is never padded with unrelated older photos.
- **Request another output.** Ask for a spreadsheet, report, or generated image. With a compatible model, [Code Interpreter](https://developers.openai.com/api/docs/guides/tools-code-interpreter) can create downloadable files and [image generation](https://developers.openai.com/api/docs/guides/tools-image-generation) can return images. The bot accepts up to ten outputs of 19 MiB each. PDFs and other non-image files always arrive as documents. It attempts to remove the temporary OpenAI container after handling the response, even if an upload fails.

### Photo or file

Images arrive as inline Telegram photos by default. Ask for a file upfront to keep the original bytes. For example, “Draw a sunset” gives you a photo, while “Send the sunset without compression” or “Make a transparent PNG logo” requests a document. The bot prepares oversized photos in memory to fit [Telegram's photo limits](https://core.telegram.org/bots/api#sendphoto).

When a response produces images, the chat model makes one additional text-only decision for the batch. It sees the request and short excerpts from the two most recent user messages. No image bytes or Telegram IDs are sent for this decision. If the preference is unclear or the decision fails, the bot sends a photo.

To switch formats later, reply to an image and ask “Send this as a file” or “Send this as a normal photo.” Telegram requires a [new upload to change delivery type](https://core.telegram.org/bots/api#sending-files). The bot can send the largest available Telegram photo as a file, but cannot undo compression or restore transparency once lost.

The `/pdf` command and straightforward English photo-to-PDF requests run locally without a model call. The model can also invoke this feature in other languages. Each image gets its own portrait or landscape A4 page. Images are auto-oriented, fitted without cropping and encoded as JPEG with a white background. The local converter accepts images up to 32 megapixels and limits the longest edge to 2,800 pixels. The finished PDF must fit within 19 MiB.

## What the bot remembers

The bot keeps one plaintext file per user at `data/history/<user-id>.json`. It stores chat text including quoted context, answers and attachment metadata (kind, delivery method, optional filename and [Telegram file ID](https://core.telegram.org/bots/api#getfile)). Incoming and generated files have separate lists. The bot records each successful file delivery so a later upload failure does not lose earlier IDs. These files are local and unencrypted. Restrict access to this folder and to `.env`. Git ignores both.

**Media.** Downloads, local PDFs and generated files pass through RAM. The bot writes no attachment bytes to disk. Once a request finishes, the runtime can reclaim that memory. Garbage collection has no guaranteed deadline. A file ID has no local expiry. Its saved reference disappears when its exchange is summarized or the user runs `/reset`.

For plain text follow-ups, the bot can download the most recent set of images from the previous two exchanges and send [image inputs](https://developers.openai.com/api/docs/guides/images-vision) again. This can add image token charges. Replying to a specific message takes priority. The bot keeps Telegram file IDs and token-bearing file URLs out of the model input.

**Long chats.** Short chats need no manual compaction. Before the next model answer, the bot summarizes older text if saved history reaches 40 exchanges or exceeds 32,000 UTF-16 code units, including any previous summary. This is a cost and context budget chosen for the bot. It does not measure a model's exact token limit.

A summary costs one additional model call. The bot keeps up to six recent exchanges verbatim within a 12,000-unit budget. In a short history with six exchanges or fewer, it tries to keep the newest one. The summary replaces older turns and can omit details. It includes text about images but receives no image bytes or file IDs. An incomplete summary or answer leaves the prior file intact.

Requests use [manually supplied context](https://developers.openai.com/api/docs/guides/conversation-state) with `store: false`. Telegram and OpenAI handle data separately from this bot's local files. See [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) for service-side retention.

## Development and troubleshooting

- `npm.cmd run dev` runs the TypeScript entry point with automatic restarts on source changes.
- `npm.cmd run check` typechecks the source and tests, runs the offline suite, and builds `dist/`. The suite uses fake credentials and simulated API responses. No API billing is needed.
- `npm.cmd run build` refreshes the compiled files used by `npm.cmd start`.
- For a live check, tell the bot a short fact, restart it, and ask about that fact. Send a photo, then ask a follow-up. Run `/compact` and check continuity. Finally use `/reset` to remove that test conversation.
- For a Telegram 401, check the bot token. For a 409, check for another polling process or an existing webhook. For OpenAI errors, check the project key, model access and billing. The bot omits provider error bodies from its logs.
