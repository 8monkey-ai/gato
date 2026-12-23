# gato

Gato is a conversation harness. An agent and human operators serve the same customer. Gato receives messages from respond.io and Telegram, keeps a lasting record of each conversation, decides when the agent replies, and delivers the replies. `SPECS.md` gives the required behavior.

## Commands

| Command         | What it does                                                                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun install`   | Installs the dependencies.                                                                                                                                                                                                                         |
| `bun start`     | Starts the harness. It reads environment variables.                                                                                                                                                                                                |
| `bun run build` | Compiles the harness and its prompts ahead of time into the executable `dist/gato`, for the platform that runs the build. A type error stops the build. The executable reads only environment variables. It does not read `.env` or `bunfig.toml`. |
| `bun check`     | Checks the format, lints, type-checks, and runs all tests.                                                                                                                                                                                         |
| `bun test`      | Runs the unit tests and the end-to-end tests.                                                                                                                                                                                                      |

Run `bun check` before you report work done and before each commit.

## Tests

- Unit tests are next to the code as `*.test.ts`.
- End-to-end tests are in the top-level `e2e/` folder. A test starts the application as a process with environment variables and a temporary data folder. It uses only the HTTP routes, the data folder, and the network calls of the application.
- Fake HTTP servers replace the channel platforms, the model gateway, and the MCP servers (`e2e/support/`). Each fake records the calls it receives. An HTTPS fake model gateway with the self-signed certificate of `e2e/support/tls/` records the HTTP version of each request.
- Each test name starts with the `SPECS.md` section that it checks. `e2e/journeys.test.ts` checks the acceptance journeys.

## Code layout

| Folder              | Responsibility                                                                  |
| ------------------- | ------------------------------------------------------------------------------- |
| `src/main.ts`       | Assembles the system, validates readiness, and owns startup and shutdown.       |
| `src/channels/`     | The channel abstraction and one folder for each adapter (Telegram, respond.io). |
| `src/conversation/` | Receives messages, removes duplicates, reconciles echoes, and queues turns.     |
| `src/record/`       | The chat folder format and the store.                                           |
| `src/agent/`        | One turn: instructions, summary, attachment preparation, context, generation.   |
| `src/delivery/`     | Message parts, media URLs, pacing, and sends.                                   |
| `src/skills/`       | The skills checkout and the country filter.                                     |
| `src/tools/`        | MCP connections.                                                                |
| `src/nudges/`       | The nudge policy and the periodic check.                                        |
| `prompts/`          | The default files of every instruction that the harness gives to a model.       |

To add a channel, add a folder in `src/channels/` with a `ChannelFactory`, and add the factory to the list in `src/main.ts`. The adapter reads its own environment variables.

## Configuration

All configuration is in environment variables. Invalid values stop the startup with a message that names the variable.

### Harness

| Variable                           | Default                        | Meaning                                                                                                                       |
| ---------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `CONVERSATIONS_DIR`                | (required)                     | The data folder. It must exist and be writable.                                                                               |
| `SKILLS_DIR`                       | (required)                     | The mounted skills checkout.                                                                                                  |
| `PROMPTS_DIR`                      | (the built-in prompts)         | A mounted prompts folder. It replaces all built-in prompts, so it must contain each file of `prompts/`.                       |
| `AGENT_COUNTRY`                    | (required)                     | `MY` or `PH`.                                                                                                                 |
| `AGENT_TIMEZONE`                   | `UTC`                          | IANA timezone for today's date, summaries, the recent-history window, and nudge hours.                                        |
| `AGENT_RECENT_HISTORY`             | `true`                         | The agent sees only the messages of the latest calendar month. `false` shows all. The record and attachments stay complete.   |
| `HTTP_PORT`                        | `3000`                         | Port for webhooks and `/health`, with HTTP/1.1 and cleartext HTTP/2.                                                          |
| `OPENROUTER_API_KEY`               | (required)                     | OpenRouter key.                                                                                                               |
| `OPENROUTER_BASE_URL`              | `https://openrouter.ai/api/v1` | OpenRouter API address.                                                                                                       |
| `AGENT_MODEL`                      | (required)                     | Base conversation model. Each model setting can end with a reasoning effort, for example `openai/gpt-5:high`.                 |
| `SUMMARY_MODEL`                    | `AGENT_MODEL`                  | Model for contact summaries.                                                                                                  |
| `IMAGE_PREPARATION_MODEL`          | (none)                         | Model that describes images. Without it, images go to the main call.                                                          |
| `DOCUMENT_PREPARATION_MODEL`       | (none)                         | Model that reads documents. Without it, documents go to the main call.                                                        |
| `AUDIO_PREPARATION_MODEL`          | (none)                         | Speech-to-text (transcription) model, for example `openai/whisper-large-v3`. Without it, audio goes to the main call.         |
| `TURN_TIMEOUT_SECONDS`             | `120`                          | Maximum time of one turn.                                                                                                     |
| `TURN_MAX_MODEL_CALLS`             | `12`                           | Maximum model calls of one turn, including summary, preparation, tool rounds, and retries.                                    |
| `DELIVERY_MESSAGE_BOUNDARY`        | `\n\n`                         | Text that separates two messages, for example three vertical bars. `\n` and `\t` are escapes. The agent instructions name it. |
| `DELIVERY_PACING`                  | `typing`                       | `typing` or `none`.                                                                                                           |
| `DELIVERY_TYPING_SECONDS_PER_WORD` | `1`                            | Typing pace.                                                                                                                  |
| `NUDGES_ENABLED`                   | `true`                         | Switches automatic nudges on or off.                                                                                          |
| `NUDGES_CHECK_INTERVAL_SECONDS`    | `300`                          | Time between two nudge checks.                                                                                                |
| `NUDGES_MILESTONES_MINUTES`        | `5,35,755,765`                 | Nudge times after the latest real customer message.                                                                           |
| `NUDGES_PERMITTED_HOURS`           | (all hours)                    | For example `09:00-18:00` in `AGENT_TIMEZONE`. Ranges past midnight are permitted.                                            |
| `SHUTDOWN_TIMEOUT_SECONDS`         | `30`                           | Time that accepted work gets to finish after `SIGTERM`.                                                                       |
| `MCP_SERVERS`                      | (none)                         | Names of MCP servers, for example `crm,stock`.                                                                                |
| `MCP_<NAME>_URL`                   | (required for each server)     | Streamable HTTP address of the server.                                                                                        |
| `MCP_<NAME>_BEARER_TOKEN`          | (none)                         | Static bearer token for the server.                                                                                           |
| `MCP_<NAME>_TOOLS`                 | (none)                         | Permitted tools. The agent sees them by their own names.                                                                      |
| `MCP_<NAME>_CONTACT_ARGUMENT`      | (none)                         | Argument that the harness sets to the current contact, for example `identifier`. The agent does not see it.                   |
| `MCP_<NAME>_CONTACT_PREFIX`        | (none)                         | Text before the contact id in that argument, for example `id:`.                                                               |

