import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useProject } from "~/state/entities";
import { useManagedPolicy } from "~/state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { hasEmployeeWorkAtom, teamEnvironment, type TeamPlace } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { reportTeamFailure } from "./reportTeamFailure";

/** Opens a chat in which an agent designs an employee with the owner, or makes one better. */
export function useDesign({ environmentId, projectId }: TeamPlace) {
  const gt = useGT();
  const navigate = useNavigate();
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  const canDesign = useAtomValue(teamEnvironment.design.permissionAtom(environmentId));
  const isSupported = useAtomValue(hasEmployeeWorkAtom(environmentId));
  const start = useAtomCommand(teamEnvironment.design, { reportFailure: false });
  const [starting, setStarting] = useState(false);
  const modelSelection = scheduledTaskDefaultModel({ settings, providers, managedPolicy }, project);

  const design = async (wish: string): Promise<boolean> => {
    if (modelSelection === null) return false;
    setStarting(true);
    const started = await start({ environmentId, input: { projectId, wish, modelSelection } });
    setStarting(false);
    if (started._tag === "Failure") {
      reportTeamFailure(gt`Could not start the chat`, started);
      return false;
    }
    await navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: started.value.threadId },
    });
    return true;
  };
  return { design, starting, canDesign: canDesign && isSupported && modelSelection !== null };
}
