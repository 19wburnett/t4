import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DecisionResolution } from "@t3tools/contracts/decisionQueue";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AgentBridgeHub from "@t3tools/provider-agent-bridge/server/AgentBridgeHub";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import { makeCompanies } from "../muse/MuseCompanies.ts";
import * as MuseReviews from "./MuseReviews.ts";
import * as DecisionQueueStore from "./policy/DecisionQueueStore.ts";
import * as PolicyKernelService from "./policy/PolicyKernelService.ts";
import * as ThreadNotices from "./ThreadNotices.ts";

const projectId = ProjectId.make("oak-homes");
const threadId = ThreadId.make("employee:oak-homes:sam");

const layerPolicy = PolicyKernelService.layer.pipe(
  Layer.provide(DecisionQueueStore.layer),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provideMerge(NodeCrypto.layer),
);

/** Muse's real company access and T4's real requests. Only the chat is a list of notices. */
const start = Effect.gen(function* () {
  const notices: Array<ThreadNotices.ThreadNotice> = [];
  const companies = yield* makeCompanies("personal", [], () => Effect.void);
  yield* companies.change({
    _tag: "configure",
    projectId,
    mode: "review",
    files: false,
    revision: "",
  });
  const reviews = yield* MuseReviews.MuseReviews.pipe(
    Effect.provide(
      MuseReviews.layer.pipe(
        Layer.provide(
          Layer.succeed(
            AgentBridgeHub.AgentBridgeHub,
            AgentBridgeHub.AgentBridgeHub.of({
              direct: {
                instanceId: ProviderInstanceId.make("museBot"),
                projectId: "personal",
                companies,
                request: () => Effect.die("not used"),
              },
            } as unknown as AgentBridgeHub.AgentBridgeHub["Service"]),
          ),
        ),
        Layer.provide(
          Layer.succeed(ThreadNotices.ThreadNotices, {
            post: (notice) => Effect.sync(() => void notices.push(notice)),
            isAsking: () => Effect.succeed(false),
          }),
        ),
      ),
    ),
  );
  const policy = yield* PolicyKernelService.PolicyKernelService;
  const pending = policy.listDecisions({ status: "pending", viewerRole: "owner" });
  return { companies, reviews, policy, notices, pending };
});

describe("MuseReviews", () => {
  it.effect.each<[DecisionResolution, string, string]>([
    ["approved", "Three suppliers fit.", "You shared Muse's answer."],
    ["declined", "The owner withheld the Muse reply.", "Muse's answer was not shared."],
  ])("asks in the waiting chat, and an answer that is %s ends there", ([resolution, end, note]) =>
    Effect.gen(function* () {
      const { companies, reviews, policy, notices, pending } = yield* start;
      const answer = yield* companies
        .run(threadId, { projectId, title: "Suppliers", attachments: [] }, () =>
          Effect.succeed("Three suppliers fit."),
        )
        .pipe(Effect.catch(Effect.succeed), Effect.forkChild({ startImmediately: true }));
      const [decision] = yield* pending.pipe(
        Effect.repeat({ until: (decisions) => decisions.length > 0 }),
      );
      expect(decision).toMatchObject({
        sourceThreadId: threadId,
        privateContent: "Three suppliers fit.",
      });
      // Agents that look the request up do not get to read what is still private.
      expect(
        (yield* policy.listDecisions({ status: "pending" }))[0]?.privateContent,
      ).toBeUndefined();
      expect(notices).toMatchObject([
        { threadId, action: { _tag: "decide", decisionId: decision!.id } },
      ]);

      yield* policy
        .resolveDecision({ decisionId: decision!.id, resolution, decidedBy: "owner" })
        .pipe(Effect.flatMap(reviews.settle));
      expect(yield* Fiber.join(answer)).toBe(end);
      expect(notices.at(-1)).toMatchObject({ key: decision!.id, message: note });
      expect(yield* pending).toEqual([]);
    }).pipe(Effect.provide(layerPolicy), Effect.scoped),
  );

  it.effect("closes requests whose answer a restart lost, and says so", () =>
    Effect.gen(function* () {
      const first = yield* start;
      yield* first.companies
        .run(threadId, { projectId, title: "Suppliers", attachments: [] }, () =>
          Effect.succeed("Three suppliers fit."),
        )
        .pipe(Effect.catch(Effect.succeed), Effect.forkDetach({ startImmediately: true }));
      const [decision] = yield* first.pending.pipe(
        Effect.repeat({ until: (decisions) => decisions.length > 0 }),
      );
      const second = yield* start;
      expect(yield* second.pending).toEqual([]);
      expect(second.notices).toMatchObject([{ message: expect.stringContaining("Ask again") }]);
      const error = yield* Effect.flip(second.reviews.settle({ ...decision!, status: "approved" }));
      expect(error.message).toContain("no longer there");
      expect(second.notices.at(-1)).toMatchObject({ key: decision!.id, title: "Not shared" });
    }).pipe(Effect.provide(layerPolicy), Effect.scoped),
  );
});
