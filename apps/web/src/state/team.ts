import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createTeamEnvironmentAtoms,
  TEAM,
  type TeamMember,
  teamOf,
} from "@t3tools/client-runtime/state/team";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthFilesystemReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { companyBrainEnvironment } from "./companyBrain";
import { decisionQueueEnvironment } from "./decisionQueue";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";
import { environmentThreadShells } from "./threads";

export const teamEnvironment = createTeamEnvironmentAtoms(
  connectionAtomRuntime,
  companyBrainEnvironment,
  environmentThreadShells.environmentThreadsAtom,
);

/** A company as one machine has it. */
export interface TeamPlace {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

/** The open requests on a machine, or none for someone who may not answer them. */
export const pendingDecisionsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    sessionHasScope(get(environmentSession.sessionStateAtom(environmentId)), AuthSettingsWriteScope)
      ? (AsyncResult.getOrElse(
          get(decisionQueueEnvironment.decisions({ environmentId, input: { status: "pending" } })),
          () => null,
        )?.decisions ?? [])
      : [],
  ).pipe(Atom.withEquality(Equal.equals)),
);

const placeTeamAtom = Atom.family((key: string) => {
  const [environmentId, projectId] = JSON.parse(key) as [EnvironmentId, ProjectId];
  return Atom.make((get): ReadonlyArray<TeamMember> => {
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (sessionDeniesScope(session, AuthFilesystemReadScope)) return [];
    const records = sessionHasScope(session, AuthFilesystemReadScope)
      ? (AsyncResult.getOrElse(
          get(
            companyBrainEnvironment.records({
              environmentId,
              input: { projectId, collection: TEAM },
            }),
          ),
          () => null,
        )?.records ?? null)
      : null;
    const threads = get(environmentThreadShells.quietThreadShellsAtom);
    // The rest is only worth asking a machine for once somebody works there.
    const isEmpty =
      records === null
        ? !threads.some(
            (thread) =>
              thread.bot != null &&
              thread.environmentId === environmentId &&
              thread.projectId === projectId,
          )
        : records.length === 0;
    if (isEmpty) return [];
    const requests = new Map<ThreadId, number>();
    for (const { sourceThreadId } of get(pendingDecisionsAtom(environmentId))) {
      if (sourceThreadId !== null) {
        requests.set(sourceThreadId, (requests.get(sourceThreadId) ?? 0) + 1);
      }
    }
    return teamOf({
      environmentId,
      projectId,
      records,
      threads,
      tasks:
        AsyncResult.getOrElse(
          get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} })),
          () => null,
        )?.tasks ?? [],
      requestsIn: (threadId) => requests.get(threadId) ?? 0,
    });
  }).pipe(Atom.withLabel(`web-team:${key}`));
});

/** The AI employees of these companies. One whose company is on two machines shows where they work. */
export const teamAtom = Atom.family((key: string) => {
  const companies = JSON.parse(key) as ReadonlyArray<ReadonlyArray<TeamPlace>>;
  return Atom.make((get): ReadonlyArray<TeamMember> =>
    companies.flatMap((places) => {
      const everywhere = places.flatMap(({ environmentId, projectId }) =>
        get(placeTeamAtom(JSON.stringify([environmentId, projectId]))),
      );
      const settled = new Set(everywhere.flatMap(({ id, chat }) => (chat === null ? [] : [id])));
      return everywhere.filter(
        ({ id, chat }, index) =>
          chat !== null ||
          (!settled.has(id) && everywhere.findIndex((other) => other.id === id) === index),
      );
    }),
  );
});

/** Keeps its set while the same chats are in it, so the thread list can depend on it. */
export const teamChatKeysAtom = Atom.family((key: string) =>
  Atom.make(
    (get): ReadonlySet<string> =>
      new Set(
        get(teamAtom(key)).flatMap(({ chat }) =>
          chat === null ? [] : [scopedThreadKey(scopeThreadRef(chat.environmentId, chat.id))],
        ),
      ),
  ).pipe(
    Atom.withEquality<ReadonlySet<string>>(
      (left, right) => left.size === right.size && [...left].every((chat) => right.has(chat)),
    ),
  ),
);

export const teamKey = (companies: ReadonlyArray<ReadonlyArray<TeamPlace>>): string =>
  JSON.stringify(
    companies.map((places) =>
      places.map(({ environmentId, projectId }) => ({ environmentId, projectId })),
    ),
  );
