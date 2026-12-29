import { CommandId, MessageId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CompanyBrainCollectionId,
  type CompanyBrainError,
  type CompanyBrainRecord,
  type CompanyBrainRecordId,
} from "@t3tools/contracts/companyBrain";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import {
  type EmployeeDuty,
  type TeamAddDutyInput,
  type TeamChat,
  type TeamEmployeeInput,
  TeamError,
  type TeamFailure,
  type TeamHireInput,
  type TeamHireResult,
  type TeamOpenChatInput,
  type TeamSetPausedInput,
  type TeamState,
  type TeamUpdateInput,
  type TeamWriteStateInput,
} from "@t3tools/contracts/team";
import {
  changeMemory,
  employeeChatId,
  employeePolicyPlace,
  employeeStatePath,
  MANAGER_FIELD,
  PAUSED_FIELD,
  pausedDuties,
  readEmployeeFile,
  TEAM_COLLECTION,
  writeEmployeeFile,
} from "@t3tools/shared/companyTeam";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as CompanyBrain from "../../companyBrain/CompanyBrain.ts";
import { resolveCompanyShell } from "../../companyBrain/resolveCompanyProject.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../../orchestration-v2/UserFacingErrors.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import * as PolicyKernelService from "../policy/PolicyKernelService.ts";
import * as ThreadNotices from "../ThreadNotices.ts";
import { type EmployeeRef, employeesBehind, isSameEmployee } from "./whoseWork.ts";

const TEAM = CompanyBrainCollectionId.make(TEAM_COLLECTION);
const TEAM_LABEL = "Team";
const TEAM_DESCRIPTION =
  "The company's AI employees. Each file is one of them: their job, what they remember, and their log.";
const MAX_CHAT_GENERATIONS = 50;

/** Who asked for the hire: the owner in the app, or an agent for them. */
export interface TeamAuthor {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}
const OWNER: TeamAuthor = { createdBy: "user", creationSource: "web" };

/**
 * A company's AI employees. Each is a record in `company/agents/` with their job and memory, one
 * chat that never ends, and duties: scheduled tasks that run in that chat.
 */
export class Team extends Context.Service<
  Team,
  {
    readonly hire: (
      input: TeamHireInput,
      author?: TeamAuthor,
    ) => Effect.Effect<TeamHireResult, TeamError>;
    /** Their chat, opened again if it was archived or started anew if there is none. */
    readonly openChat: (input: TeamOpenChatInput) => Effect.Effect<TeamChat, TeamError>;
    /** Their chat as it is, or null while they have none. */
    readonly findChat: (
      input: TeamEmployeeInput,
    ) => Effect.Effect<OrchestrationV2ThreadShell | null, TeamError>;
    readonly update: (input: TeamUpdateInput) => Effect.Effect<CompanyBrainRecord, TeamError>;
    readonly readState: (input: TeamEmployeeInput) => Effect.Effect<TeamState, TeamError>;
    readonly writeState: (input: TeamWriteStateInput) => Effect.Effect<TeamState, TeamError>;
    readonly addDuty: (input: TeamAddDutyInput) => Effect.Effect<void, TeamError>;
    /** Stops their duties until they are started again. Their chat still answers. */
    readonly setPaused: (input: TeamSetPausedInput) => Effect.Effect<void, TeamError>;
    /** Ends their duties and removes their file. The chat stays in the archive. */
    readonly letGo: (input: TeamEmployeeInput) => Effect.Effect<void, TeamError>;
  }
>()("t3/t4/team/Team") {}

const failure = (reason: TeamFailure, message: string) => new TeamError({ reason, message });

const brainFailure = (error: CompanyBrainError) =>
  error.reason === "unknown_record" || error.reason === "unknown_collection"
    ? failure("unknown_employee", "There is no employee like that here.")
    : failure("storage", error.message);

