# AI employees

An AI employee does one job for a company and stays. They have a chat that goes
on for good, remember what you teach them, work towards the numbers you set
without being told to keep going, and ask you before anything reaches other
people.

## Check team performance

Open **Overview → Team** in the sidebar, or **Settings → Team & machines → Overview**
on a phone. Targets met counts only KPIs with a reading this period. A dash means
no report yet, and **Things to refine** names it. The duty indicator counts the last successful or failed run of each
enabled duty. Select a pencil to edit targets or use **Improve with AI** to work
through a suggested change.

**Things to refine** also flags broken connections and open records in
`company/goals/` without an `owner`. **Instruction changes** tracks edits to an
employee’s job made through T4. It compares matching KPI reports over equal time
on either side, up to seven days each way, stopping at the next or previous edit.
A change in results alone doesn’t establish the cause.

Use the sidebar to answer an employee or open **Needs you** for shared threads.
On a phone, use **Inbox** for questions and shared threads. **Manage** under an
employee lets you change targets, set limits, choose a lead and pause or resume work.

## See company results

Choose **Overview → CEO → Add month**. Enter revenue and total costs in USD.
The figures are shared with everyone who can read the company records. Use
**Edit** to update a month. Select a month to inspect its results.

Profit is revenue minus costs. Margin is profit divided by revenue.
For cost per outcome, enter the number of outcomes covered by those costs.
Use the same unit each month. For first-pass acceptance, enter how many items
were accepted on first review and how many needed rework. Leave optional counts
blank if unknown. A zero denominator shows a dash.

An employee with record access can maintain these same monthly records in
`company/performance/`. Use one record per `month` (YYYY-MM) with numeric
`revenue` and `costs`, plus optional `outcomes`, `accepted` and `reworked`.
You can also [connect financial accounts](financials.md) to update monthly totals automatically.

## Hire someone

Choose **Hire** next to **Team** in the sidebar, or under **Team & ops** in
Settings → Company. You need a [company](./company-channels.md) first.

- **Let AI design them.** Say what someone should take off your hands and choose
  **Design with AI**. An agent looks at how you do it today in your records, mail
  and chats, asks a few questions one at a time, and shows you a draft: their job,
  numbers and duties. It asks for your approval before hiring and gives the employee a practice
  case with instructions to describe what they would do.
- **Start from a job**, such as Team lead, Engineer, Bid coordinator or Sales, or
  describe one yourself. Read their job before you hire: it is what they work
  from, so write it as you would to a new colleague.

To make someone better later, choose **Improve with AI** in the menu of their side
panel. It reads how they have been doing and proposes up to three changes.

