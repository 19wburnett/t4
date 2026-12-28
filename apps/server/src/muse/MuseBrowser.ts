// oxlint-disable-next-line effecttsgo/node-builtin-import -- Browser automation stores per-thread bindings outside the server database.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Map opaque thread ids to safe filenames.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DirectTask } from "@t3tools/provider-agent-bridge/server/AgentBridgeHub";
import { resolveNodeExecutable } from "@t3tools/shared/nodeRuntime";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { readGraphicalSessionEnv } from "../process/externalLauncher.ts";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { BrowserContext, Page } from "playwright-core";

import { loadMuseAttachments, MuseAttachmentError } from "./MuseAttachments.ts";

// Playwright needs its files on disk. createRequire also resolves it from a Node SEA executable.
const requirePlaywright = NodeModule.createRequire(import.meta.url);
const loadPlaywright = () =>
  requirePlaywright("playwright-core") as typeof import("playwright-core");

const signInHint = "Open Settings → Providers → Muse and sign in on the host.";
const loginFailed =
  "Could not verify the saved T4 Personal connector in Muse. Keep its setup chat and use the same account. " +
  signInHint;

export function museLaunchFailure(cause: unknown) {
  const message = cause instanceof Error ? cause.message : "";
  if (
    /ProcessSingleton|SingletonLock|profile (?:is )?in use|user data directory is already in use/i.test(
      message,
    )
  )
    return "The dedicated Muse profile is in use. Close its sign-in window before sending.";
  if (/executable doesn't exist|executable not found|browser install/i.test(message))
    return "The Muse browser is missing. Check the host's network and disk space. " + signInHint;
  if (/No usable sandbox|Running as root without --no-sandbox/i.test(message))
    return "The host cannot start Chromium’s sandbox. Check the host’s sandbox permissions.";
  if (/missing x server|cannot open display|failed to connect to wayland/i.test(message))
    return "Sign in to the graphical desktop on the T4 host before opening Muse.";
  return "Could not start the dedicated Muse browser. " + signInHint;
}

const threadUrl = /^https:\/\/muse\.ai\/thread\/[a-f0-9-]{36}$/;
const Binding = Schema.fromJsonString(
  Schema.Struct({
    url: Schema.String.check(Schema.isPattern(threadUrl)),
  }),
);
const isMuseAttachmentError = Schema.is(MuseAttachmentError);
const decodeBinding = Schema.decodeSync(Binding);
const encodeBinding = Schema.encodeSync(Binding);

const APPROVE_BUTTON_RE =
  /^(approve|allow|allow once|allow always|allow for (this )?session|confirm|accept|yes,?\s*allow|yes)$/i;
const DECLINE_BUTTON_RE =
  /^(deny|reject|decline|don'?t allow|do not allow|cancel|block|disallow|no)$/i;
const APPROVAL_POLL_INTERVAL = "1500 millis";
const APPROVAL_ACCEPT_ATTR = "data-t4-muse-approval-accept";
const APPROVAL_DECLINE_ATTR = "data-t4-muse-approval-decline";

export function isMuseApproveButtonLabel(label: string): boolean {
  return APPROVE_BUTTON_RE.test(label.trim().replace(/\s+/g, " "));
}

export function isMuseDeclineButtonLabel(label: string): boolean {
  return DECLINE_BUTTON_RE.test(label.trim().replace(/\s+/g, " "));
}

export function summarizeMuseApprovalPrompt(input: {
  readonly lines: ReadonlyArray<string>;
  readonly acceptLabel: string;
  readonly declineLabel: string;
}): { readonly action: string; readonly reason: string | undefined } {
  const buttonLabels = new Set([
    input.acceptLabel.trim().toLowerCase(),
    input.declineLabel.trim().toLowerCase(),
  ]);
  const cleaned = input.lines
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line.length > 0 && !buttonLabels.has(line.toLowerCase()));
  const first = cleaned[0] ?? "Approve Muse action";
  const rest = cleaned.slice(1).join("\n");
  return {
    action: first.slice(0, 240),
    reason: rest.length > 0 ? rest.slice(0, 500) : undefined,
  };
}

interface BrowserElement {
  readonly disabled?: boolean;
  readonly innerText?: string;
  readonly textContent: string | null;
  readonly parentElement: BrowserElement | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getBoundingClientRect(): { readonly width: number; readonly height: number };
  closest(selector: string): BrowserElement | null;
  contains(other: BrowserElement): boolean;
  querySelectorAll(selector: string): Iterable<BrowserElement>;
}

interface BrowserDocument {
  querySelector(selector: string): BrowserElement | null;
  querySelectorAll(selector: string): Iterable<BrowserElement>;
}

interface BrowserGlobal {
  readonly document: BrowserDocument;
  getComputedStyle(el: BrowserElement): {
    readonly display: string;
    readonly visibility: string;
    readonly opacity: string;
  };
}

interface DetectedMuseApproval {
  readonly token: string;
  readonly signature: string;
  readonly action: string;
  readonly reason: string | undefined;
}

async function detectMuseApprovalPrompt(
  page: Page,
  expectedUrl: string,
): Promise<DetectedMuseApproval | null> {
  if (page.url() !== expectedUrl) return null;
  const token = NodeCrypto.randomUUID();
  const found = await page
    .evaluate(
      ({ token, acceptAttr, declineAttr }) => {
        const browser = globalThis as unknown as BrowserGlobal;
        const doc = browser.document;
        const approveRe =
          /^(approve|allow|allow once|allow always|allow for (this )?session|confirm|accept|yes,?\s*allow|yes)$/i;
        const declineRe =
          /^(deny|reject|decline|don'?t allow|do not allow|cancel|block|disallow|no)$/i;

        const isVisible = (el: BrowserElement): boolean => {
          const style = browser.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        const isDisabled = (el: BrowserElement): boolean =>
          el.disabled === true || el.getAttribute("aria-disabled") === "true";

        const labelOf = (el: BrowserElement): string =>
          (el.innerText || el.getAttribute("aria-label") || el.textContent || "")
            .trim()
            .replace(/\s+/g, " ");

        const composerInput = doc.querySelector('textarea[aria-label="Message"]');
        const composerRoot =
          composerInput?.closest("form") ?? composerInput?.parentElement?.parentElement;

        const scopes: BrowserElement[] = [
          ...Array.from(doc.querySelectorAll('[aria-modal="true"]')),
          ...Array.from(doc.querySelectorAll('[aria-label="Chat messages"]')),
        ];

        for (const scope of scopes) {
          if (!isVisible(scope)) continue;
          const buttons = Array.from(scope.querySelectorAll('button, [role="button"]')).filter(
            (btn) =>
              isVisible(btn) &&
              !isDisabled(btn) &&
              !(composerRoot !== null && composerRoot !== undefined && composerRoot.contains(btn)),
          );
          const accepts = buttons.filter((btn) => approveRe.test(labelOf(btn)));
          const declines = buttons.filter((btn) => declineRe.test(labelOf(btn)));
          if (accepts.length === 0 || declines.length === 0) continue;

          // Pick the deepest shared container (typically the approval card or modal) for the latest pair.
          let best: {
            accept: BrowserElement;
            decline: BrowserElement;
            container: BrowserElement;
            depth: number;
          } | null = null;
          for (const accept of accepts.slice().reverse()) {
            for (const decline of declines.slice().reverse()) {
              let ancestor: BrowserElement | null = accept.parentElement;
              let depth = 0;
              while (ancestor && ancestor !== scope.parentElement) {
                if (ancestor.contains(decline)) {
                  if (!best || depth < best.depth) {
                    best = { accept, decline, container: ancestor, depth };
                  }
                  break;
                }
                ancestor = ancestor.parentElement;
                depth += 1;
              }
            }
          }
          if (!best) continue;

          // Clear previous markers and tag the exact pair for Playwright to click safely.
          for (const prev of doc.querySelectorAll(`[${acceptAttr}]`)) {
            prev.removeAttribute(acceptAttr);
          }
          for (const prev of doc.querySelectorAll(`[${declineAttr}]`)) {
            prev.removeAttribute(declineAttr);
          }
          best.accept.setAttribute(acceptAttr, token);
          best.decline.setAttribute(declineAttr, token);

          const acceptLabel = labelOf(best.accept);
          const declineLabel = labelOf(best.decline);
          const rawText = best.container.innerText || best.container.textContent || "";
          const lines = rawText
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
          return {
            acceptLabel,
            declineLabel,
            lines,
          };
        }
        return null;
      },
      {
        token,
        acceptAttr: APPROVAL_ACCEPT_ATTR,
        declineAttr: APPROVAL_DECLINE_ATTR,
      },
    )
    .catch(() => null);

  if (!found) return null;
  const summary = summarizeMuseApprovalPrompt(found);
  return {
    token,
    signature: `${summary.action}\n${summary.reason ?? ""}`,
    action: summary.action,
    reason: summary.reason,
  };
}

async function isMuseApprovalStillVisible(
  page: Page,
  expectedUrl: string,
  token: string,
): Promise<boolean> {
  if (page.url() !== expectedUrl) return false;
  return page
    .locator(`[${APPROVAL_ACCEPT_ATTR}="${token}"]`)
    .first()
    .isVisible()
    .catch(() => false);
}

const watchMuseApprovals = Effect.fn("MuseBrowser.watchApprovals")(function* (input: {
  readonly page: Page;
  readonly expectedUrl: string;
  readonly requestApproval: NonNullable<DirectTask["requestApproval"]>;
  readonly notice?: DirectTask["notice"];
}) {
  let lastHandledSignature: string | null = null;
  while (true) {
    yield* Effect.sleep(APPROVAL_POLL_INTERVAL);
    const detected = yield* Effect.tryPromise({
      try: () => detectMuseApprovalPrompt(input.page, input.expectedUrl),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));

    if (!detected) {
      lastHandledSignature = null;
      continue;
    }
    if (detected.signature === lastHandledSignature) continue;

    const handle = yield* input.requestApproval({
      action: detected.action,
      reason: detected.reason,
    });

    const waitForExternalClear: Effect.Effect<"cleared"> = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(APPROVAL_POLL_INTERVAL);
        const stillVisible = yield* Effect.tryPromise({
          try: () => isMuseApprovalStillVisible(input.page, input.expectedUrl, detected.token),
          catch: () => false,
        }).pipe(Effect.orElseSucceed(() => false));
        if (!stillVisible) return "cleared" as const;
      }
    });

    const outcome = yield* Effect.raceFirst(
      handle.decision.pipe(Effect.map((result) => ({ _tag: "decided" as const, result }))),
      waitForExternalClear.pipe(Effect.map(() => ({ _tag: "cleared" as const }))),
    );

    if (outcome._tag === "cleared") {
      yield* handle.cancel;
      lastHandledSignature = null;
      continue;
    }

    const attr =
      outcome.result.decision === "accept" ? APPROVAL_ACCEPT_ATTR : APPROVAL_DECLINE_ATTR;
    const clicked = yield* Effect.tryPromise({
      try: async () => {
        if (input.page.url() !== input.expectedUrl) return false;
        const button = input.page.locator(`[${attr}="${detected.token}"]`).first();
        if (!(await button.isVisible())) return false;
        await button.click({ timeout: 5000 });
        return true;
      },
      catch: () => false,
    }).pipe(Effect.orElseSucceed(() => false));

    lastHandledSignature = detected.signature;
    if (input.notice) {
      if (clicked) {
        yield* input.notice(
          outcome.result.decision === "accept" ? "Approved in Muse." : "Declined in Muse.",
          "info",
        );
      } else {
        yield* input.notice(
          "Could not click the approval button in Muse. Check Muse to confirm.",
          "warning",
        );
      }
    }
  }
});

