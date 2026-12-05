# Outside agents

Connect external agents (Claude Code or Codex in your terminal, ChatGPT, or any OAuth-capable MCP client) to your T3 Code environment over MCP to read projects/threads, launch and message threads, and monitor events.

## Quick setup

Open the command palette (`Cmd/Ctrl+K`) and run **Use T3 Code in another app (MCP)** (or open **Settings → Sharing & access**), pick your app, and follow the prompts.

- Cloud assistants (like ChatGPT or Claude) require **T3 Connect** enabled on the environment.
- To also reach other machines through the same connection, enable **Settings → Labs → Linked environments** and [link them](./remote-access.md#link-another-environment).
- To copy the raw MCP endpoint (`https://<environment-address>/mcp`) of the machine you are on, use **MCP URL** in **Settings → Sharing & access**: it is the T3 Connect address when the tunnel is on, otherwise a `localhost` or `https://` address. For a saved remote environment, open its menu in **Settings → Environments → Copy MCP URL**. OAuth requires `https://` or `localhost` (plain `http://` LAN/Tailscale addresses cannot complete OAuth).

### CLI clients and ChatGPT

- **Claude Code**:
  ```sh
  claude mcp add --transport http t3 https://<environment-address>/mcp
  claude mcp login t3   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add t3 --url https://<environment-address>/mcp
  codex mcp login t3    # add --no-browser on headless hosts
  ```
- **ChatGPT / other OAuth MCP clients**: Add a custom remote MCP server pointing to `https://<environment-address>/mcp` with **OAuth** authentication (no client ID or secret needed).

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (via your T3 Connect account, an already-authorized browser, or a one-time pairing code from **Settings → Sharing & access** / `t3 auth pairing create`).

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).
- Sign-ins last **30 days**; revoke anytime in **Settings → Sharing & access**.

## Available tools and limits

Tools that act as a running T3 thread (`delegate_task`, `create_threads`, `request_secret`, `html_render`, `preview_*`, `device_*`, `t3_worktree_handoff`) only work for agents running **inside** T3 Code.

- Use `t3_thread_launch` + `t3_thread_wait` / `t3_thread_read` to run and follow work.
- Pass `projectId` or `threadId` explicitly (or `allProjects: true` on `t3_thread_list`).
- **MCP Events (`io.modelcontextprotocol/events`)**: Bots can poll, stream, or subscribe via HTTPS webhooks (up to 1-hour leases; latest 1,000 milestones buffered in memory) for turn, approval, guest, PR watch, and workflow events. For local webhook testing, set `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

## Host scripts (`t3 thread`)

```sh
claude mcp add --transport http t3 https://<environment-address>/mcp
claude mcp login t3
```

`claude mcp login` opens the sign-in page in your browser. On a machine
without a browser, add `--no-browser`, open the printed URL elsewhere, and
paste the final URL back when asked. `claude mcp list` shows `t3` as connected
once you approve.

## Codex

```sh
codex mcp add t3 --url https://<environment-address>/mcp
codex mcp login t3
```

`codex mcp login --no-browser` prints the sign-in URL instead of opening it.
`codex mcp list` shows `t3` with OAuth once you approve.

## ChatGPT

Add the environment as a custom MCP app in ChatGPT's apps settings:

1. Create a new app or plugin with a custom MCP server.
2. Set the server URL to `https://<environment-address>/mcp`, using the T3
   Connect address.
3. Choose **OAuth** for authentication. ChatGPT discovers the rest; you do not
   need a client ID or secret.
4. Create the app, then approve the sign-in page that opens.

## Muse and Grok Bot as threads

Meta's Muse and xAI's Grok Bot run in the cloud and cannot be called by other
apps, so T3 Code lets them pick up work instead. **Muse** and **Grok Bot** are
listed as providers. Once a bot is connected, a company's hub shows **New Muse
thread** and **New Grok Bot thread**, and the command palette has the same
actions. The thread stays running until the bot checks in, does the work, and
replies. Until a bot has checked in, its provider shows that it is waiting for
it to connect.

1. Give the environment an internet address with T3 Connect (`t3 up`; see
   [Remote access](./remote-access.md)) and copy its MCP URL as described
   above.
2. Connect the bot over OAuth. In the Grok app, add a custom connector with the
   MCP URL. Muse connects to the MCP URL as a remote MCP server.
3. Approve the sign-in with **Supervised** or higher. A read-only bot cannot
   collect or answer messages.
4. Give the bot a routine, for example: "Every 15 minutes, call
   `t3_bridge_inbox` with agent `museBot`. Do each task. Reply with
   `t3_bridge_reply`, and set done when finished. Never answer with
   `t3_thread_send`." Use `grokBot` for Grok Bot. T3 refuses a bot's
   `t3_thread_send` to its own threads, since that would post as you.
   A bot only sees new threads when it checks in, so a shorter schedule
   answers sooner. Each check-in is a run of the bot, though, and uses its own
   usage even when there is nothing to do. A running thread shows when the bot
   last checked in.

Each message reaches the bot together with the project's `company/BRAIN.md`
and `company/CHANNELS.md` when they exist. If the bot collects a message but
does not reply on that thread within 10 minutes, the message is handed to it
again, so work is not lost when a bot run fails partway. Messages you send
while a thread is running join its open task. Before a bot sends, publishes,
or pays for something, it can ask with `t3_bridge_request_approval`, and an
approval card appears in the thread. Approve or Decline it, adding a note if you
decline. The bot gets your decision the next time it checks in, so keep its
schedule short for anything waiting on you. Stop ends the task, and the bot's
later replies to it are refused.

To see a conversation you had in the bot's own app, ask the bot to share it
with T3 Code, for example: "Share this conversation to T3 Everything with
`t3_bridge_share`, in project Bitty Construction." It appears as a thread on
that bot, and the bot does not receive it as new work. The bot gets a thread
id back; asking it to share again adds only the newer messages to the same
thread. To copy chats in regularly, add that to the bot's routine. The bot
decides what to share, so a chat it was not asked to share does not appear.
Sharing also hands the bot any new messages waiting for it, so a bot that shares
often answers sooner.

To have a coding agent finish what a bot started, choose **Send to Claude** or
**Send to Codex** from the thread's menu or the command palette. A new thread
opens in the same project with a link to the bot's thread, which the coding agent
reads before it starts. Add instructions before you send it.

Each task carries its `projectId`. With it, a bot can read the company's inbox
with `t3_company_inbox` and `t3_company_message`, and draft replies and posts
with `t3_company_draft`; you send them from Settings → Company. See
[Company channels](./company-channels.md).

Open tasks survive a restart of the environment: each one reopens in its
thread with its unread messages and approval cards. To bridge another hosted
agent, add an **Agent bridge** provider in **Settings → Providers → Add
provider**. A bot that names an unknown agent is told the valid ids.

## Other agents and bots

Any agent that supports remote MCP servers over HTTP with OAuth can connect. Give
it the MCP URL and choose OAuth, and the agent finds the sign-in settings itself.
Agents without OAuth support cannot connect.

## Scripts on the host

On the machine that runs the environment, `t3 thread` uses the same tools
without a sign-in:

```sh
id=$(t3 thread start . "Find why the tests are slow")
t3 thread send "$id" "Now fix it" --wait
t3 thread show "$id"
t3 thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
