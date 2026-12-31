import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ThreadNotices from "../ThreadNotices.ts";
import * as Team from "./Team.ts";
import * as TeamWork from "./TeamWork.ts";
import type { EmployeeRef } from "./whoseWork.ts";

const HALF_HOUR_MS = 30 * 60_000;
const SEEN_LIMIT = 1_000;
const LONGEST_REST_MS = 4 * 60 * 60_000;

/** Who stands in first. Those with a plan of their own come before those that pass on to others. */
const BEST_FIRST = ["claudeAgent", "codex", "antigravity", "cursor", "githubCopilot", "muse"];

const rankOf = ({ driver }: ServerProvider) => {
  const rank = BEST_FIRST.indexOf(driver);
  return rank === -1 ? BEST_FIRST.length : rank;
};

/** The model a provider starts new chats on. */
const modelOf = ({ models }: ServerProvider) =>
  (
    models.find(({ isDefault }) => isDefault === true) ??
    models.find(({ isLegacy, isCustom }) => isLegacy !== true && !isCustom) ??
    models[0]
  )?.slug;

const sameModel = (one: ModelSelection, other: ModelSelection) =>
  one.instanceId === other.instanceId && one.model === other.model;

/**
 * Finds a provider that can work when an employee's own cannot, and moves them back later. What a
 * provider reports about its plan is not enough: a gateway in front of it reports nothing, so a
 * run that failed counts too.
 */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const notices = yield* ThreadNotices.ThreadNotices;
  const work = yield* TeamWork.TeamWork;
  const random = yield* SecureRandom.SecureRandom;
  /** Until when a provider rests, for everyone or for one employee whose runs fail there. */
  const resting = new Map<
    string,
    { readonly until: number; readonly strikes: number; readonly since: number }
  >();
  /** What somebody chose for an employee although it rests. It counts until it fails again. */
  const chosenAnyway = new Map<string, ModelSelection>();
  const seen = new Set<string>();

  const ofOne = (instanceId: string, { companyId, id }: EmployeeRef) =>
    JSON.stringify([instanceId, companyId, id]);

  const isChosenAnyway = (selection: ModelSelection, employee: EmployeeRef) => {
    const chosen = chosenAnyway.get(ofOne("", employee));
    return chosen !== undefined && sameModel(chosen, selection);
  };

  /** Learns from how the last run in a chat ended. */
  const note = Effect.fn("StandIns.note")(function* (
    employee: EmployeeRef,
    chat: OrchestrationV2ThreadShell | null,
  ) {
    const endedAt = chat?.latestRunCompletedAt;
    if (chat === null || chat.latestRunId === null || endedAt == null) return;
    const key = `${chat.latestRunId}:${chat.status}`;
    if (seen.has(key)) return;
    if (seen.size >= SEEN_LIMIT) seen.clear();
    seen.add(key);
    // The chat may have moved to another model since that run.
    const { runs } = yield* threads.getThreadRecords(chat.id, ["runs"], {
      runIds: [chat.latestRunId],
    });
    const selection = (runs[0] ?? chat).modelSelection;
    const { instanceId } = selection;
    const keys = [instanceId, ofOne(instanceId, employee)];
    if (chat.status === "completed") {
      const startedAt = runs[0]?.startedAt ?? endedAt;
      // One that began before the failure says nothing about now.
      for (const one of keys) {
        const rest = resting.get(one);
        if (rest !== undefined && DateTime.toEpochMillis(startedAt) >= rest.since) {
          resting.delete(one);
        }
      }
      return;
    }
    if (chat.status !== "failed") return;
    if (isChosenAnyway(selection, employee)) chosenAnyway.delete(ofOne("", employee));
    // A limit is everybody's. Anything else may only be about this chat.
    const place = chat.lastErrorClass === "usage_limit" ? keys[0]! : keys[1]!;
    const strikes = (resting.get(place)?.strikes ?? 0) + 1;
    const reset = chat.usageLimitResetAt == null ? Number.NaN : Date.parse(chat.usageLimitResetAt);
    const rest = Math.min(HALF_HOUR_MS * 2 ** (strikes - 1), LONGEST_REST_MS);
    const until = Number.isFinite(reset) ? reset : DateTime.toEpochMillis(endedAt) + rest;
    resting.set(place, {
      until: Math.max(until, resting.get(place)?.until ?? 0),
      strikes,
      since: DateTime.toEpochMillis(endedAt),
    });
  });

  const canWork = (
    provider: ServerProvider | undefined,
    { instanceId, model }: ModelSelection,
    employee: EmployeeRef,
    now: number,
    atPercent: number,
  ) =>
    // Their rounds still go to another model then: nobody chose this one for those.
    (atPercent >= 100 && isChosenAnyway({ instanceId, model }, employee)) ||
    (![instanceId, ofOne(instanceId, employee)].some(
      (key) => (resting.get(key)?.until ?? 0) > now,
    ) &&
      (provider === undefined ||
        (provider.enabled &&
          provider.installed &&
          provider.availability !== "unavailable" &&
          provider.status !== "error" &&
          provider.auth.status !== "unauthenticated" &&
          exhaustedUsageWindow(provider, now, model, atPercent) === undefined)));

  /**
   * What an employee can work on now: their own model if it can, else the first that can. Null
   * when nobody can.
   */
  const choose = Effect.fn("StandIns.choose")(function* (
    employee: EmployeeRef,
    own: ModelSelection,
    options: {
      /** How much of a plan may be used before it is left alone. */
      readonly atPercent?: number;
      /** For a second opinion, a model of another kind comes first. */
      readonly another?: boolean;
    } = {},
  ) {
    const { atPercent = 100, another = false } = options;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const providers = yield* registry.getProviders;
    const current = providers.find(({ instanceId }) => instanceId === own.instanceId);
    const ownWorks = canWork(current, own, employee, now, atPercent);
    if (ownWorks && !another) return own;
    for (const provider of providers.toSorted((one, other) => rankOf(one) - rankOf(other))) {
      const model = modelOf(provider);
      if (
        model === undefined ||
        provider.instanceId === own.instanceId ||
        // Hosted agents have no tools to keep a list with.
        provider.driver === "agentBridge" ||
        (another && provider.driver === current?.driver)
      ) {
        continue;
      }
      const selection = { instanceId: provider.instanceId, model };
      if (
        canWork(provider, selection, employee, now, atPercent) &&
        (yield* threads.isProviderInstanceEnabledForProject({
          projectId: employee.companyId,
          instanceId: provider.instanceId,
        }))
      ) {
        return selection;
      }
    }
    return ownWorks ? own : null;
  });

  /**
   * Moves an employee's chat to a stand-in while their own provider cannot work, and back once it
   * can. Everything they do follows that chat's model. Says whether anyone can work for them.
   */
  const settle = Effect.fn("StandIns.settle")(function* (
    employee: EmployeeRef,
    { chat, work: workChat }: Team.EmployeeDesk,
  ) {
    if (chat === null) return false;
    yield* note(employee, chat);
    yield* note(employee, workChat);
    const provider = (yield* registry.getProviders).find(
      ({ instanceId }) => instanceId === chat.modelSelection.instanceId,
    );
    if (provider?.driver === "agentBridge") return true;
    const known = yield* work.standIn(employee);
    // Somebody chose another model since, and that is theirs now.
    const moved = known !== null && sameModel(chat.modelSelection, known.standIn) ? known : null;
    if (known !== null && moved === null) {
      yield* work.setStandIn(employee, null);
      chosenAnyway.set(ofOne("", employee), chat.modelSelection);
    }
    const own = moved?.own ?? chat.modelSelection;
    const chosen = yield* choose(employee, own);
    if (chosen === null) return false;
    if (sameModel(chosen, chat.modelSelection)) return true;
    if (sameModel(chosen, own)) yield* work.setStandIn(employee, null);
    else yield* work.setStandIn(employee, { own, standIn: chosen });
    yield* threads.dispatch({
      type: "thread.model-selection.set",
      commandId: CommandId.make(`team:${yield* random.uuidV4().pipe(Effect.orDie)}`),
      threadId: chat.id,
      modelSelection: chosen,
    });
    if (sameModel(chosen, own)) return true;
    const providers = yield* registry.getProviders;
    const nameOf = (instanceId: string) =>
      providers.find((one) => one.instanceId === instanceId)?.displayName ?? instanceId;
    yield* notices.post({
      threadId: chat.id,
      key: "stand-in",
      title: "Another model stands in",
      message: `${nameOf(own.instanceId)} cannot work right now, so ${nameOf(chosen.instanceId)} (${chosen.model}) takes over until it can.`,
      level: "info",
    });
    return true;
  });

  return { choose, settle };
});
