import { ProjectId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { CompanyBrainRecordId } from "@t3tools/contracts/companyBrain";
import { ConnectorId } from "@t3tools/contracts/connectors";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  EmployeeDuty,
  EmployeeKpis,
  EmployeeWorkday,
  EmployeeWorkItemId,
  EmployeeWorkState,
  TeamHireInput,
} from "@t3tools/contracts/team";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as CompanyBrain from "../../../companyBrain/CompanyBrain.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import * as Team from "../../../t4/team/Team.ts";
import * as TeamWork from "../../../t4/team/TeamWork.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProviderInstanceRegistry.ProviderInstanceRegistry,
    CompanyBrain.CompanyBrain,
    ProjectService.ProjectService,
    Team.Team,
    TeamWork.TeamWork,
  ],
};

// Models pass a single line bare about as often as they wrap it in a list.
const MemoryLines = Schema.Union([Schema.Array(TrimmedNonEmptyString), TrimmedNonEmptyString]);

const MemoryTool = Tool.make("t4_memory", {
  ...shared,
  description:
    "Change what you remember, one short fact per line. It is told to you at the start of every task, on any provider, and the owner can read it.",
  parameters: Schema.Struct({
    remember: Schema.optional(MemoryLines),
    forget: Schema.optional(MemoryLines).annotate({
      description: "Lines to take out, whole or a part only one line has.",
    }),
  }),
  success: Schema.Struct({ memory: Schema.Array(Schema.String) }),
})
  .annotate(Tool.Title, "Change what you remember")
  .annotate(Tool.Destructive, false)
  // Claude Code keeps MCP tools behind a search. One that has to be looked up is not used in time.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.employeesOnly);

/** What the owner measures an employee by, and how much they do on their own. */
const targets = {
  numbers: Schema.optional(EmployeeKpis).annotate({
    description: "All they are measured by, two or three.",
  }),
  workday: Schema.optional(EmployeeWorkday),
  lead: Schema.optional(Schema.Boolean).annotate({
    description: "Runs the team: hands out work, checks it, and answers questions before the user.",
  }),
};

const workFields = {
  state: Schema.optional(EmployeeWorkState).annotate({
    description:
      "now: T4 starts a round for it. later: comes back at `at`. waiting: on someone else, comes back at `at` or when they answer in `email`. needs_owner: note is your question. done: note says how you checked it.",
  }),
  at: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "ISO date and time with an offset.",
  }),
  note: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(1_000))),
  number: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "The number it brings closer. Those go first.",
  }),
};

const WorkTool = Tool.make("t4_work", {
  ...shared,
  description:
    "Your list of open work, and the numbers you are measured by. T4 starts your next round by itself while something on it is now. Call it before your turn ends whenever you promised something, finished something, or wait for someone. Without arguments it shows the list.",
  parameters: Schema.Struct({
    add: Schema.optional(
      Schema.Array(
        Schema.Struct({
          title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
            description: "One result.",
          }),
          ...workFields,
          experiment: Schema.optional(Schema.Boolean).annotate({
            description: "An idea you try until `at`, for `number`. One at a time.",
          }),
          email: Schema.optional(
            Schema.Struct({ connectorId: ConnectorId, threadId: TrimmedNonEmptyString }),
          ),
          employee: Schema.optional(TrimmedNonEmptyString).annotate({
            description: "A teammate, to put it on their list.",
          }),
        }),
      ).check(Schema.isMaxLength(20)),
    ),
    change: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: EmployeeWorkItemId,
          title: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
          ...workFields,
        }),
      ).check(Schema.isMaxLength(20)),
    ),
    report: Schema.optional(
      Schema.Array(
        Schema.Struct({
          number: TrimmedNonEmptyString.annotate({ description: "Its name." }),
          value: Schema.Finite.annotate({
            description:
              "What to add, or where it stands for one that is a reading: 80 for 80%, not how many.",
          }),
          evidence: TrimmedNonEmptyString.check(Schema.isMaxLength(500)).annotate({
            description: "Who or what it was, or how many of how many, so anyone can check it.",
          }),
        }),
      ).check(Schema.isMaxLength(20)),
    ),
  }),
  success: Schema.Struct({ numbers: Schema.String, list: Schema.String }),
})
  .annotate(Tool.Title, "Change what you have to do")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.employeesOnly);

const HireTool = Tool.make("t4_hire", {
  ...shared,
  description:
    "Hire an AI employee for a company when the user asks: a job, numbers to reach, a memory, one lasting chat, and duties that start by themselves.",
  parameters: Schema.Struct({
    projectId: Schema.optional(ProjectId),
    name: TeamHireInput.fields.name,
    role: TeamHireInput.fields.role,
    job: TeamHireInput.fields.job.annotate({
      description: "Addressed to them.",
    }),
    providerInstanceId: Schema.optional(TrimmedNonEmptyString),
    model: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "With providerInstanceId. Default: yours.",
    }),
    worksOnCode: Schema.optional(Schema.Boolean),
    manager: Schema.optional(Schema.Boolean).annotate({
      description:
        "Orchestrates teammates, pushes back on weak answers, and reviews high-stakes work.",
    }),
    reportsTo: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).annotate({
      description: "Name or id of the manager they work under.",
    }),
    duties: Schema.optional(Schema.Array(EmployeeDuty).check(Schema.isMaxLength(12))),
    ...targets,
  }),
  success: Schema.Struct({
    employeeId: CompanyBrainRecordId,
    threadId: ThreadId,
    link: Schema.String,
    missingDuties: Schema.Array(Schema.String),
  }),
})
  .annotate(Tool.Title, "Hire an AI employee")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

const EmployeeTool = Tool.make("t4_employee", {
  ...shared,
  description:
    "Pause, resume, change or let go an AI employee when the user asks. Pausing stops all they do by themselves; they still answer. change sets the job, the numbers they are measured by, their workday, or who leads the team. Letting go ends their duties and their chat and deletes what they remember.",
  parameters: Schema.Struct({
    projectId: Schema.optional(ProjectId),
    employee: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "Name or id. Default: you.",
    }),
    action: Schema.Literals(["pause", "resume", "change", "let_go"]),
    job: Schema.optional(TeamHireInput.fields.job).annotate({ description: "All of it." }),
    reportsTo: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).annotate({
      description: "Name or id of the manager they work under, or null for top level.",
    }),
    ...targets,
  }),
  success: Schema.Struct({ message: Schema.String }),
})
  .annotate(Tool.Title, "Change, pause or let go an AI employee")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

export const TeamToolkit = Toolkit.make(MemoryTool, WorkTool, HireTool, EmployeeTool);
