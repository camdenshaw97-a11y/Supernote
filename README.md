# Nomad Bridge relay

Small service that sits between the Nomad Bridge Supernote plugin and the apps it files things into.

The plugin sends circled handwriting here. The relay asks Claude to clean it up, creates the task, and replies with a short receipt the plugin writes back onto the page.

## Endpoints

| Endpoint | Needs secret | What it does |
|---|---|---|
| `GET /health` | No | Confirms the service is awake |
| `GET /status` | Yes | Shows which keys are configured |
| `POST /capture` | Yes | Handwriting in, task out |
| `GET /meeting/upcoming` | Yes | Calendar events for the next day and a half |
| `GET /today` | Yes | One day for the Today page: that day's work meetings with two brief lines each, and the "to do" tasks in the to-do list, in order |
| `POST /meeting/end` | Yes | Pictures of the meeting's pages in; summary out, and the note-taker's own action items filed as tasks |
| `POST /page/save` | Yes | One page picture in; Claude copies out the writing and the page is kept in the notes archive (only when the archive is on) |
| `GET /page/hint` | Yes | Whether the tablet numbers the page on screen from 0 or from 1, once a save has shown which |
| `POST /customer/card` | Yes | Customer card from the customer-lookup service on the same machine (Pi only) |
| `POST /notes/ask` | Yes | A circled question in; an answer from the notes archive only, naming the notes it used (Pi only) |
| `POST /mcp` | Own token | Read-only connector so Claude can search and read the notes archive (only when the archive is on) |
| `GET /oauth/start` | No (browser page) | One-time: connect Google Calendar by signing in |

The plugin sends the secret in the `x-relay-secret` header.

### Meeting → End

The plugin sends up to 8 page pictures and, when it knows it, the meeting they belong to. If it does not, the relay uses the calendar meeting that is running or ended most recently. Claude copies out the handwriting, writes a short summary and separates the note-taker's action items from other people's. Only the note-taker's become tasks. A `requestId` makes a repeated request safe: the same id never files twice.

Before filing, the relay reads the to-do list (`CLICKUP_LIST_ID`): every open task and every task closed in the last 30 days. Claude sees those names next to the notes and leaves out two kinds of action item:

- **Done in the meeting:** the notes show it was finished on the call (a tick, crossed out, or words like submitted, sent, app is in, bought, set up).
- **Already in ClickUp:** an open or recently completed task covers the same work for the same customer, even if worded differently.

A task whose name matches an existing one word for word is never filed, whatever Claude says. The reply lists what was left out under `skipped` (with a ready-made `line` and the matching task), and the notes archive keeps it too. If ClickUp cannot be read within 8 seconds the meeting is still summarized and filed as before, and the reply says `duplicateCheck: false`.

### Today page

`GET /today` (optional `?date=YYYY-MM-DD`, default today in `TIMEZONE`) returns `{dateLabel, meetings: [{time, title, brief, done}], todos: [{name, due}], todoTotal, meetingsOk, todosOk, warnings}`. Meetings are the day's work meetings from the same calendar and briefs as Meeting -> Start (whole local day, `done` once ended; title cut to 44 characters, at most 2 brief lines of 56). To-dos are the open tasks in `CLICKUP_LIST_ID` whose status is "to do" (`TODO_STATUSES`, comma separated, can change that): overdue first (oldest first), due today, due later (soonest first), then no due date (newest first); at most 12, `todoTotal` counts all. Due labels: `overdue Nov 28`, `due today`, `due Fri`, `due Dec 20`. If the calendar or ClickUp fails, the rest is still returned with a plain warning; 20-second limit; a complete answer is cached for 60 seconds. Read-only. Tests: `node test/today.test.js`.

### Save page

The plugin's "Save page" button sends the picture of one notebook page with its notebook path and page number. Claude copies out everything on it and gives it a short title; the page is saved in the notes archive as a note of kind `page`. Nothing is filed anywhere else. Saving the same page again after adding to it replaces the earlier copy (same notebook, same page number, and most of the earlier writing still there); otherwise it is kept as a new note. If Claude cannot be reached the picture is saved anyway and the reply says so. A relay without `NOTES_DIR` answers 503.

