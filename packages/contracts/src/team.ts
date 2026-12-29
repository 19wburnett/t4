import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { CompanyBrainRecordId } from "./companyBrain.ts";
import { ModelSelection } from "./modelSelection.ts";

/** Work an AI employee starts by itself: a scheduled task that runs in the employee's chat. */
export const EmployeeDuty = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  timeOfDay: TrimmedNonEmptyString.check(Schema.isPattern(/^([01]?\d|2[0-3]):([0-5]\d)$/)).annotate(
    { description: "Local HH:MM." },
  ),
  weekdays: Schema.optionalKey(
    Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))),
  ).annotate({ description: "0 is Sunday. Default: daily." }),
});
export type EmployeeDuty = typeof EmployeeDuty.Type;

const EmployeeName = TrimmedNonEmptyString.check(Schema.isMaxLength(60));
const EmployeeRole = TrimmedNonEmptyString.check(Schema.isMaxLength(80));
const EmployeeJob = TrimmedNonEmptyString.check(Schema.isMaxLength(20_000));

export const TeamHireInput = Schema.Struct({
  /** The company, or a project of it. */
  projectId: ProjectId,
  name: EmployeeName,
  role: EmployeeRole,
  /** The job description, in the owner's words. */
  job: EmployeeJob,
  /** The model they start on. Their chat's model picker changes it later. */
  modelSelection: ModelSelection,
  /** Gives them the company's linked codebase next to the company folder. */
  worksOnCode: Schema.optionalKey(Schema.Boolean),
  /** Orchestrates specialist teammates, pushes back on weak answers, and reviews high-stakes work. */
  manager: Schema.optionalKey(Schema.Boolean),
  duties: Schema.Array(EmployeeDuty).check(Schema.isMaxLength(12)),
});
export type TeamHireInput = typeof TeamHireInput.Type;

export const TeamHireResult = Schema.Struct({
  employeeId: CompanyBrainRecordId,
  threadId: ThreadId,
  /** Titles of duties that could not be scheduled. The employee is hired all the same. */
  missingDuties: Schema.Array(Schema.String),
});
export type TeamHireResult = typeof TeamHireResult.Type;

export const TeamEmployeeInput = Schema.Struct({
  projectId: ProjectId,
  employeeId: CompanyBrainRecordId,
});
export type TeamEmployeeInput = typeof TeamEmployeeInput.Type;

export const TeamOpenChatInput = Schema.Struct({
  ...TeamEmployeeInput.fields,
  /** What a new chat starts on. One they already have keeps its own. */
  modelSelection: ModelSelection,
});
export type TeamOpenChatInput = typeof TeamOpenChatInput.Type;

export const TeamChat = Schema.Struct({ threadId: ThreadId });
export type TeamChat = typeof TeamChat.Type;

export const TeamUpdateInput = Schema.Struct({
  ...TeamEmployeeInput.fields,
  name: Schema.optionalKey(EmployeeName),
  role: Schema.optionalKey(EmployeeRole),
  job: Schema.optionalKey(EmployeeJob),
  manager: Schema.optionalKey(Schema.Boolean),
  /** Lines to add to their memory. */
  remember: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /** Lines to take out of it, word for word. */
  forget: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type TeamUpdateInput = typeof TeamUpdateInput.Type;

export const TeamAddDutyInput = Schema.Struct({ ...TeamEmployeeInput.fields, duty: EmployeeDuty });
export type TeamAddDutyInput = typeof TeamAddDutyInput.Type;

export const TeamSetPausedInput = Schema.Struct({
  ...TeamEmployeeInput.fields,
  paused: Schema.Boolean,
});
export type TeamSetPausedInput = typeof TeamSetPausedInput.Type;

export const TeamState = Schema.Struct({
  path: Schema.String,
  contents: Schema.String,
});
export type TeamState = typeof TeamState.Type;

export const TeamWriteStateInput = Schema.Struct({
  ...TeamEmployeeInput.fields,
  /** Plain markdown of active work only. Empty clears the state file. */
  contents: Schema.String.check(Schema.isMaxLength(20_000)),
});
export type TeamWriteStateInput = typeof TeamWriteStateInput.Type;

export const TeamFailure = Schema.Literals([
  "not_a_company",
  "unknown_employee",
  "invalid_input",
  "chat",
  "storage",
]);
export type TeamFailure = typeof TeamFailure.Type;

export class TeamError extends Schema.TaggedError<TeamError>()("TeamError", {
  reason: TeamFailure,
  message: Schema.String,
}) {}
