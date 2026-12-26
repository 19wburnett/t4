import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import { resolveThreadStatusPill, type ThreadStatusPill } from "../Sidebar.logic";

type NeedsYouThread = Parameters<typeof resolveThreadStatusPill>[0]["thread"] & {
  readonly archivedAt: string | null;
  readonly settledOverride: EnvironmentThreadShell["settledOverride"];
  readonly updatedAt: string;
};

export type NeedsYouSectionKey = "decide" | "failed" | "finished";

export interface NeedsYouSection<T> {
  readonly key: NeedsYouSectionKey;
  readonly title: string;
  readonly items: ReadonlyArray<{ readonly thread: T; readonly status: ThreadStatusPill }>;
}

const SECTION_OF: Partial<Record<ThreadStatusPill["label"], NeedsYouSectionKey>> = {
  "Pending Approval": "decide",
  "Awaiting Input": "decide",
  "Guest Request": "decide",
  "Plan Ready": "decide",
  Failed: "failed",
  Completed: "finished",
};

const SECTION_TITLES: Record<NeedsYouSectionKey, string> = {
  decide: "Waiting on your decision",
  failed: "Failed",
  finished: "Finished since you looked",
};

/** What a thread waits for, as it is without requests that have a card of their own. */
export type WithoutCards<T> = (
  thread: T,
) => Partial<Pick<NeedsYouThread, "hasPendingApprovals" | "pendingSubagentRequest">>;

/**
 * Threads an agent handed back to the user, across every project: longest waits first, newest
 * finishes first.
 */
export function groupNeedsYou<T extends NeedsYouThread>(
  threads: ReadonlyArray<T>,
  lastVisitedAtOf: (thread: T) => string | null | undefined,
  withoutCards: WithoutCards<T> = () => ({}),
): ReadonlyArray<NeedsYouSection<T>> {
  const sections = new Map<NeedsYouSectionKey, Array<{ thread: T; status: ThreadStatusPill }>>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const status = resolveThreadStatusPill({
      thread: {
        ...thread,
        lastVisitedAt: lastVisitedAtOf(thread),
        ...withoutCards(thread),
      },
    });
    const key = status ? SECTION_OF[status.label] : undefined;
    if (!status || !key || (key !== "decide" && thread.settledOverride === "settled")) continue;
    const items = sections.get(key) ?? [];
    items.push({ thread, status });
    sections.set(key, items);
  }
  return (["decide", "failed", "finished"] as const).flatMap((key) => {
    const items = sections.get(key);
    if (!items) return [];
    return [
      {
        key,
        title: SECTION_TITLES[key],
        items: items.toSorted((a, b) =>
          key === "finished"
            ? b.thread.updatedAt.localeCompare(a.thread.updatedAt)
            : a.thread.updatedAt.localeCompare(b.thread.updatedAt),
        ),
      },
    ];
  });
}

/** How many threads wait for the user. A subagent's request counts once, not again on its parent. */
export const countNeedsYou = <
  T extends NeedsYouThread &
    Pick<EnvironmentThreadShell, "hasPendingApprovals" | "hasPendingUserInput">,
>(
  ...input: Parameters<typeof groupNeedsYou<T>>
): number =>
  groupNeedsYou(...input).flatMap(({ key, items }) =>
    key === "finished"
      ? []
      : items.filter(
          ({ thread }) =>
            key === "failed" ||
            thread.pendingSubagentRequest == null ||
            thread.hasPendingApprovals ||
            thread.hasPendingUserInput,
        ),
  ).length;
