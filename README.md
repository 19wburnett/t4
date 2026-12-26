<p align="center">
  <img src="./assets/prod/logo.svg" width="72" height="72" alt="T4 logo" />
</p>

<h1 align="center">T4</h1>

<p align="center">One place for your AI agents, your email, and the work they do for you.</p>

<p align="center">
  <a href="https://github.com/19wburnett/t4/releases/latest"><strong>Download</strong></a> ·
  <a href="#set-it-up">Set it up</a> ·
  <a href="./docs/README.md">Docs</a>
</p>

<p align="center">
  <img src="./.github/readme/t4.webp" width="100%" alt="T4 with an email open and a menu to give it to one of three AI employees" />
</p>

T4 runs on your own computer and works with the AI plans you already pay for: Claude, ChatGPT (through Codex), Gemini (through Antigravity), Grok and more. It is free and open source.

> **T4 is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code).** It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

## What you can do with it

- **Use any agent.** All your chats are in one place, and you can switch models in the middle of one.
- **Hire [AI employees](./docs/user/ai-employees.md).** Each has one chat that goes on for good, a memory, and duties they start by themselves.
- **Work through your [email](./docs/user/email.md).** Read and answer your Gmail, or give an email to an agent with its files.
- **Keep [what agents make](./docs/user/artifacts.md).** Documents, spreadsheets, slides and web pages open beside the chat. Edit them, go back to an older version, or share a link.
- **[Connect your services](./docs/user/connectors.md).** Agents can use Google, Linear, Notion, Stripe and others. They ask you before anything reaches other people.
- **Write code.** Everything T3 Code does is here too, such as [diffs](./docs/user/diffs.md), worktrees and [pull requests](./docs/user/source-control.md).

## Download

Open the [newest release](https://github.com/19wburnett/t4/releases/latest) and pick the file for your computer:

| Your computer                     | File                 |
| --------------------------------- | -------------------- |
| Mac with an Apple chip (M1 or up) | `T4-…-arm64.dmg`     |
| Windows                           | `T4-…-x64.exe`       |
| Ubuntu or Debian                  | `T4-…-amd64.deb`     |
| Another Linux                     | `T4-x86_64.AppImage` |

There is nothing to download yet for Intel Macs, or for Windows and Linux on ARM. [Run it from source](#run-it-from-source) there.

T4 is not signed with Apple or Microsoft, so your computer stops it the first time:

- **Mac:** Drag **T4 (Beta)** into Applications and open it. When macOS says it was not opened, choose **Done**. Then go to **System Settings → Privacy & Security**, scroll down to the note about T4, and choose **Open Anyway**.
- **Windows:** Choose **More info**, then **Run anyway**.
- **Ubuntu or Debian:** Run `sudo apt install ./T4-*.deb` in the folder you downloaded it to.
- **Another Linux:** Run `chmod +x T4-x86_64.AppImage`, then open the file.

## Set it up

1. **Sign in to an agent.** T4 starts with **Set up your agents**. Choose **Set up** next to Claude, Codex or Antigravity. T4 installs it and opens the page where you sign in with your own account. One agent is enough. [Other agents](./docs/user/install.md#providers) are under **Add more agents**.
2. **Start your first chat.** Choose **Start**, then write what you want done. To work on files, add their folder as a project.
3. **Connect Google** if you want your email in T4. Go to **Settings → Connectors → Connect Google**, and **Email** appears in the sidebar. Google has not reviewed T4's sign-in yet, so it may show a warning or turn your account away.
4. **Hire someone** if you want an AI employee. Choose **New company** in **Settings → Company**, then **Hire** in the sidebar.

### On your phone or another computer

There is no T4 phone app yet, but T4 works in the phone's browser. On your computer, turn on **Settings → Sharing & access → Network access**, create a pairing link there, and open it on the phone. Both need to be on the same Wi-Fi. [Remote access](./docs/user/remote-access.md) explains how to reach T4 when you are away.

T4 runs where you installed it, so that computer has to stay on and awake while your agents work.

### On a server, or without the desktop app

This installs the `t3` command, which starts T4 and opens it in your browser.

```bash
# Mac with an Apple chip, or Linux
curl -fsSL https://raw.githubusercontent.com/19wburnett/t4/main/scripts/install.sh | sh
```

```powershell
# Windows, in PowerShell
irm https://raw.githubusercontent.com/19wburnett/t4/main/scripts/install.ps1 | iex
```

| To                                   | Run                  |
| ------------------------------------ | -------------------- |
| Start T4 and open it in your browser | `t3`                 |
| Keep it running in the background    | `t3 service install` |
| Connect another device               | `t3 pair`            |
| Update                               | `t3 update`          |

If you also use T3 Code's `t3` command, the installer leaves it alone and tells you where T4's is. Don't install `t3` with npm: that is T3 Code.

## Good to know

- **Updates:** When a new version is out, choose **Update** at the bottom of the sidebar.
- **Next to T3 Code:** T4 is a separate app that keeps its data in `.t3-everything` in your home folder. You can have both.
- **Your data:** Chats and files stay on your computer. What you write goes to the agent you chose, such as Claude, under your account there.
- **Usage data:** Like T3 Code, T4 sends basic usage data without your messages or files to T3 Code's servers. Turn it off in **Settings → General → Privacy & telemetry**. [What is sent](./docs/user/telemetry.md)

## Run it from source

You need [Git](https://git-scm.com) and [Vite+](https://viteplus.dev/guide/), which brings the right version of Node.js.

```bash
git clone https://github.com/19wburnett/t4
cd t4
vp i
cp .env.example .env
vp run build:desktop
node apps/server/dist/bin.mjs
```

To work on T4 itself, see the [development runbook](./docs/operations/00_development.md) and [how T4 follows T3 Code](./docs/operations/t4-upstream-sync.md).

## License

The source code is under the [MIT License](./LICENSE), so you may use, change and share it.

T4 is built on T3 Code's source code. The license does not cover the names and logos of T3 Tools, Inc. If you publish a version of your own, use your own name and logo, and say that it is unofficial. See [TRADEMARK.md](./TRADEMARK.md).
