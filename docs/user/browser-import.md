# Bring your browser into T4

## Open sites and stay signed in

In **Settings → Browser**, add a profile for the sites you want to use with agents.
Choose **Set as default** from its menu, then sign in using a new regular tab.
On the web, tabs run on your T4 server. Each server keeps its own sessions.
Agents using that profile can act as you on those sites. Keep private accounts
in your own browser. Set **Open links in** to T4 to open supported chat links
beside the conversation.

## Import bookmarks

Export bookmarks as HTML from Zen, Firefox or Chrome. In a thread, open
**Browser → Pinned apps** (the grid icon) and choose **Import bookmarks**.
Check the selected profile and the preview, then confirm the count. T4 adds
unique HTTPS links to this device's shortcuts. It skips folders, strips query
strings and fragments, and keeps existing names. Check for sensitive information
in paths before importing. Search by name or address and unpin any link to
remove it.

## Let agents use selected logins

Open **Settings → Browser → Saved logins**. Choose the intended environment.
With 1Password or Bitwarden on the server, T4 can store references and retrieve
a password when it fills the form. Alternatively, use **Import CSV** with an
export containing only accounts you want agents to use. The file contains
readable passwords. Keep it out of chat and shared folders and delete it
after import.

Agents can see login names and ask the browser to fill a matching form.
The protocol, hostname and port must match the saved login exactly. The
website receives the password. Only use trusted sites and hosts. An agent
with unrestricted shell access as your OS user can access local data outside
the browser controls. Removing a login stops future fills. Sign out on the
site or clear the profile to end an existing session.

## Import signed-in sessions on desktop

The desktop app can copy supported cookies into its own browser. The web
app uses separate server sessions.

1. Close the source browser.
2. Open **Settings → Browser → Browser profiles → Add profile** and choose a browser under **Import from**.
3. Allow any OS keyring unlock prompt.

This is a one-time copy—later login changes stay separate, and some sites may still require signing in again.

## Platform notes

- **macOS (Safari)**: Requires temporary **Full Disk Access** (grant in System Settings, quit/reopen T3 Code if macOS requires it, then reopen the import wizard). You can revoke Full Disk Access afterward.
- **Windows**: Supports Firefox, Zen, and Helium profiles using standard encryption. Other Chromium browsers use app-bound encryption and cannot be imported.
- Partitioned cookies are skipped on all platforms. Administrators can disable cookie import via [managed policy](./managed-policy.md#other-capabilities).
