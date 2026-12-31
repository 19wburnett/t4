import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ConnectorId } from "@t3tools/contracts/connectors";
import type {
  BoundaryPolicyMode,
  DecisionItem,
  DecisionResolution,
} from "@t3tools/contracts/decisionQueue";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { employeePolicyPlace } from "@t3tools/shared/companyTeam";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as CompanyBrain from "../../companyBrain/CompanyBrain.ts";
import { layerTeamWork } from "../../../testkit/teamWork.ts";
import * as ServerConfig from "../../config.ts";
import * as Connectors from "../../connectors/Connectors.ts";
import { GOOGLE_TOOLS } from "../../connectors/google/googleTools.ts";
import * as McpClientInput from "../../mcp/McpClientInput.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as ToolFailures from "../../mcp/ToolFailures.ts";
import * as ConnectorsHandlers from "../../mcp/toolkits/connectors/handlers.ts";
import { ConnectorsToolkit } from "../../mcp/toolkits/connectors/tools.ts";
import * as DecisionQueueHandlers from "../../mcp/toolkits/decisionQueue/handlers.ts";
import { DecisionQueueToolkit } from "../../mcp/toolkits/decisionQueue/tools.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as AgentRequests from "../AgentRequests.ts";
import * as DecisionQueueStore from "../policy/DecisionQueueStore.ts";
import * as PolicyKernelService from "../policy/PolicyKernelService.ts";
import * as ThreadNotices from "../ThreadNotices.ts";
import { describeConnectorAction } from "./connectorAction.ts";
import * as BookingWatch from "../team/BookingWatch.ts";
import * as MailWatch from "../team/MailWatch.ts";
import * as TeamWork from "../team/TeamWork.ts";
import * as ConnectorGuard from "./ConnectorGuard.ts";

const company = ProjectId.make("company");
const codebase = ProjectId.make("codebase");
const unreadable = ProjectId.make("unreadable");
const threadId = ThreadId.make("thread-a");
const teammatesThreadId = ThreadId.make("thread-teammate");
const employeesThreadId = ThreadId.make("employee:company:bea");
/** Started by the employee for a task, so nothing on it says whose it is. */
const errandThreadId = ThreadId.make("thread-errand");
/** The same as a chat of its own, in a project outside the company. */
const launchedThreadId = ThreadId.make("thread-launched");
/** A teammate who was asked to help there. */
const helpersThreadId = ThreadId.make("thread-helper");
/** The owner's own chat, doing what the employee just asked it to. */
const askedThreadId = ThreadId.make("thread-asked");
/** A company member's fork of the employee's chat. */
const forkThreadId = ThreadId.make("thread-fork");
/** Where the employee works by themselves. */
const workThreadId = ThreadId.make(`work:${employeesThreadId}`);
/** Someone of the same name in another company. */
const namesakesThreadId = ThreadId.make("employee:elsewhere:bea");
const elsewhere = ProjectId.make("elsewhere");
const providerInstanceId = ProviderInstanceId.make("claudeAgent");

const email = {
  to: ["dana@example.test"],
  cc: ["lee@example.test"],
  subject: "Friday",
  body: "See you at nine.",
};

const event = { summary: "Site visit", start: "2027-01-08", end: "2027-01-09" };

/** Google at the fetch boundary: signs anyone in as Ana, and keeps every message it is sent. */
const fakeGoogle = () => {
  const sent: Array<string> = [];
  /** New messages since the last look, as Gmail lists them, and what its searches find. */
  const mailbox: {
    added: ReadonlyArray<{ id: string; threadId: string; labelIds: ReadonlyArray<string> }>;
    found: ReadonlyArray<string>;
  } = { added: [], found: [] };
  /** What the next look at the calendar finds. "expired": Google forgot where T4 was. */
  const calendar: {
    events: ReadonlyArray<BookingWatch.CalendarEvent>;
    expired: boolean;
    asked: Array<string>;
  } = { events: [], expired: false, asked: [] };
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { pathname, searchParams } = new URL(
      input instanceof Request ? input.url : String(input),
    );
    switch (pathname) {
      case "/calendar/v3/calendars/primary/events": {
        const isChanges = searchParams.has("syncToken");
        calendar.asked.push(isChanges ? "changes" : "all");
        if (isChanges && calendar.expired) {
          return new Response(JSON.stringify({ error: { message: "Sync token expired." } }), {
            status: 410,
          });
        }
        return json({ items: calendar.events, nextSyncToken: "token" });
      }
      case "/api/google/token":
        return json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 });
      case "/gmail/v1/users/me/profile":
        return json({ emailAddress: "ana@example.test", historyId: "100" });
      case "/gmail/v1/users/me/history":
        return json({
          historyId: "200",
          history: [{ messagesAdded: mailbox.added.map((message) => ({ message })) }],
        });
      case "/gmail/v1/users/me/threads":
        return json({ threads: mailbox.found.map((id) => ({ id })) });
      case "/gmail/v1/users/me/messages/answer":
      case "/gmail/v1/users/me/messages/question":
        return json({
          payload: {
            headers: [
              { name: "From", value: "Dana Fox <Dana@example.test>" },
              { name: "To", value: "ana@example.test" },
              { name: "Subject", value: "Re: Friday" },
            ],
          },
        });
      case "/gmail/v1/users/me/messages/send": {
        const { raw } = JSON.parse(String(init?.body)) as { readonly raw: string };
        const message = Buffer.from(raw, "base64url").toString("utf8");
        if (message.includes("Subject: No answer")) throw new TypeError("fetch failed");
        if (message.includes("Subject: Over the limit")) {
          return new Response(JSON.stringify({ error: { message: "Daily limit reached." } }), {
            status: 429,
          });
        }
        sent.push(message);
        const threadId = message.includes("Subject: Asked for")
          ? "conversation-0"
          : "conversation-1";
        return json({ id: "message-1", threadId });
      }
      default:
        return json({});
    }
  };
  return { sent, mailbox, calendar, broker: { url: "https://broker.example.test", fetch } };
};

