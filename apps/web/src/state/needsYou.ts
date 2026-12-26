import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { waitsForDecision } from "@t3tools/client-runtime/state/decisionQueue";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";

import { countNeedsYou, type WithoutCards } from "../components/needsYou/needsYou.logic";
import { environmentCatalog } from "../connection/catalog";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { environmentSession, sessionHasScope } from "./session";
import { pendingDecisionsAtom } from "./team";
import { environmentThreadShells } from "./threads";

/** The machines whose decisions this device may see and answer. */
const decidesOnAtom = Atom.make(
  (get): ReadonlySet<EnvironmentId> =>
    new Set(
      [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].filter((environmentId) =>
        sessionHasScope(
          get(environmentSession.sessionStateAtom(environmentId)),
          AuthSettingsWriteScope,
        ),
      ),
    ),
).pipe(Atom.withEquality(Equal.equals));

/** Decisions have cards, so the chats that wait for one, or for a task's, need not say it again. */
export const withoutCardsAtom = Atom.make((get): WithoutCards<EnvironmentThreadShell> => {
  const decidesOn = get(decidesOnAtom);
  const hasCard = (thread: EnvironmentThreadShell) =>
    waitsForDecision(thread.source) && decidesOn.has(thread.environmentId);
  /** Chats whose tasks ask for something, and whether all of that has cards. */
  const tasksHaveCards = new Map<string, boolean>();
  for (const thread of get(environmentThreadShells.quietThreadShellsAtom)) {
    const { relationshipToParent, rootThreadId } = thread.lineage;
    if (relationshipToParent !== "subagent" || thread.source.pendingRuntimeRequest === null) {
      continue;
    }
    const chat = scopedThreadKey(scopeThreadRef(thread.environmentId, rootThreadId));
    tasksHaveCards.set(chat, (tasksHaveCards.get(chat) ?? true) && hasCard(thread));
  }
  return (thread) => ({
    ...(hasCard(thread) ? { hasPendingApprovals: false } : {}),
    ...(tasksHaveCards.get(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))) ===
    true
      ? { pendingSubagentRequest: null }
      : {}),
  });
});

/** Requests, questions and failures that wait for the user, on every machine they use here. */
export const needsYouCountAtom = Atom.make((get) => {
  let count = countNeedsYou(
    get(environmentThreadShells.quietThreadShellsAtom),
    ({ lastVisitedAt }) => lastVisitedAt,
    get(withoutCardsAtom),
  );
  for (const environmentId of get(decidesOnAtom)) {
    count += get(pendingDecisionsAtom(environmentId)).length;
  }
  return count;
}).pipe(Atom.withLabel("web-needs-you-count"));
