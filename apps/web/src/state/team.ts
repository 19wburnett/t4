import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createTeamRoster, type TeamMember } from "@t3tools/client-runtime/state/team";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isEmployeeWorkChatId } from "@t3tools/shared/companyTeam";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { companyBrainEnvironment } from "./companyBrain";
import { connectorEnvironment } from "./connectors";
import { decisionQueueEnvironment } from "./decisionQueue";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";
import { environmentThreadShells } from "./threads";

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

const { teamEnvironment, hasEmployeeWorkAtom, placeTeamAtom, coverageAtom } = createTeamRoster(
  connectionAtomRuntime,
  environmentThreadShells,
  environmentSession,
  serverEnvironment,
  companyBrainEnvironment,
  pendingDecisionsAtom,
  connectorEnvironment,
);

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

/**
 * The chats people reach through the team instead of the thread list. Keeps its set while the same
 * chats are in it, so that list can depend on it.
 */
export const teamChatKeysAtom = Atom.family((key: string) =>
  Atom.make(
    (get): ReadonlySet<string> =>
      new Set(
        get(teamAtom(key)).flatMap(({ chat, errands }) =>
          [chat, ...errands].flatMap((thread) =>
            thread !== null && (thread === chat || isEmployeeWorkChatId(thread.id))
              ? [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))]
              : [],
          ),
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
export { teamEnvironment, hasEmployeeWorkAtom, coverageAtom };
