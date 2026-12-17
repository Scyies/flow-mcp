# flow-mcp

An [MCP](https://modelcontextprotocol.io) server for [Google Flow](https://flow.google.com). It lets an AI agent such as
Claude check your credits, ask for exact prices, generate images and videos, edit a video, upload pictures and
videos, and download the results.

Flow has no public API. This server drives a browser of its own, signed in to your Google account, and runs it without a
window.

> **Unofficial.** This project has nothing to do with Google. It works with Flow's web page as it was in December 2026, and
> can break whenever Google changes that page. Automating it may be against Google's terms for your account: check them,
> and use it at your own risk.

## What you can do with it

Ask your agent things like:

- *"How many Flow credits do I have left, and when do they reset?"*
- *"What would an 8-second Veo 3.1 Lite clip in 9:16 cost?"*
- *"Upload `~/Pictures/still.png` and make a video that begins with it. Spend 10 credits at most."*
- *"Make a picture of the woman in `person.png` with the bag in `bag.png`."*
- *"Now make a video of her with that bag. She says 'Good morning' with the voice Kore."*
- *"Make the car in `street.mp4` red, but only from second 5 to 9. Ask me first what it costs."*
- *"Download every video in my project to `~/Movies/flow`."*

## Careful with your credits

Only one tool can spend credits, `flow_generate`, and it is built not to surprise you:

- **A limit for each call.** `max_credits` is required. If Flow's price is higher, nothing starts.
- **The exact price.** It is read from Flow's page and checked against Flow's own price list, never guessed.
- **Never paid twice.** Each generation has a `key`. A call with a used key never clicks again. It reports what became of
  the first call, also after a timeout or a restart.
- **Only what you asked for.** Just before the request leaves the browser, the page checks its prompt, model, project,
  number of outputs, and its start frame, references or voices. Anything else is stopped.

## Requirements

- macOS, or Windows 10 or 11 (tested on Windows 10)
- Node.js 24 or newer
- A Google account that can use Flow, with Flow in English or Portuguese (see `FLOW_MCP_UI_LANG` for other languages)
- Optional: `ffprobe`, to measure downloads (`brew install ffmpeg`, on Windows `winget install ffmpeg`)

## Get started

**1. Get the code and run setup.**

```sh
git clone https://github.com/Scyies/flow-mcp.git
cd flow-mcp
npm run setup
```

Setup shows its settings and asks before it changes anything. Then it installs the packages, downloads a pinned Chrome
for Testing, and opens Flow in a window.

**2. Sign in** to Google in that window, within 10 minutes. You do this once: the login stays in the server's own
browser profile, apart from your normal Chrome. The server never sees your password.

**3. Add it to your MCP client.** For Claude Code, in the `flow-mcp` folder:

```sh
claude mcp add --scope user flow -- node "$PWD/src/server.ts"
```

This works in PowerShell too. For other clients, add this to their MCP configuration, with the full path to your copy
(on Windows such as `C:\\Users\\you\\flow-mcp\\src\\server.ts`, with each `\` doubled in JSON):

```json
{
  "mcpServers": {
    "flow": {
      "command": "node",
      "args": ["/full/path/to/flow-mcp/src/server.ts"]
    }
  }
}
```

**4. Try it.** Restart the client and ask: *"Check my Google Flow status."*

## Tools

| Tool | What it does | Spends credits |
|---|---|---|
| `flow_status` | The signed-in account, the credit balance and when it resets | no |
| `flow_projects` | Lists your projects | no |
| `flow_project_create` | Makes a project. No tool can delete one | no |
| `flow_assets` | Lists everything in a project | no |
| `flow_models` | The models Flow offers your account, what each takes, and their prices, so you choose one | no |
| `flow_quote` | The exact price of a planned generation, and generates nothing | no |
| `flow_generate` | Starts one generation, with a credit limit and a key | **yes** |
| `flow_wait` | Waits until generations are finished | no |
| `flow_upload` | Puts a local picture or video into a project | no |
| `flow_download` | Saves an image or video in its original size, with no Save dialog | no |
| `flow_stop` | Closes the browser. You stay signed in | no |

A usual run: `flow_models` (the user picks a model) → `flow_quote` → `flow_generate` → `flow_wait` → `flow_download`. Each tool explains its arguments to the agent.
The exact behaviour is in the [reference](docs/reference.md).

## Good to know

- **Video uploads accept a form in your name.** Before the first video, Flow asks you to confirm that you have the rights
  to what you upload. The server accepts that form for good, and says so in its answer. Upload only what you have the
  rights to.
- **Big uploads** have no time limit. After 2 minutes the agent is told to ask you whether to go on. Flow itself takes
  pictures up to 20 MB and videos up to 100 MB.
- **One browser tab.** Calls take turns, also from several agent sessions.
- **The account** is the one that is active in the server's browser, and every answer names it. To change it, start the
  browser with a window (`FLOW_MCP_HEADLESS=no`) and switch in Flow's account panel.
- **What is stored on your computer**, in `~/.flow-mcp`: the browser, the signed-in profile, a record of each generation with
  its prompt, and the newest 50 screenshots of errors. They can show your account. Keep that folder private. On Windows it
  is in your user folder, which other users can't read.
- **While the browser runs**, any program on your computer can use its debugging port and act as your Flow account. Call
  `flow_stop` when you are done.

## Settings

Settings are environment variables. Set them for `npm run setup`, and in the `env` of the MCP configuration. In a Mac's
shell: `FLOW_MCP_HEADLESS=no npm run setup`. In PowerShell: `$env:FLOW_MCP_HEADLESS='no'; npm run setup`.

| Variable | Default | Meaning |
|---|---|---|
| `FLOW_MCP_HOME` | `~/.flow-mcp` | The folder with the browser, the login, the records and the screenshots. A full path, or one that starts with `~/` (on Windows also `~\`) |
| `FLOW_MCP_CDP_PORT` | `9333` | The browser's debugging port, on this machine only |
| `FLOW_MCP_HEADLESS` | `yes` | `no` shows the browser window. Setup always shows it, for the login |
| `FLOW_MCP_UI_LANG` | `account` | `en` or `pt` opens Flow in that language, when your account uses another one |
| `FLOW_MCP_CHROME_VERSION` | `149.0.7827.55` | The profile belongs to this version. To change it, set a new `FLOW_MCP_HOME` too and sign in again |

## When something goes wrong

| Message | What to do |
|---|---|
| `signed out, run setup` | Run `npm run setup` and sign in again in the window |
| `The Flow tab is in use: …` | Another session, an upload or setup has the tab. The message says which. Try again later |
| An error with a screenshot path | Look at the picture: it shows what Flow showed at that moment |
| A name that Flow doesn't offer | The error lists what Flow offers now. Models change often |
| A button or label is not found | Flow's page has probably changed. The names are in [`src/labels.ts`](src/labels.ts) |

## Commands

| Command | What it does |
|---|---|
| `npm run setup` | Installs everything and checks the login. Safe to run again |
| `npm run browser:start` | Opens the browser |
| `npm run browser:status` | Shows whether it runs, and the signed-in account |
| `npm run browser:stop` | Closes it |
| `npm test` | Runs the tests. They need no browser and no account |
| `npm run typecheck` | Checks the types |

Node runs the TypeScript directly, so there is no build step.

## License

[MIT](LICENSE)