const make = Effect.gen(function* () {
  const brain = yield* CompanyBrain.CompanyBrain;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const tasks = yield* ScheduledTaskService.ScheduledTaskService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const policy = yield* PolicyKernelService.PolicyKernelService;
  const notices = yield* ThreadNotices.ThreadNotices;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaceFiles = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const random = yield* SecureRandom.SecureRandom;
  // Reading a file, changing it and saving it back must not interleave with another change.
  const edits = yield* Semaphore.make(1);
  // Two devices opening the same employee must not start two chats.
  const chats = yield* Semaphore.make(1);

  const newCommandId = random.uuidV4().pipe(
    Effect.map((id) => CommandId.make(`team:${id}`)),
    Effect.orDie,
  );
  const storage = (message: string) => (cause: unknown) =>
    Effect.logWarning("t4.team-failed", { message, cause }).pipe(
      Effect.andThen(Effect.fail(failure("storage", message))),
    );
  /** The same, with the reason when it is one the owner can do something about. */
  const chatFailure = (message: string) => (cause: unknown) =>
    storage([message, userFacingDispatchErrorMessage(cause)].filter(Boolean).join(" "))(cause);

  const companyOf = Effect.fn("Team.companyOf")(function* (projectId: ProjectId) {
    const company = yield* resolveCompanyShell(projects, projectId).pipe(
      Effect.catch(storage("Could not read the company.")),
    );
    if (Option.isNone(company) || company.value.isCompany !== true) {
      return yield* failure(
        "not_a_company",
        "Only a company has a team. Make this project a company in Settings → Company first.",
      );
    }
    return company.value;
  });

  const readEmployee = (projectId: ProjectId, recordId: CompanyBrainRecordId) =>
    brain.readRecord({ projectId, collection: TEAM, recordId }).pipe(Effect.mapError(brainFailure));

  /**
   * Their chat, and the id the next one would get. Only the newest counts: one before it can belong
   * to someone who was let go and had the same name.
   */
  const findChat = Effect.fn("Team.findChat")(function* (
    projectId: ProjectId,
    employeeId: CompanyBrainRecordId,
  ) {
    let chat: OrchestrationV2ThreadShell | null = null;
    for (let generation = 1; generation <= MAX_CHAT_GENERATIONS; generation++) {
      const id = ThreadId.make(employeeChatId(projectId, employeeId, generation));
      const shell = yield* threads
        .getThreadShell(id)
        .pipe(Effect.catch(storage("Could not read the employee's chat.")));
      if (shell === null) return { chat, nextId: id };
      chat = shell.deletedAt === null ? shell : null;
    }
    return yield* failure("chat", "This employee's chat was replaced too often to start another.");
  });

  const dispatch = Effect.fn("Team.dispatch")(function* (
    command: (commandId: CommandId) => OrchestrationV2ServerCommand,
    message: string,
  ) {
    yield* threads.dispatch(command(yield* newCommandId)).pipe(Effect.catch(chatFailure(message)));
  });

  const startChat = Effect.fn("Team.startChat")(function* (input: {
    readonly company: OrchestrationProjectShell;
    readonly employee: CompanyBrainRecord;
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
    readonly worksOnCode: boolean;
    readonly hello: string;
    readonly author: TeamAuthor;
  }) {
    const { company, employee, threadId } = input;
    const { defaultRuntimeMode } = resolveProjectSettings(
      yield* settings.getSettings.pipe(Effect.catch(storage("Could not read the settings."))),
      company.id,
      company,
    ).settings;
    const commandId = yield* newCommandId;
    yield* launches
      .launch({
        commandId,
        threadId,
        projectId: company.id,
        title: employee.title,
        titleRenamed: true,
        modelSelection: input.modelSelection,
        runtimeMode: defaultRuntimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        ...(input.worksOnCode && company.codebaseProjectId != null
          ? { attachedCodebaseProjectId: company.codebaseProjectId }
          : {}),
        initialMessage: {
          messageId: MessageId.make(`${commandId}:hello`),
          text: input.hello,
          attachments: [],
        },
        ...input.author,
        bot: employee.id,
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("t4.team-chat-failed", { threadId, cause: error }).pipe(
            Effect.andThen(
              Effect.fail(
                failure(
                  "chat",
                  error._tag === "ThreadLaunchError"
                    ? `Could not start a chat with ${employee.title}. Check that the provider is signed in, then try again.`
                    : error.message,
                ),
              ),
            ),
          ),
        ),
      );
    // An employee with nothing to do for a week is still on the team.
    yield* dispatch(
      (id) => ({
        type: "thread.auto-settle.set",
        commandId: id,
        threadId,
        enabled: false,
      }),
      "Could not keep the chat on the list.",
    ).pipe(Effect.ignore);
  });

  const scheduleDuty = Effect.fn("Team.scheduleDuty")(function* (input: {
    readonly company: OrchestrationProjectShell;
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
    readonly duty: EmployeeDuty;
    readonly enabled: boolean;
    readonly author: TeamAuthor;
  }) {
    const { title, prompt, timeOfDay, weekdays } = input.duty;
    const { task } = yield* tasks
      .upsert({
        title,
        prompt,
        enabled: input.enabled,
        schedule: {
          type: "fixed_time",
          timeOfDay,
          ...(weekdays === undefined ? {} : { weekdays }),
        },
        projectId: input.company.id,
        threadId: input.threadId,
        // Beside the conversation, so a duty neither fills it up nor waits in its context.
        threadMode: "fresh_session",
        workspaceStrategy: { type: "root" },
        // Only seeds chats a task starts itself. In a chat it follows that chat's model.
        modelSelection: input.modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        ...input.author,
      })
      .pipe(
        Effect.mapError((error) =>
          failure("invalid_input", `Could not schedule "${title}": ${error.message}`),
        ),
      );
    return task;
  });

  const chatsHere = { projects, threads };

  /** All that starts by itself for them: their duties, and what they scheduled anywhere else. */
  const dutiesOf = Effect.fn("Team.dutiesOf")(
    function* (employee: EmployeeRef) {
      const { tasks: all } = yield* tasks.list();
      return yield* Effect.filter(
        all,
        Effect.fnUntraced(function* ({ threadId, createdFrom }) {
          for (const chat of [threadId, createdFrom?.threadId]) {
            if (chat == null) continue;
            if (isSameEmployee((yield* employeesBehind(chatsHere, chat))[0], employee)) return true;
          }
          return false;
        }),
      );
    },
    (effect) => effect.pipe(Effect.catch(storage("Could not read the employee's duties."))),
  );

  const setEnabled = (task: Pick<ScheduledTask, "id">, enabled: boolean) =>
    tasks
      .setEnabled({ id: task.id, enabled })
      .pipe(Effect.catch(storage("Could not change the employee's duties.")));

  const hire: Team["Service"]["hire"] = Effect.fn("Team.hire")(function* (input, author = OWNER) {
    const company = yield* companyOf(input.projectId);
    const projectId = company.id;
    const { collections } = yield* brain
      .listCollections(projectId)
      .pipe(Effect.mapError(brainFailure));
    if (!collections.some(({ id }) => id === TEAM)) {
      yield* brain
        .saveCollection({
          projectId,
          collection: TEAM,
          label: TEAM_LABEL,
          description: TEAM_DESCRIPTION,
        })
        .pipe(Effect.mapError(brainFailure));
    }
    const employee = yield* brain
      .saveRecord({
        projectId,
        collection: TEAM,
        title: input.name,
        set: {
          kind: "employee",
          role: input.role,
          provider: input.modelSelection.instanceId,
          model: input.modelSelection.model,
          ...(input.manager === true ? { [MANAGER_FIELD]: true } : {}),
        },
        body: writeEmployeeFile("", { job: input.job }),
      })
      .pipe(Effect.mapError(brainFailure));
    // Someone let go under the same name left their chat in the archive. This is a new person.
    const { nextId: threadId } = yield* findChat(projectId, employee.id);
    yield* startChat({
      company,
      employee,
      threadId,
      modelSelection: input.modelSelection,
      worksOnCode: input.worksOnCode === true,
      hello: `Welcome to the team! Your role here is ${input.role}. Say hello in two or three sentences: how you'll do this job, and the one thing you most need from me to start.`,
      author,
    }).pipe(
      // Someone hired without a chat would sit on the team and never answer.
      Effect.tapError(() =>
        brain
          .deleteRecord({ projectId, collection: TEAM, recordId: employee.id })
          .pipe(Effect.ignore),
      ),
    );
    const missingDuties: Array<string> = [];
    for (const duty of input.duties) {
      yield* scheduleDuty({
        company,
        threadId,
        modelSelection: input.modelSelection,
        duty,
        enabled: true,
        author,
      }).pipe(
        Effect.catch(({ message }) =>
          Effect.logWarning("t4.team-duty-failed", { threadId, message }).pipe(
            Effect.andThen(Effect.sync(() => missingDuties.push(duty.title))),
          ),
        ),
      );
    }
    return { employeeId: employee.id, threadId, missingDuties };
  }, Effect.uninterruptible);

  const openChat: Team["Service"]["openChat"] = Effect.fn("Team.openChat")(function* ({
    projectId,
    employeeId,
    modelSelection,
  }) {
    const company = yield* companyOf(projectId);
    const employee = yield* readEmployee(company.id, employeeId);
    return yield* chats.withPermit(
      Effect.gen(function* () {
        const { chat, nextId } = yield* findChat(company.id, employeeId);
        if (chat === null) {
          yield* startChat({
            company,
            employee,
            threadId: nextId,
            modelSelection,
            worksOnCode: false,
            hello:
              "From now on we talk here. Say hello in two or three sentences: what you're working on, and the one thing you most need from me.",
            author: OWNER,
          });
          return { threadId: nextId };
        }
        if (chat.archivedAt !== null) {
          yield* dispatch(
            (commandId) => ({ type: "thread.unarchive", commandId, threadId: chat.id }),
            "Could not take the chat out of the archive.",
          );
        }
        return { threadId: chat.id };
      }),
    );
  });

  const update: Team["Service"]["update"] = Effect.fn("Team.update")(function* (input) {
    const { id: projectId } = yield* companyOf(input.projectId);
    const saved = yield* edits.withPermit(
      Effect.gen(function* () {
        const employee = yield* readEmployee(projectId, input.employeeId);
        const { memory } = readEmployeeFile(employee.body);
        const changed = changeMemory(memory, input);
        if (changed._tag === "refused") {
          return yield* failure("invalid_input", changed.reason);
        }
        const set: Record<string, string | boolean> = {
          ...(input.role === undefined ? {} : { role: input.role }),
          ...(input.manager === true ? { [MANAGER_FIELD]: true } : {}),
        };
        const unset = input.manager === false ? [MANAGER_FIELD] : [];
        return yield* brain
          .saveRecord({
            projectId,
            collection: TEAM,
            recordId: input.employeeId,
            ...(input.name === undefined ? {} : { title: input.name }),
            ...(Object.keys(set).length === 0 ? {} : { set }),
            ...(unset.length === 0 ? {} : { unset }),
            body: writeEmployeeFile(employee.body, {
              memory: changed.memory,
              ...(input.job === undefined ? {} : { job: input.job }),
            }),
          })
          .pipe(Effect.mapError(brainFailure));
      }),
    );
    if (input.name !== undefined) {
      const { chat } = yield* findChat(projectId, input.employeeId);
      const title = input.name;
      if (chat !== null && chat.title !== title) {
        yield* dispatch(
          (commandId) => ({ type: "thread.metadata.update", commandId, threadId: chat.id, title }),
          "The name is saved, but the chat kept the old one.",
        );
      }
    }
    return saved;
  });

  const readState: Team["Service"]["readState"] = Effect.fn("Team.readState")(function* (input) {
    const company = yield* companyOf(input.projectId);
    yield* readEmployee(company.id, input.employeeId);
    const relativePath = employeeStatePath(input.employeeId);
    const file = yield* workspaceFiles
      .readFile({ cwd: company.workspaceRoot, relativePath, allowMissing: true })
      .pipe(Effect.catch(storage("Could not read the employee's working state.")));
    return { path: relativePath, contents: file.exists === false ? "" : file.contents };
  });

  const writeState: Team["Service"]["writeState"] = Effect.fn("Team.writeState")(function* (input) {
    const company = yield* companyOf(input.projectId);
    const relativePath = employeeStatePath(input.employeeId);
    return yield* edits.withPermit(
      Effect.gen(function* () {
        yield* readEmployee(company.id, input.employeeId);
        const { absolutePath } = yield* workspacePaths
          .resolveRelativePathWithinRoot({
            workspaceRoot: company.workspaceRoot,
            relativePath,
          })
          .pipe(Effect.catch(storage("Could not locate the employee's working state.")));
        const normalized = input.contents.replace(/\r\n/g, "\n");
        if (normalized.trim() === "") {
          yield* fileSystem.remove(absolutePath).pipe(
            Effect.catchIf(
              (error) => error.reason._tag === "NotFound",
              () => Effect.void,
            ),
            Effect.catch(storage("Could not clear the employee's working state.")),
          );
          return { path: relativePath, contents: "" };
        }
        const saved = `${normalized.trimEnd()}\n`;
        yield* fileSystem
          .makeDirectory(path.dirname(absolutePath), { recursive: true })
          .pipe(Effect.catch(storage("Could not save the employee's working state.")));
        yield* fileSystem
          .writeFileString(absolutePath, saved)
          .pipe(Effect.catch(storage("Could not save the employee's working state.")));
        return { path: relativePath, contents: saved };
      }),
    );
  });

  const addDuty: Team["Service"]["addDuty"] = Effect.fn("Team.addDuty")(function* ({
    projectId,
    employeeId,
    duty,
  }) {
    const company = yield* companyOf(projectId);
    const { chat } = yield* findChat(company.id, employeeId);
    if (chat === null) {
      return yield* failure("chat", "Open their chat first. Duties run there.");
    }
    yield* edits.withPermit(
      Effect.gen(function* () {
        const employee = yield* readEmployee(company.id, employeeId);
        const paused = pausedDuties(employee.fields);
        const task = yield* scheduleDuty({
          company,
          threadId: chat.id,
          modelSelection: chat.modelSelection,
          duty,
          enabled: paused === null,
          author: OWNER,
        });
        if (paused === null) return;
        yield* brain
          .saveRecord({
            projectId: company.id,
            collection: TEAM,
            recordId: employeeId,
            set: { [PAUSED_FIELD]: [...paused, task.id] },
          })
          .pipe(Effect.mapError(brainFailure));
      }),
    );
  });

  const setPaused: Team["Service"]["setPaused"] = Effect.fn("Team.setPaused")(function* ({
    projectId: anyProjectId,
    employeeId,
    paused,
  }) {
    const { id: projectId } = yield* companyOf(anyProjectId);
    yield* edits.withPermit(
      Effect.gen(function* () {
        const employee = yield* readEmployee(projectId, employeeId);
        const before = pausedDuties(employee.fields);
        const duties = yield* dutiesOf({ companyId: projectId, id: employeeId });
        const save = (change: {
          readonly set?: Record<string, Array<string>>;
          readonly unset?: Array<string>;
        }) =>
          brain
            .saveRecord({ projectId, collection: TEAM, recordId: employeeId, ...change })
            .pipe(Effect.mapError(brainFailure));
        if (paused) {
          const running = duties.filter(({ enabled }) => enabled);
          // Noted before they stop, so nothing is forgotten if this ends halfway.
          yield* save({
            set: {
              [PAUSED_FIELD]: [...new Set([...(before ?? []), ...running.map(({ id }) => id)])],
            },
          });
          yield* Effect.forEach(running, (task) => setEnabled(task, false), { discard: true });
          return;
        }
        if (before === null) return;
        yield* Effect.forEach(
          duties.filter(({ id, enabled }) => !enabled && before.includes(id)),
          // A reminder whose time went by during the pause cannot start again.
          (task) => setEnabled(task, true).pipe(Effect.ignore),
          { discard: true },
        );
        yield* save({ unset: [PAUSED_FIELD] });
      }),
    );
  }, Effect.uninterruptible);

  /** Ends what they handed to other chats, and waits for it: until then theirs cannot be archived. */
  const stopTasks = Effect.fn("Team.stopTasks")(function* (threadId: ThreadId, reason: string) {
    yield* threads.stopDelegatedTasks({ threadId, commandId: yield* newCommandId, reason });
    yield* threads.getThreadRecords(threadId, ["subagents"]).pipe(
      Effect.repeat({
        until: ({ subagents }) =>
          !subagents.some(
            ({ origin, status }) => origin === "app_owned" && isOrchestrationV2WorkActive(status),
          ),
        schedule: Schedule.spaced("250 millis"),
        times: 60,
      }),
    );
  });

  /**
   * Ends what they do in any other chat, such as an answer to a teammate or a job of its own. It
   * would go on without the limits it had, because those are taken away next.
   */
  const stopElsewhere = Effect.fn("Team.stopElsewhere")(function* (
    employee: EmployeeRef,
    reason: string,
  ) {
    const live = yield* threads.listProjectThreads({
      includeSubagents: true,
      liveCandidatesOnly: true,
    });
    for (const { id: threadId } of live) {
      const behind = yield* employeesBehind(chatsHere, threadId);
      if (!behind.some((one) => isSameEmployee(one, employee))) continue;
      const commandId = yield* newCommandId;
      yield* threads.dispatch({ type: "thread.stop", commandId, threadId, reason });
    }
  });

  /** What someone, or a chat that works for them, still asks for would go out after they left. */
  const withdrawRequests = Effect.fn("Team.withdrawRequests")(function* (
    employee: EmployeeRef,
    name: string,
  ) {
    const waiting = yield* policy.listDecisions({
      status: "pending",
      viewerRole: "owner",
      limit: PolicyKernelService.EVERY_DECISION,
    });
    for (const { id, sourceThreadId, summary, createdAt } of waiting) {
      const behind =
        sourceThreadId === null ? [] : yield* employeesBehind(chatsHere, sourceThreadId);
      if (sourceThreadId === null || !behind.some((one) => isSameEmployee(one, employee))) continue;
      yield* policy
        .resolveDecision({
          decisionId: id,
          resolution: "declined",
          decidedBy: "owner",
          decisionNote: `${name} was let go.`,
        })
        .pipe(Effect.catchTags({ DecisionNotPendingError: () => Effect.void }));
      yield* notices.post({
        threadId: sourceThreadId,
        key: id,
        at: DateTime.makeUnsafe(createdAt),
        title: "Declined",
        message: `Declined: ${summary}`,
        level: "info",
      });
    }
  });

  const letGo: Team["Service"]["letGo"] = Effect.fn("Team.letGo")(function* ({
    projectId: anyProjectId,
    employeeId,
  }) {
    const company = yield* companyOf(anyProjectId);
    const { id: projectId } = company;
    const employee = yield* readEmployee(projectId, employeeId);
    const person = { companyId: projectId, id: employeeId };
    const { chat } = yield* findChat(projectId, employeeId);
    const reason = `${employee.title} was let go.`;
    const notStopped = chatFailure(`Could not stop what ${employee.title} is working on.`);
    // First, because it is what can be refused, and then nothing else has changed yet.
    if (chat !== null && chat.archivedAt === null) {
      yield* stopTasks(chat.id, reason).pipe(Effect.catch(notStopped));
      yield* dispatch(
        (commandId) => ({ type: "thread.archive", commandId, threadId: chat.id }),
        `Could not archive the chat with ${employee.title}.`,
      );
    }
    yield* Effect.forEach(
      yield* dutiesOf(person),
      ({ id }) =>
        tasks
          .delete({ id })
          .pipe(Effect.catch(storage(`Could not end ${employee.title}'s duties.`))),
      { discard: true },
    );
    yield* stopElsewhere(person, reason).pipe(Effect.catch(notStopped));
    yield* withdrawRequests(person, employee.title).pipe(
      Effect.catch(storage(`Could not withdraw what ${employee.title} still asked for.`)),
    );
    // Limits are for the person, not for whoever gets the name next. The strictest rule wins, so
    // the loosest one leaves only the company's. Revoking would switch the service off instead.
    const place = employeePolicyPlace(projectId, employeeId);
    yield* policy.listPolicies().pipe(
      Effect.flatMap((rules) =>
        Effect.forEach(
          rules.filter(({ companyId }) => companyId === place),
          ({ id, scope, companyId, targetKind, targetId }) =>
            policy.setPolicy({ id, scope, companyId, targetKind, targetId, mode: "full-access" }),
          { discard: true },
        ),
      ),
      Effect.catch(storage(`Could not remove ${employee.title}'s limits.`)),
    );
    yield* edits.withPermit(
      Effect.gen(function* () {
        yield* brain
          .deleteRecord({ projectId, collection: TEAM, recordId: employeeId })
          .pipe(Effect.mapError(brainFailure));
        const resolved = yield* workspacePaths
          .resolveRelativePathWithinRoot({
            workspaceRoot: company.workspaceRoot,
            relativePath: employeeStatePath(employeeId),
          })
          .pipe(Effect.option);
        if (Option.isSome(resolved)) {
          yield* fileSystem.remove(resolved.value.absolutePath).pipe(Effect.ignore);
        }
      }),
    );
  }, Effect.uninterruptible);

  return Team.of({
    hire,
    openChat,
    findChat: Effect.fn("Team.chatOf")(function* ({ projectId, employeeId }) {
      return (yield* findChat((yield* companyOf(projectId)).id, employeeId)).chat;
    }),
    update,
    readState,
    writeState,
    addDuty,
    setPaused,
    letGo,
  });
});

export const layer = Layer.effect(Team, make);
