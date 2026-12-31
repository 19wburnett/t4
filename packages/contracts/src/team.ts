import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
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

/** A number an employee is measured by. The owner sets it, and the employee reports what counts. */
export const EmployeeKpi = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  target: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  per: Schema.Literals(["day", "week", "month"]),
  /** Such as "%". Shown right after the number. */
  unit: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(12))),
  /** "lower" when less is better, such as open bugs. Default: higher. */
  better: Schema.optionalKey(Schema.Literals(["higher", "lower"])),
  /** "latest" for a reading, such as a percentage. Default: total, which adds up what is reported. */
  counts: Schema.optionalKey(Schema.Literals(["total", "latest"])),
  /** What counts and what does not, so it cannot be met without the result. */
  how: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(300))),
  /** Who counts it. Anything but "reports" is T4 itself. Left out, it stays. */
  source: Schema.optionalKey(
    Schema.Literals(["reports", "calendar", "pull_requests", "email_answers"]),
  ),
  /** The number the whole team works towards. One in a company. Left out, it stays as it was. */
  focus: Schema.optionalKey(Schema.Boolean),
}).annotate({
  description:
    'A result, not an activity. counts: "latest" for a reading such as a percentage. how: what counts. focus: the one the whole team works towards. source, when T4 can count it: "calendar" first calls with new companies, "pull_requests" those merged from their chats, "email_answers" conversations of theirs somebody answered.',
});
export type EmployeeKpi = typeof EmployeeKpi.Type;

export const EmployeeKpis = Schema.Array(EmployeeKpi).check(Schema.isMaxLength(6));

/** How much an employee does by themselves. */
export const EmployeeWorkday = Schema.Struct({
  /** Rounds of work T4 starts for them in a day. 0: they only work when asked and on duties. */
  roundsPerDay: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 96 })),
  /** Emails that start a conversation, sent while nobody asked for them. */
  newEmailsPerDay: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 200 })),
  hours: Schema.Literals(["always", "workdays"]).annotate({
    description: "workdays: Monday to Friday, 7:00 to 19:00.",
  }),
  /** New mail that is theirs to handle, besides answers to what they sent. */
  mailSearch: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(300))).annotate({
    description:
      "Gmail search for new mail they handle. Answers to their own emails always reach them.",
  }),
});
export type EmployeeWorkday = typeof EmployeeWorkday.Type;

export const DEFAULT_WORKDAY: EmployeeWorkday = {
  roundsPerDay: 16,
  newEmailsPerDay: 15,
  hours: "workdays",
  mailSearch: null,
};

export const EmployeeWorkItemId = Schema.Int.pipe(Schema.brand("EmployeeWorkItemId"));
export type EmployeeWorkItemId = typeof EmployeeWorkItemId.Type;

/** What happens next with an item. T4 starts a round while there is one that is "now". */
export const EmployeeWorkState = Schema.Literals([
  "now",
  "later",
  "waiting",
  "needs_owner",
  "done",
  "dropped",
]);
export type EmployeeWorkState = typeof EmployeeWorkState.Type;

const WorkTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const WorkNote = TrimmedNonEmptyString.check(Schema.isMaxLength(1_000));

export const EmployeeWorkItem = Schema.Struct({
  id: EmployeeWorkItemId,
  title: WorkTitle,
  state: EmployeeWorkState,
  /** The next step, the question for the owner, or what came of it. */
  note: Schema.NullOr(Schema.String),
  /** When it turns to "now" by itself. */
  dueAt: Schema.NullOr(IsoDateTime),
  from: Schema.Literals(["self", "owner", "teammate", "email"]),
  /** The number it brings closer: one of their own, or the team's focus. */
  number: Schema.optionalKey(Schema.String),
  /** Set on finished work that matters: whether someone else has looked at it yet. */
  check: Schema.optionalKey(Schema.Literals(["due", "passed"])),
  /** An idea they try until `dueAt`, to see whether it moves the number. */
  experiment: Schema.optionalKey(Schema.Boolean),
  updatedAt: IsoDateTime,
});
export type EmployeeWorkItem = typeof EmployeeWorkItem.Type;

