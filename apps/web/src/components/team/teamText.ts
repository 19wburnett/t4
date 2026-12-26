import type { EmployeeStanding } from "@t3tools/client-runtime/state/team";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { formatUpcomingTimestamp } from "~/timestampFormat";

interface StandingText {
  readonly m: MessageResolver;
  readonly timestampFormat: TimestampFormat;
  /** `useNowMinute()`, so "tomorrow" turns into a time at midnight. */
  readonly nowMinute: string;
}

/** What an employee is up to in a few words, or null when there is nothing to say. */
export function standingText(
  standing: EmployeeStanding,
  { m, timestampFormat, nowMinute }: StandingText,
): string | null {
  const when = (at: string) =>
    formatUpcomingTimestamp(at, timestampFormat, Date.parse(`${nowMinute}:00.000Z`), undefined, m);
  switch (standing.kind) {
    case "approval":
      return m(msg("Waiting for your OK"));
    case "input":
      return m(msg("Waiting for your answer"));
    case "limited":
      return standing.until === null
        ? m(msg("Out of usage"))
        : m(msg`Out of usage until ${{ time: when(standing.until) }}`);
    case "stuck":
      return standing.duty === null
        ? m(msg("Stopped with an error"))
        : m(msg`Not done: ${{ duty: standing.duty }}`);
    case "working":
      return standing.duty === null
        ? m(msg({ context: "an AI employee is busy" })`Working`)
        : m(msg`Working: ${{ duty: standing.duty }}`);
    case "news":
      return m(msg("New message"));
    case "paused":
      return m(msg({ context: "an AI employee's duties are stopped" })`Paused`);
    case "next":
      return m(msg`Next: ${{ time: when(standing.at) }}`);
    case "ready":
      return null;
  }
}

/** Whether the owner has to do something about it. */
export const needsOwner = ({ kind }: EmployeeStanding): boolean =>
  kind === "approval" || kind === "input" || kind === "stuck" || kind === "limited";