A reasoning effort is `none`, `minimal`, `low`, `medium`, `high`, or `xhigh`. A model setting without an effort uses the default of the gateway.

### Telegram

| Variable              | Default                    | Meaning                                                 |
| --------------------- | -------------------------- | ------------------------------------------------------- |
| `TELEGRAM_BOT_TOKENS` | (none: Telegram is off)    | Comma-separated bot tokens. Each bot is one connection. |
| `TELEGRAM_API_URL`    | `https://api.telegram.org` | Bot API address.                                        |

### respond.io

| Variable                                | Default                                | Meaning                                             |
| --------------------------------------- | -------------------------------------- | --------------------------------------------------- |
| `RESPONDIO_WORKSPACES`                  | (none: respond.io is off)              | Names of workspace connections, for example `main`. |
| `RESPONDIO_API_URL`                     | `https://api.respond.io/v2`            | Developer API address.                              |
| `RESPONDIO_<NAME>_API_TOKEN`            | (required)                             | Developer API token.                                |
| `RESPONDIO_<NAME>_WEBHOOK_SIGNING_KEYS` | (required)                             | Comma-separated signing keys of the webhooks.       |
| `RESPONDIO_<NAME>_AGENT_USER_ID`        | (none)                                 | The respond.io user of the agent.                   |
| `RESPONDIO_<NAME>_REPLY_CHANNEL_ID`     | (none: the platform selects the route) | A fixed messaging channel for replies.              |
| `RESPONDIO_<NAME>_HANDOFF_LABEL`        | `handoff`                              | Label for each handoff.                             |
| `RESPONDIO_<NAME>_OUT_OF_SCOPE_LABEL`   | `out_of_scope`                         | Label for a handoff by the agent.                   |
| `RESPONDIO_<NAME>_ERROR_LABEL`          | `error`                                | Label for a handoff after an error.                 |

