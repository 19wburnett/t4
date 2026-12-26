import type { CompanyChannelError } from "@t3tools/contracts/companyChannels";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { CompanyBrainCollectionId } from "@t3tools/contracts/companyBrain";
import { TEAM_COLLECTION } from "@t3tools/shared/companyTeam";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as CompanyBrain from "../../../companyBrain/CompanyBrain.ts";
import { resolveCompanyShell } from "../../../companyBrain/resolveCompanyProject.ts";
import * as CompanyChannels from "../../../companyChannels/CompanyChannels.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import { callersWork } from "../../callersWork.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, resolveProjectId } from "../../threadAccess.ts";
import { CompanyChannelsToolkit } from "./tools.ts";

const failure = (error: CompanyChannelError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "storage" || error.reason === "unreachable"
        ? "orchestration_error"
        : "invalid_request",
    message: error.message,
  });

/** Thread agents work for their own company; outside clients name one. */
export const companyProject = Effect.fn("mcp.companyProject")(function* (
  projectId: ProjectId | undefined,
) {
  const caller = yield* loadCaller();
  if (
    caller.caller !== undefined &&
    projectId !== undefined &&
    projectId !== caller.caller.projectId
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "A thread can only use its own company. Omit projectId.",
    });
  }
  const rawProjectId = yield* resolveProjectId(caller, projectId);
  const projects = yield* Effect.serviceOption(ProjectService.ProjectService);
  if (Option.isNone(projects)) {
    return { caller, projectId: rawProjectId };
  }
  const resolved = yield* resolveCompanyShell(projects.value, rawProjectId).pipe(
    Effect.orElseSucceed(() => Option.none()),
  );
  return { caller, projectId: Option.isSome(resolved) ? resolved.value.id : rawProjectId };
});

export const callerLabel = Effect.fn("mcp.companyCallerLabel")(function* (
  caller: Effect.Success<ReturnType<typeof loadCaller>>,
) {
  const client = caller.scope.client;
  if (caller.scope.thread === undefined) return client?.label ?? "Agent";
  // An AI employee is known by name, also in a chat they started and on whatever provider.
  const [employee] = yield* callersWork(caller).pipe(
    Effect.map(({ employees }) => employees),
    Effect.orElseSucceed(() => []),
  );
  if (employee !== undefined) {
    const record = yield* (yield* CompanyBrain.CompanyBrain)
      .readRecord({
        projectId: employee.companyId,
        collection: CompanyBrainCollectionId.make(TEAM_COLLECTION),
        recordId: employee.id,
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (record !== null) return record.title;
  }
  const instanceId = caller.scope.thread.providerInstanceId;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const instance = (yield* registry.listInstances).find(
    (candidate) => candidate.instanceId === instanceId,
  );
  return instance?.displayName ?? instanceId;
});

export const layer = McpToolAccess.toLayer(CompanyChannelsToolkit, {
  t3_company_inbox: McpToolAccess.readsPrivate((input) =>
    Effect.gen(function* () {
      const { projectId } = yield* companyProject(input.projectId);
      const channels = yield* CompanyChannels.CompanyChannels;
      const accounts = yield* channels.listAccounts(projectId);
      const accountId =
        input.accountId ?? accounts.find((account) => account.kind === "email")?.id ?? null;
      const inbox =
        accountId === null
          ? { messages: [] }
          : yield* channels.listInbox({
              projectId,
              accountId,
              ...(input.limit === undefined ? {} : { limit: input.limit }),
            });
      return {
        accounts: accounts.map(({ id, kind, label, address, health }) => ({
          id,
          kind,
          label,
          address,
          health,
        })),
        accountId,
        messages: inbox.messages,
      };
    }).pipe(Effect.catchTags({ CompanyChannelError: (error) => Effect.fail(failure(error)) })),
  ),
  t3_company_message: McpToolAccess.readsPrivate((input) =>
    Effect.gen(function* () {
      const { projectId } = yield* companyProject(input.projectId);
      const channels = yield* CompanyChannels.CompanyChannels;
      return yield* channels.readMessage({
        projectId,
        accountId: input.accountId,
        messageId: input.messageId,
      });
    }).pipe(Effect.catchTags({ CompanyChannelError: (error) => Effect.fail(failure(error)) })),
  ),
  t3_company_draft: McpToolAccess.writesWithCapability(({ projectId: requested, ...input }) =>
    Effect.gen(function* () {
      const { caller, projectId } = yield* companyProject(requested);
      const channels = yield* CompanyChannels.CompanyChannels;
      const draft = yield* channels.saveDraft({
        projectId,
        createdBy: yield* callerLabel(caller),
        draft: {
          channel: input.channel,
          accountId: input.accountId,
          text: input.text,
          ...(input.to === undefined ? {} : { to: input.to }),
          ...(input.cc === undefined ? {} : { cc: input.cc }),
          ...(input.subject === undefined ? {} : { subject: input.subject }),
          ...(input.replyToMessageId === undefined
            ? {}
            : { replyToMessageId: input.replyToMessageId }),
        },
      });
      return { id: draft.id, path: draft.path, status: draft.status };
    }).pipe(Effect.catchTags({ CompanyChannelError: (error) => Effect.fail(failure(error)) })),
  ),
});
