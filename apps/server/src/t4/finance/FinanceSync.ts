import { CompanyBrainCollectionId, type CompanyBrainFields } from "@t3tools/contracts/companyBrain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as CompanyBrain from "../../companyBrain/CompanyBrain.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { forkParked } from "../../serverActivation.ts";
import * as Providers from "./providers.ts";
import { readMcp } from "./financeMcp.ts";

const collection = CompanyBrainCollectionId.make("performance");
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Providers.Config));
const encode = Schema.encodeEffect(Schema.fromJsonString(Providers.Config));
const call = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => "Billing request failed" });
const request: Providers.Request = async (url, options) => {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Provider adapters take an injectable Fetch transport with redirects disabled.
  const response = await globalThis.fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error("Finance request failed");
  return response.text();
};

export function periods(now: DateTime.Utc) {
  const start = DateTime.startOf(now, "month");
  const day = (time: DateTime.Utc) => DateTime.formatIso(time).slice(0, 10);
  return [start, DateTime.subtract(start, { months: 1 })].map((first) => {
    const end = DateTime.add(first, { months: 1 });
    return { start: day(first), end: day(end), lastDay: day(DateTime.subtract(end, { days: 1 })) };
  });
}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const brain = yield* CompanyBrain.CompanyBrain;
  const projects = yield* ProjectService.ProjectService;
  const runner = yield* ProcessRunner.ProcessRunner;
  const command = Effect.fn("FinanceSync.command")(function* (command: string, args: string[]) {
    const output = yield* runner.run({
      command,
      args,
      timeout: "45 seconds",
      maxOutputBytes: 1024 * 1024,
    });
    if (output.code !== 0) return yield* Effect.fail("Billing CLI unavailable");
    return output.stdout.trim();
  });
  const read = Effect.fn("FinanceSync.read")(function* () {
    const bytes = yield* secrets.get("finance");
    return Option.isSome(bytes) ? new TextDecoder().decode(bytes.value) : null;
  });
  return Effect.fn("FinanceSync.refresh")(function* () {
    const saved = yield* read();
    if (saved === null) return;
    let expected = saved;
    const config = yield* decode(saved);
    const { projectId, quickbooks, stripe, mercury, aws, googleCloud, supabase } = config;
    const stripeAccount = config.stripeConnector?.account ?? config.stripeMcpAccount;
    const mercuryOrganization =
      config.mercuryConnector?.organization ?? config.mercuryMcpOrganization;
    if (
      (stripe && stripeAccount) ||
      (mercury && mercuryOrganization) ||
      (config.stripeConnector && config.stripeMcpAccount) ||
      (config.mercuryConnector && config.mercuryMcpOrganization)
    )
      return yield* Effect.fail("Conflicting financial sources");
    if (config.vercel && config.vercelProject)
      return yield* Effect.fail("Conflicting Vercel scopes");
    const vercel = config.vercelProject ?? config.vercel;
    const project = yield* projects.getShell(projectId);
    if (
      Option.isNone(project) ||
      !project.value.isCompany ||
      project.value.archivedAt ||
      (project.value.companyProjectId != null && project.value.companyProjectId !== projectId)
    )
      return yield* Effect.fail("Unknown company");
    const now = yield* DateTime.now;
    const refreshedAt = DateTime.formatIso(now);
    const connect = Effect.fn("FinanceSync.connect")(function* (
      account: NonNullable<Providers.Config["quickbooks"]>,
    ) {
      const tokens = yield* call(() => Providers.renew(request, account));
      if (tokens.refresh !== account.refreshToken) {
        if ((yield* read()) !== saved) return yield* Effect.fail("Configuration changed");
        const updated = { ...config, quickbooks: { ...account, refreshToken: tokens.refresh } };
        const next = yield* encode(updated);
        yield* secrets.set("finance", new TextEncoder().encode(next));
        expected = next;
      }
      return tokens.access;
    });
    const token = quickbooks
      ? yield* connect(quickbooks).pipe(Effect.option)
      : Option.none<string>();
    for (const period of periods(now)) {
      const month = period.start.slice(0, 7);
      const sources: Record<string, CompanyBrainFields> = {};
      const unavailable: string[] = [];
      const collect = Effect.fn("FinanceSync.collect")(function* <E, R>(
        name: string,
        action: Effect.Effect<Record<string, number>, E, R>,
      ) {
        const result = yield* action.pipe(Effect.option);
        if (Option.isSome(result)) sources[name] = result.value;
        else {
          unavailable.push(name);
          yield* Effect.logWarning("t4.finance.unavailable", {
            projectId,
            month,
            provider: name,
          });
        }
      });
      if (quickbooks)
        yield* collect(
          "QuickBooks",
          Option.isSome(token)
            ? call(() => Providers.quickbooks(request, period, quickbooks.realmId, token.value))
            : Effect.fail("Authorization failed"),
        );
      if (stripeAccount)
        yield* collect(
          "Stripe",
          readMcp(projectId, "stripe", stripeAccount, period, config.stripeConnector?.id),
        );
      if (mercuryOrganization)
        yield* collect(
          "Mercury",
          readMcp(projectId, "mercury", mercuryOrganization, period, config.mercuryConnector?.id),
        );
      if (stripe)
        yield* collect(
          "Stripe",
          call(() => Providers.stripe(request, period, stripe)),
        );
      if (mercury)
        yield* collect(
          "Mercury",
          call(() => Providers.mercury(request, period, mercury)),
        );
      if (vercel)
        yield* collect(
          "Vercel",
          call(() => Providers.vercel(request, period, vercel)),
        );
      if (supabase)
        yield* collect(
          "Supabase",
          call(() => Providers.supabase(request, period, supabase)),
        );
      if (aws)
        yield* collect(
          "AWS",
          command("aws", [
            "ce",
            "get-cost-and-usage",
            "--profile",
            aws.profile,
            "--region",
            "us-east-1",
            "--time-period",
            `Start=${period.start},End=${period.end}`,
            "--granularity",
            "MONTHLY",
            "--metrics",
            "UnblendedCost",
            "--output",
            "json",
            "--no-cli-pager",
          ]).pipe(
            Effect.flatMap((raw) =>
              Effect.try({ try: () => Providers.awsCost(raw), catch: () => "Invalid AWS cost" }),
            ),
          ),
        );
      if (googleCloud)
        yield* collect(
          "Google Cloud",
          command("gcloud", ["auth", "print-access-token", "--quiet"]).pipe(
            Effect.flatMap((access) =>
              call(() => Providers.googleCost(request, googleCloud, period, access)),
            ),
          ),
        );
      if (!Object.keys(sources).length && unavailable.length === 0) return;
      const list = yield* brain.listRecords({ projectId, collection }).pipe(
        Effect.catchIf(
          (error) => error.reason === "unknown_collection",
          () => Effect.succeed(null),
        ),
      );
      const matches = list?.records.filter((row) => row.fields.month === month) ?? [];
      if (list?.truncated || list?.malformed.length || matches.length > 1) {
        yield* Effect.logWarning("t4.finance.ambiguous-month", { projectId, month });
        continue;
      }
      const previous = matches[0];
      // Keep manual numbers, review counts and notes intact. A failed read must never become $0.
      const set: CompanyBrainFields = { month, finance: { refreshedAt, sources, unavailable } };
      if ((yield* read()) !== expected) return yield* Effect.fail("Configuration changed");
      yield* brain.saveRecord({
        projectId,
        collection,
        ...(previous ? { recordId: previous.id } : { title: month }),
        set,
      });
    }
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const refresh = yield* make;
    yield* forkParked(
      refresh().pipe(
        Effect.catchCause(() => Effect.logWarning("t4.finance.sync-failed")),
        Effect.repeat(Schedule.spaced("6 hours")),
      ),
    );
  }),
).pipe(Layer.provide(ProcessRunner.layer));
