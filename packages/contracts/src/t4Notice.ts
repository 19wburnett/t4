import * as Schema from "effect/Schema";

import { ProjectId } from "./baseSchemas.ts";
import { CompanyBrainRecordId } from "./companyBrain.ts";
import { DecisionItemId } from "./decisionQueue.ts";
import { EmployeeWorkItemId } from "./team.ts";

/** What a T4 notice in a chat lets its reader do. A client that does not know it shows the text. */
export const T4NoticeAction = Schema.Union([
  /** Connect a service the agent needs, by its id in `CONNECTOR_SERVICES`. */
  Schema.TaggedStruct("connect", { service: Schema.String }),
  /** Approve or decline what the agent asked T4 to do. */
  Schema.TaggedStruct("decide", { decisionId: DecisionItemId }),
  /** Answer what an AI employee needs to go on with something on their list. */
  Schema.TaggedStruct("answer", {
    projectId: ProjectId,
    employeeId: CompanyBrainRecordId,
    itemId: EmployeeWorkItemId,
  }),
]);
export type T4NoticeAction = typeof T4NoticeAction.Type;