In respond.io, add two webhooks, "New Incoming Message" and "New Outgoing Message", to `https://<host>/respondio/<name>/webhook`. Put both signing keys in `RESPONDIO_<NAME>_WEBHOOK_SIGNING_KEYS`.

## Data folder

Each conversation has the folder `<CONVERSATIONS_DIR>/<connection>/<contact>/`, for example `telegram-123456/987654/` or `respondio-main/42/`.

- `chat.txt` is the recent record in sent-time order. Each entry is a header line and an indented body:

  ```text
  [2026-01-05T10:00:00.000Z] customer {"ref":"m1","attachments":[{"kind":"image","source":"…","file":"attachments/1a2b3c4d-photo.jpg"}]}
    Hello

  [2026-01-05T10:00:05.000Z] agent {"turn":"t1","delivery":"sent","ref":"m2"}
    Hi! How can I help?

  [2026-01-05T10:00:06.000Z] turn {"turn":"t1","trigger":"customer","outcome":"completed","started":"2026-01-05T10:00:01.000Z"}
  ```

  Entry types: `customer`, `operator`, `workflow`, `agent` (messages), `note` (internal notes such as "Nudge" and handoff reasons), `tool` (tool requests and results), and `turn` (turn outcomes). Delivery states are `sending`, `sent`, `confirmed`, `uncertain`, `failed`, and `unsent`. Saved preparation results are in the `prepared` field of their attachment.

- `history/<YYYY-MM>.txt` has the older entries of one UTC month, in the same format. The harness ignores a history file for a month that `chat.txt` holds.
- `attachments/` has the original files.
- `summary.txt` has `Summarized at: <time>`, an empty line, and the summary.

`chat.txt` holds the entries from the start of the UTC month that contains the time 32 days ago. Thus it holds 32 to 63 days. At each save, the harness moves older entries into their history files, and it saves a delayed message for an older month into that month's file. A history file is not written again after that, except for delayed messages and changes to its own entries. A `chat.txt` that holds all the history is valid: the next save of that chat moves its old months.

Why monthly files: a turn uses the latest calendar month, and so does its summary. This is always less than 32 days, so a turn reads only `chat.txt`. Daily or weekly files would make many small files, and yearly files would make a turn read up to a year of history that it does not use. A nudge check and the recording of a message also read only `chat.txt`. Only a turn with `AGENT_RECENT_HISTORY=false` reads all history files, and only a delayed message older than 32 days or the attachment of such a message reads the file of its month.

Edit a chat folder only while no work on that chat is in progress. The next operation on that chat uses the edit without a restart.

To import history, create chat folders in this format. An importer can write all history into `chat.txt`. Imported messages do not start replies, but imported chats can receive nudges.

The harness keeps lines that it cannot read unchanged. The log event `record.damaged` names chats with unreadable entries. A damaged entry in a history file is reported only when an operation reads that file.

## Skills checkout

