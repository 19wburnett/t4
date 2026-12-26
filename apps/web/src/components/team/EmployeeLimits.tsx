import { useAtomValue } from "@effect/atom-react";
import type { TeamMember } from "@t3tools/client-runtime/state/team";
import type { ConnectorId } from "@t3tools/contracts/connectors";
import type { BoundaryPolicyMode } from "@t3tools/contracts/decisionQueue";
import { employeePolicyPlace } from "@t3tools/shared/companyTeam";
import { Link } from "@tanstack/react-router";
import { msg, type Msg, T, useGT, useMessages } from "gt-react";

import { connectorEnvironment } from "~/state/connectors";
import { decisionQueueEnvironment } from "~/state/decisionQueue";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { PanelSection } from "./PanelSection";
import { reportTeamFailure } from "./reportTeamFailure";

/** The strictest rule wins, so the loosest one adds nothing to what holds for every agent. */
const NO_LIMIT: BoundaryPolicyMode = "full-access";
const LIMITS: ReadonlyArray<readonly [BoundaryPolicyMode, string | Msg]> = [
  [NO_LIMIT, msg("Same as everyone")],
  ["owner-review", msg("Ask before every change")],
  ["read-only", msg("Only read")],
  ["off", msg("Nothing")],
];

/** What this employee may do with each connected service, on top of the rules for every agent. */
export function EmployeeLimits({ employee }: { readonly employee: TeamMember }) {
  const { environmentId, projectId, id: employeeId, name } = employee;
  const gt = useGT();
  const m = useMessages();
  const connectors = useEnvironmentQuery(connectorEnvironment.list({ environmentId, input: {} }))
    .data?.connectors;
  const policies = useEnvironmentQuery(
    decisionQueueEnvironment.policies({ environmentId, input: {} }),
  ).data?.policies;
  const canChange = useAtomValue(decisionQueueEnvironment.setPolicy.permissionAtom(environmentId));
  const setPolicy = useAtomCommand(decisionQueueEnvironment.setPolicy, { reportFailure: false });
  if (!canChange || connectors === undefined || policies === undefined) return null;

  const place = employeePolicyPlace(projectId, employeeId);
  const limitOf = (connectorId: ConnectorId) =>
    policies.find(
      (rule) =>
        rule.companyId === place &&
        rule.targetKind === "connector" &&
        rule.targetId === connectorId,
    )?.mode ?? NO_LIMIT;
  const labelOf = (mode: BoundaryPolicyMode) =>
    m(LIMITS.find(([candidate]) => candidate === mode)?.[1] ?? mode);

  return (
    <PanelSection title={<T context="what an AI employee may not do">Limits</T>}>
      {connectors.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No email, calendar or other service is connected.</T>{" "}
          <Link to="/settings/connectors" className="underline underline-offset-2">
            <T context="verb, a service such as email">Connect one</T>
          </Link>
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {connectors.map((connector) => (
            <li key={connector.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 truncate text-sm">{connector.name}</span>
              <div className="w-44 shrink-0">
                <Select
                  value={limitOf(connector.id)}
                  onValueChange={(mode) => {
                    if (mode === null) return;
                    void setPolicy({
                      environmentId,
                      input: {
                        scope: "company",
                        companyId: place,
                        targetKind: "connector",
                        targetId: connector.id,
                        mode,
                      },
                    }).then((result) => {
                      if (result._tag === "Failure") {
                        reportTeamFailure(gt`Could not change the limit`, result);
                      }
                    });
                  }}
                >
                  <SelectTrigger
                    size="compact"
                    aria-label={gt`What ${{ name }} can do with ${{ service: connector.name }}`}
                  >
                    <SelectValue>{labelOf(limitOf(connector.id))}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {LIMITS.map(([mode, label]) => (
                      <SelectItem key={mode} value={mode}>
                        {m(label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        <T>T4 asks you before anything reaches other people, whoever does it.</T>
      </p>
    </PanelSection>
  );
}
