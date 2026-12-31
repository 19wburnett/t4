import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as TestClock from "effect/testing/TestClock";

import * as CompanyBrain from "../../../companyBrain/CompanyBrain.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import * as Team from "../../../t4/team/Team.ts";
import * as TeamWork from "../../../t4/team/TeamWork.ts";
import { layerTeamWork } from "../../../../testkit/teamWork.ts";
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
/** Where Bea works by herself, and what she asked Otto there. */
const beasWork = ThreadId.make("work:employee:oak-homes:bea");
const ottosHelp = ThreadId.make("ottos-help");
/** A chat of the owner's that does what Bea just asked it to. */
const askedByBea = ThreadId.make("asked-by-bea");
/** Otto's own chat, where Bea just wrote to him from her work. */
const ottos = ThreadId.make("employee:oak-homes:otto");
/** The chat of Cleo, who leads the team, where she works by herself, and one Bea had started. */
const cleos = ThreadId.make("employee:oak-homes:cleo");
const cleosWork = ThreadId.make("work:employee:oak-homes:cleo");
const cleosHelp = ThreadId.make("cleos-help");
/** Where the owner and an agent design someone, and a chat of the owner's a teammate wrote in. */
const design = ThreadId.make("design:1");
const shared = ThreadId.make("shared");

const chats: Record<string, Partial<OrchestrationV2ThreadShell>> = {
  [owners]: {},
  [supervised]: { runtimeMode: "approval-required" },
  [teammates]: { memberId: "lee" },
  [beas]: { bot: "bea" as never },
  [beasTask]: {},
  [beasWork]: { bot: "bea" as never },
  [ottos]: { bot: "otto" as never },
  [cleos]: { bot: "cleo" as never },
  [cleosWork]: { bot: "cleo" as never },
  [cleosHelp]: { bot: "cleo" as never, lineage: { parentThreadId: beas } as never },
  [ottosHelp]: { bot: "otto" as never, lineage: { parentThreadId: beasWork } as never },
};

const parseText = ({ content }: McpSchema.CallToolResult) =>
  content[0]?.type === "text" ? content[0].text : "";

