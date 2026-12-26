# AI employees

An AI employee does one job for a company and stays. They have a chat that goes
on for good, remember what you teach them, start work by themselves, and ask you
before anything reaches other people.

## Hire someone

Choose **Hire** next to **Team** in the sidebar, or under **Team & ops** in
Settings → Company. You need a [company](./company-channels.md) first. Pick a
job, such as Engineer, Bid coordinator or Sales, or describe one yourself. Read
their job before you hire: it is what they work from, so write it as you would
to a new colleague.

They run on any provider this machine is signed in to, with your own plan. An
agent in one of the company's chats can also hire someone when you ask it to, if
that chat has full access.

## Work with them

Click someone in the team to open their chat, and write to them as you would to
a person. Got an email that's theirs to handle? Open it under
[Email](./email.md) and choose **Give to**. Work that takes longer gets a chat of its own, listed under **Other
chats** in their side panel, so the main one stays readable.

To move someone to another provider or model, pick it in their chat. They keep
what they remember.

The button with their face at the top of the chat opens the side panel with
their duties, memory, limits and job. All of it can be changed there, and
counts from their next message on.

## Duties

A duty is work they start by themselves, such as a check every morning. Each run
starts fresh, with their memory and the latest messages, and reports back in the
chat. They can also set themselves a reminder, which shows up among their duties.

Duties run on the machine the company is on. If it was off at that time, the
duty is skipped and the chat says so. Start it from the side panel if you still
want it.

## Memory

They write down what should still count next month: how you want things done,
names, rules, decisions. You can read, add and remove lines in the side panel.
Memory is a page, not an archive. Facts about customers and projects belong in
the [company's records](./company-channels.md#company-records), which every
agent can read.

Job and memory are one file per employee in `company/agents/`, so they sync with
the rest of the company brain.

## What needs your OK

[T4 asks you](./connectors.md) before an agent sends an email, invites someone
or changes something in a connected service.

- While you are talking to them, they wait for your answer and carry on.
- On a duty, or on a task in a chat of its own, they leave the request and
  finish the rest. T4 does it once you approve, even after a restart, and tells
  them how it went.

A number next to their name says how many requests wait, and **Needs you** below
the team lists them all. There you can also approve all of them at once. In the
phone app a request left behind is listed under Workflows. Or write "go ahead"
in their chat: they bring that request up again, and you approve it right there.

**Limits** in the side panel hold one employee back further, for example to only
reading mail. The strictest rule counts, so a limit never allows more than
Settings → Connectors does. It also holds in chats they start and for work they
hand to a teammate.

## Pause or let go

**Pause** stops their duties. They still answer when you write to them. **Let
go**, in the menu next to it, stops their work, withdraws what they still asked
for, and deletes their job and memory. The chat stays in the archive.

Asking works too, also from your phone: tell an employee to take a break, or
tell an agent in one of the company's chats to pause someone or let them go.

## Teammates

Employees of the same company know about each other and hand over work that fits
someone else's job better. The answer comes back to whoever asked.

## Muse as an employee

Muse works outside T4 and cannot use its tools, so it does not write down
anything itself. Add what it should remember in the side panel. If you review
its replies for a company, an answer waits for you in the chat that asked.
