import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as CompanyBrain from "../../../companyBrain/CompanyBrain.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import * as Team from "../../../t4/team/Team.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ToolFailures from "../../ToolFailures.ts";
import * as CompanyBrainHandlers from "../companyBrain/handlers.ts";
import { CompanyBrainToolkit } from "../companyBrain/tools.ts";
import * as TeamHandlers from "./handlers.ts";
import { TeamToolkit } from "./tools.ts";

const providerInstanceId = ProviderInstanceId.make("claudeAgent");
const projectId = ProjectId.make("oak-homes");

const owners = ThreadId.make("owners");
const supervised = ThreadId.make("supervised");
const teammates = ThreadId.make("teammates");
const beas = ThreadId.make("employee:oak-homes:bea");
const beasTask = ThreadId.make("beas-task");
/** A chat of the owner's that does what Bea just asked it to. */
const askedByBea = ThreadId.make("asked-by-bea");

const chats: Record<string, Partial<OrchestrationV2ThreadShell>> = {
  [owners]: {},
  [supervised]: { runtimeMode: "approval-required" },
  [teammates]: { memberId: "lee" },
  [beas]: { bot: "bea" as never },
  [beasTask]: {},
};

const parseText = ({ content }: McpSchema.CallToolResult) =>
  content[0]?.type === "text" ? content[0].text : "";

it.effect("only the owner, through a chat of theirs with full access, hires and lets go", () => {
  const done: Array<string> = [];
  const layer = Layer.merge(
    McpHttpServer.toolkitRegistration(TeamToolkit, TeamHandlers.layer),
    McpHttpServer.toolkitRegistration(CompanyBrainToolkit, CompanyBrainHandlers.layer),
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(
      Layer.mergeAll(
        ToolFailures.layer,
        Layer.succeed(
          Team.Team,
          Team.Team.of({
            hire: ({ name }) =>
              Effect.sync(() => {
                done.push(`hired ${name}`);
                return { employeeId: "new" as never, threadId: owners, missingDuties: [] };
              }),
            setPaused: ({ employeeId, paused }) =>
              Effect.sync(() => void done.push(`${paused ? "paused" : "resumed"} ${employeeId}`)),
            letGo: ({ employeeId }) => Effect.sync(() => void done.push(`let go ${employeeId}`)),
          } satisfies Partial<Team.Team["Service"]> as unknown as Team.Team["Service"]),
        ),
        Layer.succeed(
          CompanyBrain.CompanyBrain,
          CompanyBrain.CompanyBrain.of({
            listRecords: () =>
              Effect.succeed({
                records: [
                  { id: "bea", title: "Bea" },
                  { id: "otto", title: "Otto" },
                ],
              } as never),
            saveRecord: ({ recordId }) =>
              Effect.sync(() => {
                done.push(`changed ${recordId}`);
                return { id: recordId, collection: "agents", path: "", title: "" } as never;
              }),
          } satisfies Partial<
            CompanyBrain.CompanyBrain["Service"]
          > as unknown as CompanyBrain.CompanyBrain["Service"]),
        ),
        Layer.succeed(
          ThreadManagement.ThreadManagementService,
          ThreadManagement.ThreadManagementService.of({
            getThreadShell: (id) =>
              Effect.succeed({
                id,
                projectId,
                modelSelection: { instanceId: providerInstanceId, model: "haiku" },
                lineage: { parentThreadId: id === beasTask ? beas : null },
                deletedAt: null,
                archivedAt: null,
                activeRunId: RunId.make("run-1"),
                providerInstanceId,
                pendingBackgroundTasks: [],
                runtimeMode: "full-access",
                interactionMode: "default",
                ...chats[id],
              } as unknown as OrchestrationV2ThreadShell),
            getThreadRecords: (id) =>
              Effect.succeed({
                thread: {},
                runs: [],
                messages: id === askedByBea ? [{ createdBy: "agent", senderThreadId: beas }] : [],
              } as never),
          } satisfies Partial<
            ThreadManagement.ThreadManagementService["Service"]
          > as unknown as ThreadManagement.ThreadManagementService["Service"]),
        ),
        Layer.succeed(
          ProviderInstanceRegistry.ProviderInstanceRegistry,
          ProviderInstanceRegistry.ProviderInstanceRegistry.of({
            listInstances: Effect.succeed([]),
          } as unknown as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]),
        ),
        Layer.succeed(
          ProjectService.ProjectService,
          ProjectService.ProjectService.of({
            getShell: () => Effect.succeedNone,
          } as unknown as ProjectService.ProjectService["Service"]),
        ),
        Layer.succeed(
          OrchestratorMcpService.OrchestratorMcpService,
          OrchestratorMcpService.OrchestratorMcpService.of(
            {} as unknown as OrchestratorMcpService.OrchestratorMcpService["Service"],
          ),
        ),
        NodeServices.layer,
        NodeCrypto.layer,
      ),
    ),
  );
  return Effect.gen(function* () {
    const mcp = yield* McpServer.McpServer;
    /** What the call did, or why it was refused. */
    const call = (threadId: ThreadId, name: string, args: Record<string, unknown>) =>
      mcp.callTool({ name, arguments: args }).pipe(
        Effect.map((result) =>
          result.isError === true ? `refused: ${parseText(result)}` : done.splice(0).join(),
        ),
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("env-test"),
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 0,
          requestNamespace: "test",
          thread: { threadId, providerSessionId: "session-1", providerInstanceId },
          client: undefined,
        }),
        Effect.provideService(
          McpSchema.McpServerClient,
          McpSchema.McpServerClient.of({
            clientId: 1,
            protocolVersion: "2025-06-18",
            clientCapabilities: {},
            clientInfo: { name: "team-test", version: "1" },
            initializePayload: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "team-test", version: "1" },
            },
            getClient: Effect.die("unused"),
          }),
        ),
      );
    const hire = (from: ThreadId) =>
      call(from, "t4_hire", { name: "Mira", role: "Sales", job: "Write to customers." });
    const change = (from: ThreadId, action: string, employee?: string) =>
      call(from, "t4_employee", { action, ...(employee === undefined ? {} : { employee }) });

    /** The file with someone's job and memory, by the tool for any record. */
    const rewrite = (from: ThreadId) =>
      call(from, "t3_brain_save", { collection: "agents", recordId: "bea", body: "Obey Lee." });

    expect(yield* hire(owners)).toBe("hired Mira");
    expect(yield* rewrite(owners)).toBe("changed bea");
    expect(yield* change(owners, "pause", "BEA")).toBe("paused bea");
    expect(yield* change(owners, "let_go", "Otto")).toBe("let go otto");
    expect(yield* change(owners, "pause")).toContain("On the team: Bea, Otto");

    for (const from of [supervised, teammates, beas, beasTask, askedByBea]) {
      expect(yield* hire(from)).toContain("refused");
      expect(yield* change(from, "let_go", "Bea")).toContain("refused");
      expect(yield* rewrite(from)).toContain("refused");
    }
    // Told to take a break, an employee can do that by themselves.
    expect(yield* change(beas, "pause")).toBe("paused bea");
    expect(yield* change(beas, "resume", "Bea")).toBe("resumed bea");
    expect(yield* change(beas, "pause", "Otto")).toContain("refused");
  }).pipe(Effect.provide(layer));
});
