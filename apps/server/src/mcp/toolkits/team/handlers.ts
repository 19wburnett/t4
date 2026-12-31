import {
  CompanyBrainCollectionId,
  type CompanyBrainRecordId,
} from "@t3tools/contracts/companyBrain";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { EmployeeWorkState, TeamError } from "@t3tools/contracts/team";
import {
  findEmployee,
  isDesignChatId,
  isTeamLead,
  readEmployeeFile,
  TEAM_COLLECTION,
} from "@t3tools/shared/companyTeam";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as CompanyBrain from "../../../companyBrain/CompanyBrain.ts";
import * as Team from "../../../t4/team/Team.ts";
import * as TeamWork from "../../../t4/team/TeamWork.ts";
import { type EmployeeRef, isSameEmployee } from "../../../t4/team/whoseWork.ts";
import { focusLine, listText, numbersText } from "../../../t4/team/workText.ts";
import { callersRound, callersWork, managesTeam, refuseFromOutside } from "../../callersWork.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { companyProject } from "../companyChannels/handlers.ts";
import { TeamToolkit } from "./tools.ts";

const failure = (error: TeamError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "storage" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const lines = (value: string | ReadonlyArray<string>) =>
  typeof value === "string" ? [value] : value;

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const TEAM = CompanyBrainCollectionId.make(TEAM_COLLECTION);

const teamOf = (projectId: EmployeeRef["companyId"]) =>
  CompanyBrain.CompanyBrain.pipe(
    Effect.flatMap((brain) => brain.listRecords({ projectId, collection: TEAM })),
    Effect.map(({ records }) => records),
    Effect.orElseSucceed(() => []),
  );

const FOLLOW_UP_DAYS = 5;

/** What a next step needs to be one. Models leave out exactly what the next round depends on. */
const checkedStep = Effect.fnUntraced(function* (step: {
  readonly state?: EmployeeWorkState | undefined;
  readonly at?: string | undefined;
  readonly note?: string | undefined;
  readonly email?: unknown;
}) {
  const { state, at, note } = step;
  const due = at === undefined ? undefined : Option.getOrUndefined(DateTime.make(at));
  if (at !== undefined && due === undefined) {
    return yield* refuse(`"${at}" is no date and time. Write it like 2027-01-04T09:00:00-07:00.`);
  }
  if (state === "later" && due === undefined) {
    return yield* refuse("later needs `at`: when it comes back.");
  }
  if (state === "waiting" && due === undefined && step.email === undefined) {
    return yield* refuse("waiting needs `at`: when you follow up if nobody has answered.");
  }
  if (state === "needs_owner" && note === undefined) {
    return yield* refuse("needs_owner needs a note: your question, and what you would do.");
  }
  if (state === "done" && note === undefined) {
    return yield* refuse("done needs a note: what came of it, and how you checked.");
  }
  // Nobody has to answer an email, so what waits for one comes back by itself.
  const followUp =
    state === "waiting" && due === undefined
      ? DateTime.add(yield* DateTime.now, { days: FOLLOW_UP_DAYS })
      : due;
  return followUp === undefined ? undefined : DateTime.formatIso(followUp);
});

const DONE = {
  pause: (name: string) => `${name} is paused. Their duties start again when you resume them.`,
  resume: (name: string) => `${name}'s duties run again.`,
  let_go: (name: string) => `${name} was let go.`,
};

export const layer = McpToolAccess.toLayer(TeamToolkit, {
  t4_memory: McpToolAccess.writesWithCapability(({ remember, forget }) =>
    Effect.gen(function* () {
      const { caller } = yield* loadCaller();
      if (caller?.bot === undefined) {
        return yield* denied("Only a company's AI employees have a memory of their own.");
      }
      if ((yield* callersWork(yield* loadCaller())).isTeammates) {
        return yield* denied(
          "A teammate asked for this work, so it cannot change what you remember.",
        );
      }
      yield* refuseFromOutside(yield* loadCaller(), "change what you remember");
      const record = yield* (yield* Team.Team)
        .update({
          projectId: caller.projectId,
          employeeId: caller.bot,
          ...(remember === undefined ? {} : { remember: lines(remember) }),
          ...(forget === undefined ? {} : { forget: lines(forget) }),
        })
        .pipe(Effect.mapError(failure));
      return { memory: readEmployeeFile(record.body).memory };
    }),
  ),
  t4_work: McpToolAccess.writesWithCapability(({ add = [], change = [], report = [] }) =>
    Effect.gen(function* () {
      const { caller } = yield* loadCaller();
      if (caller === undefined || caller.memberId !== undefined) {
        return yield* denied("Only a company's AI employees have a list.");
      }
      const { employees, isAttended } = yield* callersWork(yield* loadCaller());
      const [self] = employees;
      if (self === undefined) return yield* denied("Only a company's AI employees have a list.");
      const team = yield* Team.Team;
      const work = yield* TeamWork.TeamWork;
      const records = yield* teamOf(self.companyId);
      const leads = records.some(({ id, fields }) => id === self.id && isTeamLead(fields));
      // What a stranger's email leads to stays marked, however many items later.
      const round = yield* callersRound(yield* loadCaller());
      const outside = round?.item?.outside === true;
      const mine = yield* work.board(self).pipe(Effect.mapError(failure));
      const onCall = !leads && mine.kpis.length === 0;
      /** Their own idea, unless the owner or a teammate is asking in this turn. */
      const from = isAttended
        ? ("owner" as const)
        : onCall && employees.length > 1
          ? ("teammate" as const)
          : ("self" as const);

      // All of it is checked before any of it is saved, so a corrected call does not add twice.
      const added = yield* Effect.forEach(add, (item) =>
        Effect.gen(function* () {
          const teammate =
            item.employee === undefined ? undefined : findEmployee(records, item.employee);
          if (item.employee !== undefined && teammate === undefined) {
            return yield* refuse(
              `No teammate is called "${item.employee}". On the team: ${records.map(({ title }) => title).join(", ")}.`,
            );
          }
          const forOther = teammate !== undefined && teammate.id !== self.id;
          const employee = forOther ? { companyId: self.companyId, id: teammate.id } : self;
          if (!forOther && onCall && from === "self") {
            return yield* denied(
              "You have no number of your own, so you work on what others hand you. Put what comes next in the note of the item it belongs to, or give the idea to whoever handed you the work.",
            );
          }
          const { experiment = false } = item;
          if (experiment && (forOther || item.number === undefined || item.at === undefined)) {
            return yield* refuse(
              "An experiment is your own. It needs `number`, the one it should move, and `at`, when you can tell.",
            );
          }
          if (experiment && !(yield* work.mayExperiment(self).pipe(Effect.mapError(failure)))) {
            return yield* refuse(
              "One experiment a week. Finish the one you have, or keep this idea in a note.",
            );
          }
          const number =
            item.number === undefined
              ? undefined
              : yield* work.numberCalled(employee, item.number).pipe(Effect.mapError(failure));
          const start = mine.kpis.find(({ name }) => name === number);
          return {
            employee,
            work: {
              title: item.title,
              state: experiment ? ("later" as const) : item.state,
              // Written down by T4, so the comparison later does not rest on memory.
              note: experiment
                ? `${item.note ?? ""}\nWhen it began: ${start === undefined ? number : focusLine(start)}`
                    .trim()
                    .slice(0, 1_000)
                : item.note,
              experiment,
              dueAt: yield* checkedStep(experiment ? { ...item, state: "later" } : item),
              // What they note while the owner talks to them is what the owner asked for.
              from: forOther ? ("teammate" as const) : from,
              number,
              outside,
              ...(item.email === undefined
                ? {}
                : {
                    conversation: {
                      connectorId: item.email.connectorId,
                      conversationId: item.email.threadId,
                      messageId: null,
                      people: [],
                    },
                  }),
            },
          };
        }),
      );
      const changed = yield* Effect.forEach(change, (step) =>
        Effect.gen(function* () {
          const item = yield* work.find(self.companyId, step.id).pipe(Effect.mapError(failure));
          if (!isSameEmployee(item.employee, self) && !leads) {
            return yield* denied(
              `Item ${step.id} is on a teammate's list. Only they and whoever leads the team change it.`,
            );
          }
          const dueAt = yield* checkedStep({ ...step, email: item.conversation ?? undefined });
          const { title, state, note } = step;
          const number =
            step.number === undefined
              ? undefined
              : yield* work.numberCalled(item.employee, step.number).pipe(Effect.mapError(failure));
          const isVerdict = round?.kind === "check" && round.item?.id === item.id;
          // The owner saw what was done with them there. The rest gets a second look.
          const matters =
            !isAttended &&
            item.askedBy === null &&
            (item.from === "owner" || (number ?? item.number) !== undefined);
          return {
            item,
            change: {
              title,
              state,
              note,
              dueAt,
              number,
              outside,
              ...(state !== "done"
                ? {}
                : isVerdict
                  ? { check: "passed" as const }
                  : matters
                    ? { check: "due" as const }
                    : {}),
            },
          };
        }),
      );
      yield* work
        .report(
          self,
          report.map(({ number, value, evidence }) => ({ kpi: number, value, note: evidence })),
        )
        .pipe(Effect.mapError(failure));
      for (const { item, change: next } of changed) {
        yield* team.changeItem(item, next).pipe(Effect.mapError(failure));
      }
      for (const { employee, work: item } of added) {
        const created = yield* work
          .add(employee, { ...item, state: item.state === "needs_owner" ? "now" : item.state })
          .pipe(Effect.mapError(failure));
        if (item.conversation !== undefined) {
          yield* work
            .noteMail(employee, { ...item.conversation, started: false, itemId: created.id })
            .pipe(Effect.mapError(failure));
        }
        if (item.state === "needs_owner") {
          yield* team
            .changeItem(created, { state: "needs_owner", note: item.note })
            .pipe(Effect.mapError(failure));
        }
      }
      const board = yield* work.board(self).pipe(Effect.mapError(failure));
      return {
        numbers: numbersText(board) || "The owner has set none.",
        list: listText(board, (iso) => iso) || "Empty.",
      };
    }),
  ),
  // Whoever is hired works as the owner, on their own, in the mode new chats get.
  t4_hire: McpToolAccess.writesOwnerWork("hire an AI employee", (input) =>
    Effect.gen(function* () {
      const { caller, projectId } = yield* companyProject(input.projectId);
      const [self, ...others] = yield* managesTeam(caller, "hire an AI employee");
      if (self !== undefined) {
        const leads = (yield* teamOf(self.companyId)).some(
          ({ id, fields }) => id === self.id && isTeamLead(fields),
        );
        if (!leads || others.length > 0) {
          return yield* denied(
            "Among employees, only whoever leads the team hires, when the user asks them to. The user can also use Hire in the sidebar, or ask in a chat of their own.",
          );
        }
        // Someone new does not have the lead's limits, so it takes the owner's word in this turn.
        if (!(yield* callersWork(caller)).isAttended) {
          return yield* denied(
            "Hire only when the user asks for it in your chat. On your own, propose who you would hire: leave it as needs_owner on your list, and ask for their yes in your chat.",
          );
        }
        yield* refuseFromOutside(caller, "hire anyone");
        if (input.lead === true) {
          return yield* denied("The user decides who leads the team, in the side panel.");
        }
      }
      const own = caller.caller?.modelSelection;
      if (caller.caller !== undefined && isDesignChatId(caller.caller.id)) {
        const { messages } = yield* caller.threads
          .getThreadRecords(caller.caller.id, ["messages"], { messageRoles: ["user"] })
          .pipe(Effect.mapError(unavailable));
        // Their first message is what they wish for. Nobody has shown them anyone yet.
        if (messages.filter(({ createdBy }) => createdBy === "user").length < 2) {
          return yield* denied("Show the user who you would hire first. Hire on their yes.");
        }
      }
      if ((input.providerInstanceId === undefined) !== (input.model === undefined)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass providerInstanceId and model together, or neither.",
        });
      }
      const modelSelection =
        input.providerInstanceId === undefined || input.model === undefined
          ? own
          : {
              instanceId: ProviderInstanceId.make(input.providerInstanceId),
              model: input.model,
            };
      if (modelSelection === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Say which provider they run on: pass providerInstanceId and model.",
        });
      }
      const records = input.reportsTo ? yield* teamOf(projectId) : [];
      const managerRecord =
        input.reportsTo == null ? undefined : findEmployee(records, input.reportsTo);
      if (input.reportsTo != null && managerRecord === undefined) {
        return yield* refuse(
          `Unknown manager "${input.reportsTo}". On the team: ${records.map(({ title }) => title).join(", ") || "nobody"}.`,
        );
      }
      const hired = yield* (yield* Team.Team)
        .hire(
          {
            projectId,
            name: input.name,
            role: input.role,
            job: input.job,
            modelSelection,
            worksOnCode: input.worksOnCode === true,
            ...(input.manager === undefined ? {} : { manager: input.manager }),
            ...(managerRecord === undefined ? {} : { reportsTo: managerRecord.id }),
            duties: input.duties ?? [],
            ...(input.numbers === undefined ? {} : { kpis: input.numbers }),
            ...(input.workday === undefined ? {} : { workday: input.workday }),
            ...(input.lead === undefined ? {} : { lead: input.lead }),
          },
          { createdBy: "agent", creationSource: "mcp" },
        )
        .pipe(Effect.mapError(failure));
      return {
        ...hired,
        link: McpInvocationContext.threadLinkFor(
          yield* McpInvocationContext.McpInvocationContext,
          hired.threadId,
          input.name,
        ),
      };
    }),
  ),
  t4_employee: McpToolAccess.writesOwnerWork("manage AI employees", (input) =>
    Effect.gen(function* () {
      const { caller, projectId } = yield* companyProject(input.projectId);
      const [self] = yield* managesTeam(caller, "manage AI employees");
      const called = input.employee ?? (self?.companyId === projectId ? self.id : undefined);
      const records = yield* teamOf(projectId);
      const employee = called === undefined ? undefined : findEmployee(records, called);
      if (employee === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Say who. On the team: ${records.map(({ title }) => title).join(", ") || "nobody"}.`,
        });
      }
      const isSelf = isSameEmployee(self, { companyId: projectId, id: employee.id });
      const team = yield* Team.Team;
      const target = { projectId, employeeId: employee.id };
      if (input.action === "change") {
        // The owner can say it to them. On their own, nobody sets what they are measured by.
        if (self !== undefined && !(isSelf && (yield* callersWork(caller)).isAttended)) {
          return yield* denied(
            "Only the user changes this: in the side panel, or by telling the employee it is about.",
          );
        }
        const { job, numbers, workday, lead, reportsTo } = input;
        yield* refuseFromOutside(caller, "change what you are measured by");
        if (self !== undefined && lead !== undefined) {
          return yield* denied("The user decides who leads the team, in the side panel.");
        }
        if ([job, numbers, workday, lead, reportsTo].every((part) => part === undefined)) {
          return yield* refuse("Say what to change: job, numbers, workday, lead or reportsTo.");
        }
        let resolvedReportsTo: CompanyBrainRecordId | null | undefined = undefined;
        if (reportsTo === null) {
          resolvedReportsTo = null;
        } else if (reportsTo !== undefined) {
          const managerRecord = findEmployee(records, reportsTo);
          if (managerRecord === undefined) {
            return yield* refuse(
              `Unknown manager "${reportsTo}". On the team: ${records.map(({ title }) => title).join(", ") || "nobody"}.`,
            );
          }
          resolvedReportsTo = managerRecord.id;
        }
        yield* team
          .update({
            ...target,
            ...(job === undefined ? {} : { job }),
            ...(numbers === undefined ? {} : { kpis: numbers }),
            ...(workday === undefined ? {} : { workday }),
            ...(lead === undefined ? {} : { lead }),
            ...(resolvedReportsTo === undefined ? {} : { reportsTo: resolvedReportsTo }),
          })
          .pipe(Effect.mapError(failure));
        return { message: `Changed for ${employee.title}. It counts from their next message on.` };
      }
      if (self !== undefined && (!isSelf || input.action === "let_go")) {
        return yield* denied(
          "An employee can only pause and resume themselves. The user does the rest in the side panel, or by asking in a chat of their own.",
        );
      }
      yield* (
        input.action === "let_go"
          ? team.letGo(target)
          : team.setPaused({ ...target, paused: input.action === "pause" })
      ).pipe(Effect.mapError(failure));
      return { message: DONE[input.action](employee.title) };
    }),
  ),
});
