import { ProjectId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { CompanyBrainRecordId } from "@t3tools/contracts/companyBrain";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { EmployeeDuty, TeamHireInput } from "@t3tools/contracts/team";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as CompanyBrain from "../../../companyBrain/CompanyBrain.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import * as Team from "../../../t4/team/Team.ts";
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

const HireTool = Tool.make("t4_hire", {
  ...shared,
  description:
    "Hire an AI employee for a company when the user asks: a job, a memory, one lasting chat, and duties that start by themselves.",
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
    duties: Schema.optional(Schema.Array(EmployeeDuty).check(Schema.isMaxLength(12))),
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
    "Pause, resume or let go an AI employee when the user asks. Pausing stops their duties; they still answer. Letting go ends their duties and their chat and deletes what they remember.",
  parameters: Schema.Struct({
    projectId: Schema.optional(ProjectId),
    employee: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "Name or id. Default: you.",
    }),
    action: Schema.Literals(["pause", "resume", "let_go"]),
  }),
  success: Schema.Struct({ message: Schema.String }),
})
  .annotate(Tool.Title, "Pause or let go an AI employee")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

export const TeamToolkit = Toolkit.make(MemoryTool, HireTool, EmployeeTool);