export const EmployeeKpiStanding = Schema.Struct({
  ...EmployeeKpi.fields,
  /** Since the day, week or month began. Null: nothing reported yet. */
  value: Schema.NullOr(Schema.Finite),
  /** What was reported last, in their words. */
  note: Schema.NullOr(Schema.String),
});
export type EmployeeKpiStanding = typeof EmployeeKpiStanding.Type;

/** What the owner sees of an employee's own work. */
export const EmployeeBoard = Schema.Struct({
  employeeId: CompanyBrainRecordId,
  kpis: Schema.Array(EmployeeKpiStanding),
  /** Everything open, and what was finished in the last days. */
  work: Schema.Array(EmployeeWorkItem),
  workday: EmployeeWorkday,
  roundsToday: Schema.Int,
  instructionChanges: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        at: IsoDateTime,
        readings: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            unit: Schema.optionalKey(Schema.String),
            lower: Schema.Boolean,
            before: Schema.Finite,
            after: Schema.Finite,
          }),
        ),
      }),
    ),
  ),
});
export type EmployeeBoard = typeof EmployeeBoard.Type;

export const TeamBoardInput = Schema.Struct({ projectId: ProjectId });
export type TeamBoardInput = typeof TeamBoardInput.Type;

export const TeamBoard = Schema.Struct({ employees: Schema.Array(EmployeeBoard) });
export type TeamBoard = typeof TeamBoard.Type;

/** What the owner does with an employee's list. */
export const TeamWorkChange = Schema.Union([
  Schema.TaggedStruct("add", { title: WorkTitle, note: Schema.optionalKey(WorkNote) }),
  /** Answers what they need, or tells them something about an item. They go on with it now. */
  Schema.TaggedStruct("answer", { id: EmployeeWorkItemId, note: WorkNote }),
  Schema.TaggedStruct("drop", { id: EmployeeWorkItemId }),
]);
export type TeamWorkChange = typeof TeamWorkChange.Type;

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
  /** Record id of the employee this person works under, if any. */
  reportsTo: Schema.optionalKey(Schema.NullOr(CompanyBrainRecordId)),
  duties: Schema.Array(EmployeeDuty).check(Schema.isMaxLength(12)),
  kpis: Schema.optionalKey(EmployeeKpis),
  workday: Schema.optionalKey(EmployeeWorkday),
  /** They run the team: see everyone's numbers, hand out work, and answer for the owner first. */
  lead: Schema.optionalKey(Schema.Boolean),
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

/** A chat in which an agent designs an employee with the owner, and hires them on a yes. */
export const TeamDesignInput = Schema.Struct({
  projectId: ProjectId,
  /** What the owner wants off their hands, or what should be better. */
  wish: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  modelSelection: ModelSelection,
});
export type TeamDesignInput = typeof TeamDesignInput.Type;

export const TeamChat = Schema.Struct({ threadId: ThreadId });
export type TeamChat = typeof TeamChat.Type;

export const TeamUpdateInput = Schema.Struct({
  ...TeamEmployeeInput.fields,
  name: Schema.optionalKey(EmployeeName),
  role: Schema.optionalKey(EmployeeRole),
  job: Schema.optionalKey(EmployeeJob),
  manager: Schema.optionalKey(Schema.Boolean),
  /** Record id of the employee this person works under, or null to put them at the top level. */
  reportsTo: Schema.optionalKey(Schema.NullOr(CompanyBrainRecordId)),
  /** Lines to add to their memory. */
  remember: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /** Lines to take out of it, word for word. */
  forget: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /** All of them. One that keeps its name keeps what was reported. */
  kpis: Schema.optionalKey(EmployeeKpis),
  workday: Schema.optionalKey(EmployeeWorkday),
  /** Whoever led before stops leading. */
  lead: Schema.optionalKey(Schema.Boolean),
  work: Schema.optionalKey(TeamWorkChange),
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
