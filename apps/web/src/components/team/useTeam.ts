import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { Employee, TeamMember } from "@t3tools/client-runtime/state/team";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";

import {
  type CompanyWorkspaceEntry,
  resolveCompanyHierarchy,
  useActiveCompanyKey,
} from "~/companyWorkspace";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useThreadShell } from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { environmentServerConfigsAtom } from "~/state/server";
import { teamAtom, teamChatKeysAtom, teamEnvironment, teamKey, type TeamPlace } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { m } from "~/t4/messages";
import { useSettingsProjectGroups } from "../settings/useSettingsProjectGroups";
import { toastManager } from "../ui/toast";
import { reportTeamFailure } from "./reportTeamFailure";

export const placesOf = ({ company }: CompanyWorkspaceEntry): ReadonlyArray<TeamPlace> =>
  (company.memberProjects.length === 0 ? [company] : company.memberProjects).map(
    ({ environmentId, id }) => ({ environmentId, projectId: id }),
  );

/** The company whose work is on screen, or all of them. */
export function useShownCompanies(): ReadonlyArray<CompanyWorkspaceEntry> {
  const { companies, byCompanyKey } = resolveCompanyHierarchy(useSettingsProjectGroups());
  const activeKey = useActiveCompanyKey();
  const active = activeKey === null ? undefined : byCompanyKey.get(activeKey);
  return active === undefined ? companies : [active];
}

export const useTeam = (
  companies: ReadonlyArray<ReadonlyArray<TeamPlace>>,
): ReadonlyArray<TeamMember> => useAtomValue(teamAtom(teamKey(companies)));

/** The chats the team list opens. */
export const useTeamChatKeys = (
  companies: ReadonlyArray<CompanyWorkspaceEntry>,
): ReadonlySet<string> => useAtomValue(teamChatKeysAtom(teamKey(companies.map(placesOf))));

/** The employee a chat belongs to, also in a chat they started for a task. */
export function useEmployeeOf(ref: ScopedThreadRef): TeamMember | null {
  const thread = useThreadShell(ref);
  const root = useThreadShell(
    thread === null || thread.bot != null || thread.lineage.rootThreadId === thread.id
      ? null
      : { environmentId: ref.environmentId, threadId: thread.lineage.rootThreadId },
  );
  const theirs = thread?.bot == null ? root : thread;
  const team = useTeam(
    theirs?.bot == null
      ? []
      : [[{ environmentId: theirs.environmentId, projectId: theirs.projectId }]],
  );
  return team.find(({ id }) => id === theirs?.bot) ?? null;
}

/** What a new chat of theirs starts on: what their record names, else the company's default. */
function startingModel(employee: Employee): ModelSelection | null {
  const { environmentId, projectId, provider } = employee;
  const providers =
    appAtomRegistry.get(environmentPresentations.providersByEnvironmentAtom).get(environmentId) ??
    [];
  const settings =
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.settings ??
    DEFAULT_SERVER_SETTINGS;
  const named = providers.find(
    ({ instanceId, driver }) =>
      instanceId === provider?.instanceId || driver === provider?.driverKind,
  );
  const model =
    provider?.model ??
    named?.models.find(({ isDefault }) => isDefault === true)?.slug ??
    named?.models[0]?.slug;
  return named === undefined || model === undefined
    ? scheduledTaskDefaultModel({ settings, providers }, { id: projectId })
    : { instanceId: named.instanceId, model };
}

/**
 * Opens the chat that is theirs for good, and starts it for someone who has none yet. Resolves
 * with that chat, or null when it could not be opened.
 */
export function useOpenEmployee() {
  const navigate = useNavigate();
  const openChat = useAtomCommand(teamEnvironment.openChat, { reportFailure: false });
  const goTo = async (environmentId: EnvironmentId, threadId: ThreadId) => {
    await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    return scopeThreadRef(environmentId, threadId);
  };
  return async (member: TeamMember): Promise<ScopedThreadRef | null> => {
    const { environmentId, projectId, id: employeeId, chat } = member;
    if (chat !== null && chat.archivedAt === null) return goTo(environmentId, chat.id);
    const modelSelection = startingModel(member);
    if (modelSelection === null) {
      toastManager.add({
        type: "error",
        title: m(msg`Could not open the chat with ${{ name: member.name }}`),
        description: m(msg("Connect a provider in Settings > Providers first.")),
      });
      return null;
    }
    const opened = await openChat({
      environmentId,
      input: { projectId, employeeId, modelSelection },
    });
    if (opened._tag === "Failure") {
      reportTeamFailure(m(msg`Could not open the chat with ${{ name: member.name }}`), opened);
      return null;
    }
    return goTo(environmentId, opened.value.threadId);
  };
}