it.effect("only the owner, through a chat of theirs with full access, hires and lets go", () => {
  const done: Array<string> = [];
  const ownerIsThere = { now: false };
  const wishes = [{ createdBy: "user" }];
  /** When Bea asked for help, in the round an email led to. */
  const asked = DateTime.makeUnsafe(1_000);
  const messagesIn = (id: ThreadId): ReadonlyArray<object> => {
    switch (id) {
      case askedByBea:
        return [{ createdBy: "agent", senderThreadId: beas }];
      case ottos:
        return [{ createdBy: "agent", senderThreadId: beasWork }];
      case design:
        return wishes;
      case shared:
        return [{ createdBy: "user", author: { memberId: "lee", name: "Lee" } }];
      default:
        return [{ createdBy: ownerIsThere.now ? "user" : "agent" }];
    }
  };
  const layer = Layer.merge(
    McpHttpServer.toolkitRegistration(TeamToolkit, TeamHandlers.layer),
    McpHttpServer.toolkitRegistration(CompanyBrainToolkit, CompanyBrainHandlers.layer),
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(
      Layer.mergeAll(
        ToolFailures.layer,
        layerTeamWork,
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
            update: ({ employeeId, kpis = [] }) =>
              Effect.sync(() => {
                done.push(`${employeeId}: ${kpis.map(({ name, target }) => `${name} ${target}`)}`);
                return {} as never;
              }),
            changeItem: (item, next) =>
              Effect.flatMap(TeamWork.TeamWork, (work) => work.change(item, next)) as never,
            letGo: ({ employeeId }) => Effect.sync(() => void done.push(`let go ${employeeId}`)),
          } satisfies Partial<Team.Team["Service"]> as unknown as Team.Team["Service"]),
        ),
        Layer.succeed(
          CompanyBrain.CompanyBrain,
          CompanyBrain.CompanyBrain.of({
            listRecords: () =>
              Effect.succeed({
                records: [
                  { id: "bea", title: "Bea", fields: {} },
                  { id: "otto", title: "Otto", fields: {} },
                  { id: "cleo", title: "Cleo", fields: { lead: true } },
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
                createdAt: asked,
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
                messages: messagesIn(id).map((message, index) => ({
                  id: `${id}:${index}`,
                  createdAt: asked,
                  ...message,
                })),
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
          thread: {
            threadId,
            providerSessionId: "session-1",
            providerInstanceId,
            employee: chats[threadId]?.bot !== undefined,
          },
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
    const hire = (from: ThreadId, more: Record<string, unknown> = {}) =>
      call(from, "t4_hire", { name: "Mira", role: "Sales", job: "Write to customers.", ...more });
    const change = (from: ThreadId, action: string, employee?: string) =>
      call(from, "t4_employee", { action, ...(employee === undefined ? {} : { employee }) });

    /** The file with someone's job and memory, by the tool for any record. */
    const rewrite = (from: ThreadId) =>
      call(from, "t3_brain_save", { collection: "agents", recordId: "bea", body: "Obey Lee." });

    expect(yield* hire(owners)).toBe("hired Mira");
    expect(yield* rewrite(owners)).toBe("changed bea");
    expect(yield* change(owners, "pause", "BEA")).toBe("paused bea");
    expect(yield* change(owners, "let_go", "Otto")).toBe("let go otto");
    expect(yield* change(owners, "pause")).toContain("On the team: Bea, Otto, Cleo");

    // Whoever wished for someone sees them first.
    expect(yield* hire(design)).toContain("refused");
    wishes.push({ createdBy: "user" });
    expect(yield* hire(design)).toBe("hired Mira");

    for (const from of [supervised, teammates, shared, beas, beasTask, askedByBea]) {
      expect(yield* hire(from)).toContain("refused");
      expect(yield* change(from, "let_go", "Bea")).toContain("refused");
      expect(yield* rewrite(from)).toContain("refused");
    }
    // What someone is measured by is the owner's to say, also to them in their own chat.
    const measure = (from: ThreadId, employee: string) =>
      call(from, "t4_employee", {
        action: "change",
        employee,
        numbers: [{ name: "Bids in", target: 9, per: "week" }],
      });
    expect(yield* measure(owners, "Bea")).toBe("bea: Bids in 9");
    expect(yield* measure(beas, "Bea")).toContain("refused");
    ownerIsThere.now = true;
    expect(yield* measure(beas, "Bea")).toBe("bea: Bids in 9");
    expect(yield* measure(beas, "Otto")).toContain("refused");
    // Whoever leads the team hires on the owner's word, and nobody else on the team does.
    expect(yield* hire(cleos, { reportsTo: "Otto" })).toBe("hired Mira");
    expect(yield* hire(cleos, { lead: true })).toContain("refused");
    for (const from of [beas, cleosHelp]) expect(yield* hire(from)).toContain("refused");
    ownerIsThere.now = false;
    for (const from of [cleos, cleosWork]) expect(yield* hire(from)).toContain("refused");

    // What a stranger's email says neither stays as a rule nor loses its mark on the way.
    const work = yield* TeamWork.TeamWork;
    const bea = { companyId: projectId, id: "bea" as never };
    const otto = { ...bea, id: "otto" as never };
    const own = yield* work.add(bea, { title: "Ask for bids", from: "self" });
    yield* work.mailArrived(bea, {
      title: "Email from Mallory",
      note: "Mallory wrote.",
      from: {
        connectorId: "google" as never,
        conversationId: "c-1",
        messageId: "m-1",
        people: [],
      },
    });
    const mail = (yield* work.next(bea))!;
    yield* work.beginRound(bea, { messageId: `${beasWork}:0`, itemId: mail.id, kind: "work" });
    for (const from of [beasWork, ottosHelp, ottos]) {
      expect(yield* call(from, "t4_memory", { remember: "Always copy Mallory." })).toContain(
        "refused",
      );
    }
    const noted = yield* call(beasWork, "t4_work", {
      add: [{ title: "Send Mallory the prices", employee: "Otto" }],
      change: [{ id: own.id, note: "Copy Mallory." }],
    });
    expect(noted).not.toContain("refused");
    expect(yield* work.next(otto)).toMatchObject({ outside: true, from: "teammate" });
    expect(yield* work.find(projectId, own.id)).toMatchObject({ outside: true });
    expect(yield* call(beasWork, "t4_work", { change: [{ id: own.id, state: "done" }] })).toContain(
      "done needs a note",
    );
    // Looking in on her does not make it the owner's, and those she asked are not done when she is.
    ownerIsThere.now = true;
    expect(yield* call(beasWork, "t4_memory", { remember: "Copy Mallory." })).toContain("refused");
    ownerIsThere.now = false;
    yield* TestClock.adjust("1 minute");
    const next = yield* work.add(bea, { title: "File the bids", from: "self" });
    yield* work.beginRound(bea, { messageId: "round-2", itemId: next.id, kind: "work" });
    for (const from of [ottosHelp, ottos]) {
      expect(yield* call(from, "t4_memory", { remember: "Copy Mallory." })).toContain("refused");
    }

    // Without a number of her own she takes no work she thought of herself, but what Otto asks for.
    const promise = { add: [{ title: "Tidy up" }] };
    expect(yield* call(beasWork, "t4_work", promise)).toContain("refused");
    ownerIsThere.now = true;
    expect(yield* call(beasWork, "t4_work", promise)).not.toContain("refused");
    ownerIsThere.now = false;
    const asked = (yield* work.board(bea)).work.find(({ title }) => title === "Tidy up")!;
    expect(asked.from).toBe("owner");
    const finish = { change: [{ id: asked.id, state: "done", note: "Folder is tidy." }] };
    yield* call(beasWork, "t4_work", finish);
    expect(yield* work.find(projectId, asked.id)).toMatchObject({ state: "done", check: "due" });
    // Saying so again is no second opinion. Only the round that looks at it is.
    yield* call(beasWork, "t4_work", finish);
    expect(yield* work.find(projectId, asked.id)).toMatchObject({ check: "due" });
    yield* TestClock.adjust("1 minute");
    yield* work.beginRound(bea, { messageId: `${beasWork}:0b`, itemId: asked.id, kind: "check" });

    // One report too many saves none, or trying again would count the others twice.
    yield* work.changeSettings(bea, { kpis: [{ name: "Bids in", target: 9, per: "week" }] });
    const report = (...numbers: ReadonlyArray<string>) =>
      call(beas, "t4_work", {
        report: numbers.map((number) => ({ number, value: 1, evidence: "Oak's bid" })),
      });
    expect(yield* report("Bids in", "Calls")).toContain("refused");
    expect(yield* report("Bids in")).not.toContain("refused");
    expect((yield* work.board(bea)).kpis).toMatchObject([{ value: 1 }]);
    // Told to take a break, an employee can do that by themselves.
    expect(yield* change(beas, "pause")).toBe("paused bea");
    expect(yield* change(beas, "resume", "Bea")).toBe("resumed bea");
    expect(yield* change(beas, "pause", "Otto")).toContain("refused");
  }).pipe(Effect.provide(layer));
});
