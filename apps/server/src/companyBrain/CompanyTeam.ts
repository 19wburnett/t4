import {
  CompanyBrainCollectionId,
  type CompanyBrainRecordId,
} from "@t3tools/contracts/companyBrain";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  type EmployeeProvider,
  employeeProviderOf,
  findEmployee,
  TEAM_COLLECTION,
} from "@t3tools/shared/companyTeam";
import * as Effect from "effect/Effect";

import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import { loadCaller, resolveProjectId } from "../mcp/threadAccess.ts";
import * as Team from "../t4/team/Team.ts";
import * as CompanyBrain from "./CompanyBrain.ts";

const TEAM = CompanyBrainCollectionId.make(TEAM_COLLECTION);

/** The provider their own chat is on now, else the one their record names, else the sender's. */
function employeeDelegateTarget(
  chat: OrchestrationV2ThreadShell | null,
  provider: EmployeeProvider | null,
): OrchestratorMcpDelegateTaskInput["target"] {
  if (chat !== null) {
    const { instanceId, model } = chat.modelSelection;
    return { providerInstanceId: instanceId, model };
  }
  if (provider === null) return undefined;
  return {
    ...(provider.instanceId === undefined
      ? {}
      : { providerInstanceId: ProviderInstanceId.make(provider.instanceId) }),
    ...(provider.driverKind === undefined
      ? {}
      : { driverKind: ProviderDriverKind.make(provider.driverKind) }),
    ...(provider.model === undefined ? {} : { model: provider.model }),
  };
}

const TITLE_LIMIT = 80;

/** The thread is listed under the bot it was sent to, so its title is the ask. */
function messageTitle(message: string): string {
  const line = message.trim().split("\n")[0]!.trim();
  return line.length > TITLE_LIMIT ? `${line.slice(0, TITLE_LIMIT - 1)}…` : line;
}

function teammateTask(from: string | null, message: string): string {
  const sender = from === null ? "A teammate" : `Your teammate ${from}`;
  return `${sender} asks:\n\n${message}\n\nWhen you finish, your final message goes back to them, so make it the answer. Cite the concrete sources you checked (files, sheet or page numbers, emails, records); if something seems missing, show every place you looked before saying so.`;
}

/**
 * One bot messages another: the work runs as a task in a thread of the other bot, and its
 * final message wakes the sender's thread, as any delegated task does.
 */
export const messageBot = Effect.fn("CompanyTeam.messageBot")(function* (input: {
  readonly bot: CompanyBrainRecordId;
  readonly message: string;
}) {
  const caller = yield* loadCaller();
  const projectId = yield* resolveProjectId(caller, undefined);
  const brain = yield* CompanyBrain.CompanyBrain;
  const notFound = new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `No teammate "${input.bot}". List them with t3_brain_find, collection "${TEAM_COLLECTION}".`,
  });
  const { records } = yield* brain.listRecords({ projectId, collection: TEAM }).pipe(
    Effect.catchTags({
      CompanyBrainError: (error) =>
        Effect.fail(
          error.reason === "unknown_collection"
            ? notFound
            : new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
        ),
    }),
  );
  const record = findEmployee(records, input.bot);
  if (record === undefined) return yield* notFound;
  const sender = caller.caller?.bot;
  if (sender === record.id) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "That is you. Message a different teammate, or do the work in this thread.",
    });
  }
  const from =
    sender === undefined
      ? null
      : yield* brain.readRecord({ projectId, collection: TEAM, recordId: sender }).pipe(
          Effect.map((found) => found.title),
          Effect.orElseSucceed(() => null),
        );
  const chat = yield* (yield* Team.Team)
    .findChat({ projectId, employeeId: record.id })
    .pipe(Effect.orElseSucceed(() => null));
  const target = employeeDelegateTarget(chat, employeeProviderOf(record.fields));
  const service = yield* OrchestratorMcpService.OrchestratorMcpService;
  return yield* service.delegateTask(
    caller.scope,
    {
      // Who they are and what they remember reaches them as in their own chat.
      task: teammateTask(from, input.message),
      ...(target === undefined ? {} : { target }),
      title: messageTitle(input.message),
    },
    { bot: record.id },
  );
});