`SKILLS_DIR` must contain `AGENTS.md` with the repository instructions. Each skill is a folder with a `SKILL.md` file in the [Agent Skills format](https://agentskills.io/specification). The agent can read `SKILL.md` and the `.md`, `.txt`, `.json`, `.csv`, `.yaml`, and `.yml` files of the skill folder, except the files in `scripts/`. Skills must be in `.agents/` or in folders that are not hidden. The harness does not read other hidden folders, for example `.git`. Each turn reads the checkout again and keeps that revision until it ends.

## Operations

- `GET /health` returns `200` when the harness is ready. The response lists the connections, the damaged conversation count, and the nudge state (`reconciling`, `ready`, or `disabled`). The count includes only conversations found damaged on their latest read since startup.
- Each chat-completions model call sends the request field `metadata` with `call_type` (`message`, `nudge`, `summary`, or `preparation`) and `contact_id`, so that the gateway can show them for observability. The audio transcription call sends no `metadata`, because the OpenRouter transcription endpoint has no such field.
- Logs are JSON lines on standard output. They contain identifiers of connections, contacts, messages, and turns, but no message text. Each event about a chat names it with the fields `connection` and `contact`. Configured secrets are replaced with `[secret]`.
- The harness stops reading a respond.io notification body after 1 MiB, because it reads the body before it checks the signature. It logs `respondio.notification_too_large`, does not record the notification, and returns `200`. A non-`200` response counts toward the respond.io webhook error limit, and that limit can disable all webhooks of the workspace.
- On `SIGTERM`, the harness stops new work. respond.io notifications get `503`, also a notification whose body is still arriving, so that respond.io sends them again later. Telegram polling stops, and the harness records no more updates of a batch that it received. Telegram keeps these updates, and the next instance gets them. A nudge check that runs starts no more nudges. Work that the harness accepted before `SIGTERM` can finish until `SHUTDOWN_TIMEOUT_SECONDS`: running turns, turns for customer messages that wait for a running turn or for their file downloads. Then the turns stop, and the record keeps what was sent. A file download that did not end is done again by the next turn that needs the file.
- A send that is in progress when `SHUTDOWN_TIMEOUT_SECONDS` ends still finishes, so the harness can need some seconds more to stop. Set the stop grace period of the platform longer than `SHUTDOWN_TIMEOUT_SECONDS`, for example `SHUTDOWN_TIMEOUT_SECONDS` plus 30 seconds. The default is 30 seconds for Kubernetes (`terminationGracePeriodSeconds`) and 10 seconds for `docker stop`. If the platform ends the process before the send finishes, the next read of the chat changes the send to `uncertain`.
- `Dockerfile` compiles the harness and its prompts ahead of time into one executable of machine code, and runs it on `gcr.io/distroless/cc-debian12` as uid `1000`. The image has no shell and no Bun installation. Mount the data folder and the skills checkout. The publish workflow builds `linux/amd64` and `linux/arm64` each on a runner of that platform, and then pushes one multi-platform image.
- To change the prompts without a new image, mount a folder with each file of `prompts/` and set `PROMPTS_DIR`. Each turn reads the files again and keeps them until it ends. A missing or empty file stops the startup or fails the turn. The log event `prompts.problems` names other files in the folder, but not hidden files and folders.

## Platform limits and decisions

- The executable uses the ahead-of-time compiler of Bun (`bun compile`) with `--trim`. Both are experimental. `--trim` removes the Bun and Node.js APIs that the code never calls. A call to a removed API throws `ERR_FEATURE_REMOVED`. `bun test` runs the source files, so it cannot find this error. Only a test of the executable finds it. The compiler cannot cross-compile, so each platform builds on its own machine. The executable has no JIT, and it refuses code from strings (`eval`, `new Function`), so zod validates with its own compiled code and does not generate code at run time.
- `bun start` and the executable send HTTPS requests with the experimental HTTP/2 client of Bun (`--experimental-http2-fetch`). Bun has no configuration file setting for it, so `package.json` sets the flag for both commands. The client offers HTTP/2 and HTTP/1.1 in the TLS handshake, and the service selects one, so a service without HTTP/2 continues to work. Plain `http://` addresses always use HTTP/1.1. OpenRouter, the Telegram Bot API, media downloads, and MCP servers thus use HTTP/2 when they offer it. One connection then carries all requests to a service at the same time, for example the long polling of Telegram and the replies.
- The respond.io SDK sends its requests with axios through `node:http`, which has only HTTP/1.1, and it has no setting for its transport. Its requests stay on HTTP/1.1. The harness downloads respond.io media with `fetch`, so these downloads use HTTP/2 when the media host offers it.
- The `fetch` of the harness uses no HTTP/3. Bun can change to HTTP/3 when a service announces it (`--experimental-http3-fetch`), but this is a second experimental client. The Telegram Bot API does not offer HTTP/3, and many networks block the UDP traffic of HTTP/3. HTTP/3 gives the most on networks that lose packets, and not on connections from a server that stay open.
- The HTTP server of the harness (webhooks and `/health`) uses the experimental HTTP/2 server of Bun. The hosting platform terminates TLS in front of it (`SPECS.md` §10), so the harness gets plain HTTP. A proxy that starts a connection with HTTP/2 ("prior knowledge", also named h2c) gets HTTP/2. All other connections get HTTP/1.1, so a platform that sends HTTP/1.1 continues to work. Some platforms send HTTP/2 to the container only when the operator enables it, for example "end-to-end HTTP/2" on Cloud Run. The harness does not serve HTTP/3, because HTTP/3 needs TLS and a UDP port in the harness. The platform can offer HTTP/3 to the senders at its own edge.
- Telegram bots cannot see messages that people send from other accounts. The Telegram record has the customer messages and the messages of the bot.
- Telegram uses long polling (`getUpdates`), so the harness needs no public address for Telegram. A Telegram update is confirmed only after the harness saved it. A bot that has a webhook cannot use long polling.
- Telegram has no assignment, no internal notes, and no labels. All Telegram conversations are agent-owned, nudge notes stay in the chat folder, and the agent gets no handoff tool.
- respond.io has no typing indicator. Pacing still applies.
- respond.io gives no assignment in a form that the harness can watch without more events, so the harness asks respond.io for the assignee before each turn and each nudge.
- The respond.io messaging channel can have a lower text limit than the harness knows. The harness splits respond.io text at 2000 characters and Telegram text at 4096 characters.
- Platform times in whole seconds are set to the end of that second, but not later than the time of receipt. This keeps the order of messages that arrive in the same second.
- OpenRouter drops files in assistant messages. Files that an operator, a workflow, or the agent sent go to the model in a user-side message directly after the message, with a note that names the sender.
- The harness finds password-protected PDFs (`SPECS.md` §3) from the dictionary of the latest cross-reference section, because encryption never covers that dictionary. A document is a PDF when its type is `application/pdf` or when it has no type. Each encrypted PDF counts as password-protected. This includes a PDF with only an owner password, although it opens without a password. A PDF without a readable cross-reference section cannot be examined, so it follows the rules for other attachments. The harness stores no result, so it examines a PDF each time that the PDF goes to a model. A PDF that has a saved preparation result goes to no model again, so the harness does not read it again.
- The harness keeps attachments of at most 20 MB, because a turn reads each file that it sends to a model into memory. It stops a larger download, keeps no part of the file, and records the attachment with a retrieval error that the agent and operators see. A stored file that is larger, for example from an import, goes to no model, and the agent sees that the file is too large to view. The Telegram Bot API also gives bots files of at most 20 MB.
- The harness downloads attachments only from `https:` and `http:` addresses. The `fetch` of Bun also reads `file:` addresses, so an attachment address such as `file:///data/respondio-main/42/attachments/photo.jpg` could otherwise copy the file of another chat, or another file of the container, into a chat. Another address is a failed retrieval. A redirect to a `file:` address also fails.
- Markdown links to media files are sent as attachments without the link text. Formatting stays as plain text.
- At startup the model gateway must answer its model list of all output modalities (`/models?output_modalities=all`). The default list has only text-output models, so it does not have transcription models. A configured model that is not in the list gives the warning `models.not_listed`, but the harness starts: gateways can resolve their own model names, for example agent aliases, only when they are called. A model that does not exist makes each turn fail visibly.
- The harness sends audio for preparation to the OpenRouter endpoint `/audio/transcriptions`, so `AUDIO_PREPARATION_MODEL` must be a transcription model. A deployment that sets `AUDIO_PREPARATION_MODEL` to a chat model fails each turn with audio. To send audio to a chat model, leave `AUDIO_PREPARATION_MODEL` unset: the audio then goes to the main generation call.
- The transcription call sends no prompt, and it does not send a reasoning effort from `AUDIO_PREPARATION_MODEL`. The AI SDK finds the audio format from the file bytes (for example OGG, MP3, WAV, FLAC, AAC, WebM, or MP4) and sends an unknown format as WAV, which the endpoint can refuse.
- Tools keep the names that their MCP servers give them. If two tools have the same name, the turn fails with an error that names the tool, so that the agent never uses the wrong one.
- The harness sets only the contact argument of MCP tools (`MCP_<NAME>_CONTACT_ARGUMENT`). It does not limit other arguments, and it offers every permitted tool on every connection. A tool without the contact argument, for example `list_contacts`, can reach every record that its server token can reach. Permit only the tools whose reach the deployment accepts.
- For the respond.io MCP server, set `MCP_<NAME>_CONTACT_ARGUMENT=identifier` and `MCP_<NAME>_CONTACT_PREFIX=id:`. The contact tools then always use the current contact. Tools with other contact arguments, for example `merge_contacts`, are not limited. Because each permitted tool is on each connection, a Telegram conversation calls these tools with its Telegram chat id. Do not use the respond.io MCP server with the contact argument in a deployment that also has Telegram.
- Model gateways refuse a request that ends with an assistant message. When the visible history ends with messages from the agent or the team, for example because a customer message arrived late, the turn adds the private user-side note from the `continue.txt` prompt after them. The history keeps its order, and the note is not recorded as a customer message.
- A deliberate skip is a reply with no text. The turn outcome is `skipped` with an explanation.
- After a restart, the harness does not resume unfinished turns. When it next reads a chat, it changes any `sending` entries to `uncertain`.
- The data folder can be a bucket mount, for example a Supabase Storage bucket mounted by rclone with a write cache. Each save then reaches the bucket about 1 second after the harness writes it. If the VM disk is lost in that second, the change is lost. A restart loses nothing. So on a bucket mount, "saved before acknowledging receipt" (`SPECS.md` §1) means saved on the VM disk.
- On a bucket mount, each file operation is a request to the bucket. Each operation on a chat reads `chat.txt` and the history files that it uses one time, and for each change it writes each changed file in full. A turn reads each attachment that it sends to a model one time. A nudge check reads the modification time of each `chat.txt` of a connection, with 32 requests at the same time, and then examines the changed chats, with 8 chats at the same time.
- Nudges make at most one attempt for each conversation in each check, and agent messages and agent notes, including the "Nudge" note, are the agent activity. These rules are fixed.
- A save writes the history files first and `chat.txt` after them. If the process stops between these writes, the moved entries are in both files. The harness then reads each of them once, and the next save removes them from `chat.txt`. The harness finds these copies by their full text, so two entries with the same time and the same content in a history file and in `chat.txt` count as one.
- A nudge check skips a chat when its `chat.txt` has not changed within the longest milestone. Tools that write chat folders, for example an importer, must set the modification time of `chat.txt` to the time of its latest entry. Otherwise, nudge checks read each of these chats until the longest milestone has passed. On a bucket mount, the modification time is always the upload time, so nudge checks read each imported chat until the longest milestone has passed after the upload.
- A nudge check reads `chat.txt` back from its end only to the latest customer message, and it does not change the file. Before it starts a nudge, the harness reads all of `chat.txt` again. This check trusts the sent-time order of `chat.txt`. If an edit puts entries out of order near the end of the file, a nudge can come late or not at all until the harness saves that chat again. The edit cannot cause a wrong nudge.
- A chat is not due for a nudge when its latest customer or agent activity is older than the longest milestone (12 hours 45 minutes by default). The harness can miss a nudge if the chat passes this limit between checks.
- During a deployment, the old instance and the new instance can use the same data folder for a short time. They do not share the chat lock, the turn queue, or interruptions. Each operation reads the chat once when it starts and saves its changes to that copy. Each save writes the full file to a new temporary name and then renames it, so a file is always one complete save and never a mix of two saves. The last save wins. Thus, while both instances work on one chat, a save of one instance can remove an entry that the other instance saved, and both instances can run a turn for the chat. This time lasts until the old instance stops. A new customer message that goes to the new instance does not stop a running turn of the old instance, so the customer can get two replies. The new instance does not resume a turn that the old instance stopped. On a bucket mount, the time also includes the upload and cache delays of the mounts. Unmount the data folder of the old instance only after the mount uploaded all its changes.
- While both instances run, the new instance can change a `sending` entry of the old instance to `uncertain` and log `delivery.uncertain_after_restart`. Telegram refuses one of two instances that poll at the same time with `409 Conflict`, and that instance logs `telegram.poll_failed` and tries again.