### Ask my notes

The plugin sends a picture of a circled handwritten question (or a typed `question`). Claude reads the question and picks search words; the relay ranks the archive (any word counts, extra weight for titles, customers and attendees and for exact phrases, a little for newer notes) and sends Claude the full text of up to 8 notes, at most about 40,000 characters. Claude answers from those notes only, naming the date of each note it used. If nothing matches, the reply says so without a second Claude call. Nothing about the question or answer is logged or saved. A relay without `NOTES_DIR` answers 503. Tests: `node test/ask-notes.test.js`.

**Ask everything (0.9.1).** With `ASK_CLAUDE_BIN` and `ASK_ALLOWED_TOOLS` set, `/notes/ask` is answered by Claude Code on the Pi instead, signed in to the owner's own Claude account (his plan, not `ANTHROPIC_API_KEY`, which is never passed to it) and pinned to `claude-opus-5-5`. It may only use the read-only tools listed in `ASK_ALLOWED_TOOLS` (his claude.ai connectors and the Pi's own), plus `Read` for the picture. It can take a minute or two, so the reply is `{pending: true, jobId}` and the tablet asks `GET /notes/ask/status?id=<jobId>` until the answer (`{question, lines, sources: [{source, date, title}]}`) or an error comes back. One question at a time (429 otherwise). Tests: `node test/ask-everything.test.js`.

### Notes archive and connector

With `NOTES_DIR` set, every capture, every saved page and every ended meeting is saved there (`records/*.json`, `pages/*.png`). With `NOTES_MCP_TOKEN` also set, `/mcp` serves a small read-only Model Context Protocol connector with four tools: `search_notes`, `list_recent_notes`, `read_note` and `get_note_page_image`. Add it in Claude as a custom connector with the header `Authorization: Bearer <token>`. It cannot file, change or delete anything.

## Settings (environment variables)

| Name | Required | Value |
|---|---|---|
| `RELAY_SECRET` | Yes | Long random string, same one the plugin holds |
| `ANTHROPIC_API_KEY` | Recommended | Claude API key. Without it the tablet's own reading is used unchanged |
| `CLICKUP_TOKEN` | Yes | ClickUp personal API token (starts with `pk_`) |
| `CLICKUP_LIST_ID` | Yes | List that captured tasks go into |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | For the Meeting button | From a Google Cloud OAuth client (type: Web application, redirect URI `<relay address>/oauth/callback`) |
| `GOOGLE_REFRESH_TOKEN` | For the Meeting button | Shown once after signing in at `/oauth/start` |
| `CALENDAR_ICS_URL` | Alternative to the three above | The calendar's "Secret address in iCal format", if your Google account shows one |
| `MY_EMAIL` | No | Only with `CALENDAR_ICS_URL`: hides you from attendee lists and skips meetings you declined |
| `CLICKUP_BRIEF_LIST_ID` | No | ClickUp list holding meeting briefs (written by a scheduled Claude task). When set, each meeting in `/meeting/upcoming` carries a `brief` array |
| `SHOW_ALL_EVENTS` | No | Set to `1` to list every timed calendar entry. By default only entries with another attendee or a video-call link are listed |
| `NOTES_DIR` | No | Folder for the notes archive. Unset = nothing is kept |
| `NOTES_MCP_TOKEN` | No | Long random string. Turns on the `/mcp` connector (needs `NOTES_DIR`) |
| `OWNER_NAME` | No | The note-taker's first name, so their action items can be told apart from other people's |
| `HOST` | No | Address to listen on, e.g. `127.0.0.1`. Default: all addresses |
| `TIMEZONE` | No | Default `America/Los_Angeles` |
| `CLAUDE_MODEL` | No | Default `claude-sonnet-5-5` |
| `DRY_RUN` | No | `1` = do everything except create the task |

Never put keys in this repo. Set them in the host's environment settings.

## Run

Needs Node 22 or newer. Run `npm install` once.

```
node server.js
```

On Render: build command `npm install`, start command `npm start`.
