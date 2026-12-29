import { CompanyBrainCollectionId } from "@t3tools/contracts/companyBrain";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TeamError } from "@t3tools/contracts/team";
import { findEmployee, readEmployeeFile, TEAM_COLLECTION } from "@t3tools/shared/companyTeam";
import * as Effect from "effect/Effect";

import * as CompanyBrain from "../../../companyBrain/CompanyBrain.ts";
import { isSameEmployee } from "../../../t4/team/whoseWork.ts";
import * as Team from "../../../t4/team/Team.ts";
import { managesTeam } from "../../callersWork.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { companyProject } from "../companyChannels/handlers.ts";
import { TeamToolkit } from "./tools.ts";

const failure = (error: TeamError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "storage" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const lines = (value: string | ReadonlyArray<string>) =>
  typeof value === "string" ? [value] : value;

const DONE = {
  pause: (name: string) => `${name} is paused. Their duties start again when you resume them.`,
  resume: (name: string) => `${name}'s duties run again.`,
  let_go: (name: string) => `${name} was let go.`,
};

export const layer = McpToolAccess.toLayer(TeamToolkit, {
  t4_memory: McpToolAccess.writesWithCapability(({ remember, forget }) =>
    Effect.gen(function* () {
      const { caller } = yield* loadCaller();
      if (caller?.bot === undefined) {
        return yield* denied("Only a company's AI employees have a memory of their own.");
      }
      if (caller.memberId !== undefined) {
        return yield* denied(
          "A teammate asked for this work, so it cannot change what you remember.",
        );
      }
      const record = yield* (yield* Team.Team)
        .update({
          projectId: caller.projectId,
          employeeId: caller.bot,
          ...(remember === undefined ? {} : { remember: lines(remember) }),
          ...(forget === undefined ? {} : { forget: lines(forget) }),
        })
        .pipe(Effect.mapError(failure));
      return { memory: readEmployeeFile(record.body).memory };
    }),
  ),
  // Whoever is hired works as the owner, on their own, in the mode new chats get.
  t4_hire: McpToolAccess.writesOwnerWork("hire an AI employee", (input) =>
    Effect.gen(function* () {
      const { caller, projectId } = yield* companyProject(input.projectId);
      // Whoever an employee hired would not have the limits the owner set for them.
      if ((yield* managesTeam(caller, "hire an AI employee")).length > 0) {
        return yield* denied(
          "An employee does not hire. The user can, with Hire in the sidebar or by asking in a chat of their own.",
        );
      }
      const own = caller.caller?.modelSelection;
      if ((input.providerInstanceId === undefined) !== (input.model === undefined)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass providerInstanceId and model together, or neither.",
        });
      }
      const modelSelection =
        input.providerInstanceId === undefined || input.model === undefined
          ? own
          : {
              instanceId: ProviderInstanceId.make(input.providerInstanceId),
              model: input.model,
            };
      if (modelSelection === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Say which provider they run on: pass providerInstanceId and model.",
        });
      }
      const hired = yield* (yield* Team.Team)
        .hire(
          {
            projectId,
            name: input.name,
            role: input.role,
            job: input.job,
            modelSelection,
            worksOnCode: input.worksOnCode === true,
            ...(input.manager === undefined ? {} : { manager: input.manager }),
            duties: input.duties ?? [],
          },
          { createdBy: "agent", creationSource: "mcp" },
        )
        .pipe(Effect.mapError(failure));
      return {
        ...hired,
        link: McpInvocationContext.threadLinkFor(
          yield* McpInvocationContext.McpInvocationContext,
          hired.threadId,
          input.name,
        ),
      };
    }),
  ),
  t4_employee: McpToolAccess.writesOwnerWork("manage AI employees", (input) =>
    Effect.gen(function* () {
      const { caller, projectId } = yield* companyProject(input.projectId);
      const [self] = yield* managesTeam(caller, "manage AI employees");
      const called = input.employee ?? (self?.companyId === projectId ? self.id : undefined);
      const { records } = yield* (yield* CompanyBrain.CompanyBrain)
        .listRecords({ projectId, collection: CompanyBrainCollectionId.make(TEAM_COLLECTION) })
        .pipe(Effect.orElseSucceed(() => ({ records: [] })));
      const employee = called === undefined ? undefined : findEmployee(records, called);
      if (employee === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Say who. On the team: ${records.map(({ title }) => title).join(", ") || "nobody"}.`,
        });
      }
      const isSelf = isSameEmployee(self, { companyId: projectId, id: employee.id });
      if (self !== undefined && (!isSelf || input.action === "let_go")) {
        return yield* denied(
          "An employee can only pause and resume themselves. The user does the rest in the side panel, or by asking in a chat of their own.",
        );
      }
      const team = yield* Team.Team;
      const target = { projectId, employeeId: employee.id };
      yield* (
        input.action === "let_go"
          ? team.letGo(target)
          : team.setPaused({ ...target, paused: input.action === "pause" })
      ).pipe(Effect.mapError(failure));
      return { message: DONE[input.action](employee.title) };
    }),
  ),
});