They run on any provider this machine is signed in to, with your own plan. An
agent in one of the company's chats can also hire someone when you ask it to, if
that chat has full access. So can your [team lead](#a-team-lead).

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

## Numbers

Give each employee two or three numbers to reach, such as 10 calls booked a
month or at most 5 open pull requests that are stuck. Set them when you hire
someone, under **Numbers** in their side panel, or by telling them in their
chat. They report what counts, with who or what it was, so you can check it.

Turn on **The whole team works towards this** for the one number that matters most.
Everyone sees how it stands, and work that brings it closer goes first. A company has
one such number, so choosing another replaces it.

For booked calls, turn on **Count first calls with new companies from Google Calendar**. T4 then counts
them itself, and the employee can no longer report them. A call counts once someone
outside the company and you have both accepted a meeting on your main calendar, on the
day that happened.

- Only the first call with each company counts, going by your whole calendar. Follow-ups
  and meetings with existing customers do not. People with a personal address, such as
  Gmail, each count for themselves.
- A repeating meeting counts once, and moving a call does not count it again.
- A call that is cancelled before it takes place no longer counts.
- All-day events do not count. To leave a meeting out, make it private in Google Calendar.
- Calls without an invitation, such as a phone call you noted yourself, do not count.
- People at the addresses of your connected Google accounts and company members are
  not from outside.

Under the number you see which companies the calls are with. For calls booked before you
turned this on, T4 uses the day the event was created.

T4 can count two other things itself: merged pull requests linked to an employee's own chats,
and people who answered an email they wrote. Turn on the one that fits. The employee can no longer
report that number.

Pick results, not activity. Someone measured by emails sent will send more
emails.

## Work of their own

Each employee keeps a list of what they still have to do. It is under **Work** in
their side panel. What they promise you goes on it, and you can add to it, answer
what they need, or take something off.

While something on the list can be done now, T4 starts their next round by
itself, one item at a time. What you asked for goes first, then people who wait for an
answer, then work for the team's number and for their own. They can have up to 15 open
items they thought of themselves. They stop when everything waits for someone else, for
a date, or for you. While a number is not reached, they start the day by planning.

The rounds you allow are spread over the day, so there are some left in the afternoon. What you
asked for, email and teammates' questions do not wait for their turn.

Someone without a number who does not lead the team works on call: they do what you and
their teammates hand them, and start nothing of their own. Give them a number to change that.

These rounds run in a chat of their own, listed under **Other chats** as "Mira at
work", so your chat with them stays readable.

- **Answers wake them.** When someone replies to an email they sent, they go on
  within a minute or two. For other new mail that is theirs, add a Gmail search
  under **On their own**, such as `subject:(bid OR quote)`.
- **They ask when they are stuck.** After two rounds that changed nothing, the
  item waits for you instead. Questions show as a card in their chat that you can
  answer right there.
- **You set how much.** Under **On their own**, choose how many rounds they start
  a day, how many new people they may email, and whether they work around the
  clock or on workdays from 7 to 7. Once 85% of your plan with a provider is used up,
  their rounds move to another one, so the rest is left for you.

An email from outside can start work, but it cannot decide who else hears from
your company. In that round they may answer the people in the conversation and
keep records. Any other email or change in a connected service waits for your OK,
even if you let agents send without asking.

## When a provider stops

If a provider reaches its limit or fails, another one you are signed in to takes over: first
Claude, Codex or Antigravity, then the rest. Your company's work goes through that provider for the
time being. Their chat says who stands in, and they go back to their own model
once it works again. To keep a provider out, switch it off for the company's project.

Work that broke off starts again after 5, 15 and 30 minutes. They look first at what is
already done, so nothing goes out twice. What you stopped yourself stays stopped, and once you
have written to them and got an answer, T4 leaves the rest to them. What broke off more than an
hour before T4 started, for example before an update, is not started again either.

At the end of each workday, whoever leads the team gets a line in their chat about what was planned,
what did not happen, and which numbers nobody has reported.

## A second look

When they finish something you asked for, or something for one of their numbers, another
model looks at it before the day goes on. It opens the evidence, and sends the work back
with a reason if something is wrong. Under **Work** you see **Not checked yet** or
**Checked**. These looks do not use up their rounds.

## Learning

- **From you.** On days when you corrected them, or a check sent work back, they end the day by
  writing down what to do differently, in `company/skills/`. They try a new rule on a few past
  cases first. Everyone on the team reads these files, and you can edit them.
- **From trying.** Someone with a number tries one new idea a week, listed as an **Experiment**.
  T4 notes where the number stood at the start. When the time is up, they keep the idea or drop it,
  and write down why. Anything new that reaches people or costs money still needs your OK.

## A team lead

Hire a **Team lead**, or switch on **Runs the team** for someone you have. They
see everyone's numbers and lists, hand out work, and check what was called done.
The others' questions go to them first, and only what you have to decide reaches
you. Their side panel shows the numbers of the whole team.

Ask your lead in their chat to hire someone, and they do. On their own they can
only propose it. Whoever they hire starts without the lead's **Limits**, so set
those in the new employee's side panel. The lead's chat needs full access.

A lead cannot approve anything for you or change anyone's numbers. Let them run
on another model than most of the team: two of the same kind tend to miss the
same mistakes.

## Duties

A duty is work they start at a set time, such as a check every morning. Each run
starts fresh, with their memory and the latest messages, and reports back in the
chat. They can also give themselves one, for a set time or for when another
service calls, such as a form on your website.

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
Settings → Tools & connectors does. Limits follow employees into chats they start. A
teammate who takes an assignment works under their own limits.

## Pause or let go

**Pause** stops their duties and their own work. They still answer when you
write to them. **Let
go**, in the menu next to it, stops their work, withdraws what they still asked
for, and deletes their job and memory. The chat stays in the archive.

Asking works too, also from your phone: tell an employee to take a break, or
tell an agent in one of the company's chats to pause someone or let them go.

## Teammates

Employees of the same company know about each other. They put work that fits
someone else's job better on that person's list, or ask them for an answer, which
comes back to whoever asked.

They can also read the other chats on this machine, including your own, and write
to one when it helps the work there. Once Grok Bot is connected, they can give it work too.

## Let Muse do the legwork

If your [personal Muse](./outside-agents.md#personal-muse-in-t4) is connected, open
**Settings → Company** and turn on **Allow all company agents to use Muse**. From
their next message on, employees give Muse the work that is not code, such as
research, lists and drafts, check what comes back, and send it back when it is wrong.

Turn off **Review replies before sharing** to let them talk with Muse without you.
While it is on, every answer waits for your approval.

In one round they can give Muse up to four items at once. Muse works on four tasks from
employees at a time, and the rest wait their turn.

Muse is asked to prepare things, not to send them. The employee sends an email or
changes a record with T4's own tools, so [your rules](#what-needs-your-ok) and their
limits count. When Muse itself asks for permission, that question still comes to you.

## Muse as an employee

Muse works outside T4 and cannot use its tools, so it keeps no list, starts no
work of its own, and does not write down anything itself. Add what it should remember in the side panel. If you review
its replies for a company, an answer waits for you in the chat that asked.