const CHATS: Record<string, object> = {
  [teammatesThreadId]: { memberId: "lee" },
  [employeesThreadId]: { bot: "bea" },
  [workThreadId]: { bot: "bea" },
  [errandThreadId]: { lineage: { parentThreadId: employeesThreadId } },
  [launchedThreadId]: { projectId: elsewhere },
  [helpersThreadId]: { bot: "otto", lineage: { parentThreadId: launchedThreadId } },
  [forkThreadId]: {
    memberId: "lee",
    lineage: { parentThreadId: employeesThreadId, relationshipToParent: "fork" },
  },
  [namesakesThreadId]: { bot: "bea", projectId: elsewhere },
};

const threadsWith = (turn: { readonly isAttended: boolean }) =>
  ThreadManagement.ThreadManagementService.of({
    getThreadRecords: (id: ThreadId) =>
      Effect.sync(() => ({
        thread: id === launchedThreadId ? { launchedFrom: { threadId: employeesThreadId } } : {},
        runs: [{ startedAt: DateTime.makeUnsafe(0) }],
        messages: [
          { createdBy: turn.isAttended ? "user" : "agent" },
          ...(id === askedThreadId
            ? [{ createdBy: "agent", senderThreadId: employeesThreadId }]
            : []),
        ],
      })),
    getThreadShell: (id: ThreadId) =>
      Effect.succeed({
        id,
        projectId: codebase,
        lineage: { parentThreadId: null },
        deletedAt: null,
        archivedAt: null,
        activeRunId: RunId.make("run-a"),
        providerInstanceId,
        pendingBackgroundTasks: [],
        runtimeMode: "full-access",
        interactionMode: "default",
        linkOrigin: null,
        ...CHATS[id],
      } as unknown as OrchestrationV2ThreadShell),
  } as unknown as ThreadManagement.ThreadManagementService["Service"]);

const projects = ProjectService.ProjectService.of({
  getShell: (id: ProjectId) =>
    id === unreadable
      ? Effect.fail(
          new ProjectService.ProjectOperationError({ operation: "read-project", cause: "locked" }),
        )
      : Effect.succeedSome({
          id,
          companyProjectId: id === codebase ? company : null,
        } as OrchestrationProjectShell),
} as unknown as ProjectService.ProjectService["Service"]);

const providers = ProviderInstanceRegistry.ProviderInstanceRegistry.of({
  listInstances: Effect.succeed([]),
} as unknown as ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]);