export const makeSender = Effect.fn("MuseBrowser.makeSender")(function* (config: {
  directory: string;
  attachmentsDir: string;
  setupChat: string;
  connector: string;
  loadPlaywright?: () => typeof import("playwright-core");
}) {
  const path = yield* Path.Path;
  const profile = path.join(config.directory, "profile");
  const bindings = path.join(config.directory, "bindings");
  const lock = yield* Semaphore.make(1);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const env = yield* HostProcess.Environment;
  const ensureBrowser = Effect.gen(function* () {
    if (config.loadPlaywright || current) return;
    const executable = yield* Effect.try({
      try: () => loadPlaywright().chromium.executablePath(),
      catch: museLaunchFailure,
    });
    if (yield* fs.exists(executable).pipe(Effect.orElseSucceed(() => false))) return;
    const node = yield* resolveNodeExecutable("Muse browser setup").pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError((error) => error.message),
    );
    // The bundled server cannot fork Playwright's downloader as Node. Keep other clients' browser versions.
    const cli = path.join(
      path.dirname(requirePlaywright.resolve("playwright-core/package.json")),
      "cli.js",
    );
    const failed =
      "Could not install Chromium for Muse. Check the T4 host’s network connection and disk space.";
    const code = yield* spawner
      .exitCode(
        ChildProcess.make(node, [cli, "install", "--no-shell", "chromium"], {
          env: { ...env, PLAYWRIGHT_SKIP_BROWSER_GC: "1", ELECTRON_RUN_AS_NODE: "1" },
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.timeout("3 minutes"),
        Effect.mapError(() => failed),
      );
    if (code !== 0) return yield* Effect.fail(failed);
  });
  const platform = yield* HostProcess.Platform;
  const state = yield* SubscriptionRef.make<"authenticated" | "unauthenticated" | "unknown">(
    "unknown",
  );
  let current: BrowserContext | undefined;
  let active = 0;
  let signingIn = false;
  const close = (context: BrowserContext) =>
    Effect.promise(() => context.close().catch(() => undefined));
  yield* Effect.addFinalizer(() => (current ? close(current) : Effect.void));
  async function launch(display?: NodeJS.ProcessEnv) {
    const { chromium } = (config.loadPlaywright ?? loadPlaywright)();
    const executablePath = chromium.executablePath();
    return chromium.launchPersistentContext(profile, {
      executablePath,
      chromiumSandbox: true,
      headless: !display,
      ...(display ? { env: display } : {}),
      args: [
        "--disable-sync",
        "--no-default-browser-check",
        ...(display?.WAYLAND_DISPLAY ? ["--ozone-platform=wayland"] : []),
      ],
    });
  }
  async function browser() {
    if (current) return current;
    const context = await launch();
    current = context;
    context.on("close", () => {
      if (current === context) current = undefined;
    });
    return context;
  }
  const verify = async (page: Page, target: string) => {
    await page.goto(target, { waitUntil: "domcontentloaded" });
    await page
      .locator('[aria-label="Chat messages"]')
      .getByText(config.connector, { exact: false })
      .first()
      .waitFor({ state: "attached" });
    if (page.url() !== target) throw new Error("Unexpected Muse conversation");
  };
  const openPage = Effect.acquireRelease(
    Effect.tryPromise({ try: async () => (await browser()).newPage(), catch: museLaunchFailure }),
    (page) => Effect.promise(() => page.close().catch(() => undefined)),
  );
  const changeLogin = Effect.fn("MuseBrowser.changeLogin")(
    function* (login: boolean) {
      if (active)
        return yield* Effect.fail("Finish the active Muse request before changing accounts.");
      signingIn = true;
      if (current) yield* close(current);
      yield* ensureBrowser;
      if (!login) {
        const context = yield* Effect.tryPromise({ try: browser, catch: museLaunchFailure });
        yield* Effect.tryPromise({
          try: () => context.clearCookies(),
          catch: () => "Could not sign out of Muse.",
        }).pipe(Effect.ensuring(close(context)));
        yield* SubscriptionRef.set(state, "unauthenticated");
        return;
      }
      const display = {
        ...env,
        ...(yield* readGraphicalSessionEnv().pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        )),
      };
      if (platform === "linux" && !display.DISPLAY && !display.WAYLAND_DISPLAY)
        return yield* Effect.fail(
          "Sign in to the graphical desktop on the T4 host before opening Muse.",
        );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const context = yield* Effect.acquireRelease(
            Effect.tryPromise({ try: () => launch(display), catch: museLaunchFailure }),
            close,
          );
          yield* Effect.tryPromise({
            try: async () => {
              const page = context.pages()[0] ?? (await context.newPage());
              const closed = context.waitForEvent("close", { timeout: 0 });
              await page.goto(config.setupChat, { waitUntil: "domcontentloaded" });
              await closed;
            },
            catch: () => "Could not open Muse on the host. Check the connection and try again.",
          });
        }),
      );
      const page = yield* openPage;
      page.setDefaultTimeout(18000);
      yield* Effect.tryPromise({
        try: () => verify(page, config.setupChat),
        catch: () => loginFailed,
      }).pipe(Effect.tapError(() => SubscriptionRef.set(state, "unauthenticated")));
      yield* SubscriptionRef.set(state, "authenticated");
    },
    Effect.scoped,
    Effect.ensuring(
      Effect.sync(() => {
        signingIn = false;
      }),
    ),
    lock.withPermits(1),
  );
  const send = Effect.fn("MuseBrowser.send")(function* (
    id: ThreadId,
    ticket: string,
    text: string,
    attachments: readonly ChatAttachment[],
    authorize: () => Promise<boolean>,
    attachmentThreadId: ThreadId = id,
    callbacks?: {
      readonly requestApproval?: DirectTask["requestApproval"];
      readonly notice?: DirectTask["notice"];
    },
  ) {
    const files = yield* Effect.tryPromise({
      try: () => loadMuseAttachments(config.attachmentsDir, attachmentThreadId, attachments),
      catch: (cause) =>
        isMuseAttachmentError(cause)
          ? cause.message
          : "Could not prepare the T4 attachments for Muse.",
    });
    let stage = "open the dedicated browser";
    // Muse paints a sent message before committing it. Keep the page until the reply or cancellation.
    if (signingIn)
      return yield* Effect.fail("Finish signing in to Muse on the host before sending.");
    const page = yield* ensureBrowser.pipe(
      Effect.andThen(openPage),
      Effect.tap(() =>
        Effect.acquireRelease(
          Effect.sync(() => {
            active++;
          }),
          () =>
            Effect.sync(() => {
              active--;
            }),
        ),
      ),
      lock.withPermits(1),
    );
    const sentUrl = yield* Effect.tryPromise({
      try: async (signal) => {
        await NodeFSP.mkdir(bindings, { recursive: true, mode: 0o700 });
        const file = path.join(
          bindings,
          NodeCrypto.createHash("sha256").update(id).digest("hex") + ".json",
        );
        const saved = await NodeFSP.readFile(file, "utf8").then(
          decodeBinding,
          (e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT") return undefined;
            throw e;
          },
        );
        signal.throwIfAborted();
        page.setDefaultTimeout(18000);
        stage = "verify the signed-in Muse conversation";
        const target = saved?.url ?? config.setupChat;
        await verify(page, target);
        const chat = page.locator('[aria-label="Chat messages"]');
        if (!saved) {
          stage = "open a new Muse side chat";
          await page.goto("https://muse.ai/thread/new", { waitUntil: "domcontentloaded" });
        }
        stage = "verify the Muse composer";
        const input = page.locator('textarea[aria-label="Message"]');
        await input.waitFor();
        const expected = saved?.url ?? "https://muse.ai/thread/new";
        const composer = input.locator("xpath=../../..");
        const picker = composer.locator('input[type="file"]');
        const remove = composer.locator('button[aria-label="Remove attachment"]');
        const modal = page.locator('[aria-modal="true"]');
        const busy = composer.locator(
          'progress:visible,[role="progressbar"]:visible,[aria-busy="true"]:visible,[aria-label*="Uploading" i]:visible',
        );
        const extras = composer.locator('img,video,[aria-label*="Remove"]');
        if (
          page.url() !== expected ||
          (!saved && (await chat.innerText()).trim()) ||
          (await input.inputValue()) ||
          (await extras.count()) ||
          (await modal.count()) ||
          (await picker.evaluateAll((inputs) =>
            inputs.some((el) => "value" in el && Boolean(el.value)),
          ))
        )
          throw new Error("Unexpected Muse draft");
        const message = [
          "Personal request from T4. Reply once to this request with your answer as text using only the saved connector " +
            config.connector +
            ".",
          'Call t3_bridge_reply with agent "museBot", threadId "' +
            ticket +
            '", done true. No inbox, retries, or changes to permissions. If approval is required, wait for me.',
          "",
          text,
        ].join("\n");
        const checkAccess = async () => {
          signal.throwIfAborted();
          if (!(await authorize())) {
            throw new MuseAttachmentError({
              message: "Muse access changed. T4 did not press Send.",
            });
          }
          signal.throwIfAborted();
          if (page.url() !== expected) throw new Error("Unexpected Muse conversation");
        };
        let attempted = false;
        let uploading = false;
        try {
          if (files.length) {
            stage = "upload the selected attachments to Muse";
            await picker.waitFor({ state: "attached" });
          }
          await checkAccess();
          if (files.length) {
            uploading = true;
            await picker.setInputFiles(files);
            await remove.nth(files.length - 1).waitFor();
            await busy.first().waitFor({ state: "hidden" });
          }
          stage = "verify the Muse composer";
          if (page.url() !== expected || (await input.inputValue()))
            throw new Error("Unexpected Muse draft");
          await input.fill(message);
          const send = page.getByRole("button", { name: "Send", exact: true });
          await send.click({ trial: true });
          if (
            page.url() !== expected ||
            (await input.inputValue()) !== message ||
            (await modal.count()) ||
            (files.length === 0
              ? await extras.count()
              : (await remove.count()) !== files.length ||
                (await busy.count()) ||
                (await composer
                  .locator('[role="alert"]:visible,[aria-invalid="true"]:visible')
                  .count()))
          )
            throw new Error("Muse composer changed");
          await checkAccess();
          stage = "verify delivery to Muse";
          attempted = true;
          await send.click({ timeout: 1500 });
        } finally {
          // An interrupted click can still have sent the message. Only undo our own unsent draft.
          if (!attempted && page.url() === expected) {
            const draft = await input.inputValue({ timeout: 1000 }).catch(() => null);
            if (draft === message) await input.fill("", { timeout: 1000 }).catch(() => undefined);
            if (uploading && (draft === message || draft === "")) {
              const count = await remove.count().catch(() => 0);
              if (count <= files.length) {
                for (let i = count - 1; i >= 0; i--) {
                  if (page.url() !== expected) break;
                  await remove
                    .nth(i)
                    .click({ timeout: 1000 })
                    .catch(() => undefined);
                }
              }
            }
          }
        }
        await page.waitForURL(saved?.url ?? threadUrl, { waitUntil: "commit" });
        await chat.getByText(ticket, { exact: false }).first().waitFor({ state: "attached" });
        const url = page.url();
        if (!threadUrl.test(url) || url === config.setupChat || (saved && url !== saved.url))
          throw new Error("Unexpected Muse destination");
        if (!saved)
          await NodeFSP.writeFile(file, encodeBinding({ url }), { mode: 0o600, flag: "wx" });
        return url;
      },
      catch: (cause) =>
        isMuseAttachmentError(cause)
          ? cause.message
          : stage === "verify the signed-in Muse conversation"
            ? loginFailed
            : "Could not " +
              stage +
              ". Check the dedicated Muse login and conversation before sending again.",
    }).pipe(
      Effect.tapError((error) =>
        error === loginFailed && !threadUrl.test(page.url())
          ? SubscriptionRef.set(state, "unauthenticated")
          : Effect.void,
      ),
      Effect.tap(() => SubscriptionRef.set(state, "authenticated")),
    );
    if (callbacks?.requestApproval) {
      yield* watchMuseApprovals({
        page,
        expectedUrl: sentUrl,
        requestApproval: callbacks.requestApproval,
        ...(callbacks.notice ? { notice: callbacks.notice } : {}),
      }).pipe(Effect.forkScoped);
    }
  });
  return { send, auth: { state, signIn: changeLogin(true), signOut: changeLogin(false) } };
});
