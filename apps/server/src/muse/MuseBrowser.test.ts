import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  makeSender,
  museLaunchFailure,
  isMuseApproveButtonLabel,
  isMuseDeclineButtonLabel,
  summarizeMuseApprovalPrompt,
} from "./MuseBrowser.ts";

describe("MuseBrowser approval helpers", () => {
  it("recognizes Muse approve and decline button labels", () => {
    for (const label of ["Approve", "Allow", "Allow once", "Allow always", "Confirm", "Accept"]) {
      assert.isTrue(isMuseApproveButtonLabel(label), `expected approve: ${label}`);
      assert.isFalse(isMuseDeclineButtonLabel(label), `unexpected decline: ${label}`);
    }
    for (const label of ["Deny", "Reject", "Decline", "Don't allow", "Cancel", "Block"]) {
      assert.isTrue(isMuseDeclineButtonLabel(label), `expected decline: ${label}`);
      assert.isFalse(isMuseApproveButtonLabel(label), `unexpected approve: ${label}`);
    }
    assert.isFalse(isMuseApproveButtonLabel("Send"));
    assert.isFalse(isMuseDeclineButtonLabel("Copy"));
  });

  it("summarizes an approval container without repeating button labels", () => {
    const summary = summarizeMuseApprovalPrompt({
      lines: [
        "Allow Muse to send email",
        "To: jane@acme.com — Subject: Follow up",
        "Allow",
        "Deny",
      ],
      acceptLabel: "Allow",
      declineLabel: "Deny",
    });
    assert.deepEqual(summary, {
      action: "Allow Muse to send email",
      reason: "To: jane@acme.com — Subject: Follow up",
    });
  });
});

it("only blames the sign-in window for a locked profile and never includes the browser log", () => {
  const missing = museLaunchFailure(new Error("executable doesn't exist at /private/path"));
  assert.include(missing, "missing");
  assert.notInclude(missing, "window");
  assert.notInclude(missing, "/private/path");
  assert.include(museLaunchFailure(new Error("Failed to create a ProcessSingleton")), "in use");
  assert.include(museLaunchFailure(new Error("No usable sandbox")), "sandbox");
});

it.effect("verifies the persisted Muse account after the window closes and rejects redirects", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const setupChat = "https://muse.ai/thread/setup";
    const connector = "T4 Personal 12345678";
    let redirect = true;
    let windowOpen = false;
    let cleared = false;
    const page = {
      goto: async (url: string) => assert.equal(url, setupChat),
      url: () => (redirect ? "https://muse.ai/login" : setupChat),
      setDefaultTimeout: () => {},
      close: async () => {},
      locator: () => ({
        getByText: (text: string) => {
          assert.equal(text, connector);
          return { first: () => ({ waitFor: async () => {} }) };
        },
      }),
    };
    const chromium = {
      executablePath: () => "mock",
      launchPersistentContext: async (
        _: string,
        options: { headless: boolean; chromiumSandbox: boolean },
      ) => {
        assert.isTrue(options.chromiumSandbox);
        assert.isFalse(windowOpen);
        windowOpen = !options.headless;
        let closed = () => {};
        return {
          on: (_: string, fn: () => void) => {
            closed = fn;
          },
          pages: () => [page],
          newPage: async () => page,
          waitForEvent: async () => {},
          close: async () => {
            windowOpen = false;
            closed();
          },
          clearCookies: async () => {
            cleared = true;
          },
        };
      },
    };
    const { auth } = yield* makeSender({
      directory,
      attachmentsDir: directory,
      connector,
      setupChat,
      loadPlaywright: () => ({ chromium }) as unknown as typeof import("playwright-core"),
    });
    assert.include(yield* Effect.flip(auth.signIn), "verify");
    assert.equal(auth.state.value, "unauthenticated");
    redirect = false;
    yield* auth.signIn;
    assert.equal(auth.state.value, "authenticated");
    yield* auth.signOut;
    assert.isTrue(cleared);
    assert.equal(auth.state.value, "unauthenticated");
  }).pipe(
    Effect.provideService(HostProcess.Environment, { DISPLAY: ":1" }),
    Effect.provide(NodeServices.layer),
  ),
);