/** T4 with Google and a "Linear" MCP server connected, everything but the two services real. */
const withGuard = <A, E, R>(
  use: (t4: {
    readonly guard: ConnectorGuard.ConnectorGuard["Service"];
    readonly policy: PolicyKernelService.PolicyKernelService["Service"];
    readonly google: ConnectorId;
    readonly linear: ConnectorId;
    readonly work: TeamWork.TeamWork["Service"];
    readonly mailbox: ReturnType<typeof fakeGoogle>["mailbox"];
    readonly calendar: ReturnType<typeof fakeGoogle>["calendar"];
    /** Looks once at the calendar. */
    readonly lookAtCalendar: Effect.Success<typeof BookingWatch.make>;
    /** Looks once for new mail. */
    readonly look: Effect.Success<typeof MailWatch.make>;
    /** The messages Google sent. */
    readonly sent: ReadonlyArray<string>;
    readonly notices: ReadonlyArray<ThreadNotices.ThreadNotice>;
    /** Whether a person wrote in the turn the tools are called from. */
    readonly turn: { isAttended: boolean };
    readonly setRule: (
      mode: BoundaryPolicyMode,
      companyId?: string,
    ) => ReturnType<PolicyKernelService.PolicyKernelService["Service"]["setPolicy"]>;
    /** Calls a tool as an agent whose app replies `reply`, with what the user pressed in T4, if asked. */
    readonly callTool: (
      app: {
        readonly reply: "accept" | "decline";
        readonly pressed: boolean | "no card" | undefined;
        /** What happens while the question is open. */
        readonly meanwhile?: Effect.Effect<void>;
      },
      name: string,
      args: Record<string, unknown>,
      from?: ThreadId,
    ) => Effect.Effect<
      McpSchema.CallToolResult,
      Effect.Error<ReturnType<McpServer.McpServer["Service"]["callTool"]>>
    >;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.suspend(() => {
    const { sent, mailbox, calendar, broker } = fakeGoogle();
    const notices: Array<ThreadNotices.ThreadNotice> = [];
    const turn = { isAttended: true };
    const layer = Layer.merge(
      McpHttpServer.toolkitRegistration(ConnectorsToolkit, ConnectorsHandlers.layer),
      McpHttpServer.toolkitRegistration(DecisionQueueToolkit, DecisionQueueHandlers.layer),
    ).pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provideMerge(Layer.merge(ConnectorGuard.layer, AgentRequests.layer)),
      Layer.provideMerge(
        Layer.mergeAll(
          PolicyKernelService.layer.pipe(
            Layer.provide(DecisionQueueStore.layer),
            Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
          ),
          Connectors.layerWith({
            open: async () => ({
              listTools: async () => [
                { name: "list_issues", description: "", readOnly: true, inputSchema: {} },
                { name: "create_issue", description: "", readOnly: false, inputSchema: {} },
              ],
              callTool: async () => ({ content: [], isError: false }),
              close: async () => undefined,
            }),
            google: broker,
            oauthFetch: broker.fetch,
          }).pipe(
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(
              ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t4-connector-guard-" }),
            ),
          ),
          layerTeamWork,
          ToolFailures.layer,
          McpProviderSessions.layer,
          Layer.succeed(ThreadManagement.ThreadManagementService, threadsWith(turn)),
          Layer.succeed(ProjectService.ProjectService, projects),
          Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, providers),
          Layer.succeed(
            ThreadNotices.ThreadNotices,
            ThreadNotices.ThreadNotices.of({
              post: (notice) => Effect.sync(() => void notices.push(notice)),
              isAsking: (_, key) =>
                Effect.sync(
                  () => notices.findLast((notice) => notice.key === key)?.action !== undefined,
                ),
            }),
          ),
          Layer.succeed(
            CompanyBrain.CompanyBrain,
            CompanyBrain.CompanyBrain.of({
              readRecord: ({ recordId }) => Effect.succeed({ title: recordId } as never),
              listRecords: () =>
                Effect.succeed({ records: [{ fields: { email: "lee@partner.test" } }] } as never),
            } satisfies Partial<
              CompanyBrain.CompanyBrain["Service"]
            > as unknown as CompanyBrain.CompanyBrain["Service"]),
          ),
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return Effect.gen(function* () {
      const connectors = yield* Connectors.Connectors;
      const mcp = yield* McpServer.McpServer;
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      const policy = yield* PolicyKernelService.PolicyKernelService;
      const signIn = yield* connectors.googleSignInStart("http://localhost");
      const google = yield* connectors.signInFinish({
        state: signIn.state,
        code: "code",
        error: undefined,
      });
      const linear = yield* connectors.save({
        name: "Linear",
        url: "https://mcp.example.test",
        auth: { _tag: "none" },
      });
      return yield* use({
        guard: yield* ConnectorGuard.ConnectorGuard,
        work: yield* TeamWork.TeamWork,
        mailbox,
        calendar,
        lookAtCalendar: yield* BookingWatch.make,
        look: yield* MailWatch.make,
        policy,
        google: google.id,
        linear: linear.id,
        sent,
        notices,
        turn,
        setRule: (mode, companyId) =>
          policy.setPolicy({
            scope: companyId === undefined ? "personal" : "company",
            companyId: companyId ?? null,
            targetKind: "connector",
            targetId: google.id,
            mode,
          }),
        callTool: ({ reply, pressed, meanwhile = Effect.void }, name, args, from = threadId) => {
          const capabilities = { elicitation: {} };
          const client = {
            clientId: 1,
            protocolVersion: "2025-06-18" as const,
            clientCapabilities: new McpSchema.ClientCapabilities(capabilities),
          };
          return Effect.gen(function* () {
            // Only Claude and Codex leave the asking to T4, and hand on what the user pressed.
            if (pressed !== undefined) yield* sessions.showsApprovalRequests(providerInstanceId);
            return yield* mcp.callTool({ name, arguments: args });
          }).pipe(
            Effect.provideService(McpClientInput.McpClientInput, {
              request: Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined),
              sessions,
            }),
            Effect.provideService(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("env-test"),
              capabilities: new Set<never>(),
              issuedAt: 0,
              requestNamespace: "test",
              thread: { threadId: from, providerSessionId: "session-a", providerInstanceId },
              client: undefined,
            }),
            Effect.provideService(
              McpSchema.McpRequestContext,
              McpSchema.McpRequestContext.of(client),
            ),
            Effect.provideService(
              McpSchema.McpServerClient,
              McpSchema.McpServerClient.of({
                ...client,
                clientInfo: { name: "test", version: "1" },
                initializePayload: {
                  protocolVersion: client.protocolVersion,
                  capabilities,
                  clientInfo: { name: "test", version: "1" },
                },
                getClient: Effect.succeed({
                  elicit: ({ message }: { readonly message: string }) =>
                    meanwhile.pipe(
                      Effect.andThen(
                        typeof pressed !== "boolean"
                          ? Effect.void
                          : sessions.answerApprovalRequests(from, message, pressed),
                      ),
                      Effect.as({ action: reply }),
                    ),
                }) as unknown as McpSchema.McpServerClient["Service"]["getClient"],
              }),
            ),
          );
        },
      });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped);

/** An email that waits in T4 because the agent's own client cannot ask about it. */
const holdEmail = (
  guard: ConnectorGuard.ConnectorGuard["Service"],
  google: ConnectorId,
  changes: Partial<typeof email> = {},
) =>
  Effect.gen(function* () {
    const call = {
      connectorId: google,
      tool: "gmail_send",
      arguments: { ...email, ...changes },
      projectId: codebase,
    };
    const review = yield* guard.review(call);
    if (review._tag !== "ask") return yield* Effect.die(`Sending was ${review._tag}.`);
    return yield* guard.hold({ call, review, threadId, agent: "Neon" });
  });

const answer = (
  policy: PolicyKernelService.PolicyKernelService["Service"],
  { id }: DecisionItem,
  resolution: DecisionResolution,
) => policy.resolveDecision({ decisionId: id, resolution, decidedBy: "owner" });

describe("ConnectorGuard", () => {
  it.effect.each([
    { service: "google", tool: "gmail_search", args: {}, expected: "allowed" },
    { service: "google", tool: "gmail_draft", args: email, expected: "allowed" },
    { service: "google", tool: "calendar_create_event", args: event, expected: "allowed" },
    {
      service: "google",
      tool: "calendar_create_event",
      args: { ...event, attendees: ["dana@example.test"] },
      expected: "ask",
    },
    { service: "google", tool: "gmail_send", args: email, expected: "ask" },
    { service: "linear", tool: "list_issues", args: {}, expected: "allowed" },
    { service: "linear", tool: "create_issue", args: {}, expected: "ask" },
  ] as const)(
    "asks only for what may reach other people: $tool is $expected",
    ({ service, tool, args, expected }) =>
      withGuard(({ guard, ...ids }) =>
        Effect.gen(function* () {
          const review = yield* guard.review({
            connectorId: ids[service],
            tool,
            arguments: args,
            projectId: null,
          });
          expect(review._tag).toBe(expected);
        }),
      ),
  );

  it("shows the owner every argument of the Google tools that change something", () => {
    for (const tool of GOOGLE_TOOLS.filter(({ readOnly }) => !readOnly)) {
      const { properties } = tool.inputSchema as {
        readonly properties: Record<string, { readonly type: string }>;
      };
      const args = Object.fromEntries(
        Object.entries(properties).map(([name, { type }]) => [
          name,
          type === "array" ? [`<${name}>`] : `<${name}>`,
        ]),
      );
      const { preview } = describeConnectorAction({
        connector: { name: "Google", source: { _tag: "google", email: "ana@example.test" } },
        tool,
        args,
      });
      const hidden = Object.keys(properties).filter((name) => !preview.includes(`<${name}>`));
      // An id says nothing to a person, so the text says it is a reply instead.
      expect([tool.name, hidden]).toEqual([tool.name, "threadId" in args ? ["threadId"] : []]);
      expect(preview.includes("Reply:")).toBe("threadId" in args);
    }
  });

  it.effect("follows the stricter of the rule for everywhere and the one for the company", () =>
    withGuard(({ guard, google, setRule }) =>
      Effect.gen(function* () {
        const reviewed = (tool: string, projectId = codebase) =>
          guard
            .review({ connectorId: google, tool, arguments: email, projectId })
            .pipe(Effect.map(({ _tag }) => _tag));

        yield* setRule("read-only");
        expect(yield* reviewed("gmail_search")).toBe("allowed");
        expect(yield* reviewed("gmail_draft")).toBe("denied");

        yield* setRule("full-access");
        expect(yield* reviewed("gmail_send")).toBe("allowed");

        yield* setRule("off", company);
        expect(yield* reviewed("gmail_search")).toBe("denied");
        expect(yield* reviewed("gmail_search", ProjectId.make("elsewhere"))).toBe("allowed");
        // A project turned off by itself stays off once a company has it.
        yield* setRule("full-access", company);
        yield* setRule("off", codebase);
        expect(yield* reviewed("gmail_search")).toBe("denied");
        yield* setRule("full-access", codebase);

        yield* setRule("ask-before-changes");
        yield* setRule("full-access", company);
        expect(yield* reviewed("gmail_send")).toBe("ask");
      }),
    ),
  );

  it.effect("keeps an employee to their own limit, also in chats they start for the work", () =>
    withGuard(({ callTool, google, setRule }) =>
      Effect.gen(function* () {
        yield* setRule("read-only", employeePolicyPlace(company, "bea"));
        const sends = (from: ThreadId) =>
          callTool(
            { reply: "accept", pressed: true },
            "t3_connector_call",
            { connectorId: google, tool: "gmail_send", arguments: email },
            from,
          ).pipe(Effect.map(({ isError }) => isError !== true));
        expect(yield* sends(threadId)).toBe(true);
        expect(yield* sends(employeesThreadId)).toBe(false);
        expect(yield* sends(errandThreadId)).toBe(false);
        expect(yield* sends(launchedThreadId)).toBe(false);
        expect(yield* sends(helpersThreadId)).toBe(false);
        expect(yield* sends(askedThreadId)).toBe(false);
        // Someone's own limit can hold them back further, never let them past the company's.
        yield* setRule("full-access", employeePolicyPlace(company, "bea"));
        yield* setRule("read-only", company);
        expect(yield* sends(employeesThreadId)).toBe(false);
      }),
    ),
  );

  it.effect(
    "leaves what an employee asks while nobody is there, and a yes in the chat does it once",
    () =>
      withGuard(({ callTool, google, policy, sent, notices, turn }) =>
        Effect.gen(function* () {
          const send = (from: ThreadId, body = email.body) =>
            callTool(
              { reply: "accept", pressed: true },
              "t3_connector_call",
              { connectorId: google, tool: "gmail_send", arguments: { ...email, body } },
              from,
            );
          const waiting = policy.listDecisions({ status: "pending" });
          turn.isAttended = false;
          yield* send(employeesThreadId);
          // One request for one email, also from a chat they started for the work.
          yield* send(errandThreadId);
          yield* send(errandThreadId, "Another one.");
          yield* send(helpersThreadId);
          yield* send(forkThreadId, "From a member.");
          expect(sent).toEqual([]);
          expect(
            (yield* waiting).map(({ sourceThreadId, actorAgent }) => [sourceThreadId, actorAgent]),
          ).toEqual(
            expect.arrayContaining([
              [employeesThreadId, "bea"],
              [errandThreadId, "bea"],
              [helpersThreadId, "otto"],
              [forkThreadId, providerInstanceId],
            ]),
          );

          // Later the owner writes "go ahead", so they ask again, and this time someone is there.
          turn.isAttended = true;
          expect((yield* send(employeesThreadId)).isError).toBe(false);
          expect(sent).toHaveLength(1);
          expect(notices.at(-1)).toMatchObject({ threadId: employeesThreadId, title: "Done" });
          expect(yield* waiting).toHaveLength(3);
        }),
      ),
  );

  it.effect("does once what the owner approves in two places, however the agent writes it", () =>
    withGuard(({ callTool, google, guard, policy, sent, turn }) =>
      Effect.gen(function* () {
        const send = (
          meanwhile: Effect.Effect<void> = Effect.void,
          to: string | ReadonlyArray<string> = "dana@example.test",
        ) =>
          callTool(
            { reply: "accept", pressed: true, meanwhile },
            "t3_connector_call",
            { connectorId: google, tool: "gmail_send", arguments: { ...email, to } },
            employeesThreadId,
          ).pipe(Effect.map(({ content }) => JSON.stringify(content)));
        turn.isAttended = false;
        yield* send(Effect.void, email.to);
        turn.isAttended = true;
        const [kept] = yield* policy.listDecisions({ status: "pending", viewerRole: "owner" });
        const approveKept = answer(policy, kept!, "approved").pipe(
          Effect.flatMap(guard.settle),
          Effect.orDie,
          Effect.asVoid,
        );
        expect(yield* send(approveKept)).toContain("Not repeated");
        // Some apps hand on the answer by calling again. By then the request is gone.
        expect(yield* send()).toContain("Not repeated");
        expect(sent).toHaveLength(1);
      }),
    ),
  );

  it.effect("brings a request that waits up again where the owner says to go ahead", () =>
    withGuard(({ callTool, google, policy, sent, notices, turn }) =>
      Effect.gen(function* () {
        const yes = { reply: "accept", pressed: true } as const;
        const send = (from: ThreadId, body: string) =>
          callTool(
            yes,
            "t3_connector_call",
            { connectorId: google, tool: "gmail_send", arguments: { ...email, body } },
            from,
          ).pipe(Effect.map(({ content }) => JSON.stringify(content)));
        const settle = (decisionId: string, how: string, from = employeesThreadId) =>
          callTool(yes, "t4_decision_settle", { decisionId, how }, from).pipe(
            Effect.map(({ isError }) => isError !== true),
          );
        turn.isAttended = false;
        yield* send(errandThreadId, "The first draft.");
        const [first] = yield* policy.listDecisions({ status: "pending" });
        // A newer version does not take its place by itself, but the agent is told of it.
        expect(yield* send(errandThreadId, "The second draft.")).toContain(first!.id);
        const second = (yield* policy.listDecisions({ status: "pending" })).find(
          ({ id }) => id !== first!.id,
        );
        expect(yield* settle(first!.id, "withdraw")).toBe(true);
        expect(notices.at(-1)).toMatchObject({ threadId: errandThreadId, title: "Withdrawn" });

        // Only for whoever asked, and not while nobody is there to answer.
        for (const from of [threadId, forkThreadId, namesakesThreadId]) {
          expect(yield* settle(second!.id, "withdraw", from)).toBe(false);
        }
        yield* settle(second!.id, "ask_here");
        expect(sent).toEqual([]);
        turn.isAttended = true;
        yield* settle(second!.id, "ask_here");
        yield* settle(second!.id, "ask_here");
        expect(sent).toHaveLength(1);
        expect(sent[0]).toContain("The second draft.");
        expect(yield* policy.listDecisions({ status: "pending" })).toEqual([]);

        // Not with something only the owner may read. Others can see the chat.
        const own = {
          kind: "release-approval",
          actorAgent: "bea",
          sourceThreadId: employeesThreadId,
          targetKind: "release",
          targetId: "site",
          targetLabel: "Website",
          summary: "Publish the site",
          proposedAction: "Publish the site",
          payloadPreview: "All pages",
        } as const;
        const secret = yield* policy.enqueueDecision({ ...own, privateContent: "The price list" });
        expect(yield* settle(secret.id, "ask_here")).toBe(false);
        const open = yield* policy.enqueueDecision(own);
        expect(yield* settle(open.id, "ask_here")).toBe(true);
        expect(notices.at(-1)).toMatchObject({ key: open.id, title: "Approved" });
      }),
    ),
  );

  it.effect("does not take an agent's own request for one T4 keeps", () =>
    withGuard(({ callTool, google, policy, sent }) =>
      Effect.gen(function* () {
        const call = { connectorId: google, tool: "gmail_send", arguments: email };
        yield* policy.enqueueDecision({
          kind: "connector-mutation",
          actorAgent: "Neon",
          sourceThreadId: threadId,
          targetKind: "connector",
          targetId: google,
          targetLabel: "Google",
          summary: "Send an email to dana@example.test",
          proposedAction: "Send an email to dana@example.test",
          payloadPreview: "From: ana@example.test",
          payload: call,
        });
        yield* callTool({ reply: "accept", pressed: true }, "t3_connector_call", call);
        expect(sent).toHaveLength(1);
      }),
    ),
  );

  it.effect("lets an agent try again what the owner approved and the service refused", () =>
    withGuard(({ callTool, google, guard, policy }) =>
      Effect.gen(function* () {
        const held = yield* holdEmail(guard, google, { subject: "Over the limit" });
        yield* answer(policy, held, "approved").pipe(Effect.flatMap(guard.settle), Effect.flip);
        const again = yield* callTool({ reply: "accept", pressed: true }, "t3_connector_call", {
          connectorId: google,
          tool: "gmail_send",
          arguments: { ...email, subject: "Over the limit" },
        });
        expect(JSON.stringify(again.content)).toContain("Daily limit reached.");
      }),
    ),
  );

  it.effect("says so when a restart came between the owner's yes and the answer", () =>
    withGuard(({ guard, policy, google, sent, notices }) =>
      Effect.gen(function* () {
        const claimed = yield* answer(policy, yield* holdEmail(guard, google), "approved");
        yield* policy.claimApprovedExecution({
          decisionId: claimed.id,
          expectedPayloadHash: claimed.payloadHash,
        });
        const monday = yield* holdEmail(guard, google, { subject: "Monday" });
        yield* answer(policy, monday, "approved");
        yield* Layer.build(Layer.fresh(ConnectorGuard.layer));
        const last = (key: string) => notices.findLast((notice) => notice.key === key)?.title;
        expect([last(claimed.id), last(monday.id)]).toEqual(["Not sure", "Not done"]);
        expect(sent).toEqual([]);
      }),
    ),
  );

  it.effect("allows nothing while it cannot tell which project's rule applies", () =>
    withGuard(({ guard, google }) =>
      Effect.gen(function* () {
        const error = yield* guard
          .review({
            connectorId: google,
            tool: "gmail_search",
            arguments: {},
            projectId: unreadable,
          })
          .pipe(Effect.flip);
        expect(error._tag).toBe("ConnectorError");
      }),
    ),
  );

  it.effect.each([
    { reply: "accept", pressed: true, isError: false, messages: 1, waiting: 0 },
    { reply: "decline", pressed: false, isError: true, messages: 0, waiting: 0 },
    // The agent's app says yes, but nobody pressed Approve, or it never let T4 ask.
    { reply: "accept", pressed: false, isError: false, messages: 0, waiting: 1 },
    { reply: "accept", pressed: undefined, isError: false, messages: 0, waiting: 1 },
    // T4 showed no card, as for work that outlives its turn, so the app's no is not the user's.
    { reply: "decline", pressed: "no card", isError: false, messages: 0, waiting: 1 },
    // A teammate pressed it in their own chat. The mail is the owner's, so it waits for them.
    {
      reply: "accept",
      pressed: true,
      from: teammatesThreadId,
      isError: false,
      messages: 0,
      waiting: 1,
    },
  ] as const)(
    "an agent's email goes out only once the owner says yes: app $reply, pressed $pressed",
    ({ reply, pressed, isError, messages, waiting, ...chat }) =>
      withGuard(({ callTool, google, policy, sent }) =>
        Effect.gen(function* () {
          const result = yield* callTool(
            { reply, pressed },
            "t3_connector_call",
            { connectorId: google, tool: "gmail_send", arguments: email },
            "from" in chat ? chat.from : threadId,
          );
          expect(result.isError ?? false).toBe(isError);
          expect(sent).toHaveLength(messages);
          expect(yield* policy.listDecisions({ status: "pending" })).toHaveLength(waiting);
        }),
      ),
  );

  it.effect("reads a lone address given as text, and asks no one about an email to no one", () =>
    withGuard(({ callTool, google, sent }) =>
      Effect.gen(function* () {
        const app = { reply: "accept", pressed: true } as const;
        const sendTo = (to: unknown) =>
          callTool(app, "t3_connector_call", {
            connectorId: google,
            tool: "gmail_send",
            arguments: { ...email, to },
          });
        yield* sendTo("dana@example.test");
        expect(sent[0]).toContain("To: dana@example.test\r\n");
        expect((yield* sendTo([" "])).isError).toBe(true);
        expect(sent).toHaveLength(1);
      }),
    ),
  );

  it.effect("sends an approved email once, to everyone it showed and no one else", () =>
    withGuard(({ guard, policy, google, sent, notices }) =>
      Effect.gen(function* () {
        const held = yield* holdEmail(guard, google);
        expect((yield* holdEmail(guard, google)).id).toBe(held.id);
        expect(ConnectorGuard.shownToOwner(held)).not.toHaveProperty("privateContent");
        expect(held).toMatchObject({
          summary: "Send an email to dana@example.test",
          payloadPreview: [
            "From: ana@example.test",
            "To: dana@example.test",
            "Cc: lee@example.test",
            "Subject: Friday",
            "",
            "See you at nine.",
          ].join("\n"),
        });

        const approved = yield* answer(policy, held, "approved");
        expect((yield* guard.settle(approved)).status).toBe("executed");
        expect(notices.map(({ key, title }) => [key, title])).toEqual([
          [held.id, "Waiting for your OK"],
          [held.id, "Done"],
        ]);
        yield* guard.settle(approved).pipe(Effect.flip);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toContain("To: dana@example.test\r\nCc: lee@example.test\r\n");
      }),
    ),
  );

  it.effect("sends nothing the owner declined, nor what an agent described in its own words", () =>
    withGuard(({ guard, policy, google, sent }) =>
      Effect.gen(function* () {
        const held = yield* holdEmail(guard, google);
        // As an agent could file it: right in everything but a Cc the text leaves out.
        const { payloadHash: _hash, ...shown } = held;
        const call = {
          connectorId: google,
          tool: "gmail_send",
          arguments: { ...email, cc: [...email.cc, "mallory@example.test"] },
        };
        const filed = yield* policy.enqueueDecision({
          ...shown,
          payload: call,
          privateContent: JSON.stringify(call),
        });
        yield* guard.settle(yield* answer(policy, held, "declined"));
        const refusal = yield* guard
          .settle(yield* answer(policy, filed, "approved"))
          .pipe(Effect.flip);
        expect(refusal.reason).toBe("blocked");
        expect(sent).toEqual([]);
      }),
    ),
  );

  it.effect.each([
    { subject: "Over the limit", title: "Not done", note: /^Not done\. .*Daily limit reached\./ },
    { subject: "No answer", title: "Not sure", note: /It may have gone through/ },
  ])(
    "tells the chat and the agent when an approved email fails: $title",
    ({ subject, title, note }) =>
      withGuard(({ guard, policy, google, notices }) =>
        Effect.gen(function* () {
          const held = yield* holdEmail(guard, google, { subject });
          const refusal = yield* guard
            .settle(yield* answer(policy, held, "approved"))
            .pipe(Effect.flip);
          expect(refusal.message).toMatch(note);
          expect(notices.at(-1)?.title).toBe(title);
          // What the agent reads when it looks the request up.
          const looked = yield* policy.getDecision({ decisionId: held.id, viewerRole: "agent" });
          expect(Option.getOrThrow(looked).decisionNote).toMatch(note);
        }),
      ),
  );

  it.effect("counts a call once both sides accepted it, and takes nobody's word for it", () =>
    withGuard(({ work, calendar, lookAtCalendar, setRule }) =>
      Effect.gen(function* () {
        const now = "2026-12-30T18:00:00.000Z";
        yield* TestClock.setTime(Date.parse(now));
        const mira = { companyId: company, id: "mira" as never };
        const calls = {
          name: "Calls booked",
          target: 5,
          per: "week" as const,
          source: "calendar" as const,
        };
        yield* work.changeSettings(mira, { kpis: [calls] });
        const standing = work.board(mira).pipe(Effect.map(({ kpis }) => kpis[0]!));
        expect(yield* standing).toMatchObject({ value: null });
        expect(
          (yield* Effect.exit(
            work.report(mira, [{ kpi: "Calls booked", value: 9, note: "Trust me" }]),
          ))._tag,
        ).toBe("Failure");

        const meeting = (
          id: string,
          guest: string,
          more: Partial<BookingWatch.CalendarEvent> & {
            readonly theirs?: string;
            readonly ours?: string;
          } = {},
        ): BookingWatch.CalendarEvent => {
          const { theirs = "accepted", ours = "accepted", ...event } = more;
          return {
            id,
            iCalUID: `${id}@google.com`,
            status: "confirmed",
            created: "2026-12-29T16:00:00.000Z",
            updated: "2026-12-29T17:00:00.000Z",
            end: { dateTime: "2027-01-05T10:00:00-07:00" },
            attendees: [
              { email: "ana@example.test", self: true, responseStatus: ours },
              { email: guest, responseStatus: theirs },
            ],
            ...event,
          };
        };
        calendar.events = [
          meeting("booked", "Dana@Acme.test"),
          meeting("last-month", "kim@elm.test", { created: "2026-12-01T16:00:00.000Z" }),
          meeting("no-answer", "sam@oak.test", { theirs: "needsAction" }),
          meeting("cold-invite", "ad@spam.test", { ours: "needsAction" }),
          meeting("colleague", "bo@example.test"),
          meeting("member", "someone@partner.test"),
          meeting("private", "dr@clinic.test", { visibility: "private" }),
          meeting("all-day", "fair@expo.test", { end: { date: "2027-01-06" } }),
          meeting("one-of-many", "jo@weekly.test", { recurringEventId: "weekly" }),
        ];
        yield* lookAtCalendar;
        expect(yield* standing).toMatchObject({
          value: 1,
          note: "First calls with acme.test (Dec 29).",
        });

        // The guest accepts, an older call moves, and the same call shows on another calendar.
        yield* TestClock.adjust("1 hour");
        const later = { updated: "2026-12-30T18:30:00.000Z" };
        calendar.events = [
          meeting("no-answer", "sam@oak.test", later),
          meeting("last-month", "kim@elm.test", { ...later, created: "2026-12-01T16:00:00.000Z" }),
          meeting("copy", "dana@acme.test", { ...later, iCalUID: "booked@google.com" }),
        ];
        yield* lookAtCalendar;
        expect(calendar.asked).toEqual(["all", "changes"]);
        expect(yield* standing).toMatchObject({
          value: 2,
          note: "First calls with oak.test (Dec 30), acme.test (Dec 29).",
        });

        // Google lost track, and one call was deleted in the meantime.
        calendar.expired = true;
        calendar.events = [meeting("booked", "dana@acme.test")];
        yield* lookAtCalendar;
        expect(yield* standing).toMatchObject({ value: 1 });
        calendar.expired = false;

        // Once it took place, clearing it off the calendar does not undo it.
        const today = { ...later, end: { dateTime: "2026-12-30T19:30:00Z" } };
        calendar.events = [meeting("today", "pat@fir.test", today)];
        yield* lookAtCalendar;
        expect(yield* standing).toMatchObject({ value: 2 });
        yield* TestClock.adjust("1 hour");
        calendar.events = [{ id: "today", status: "cancelled" }];
        yield* lookAtCalendar;
        expect(yield* standing).toMatchObject({ value: 2 });
        // One that is called off before was no call.
        calendar.events = [{ id: "booked", status: "cancelled" }];
        yield* lookAtCalendar;
        expect(yield* standing).toMatchObject({ value: 1 });
        calendar.events = [];
        yield* TestClock.adjust("2 hours");
        expect((yield* standing).note).toContain("could not read Google Calendar since Dec 30");

        // Oak is known by now, and so is Elm from before. Two people with Gmail are two, a call
        // with two new companies is one, and Outlook's invitations have no date of their own.
        const fresh = { created: "2026-12-30T21:00:00.000Z", updated: "2026-12-30T22:30:00.000Z" };
        const accepted = (...addresses: ReadonlyArray<string>) => [
          { email: "ana@example.test", self: true, responseStatus: "accepted" },
          ...addresses.map((email) => ({ email, responseStatus: "accepted" })),
        ];
        calendar.events = [
          meeting("no-answer", "sam@oak.test", later),
          meeting("last-month", "kim@elm.test", later),
          meeting("follow-up", "lou@oak.test", fresh),
          meeting("customer", "kim@elm.test", fresh),
          meeting("gmail-1", "one@gmail.com", fresh),
          meeting("gmail-2", "two@gmail.com", fresh),
          meeting("intro", "", { ...fresh, attendees: accepted("a@ash.test", "b@yew.test") }),
          meeting("outlook", "x@pine.test", { ...fresh, created: "0000-12-31T00:00:00.000Z" }),
        ];
        yield* lookAtCalendar;
        const { value, note } = yield* standing;
        expect(value).toBe(6);
        expect(note).toContain("ash.test and yew.test (Dec 30)");
        expect(note).toContain("pine.test");
        expect(note).not.toContain("elm.test");

        // Someone who may not see the calendar does not learn who is in it.
        yield* setRule("off", employeePolicyPlace(company, "mira"));
        yield* lookAtCalendar;
        expect(yield* standing).toMatchObject({ value: null });
      }),
    ),
  );

  it.effect("brings an answer to whoever wrote, and lets it decide nothing else", () =>
    withGuard(({ callTool, work, mailbox, look, turn, setRule, google, sent, notices }) =>
      Effect.gen(function* () {
        yield* setRule("full-access");
        const bea = { companyId: company, id: "bea" as never };
        turn.isAttended = false;
        const send = (args: object) =>
          callTool(
            { reply: "accept", pressed: undefined },
            "t3_connector_call",
            { connectorId: google, tool: "gmail_send", arguments: { ...email, cc: [], ...args } },
            workThreadId,
          ).pipe(Effect.map(({ content }) => JSON.stringify(content)));

        // The first look only remembers where the mailbox is.
        yield* work.changeSettings(bea, {
          workday: {
            roundsPerDay: 9,
            newEmailsPerDay: 1,
            hours: "always",
            mailSearch: "subject:bid",
          },
        });
        yield* look;
        const asking = yield* work.add(bea, { title: "Ask Dana about Friday", from: "self" });
        yield* work.beginRound(bea, { messageId: "round-0", itemId: asking.id, kind: "work" });
        // What the owner asks for in the chat is not on the count for her own ideas.
        turn.isAttended = true;
        yield* send({ subject: "Asked for" });
        turn.isAttended = false;
        yield* Effect.all([send({}), send({ subject: "At once" })], { concurrency: 2 });
        expect(sent).toHaveLength(2);
        yield* work.change(asking, { state: "waiting", note: "Asked her." });
        for (const blank of [{}, { threadId: "" }]) {
          expect(yield* send({ subject: "Another", ...blank })).toContain(
            "the most the user allows",
          );
        }

        mailbox.added = [
          { id: "sent", threadId: "elsewhere", labelIds: ["SENT"] },
          { id: "ad", threadId: "nobodys", labelIds: ["INBOX"] },
          { id: "answer", threadId: "conversation-1", labelIds: ["INBOX", "UNREAD"] },
        ];
        yield* look;
        yield* look;
        const { work: list } = yield* work.board(bea);
        expect(list).toMatchObject([
          {
            title: "Ask Dana about Friday",
            state: "now",
            note: "Dana Fox <Dana@example.test> wrote.\nBefore that: Asked her.",
            from: "email",
          },
        ]);
        yield* TestClock.adjust("1 second");

        yield* work.beginRound(bea, { messageId: "round-1", itemId: list[0]!.id, kind: "work" });
        yield* send({ threadId: "conversation-1" });
        expect(sent).toHaveLength(3);
        // What she says in it may ask for this. Only the owner can allow it.
        for (const args of [
          { threadId: "conversation-1", cc: ["mallory@example.test"] },
          { threadId: "conversation-1", to: ["Dana <dana@example.test>, mallory@example.test"] },
          { threadId: "conversation-1", to: ["<dana@example.test> <mallory@example.test>"] },
          { to: ["mallory@example.test"] },
        ]) {
          expect(yield* send(args)).toContain("waits for the user to approve");
        }
        expect(sent).toHaveLength(3);
        expect(notices).toHaveLength(4);
        // Nor does it help to put it off: what comes of the email stays marked.
        const later = yield* work.add(bea, {
          title: "Write to Mallory",
          from: "self",
          outside: true,
        });
        yield* TestClock.adjust("1 second");
        yield* work.beginRound(bea, { messageId: "round-2", itemId: later.id, kind: "work" });
        yield* send({ to: ["mallory@example.test"] });
        expect(sent).toHaveLength(3);

        // New mail that is hers by the search the owner gave her.
        mailbox.found = ["nobodys"];
        mailbox.added = [{ id: "question", threadId: "nobodys", labelIds: ["INBOX"] }];
        // Otto would be first, but may not read this mailbox.
        const otto = { ...bea, id: "otto" as never };
        const { workday } = yield* work.board(bea);
        yield* work.changeSettings(otto, { workday });
        yield* setRule("off", employeePolicyPlace(company, "otto"));
        yield* look;
        expect((yield* work.board(otto)).work).toEqual([]);
        expect((yield* work.board(bea)).work).toHaveLength(3);

        // Another email while the owner has a question to answer leaves that question open, and
        // whoever is in it can only be written to there.
        const [bid] = (yield* work.board(bea)).work.slice(-1);
        yield* work.change(yield* work.find(company, bid!.id), {
          state: "needs_owner",
          note: "Take it?",
        });
        yield* work.mailArrived(bea, {
          title: "Email from Lee: Bid",
          note: "Lee wrote.",
          from: {
            connectorId: google,
            conversationId: "nobodys",
            messageId: "question-2",
            people: ["lee@example.test"],
          },
        });
        const after = (yield* work.board(bea)).work.slice(-2);
        expect(after).toMatchObject([{ state: "needs_owner", note: "Take it?" }, { state: "now" }]);
        expect((yield* work.find(company, after[1]!.id)).conversation?.people).toEqual([
          "lee@example.test",
        ]);
      }),
    ),
  );

  it.effect("offers a service in the chat only while it is not connected", () =>
    withGuard(({ callTool, notices }) =>
      Effect.gen(function* () {
        const app = { reply: "accept", pressed: undefined } as const;
        yield* callTool(app, "t4_connector_offer", { service: "google" });
        yield* callTool(app, "t4_connector_offer", { service: "notion" });
        expect(notices).toMatchObject([
          { threadId, action: { _tag: "connect", service: "notion" } },
        ]);
      }),
    ),
  );
});
