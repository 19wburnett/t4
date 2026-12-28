import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EmailConversationId, EmailMessageId } from "@t3tools/contracts/email";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as Connectors from "../../connectors/Connectors.ts";
import type { GmailPart } from "../../connectors/google/gmailBody.ts";
import * as Email from "./Email.ts";
import type { GmailMessage } from "./gmailConversation.ts";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");
const headers = (entries: Record<string, string>) =>
  Object.entries(entries).map(([name, value]) => ({ name, value }));

const plans: GmailPart = {
  partId: "1",
  mimeType: "application/pdf",
  filename: "Roof/plans.pdf",
  // As Outlook does, which gives every file one.
  headers: headers({ "Content-ID": "<plans@x>" }),
  body: { attachmentId: "changes-with-every-read", size: 4 },
};
const logo: GmailPart = {
  partId: "2",
  mimeType: "image/png",
  filename: "logo.png",
  headers: headers({ "Content-ID": "<logo@x>" }),
  body: { data: b64("png"), size: 3 },
};

interface Mail extends GmailMessage {
  readonly threadId: string;
}

/** A Gmail account at the fetch boundary, with labels that change and a log of what it was asked. */
const fakeGmail = () => {
  const mail: Array<Mail> = [
    {
      id: "m1",
      threadId: "roof",
      labelIds: ["INBOX", "CATEGORY_PERSONAL"],
      internalDate: "1798106400000",
      snippet: "The plans are attached",
      payload: {
        mimeType: "multipart/mixed",
        headers: headers({
          // With a line separator, which could start a line of its own in the file for an agent.
          From: '"Fox,\u2028Dana" <dana@example.test>',
          To: "ana@example.test, Lee <lee@example.test>",
          Subject: "Roof bid",
          "Message-ID": "<m1@example.test>",
        }),
        parts: [
          {
            mimeType: "text/html",
            body: { data: b64('<p>The plans are attached.</p><img src="cid:logo@x">') },
          },
          plans,
          logo,
        ],
      },
    },
    {
      id: "m2",
      threadId: "roof",
      labelIds: ["INBOX", "UNREAD"],
      internalDate: "1798192800000",
      snippet: "Did you see &quot;the plans&quot;? Isn&#39;t it due?",
      payload: {
        mimeType: "text/plain",
        headers: headers({
          // As the contact form of the owner's own website sends it.
          From: "Ana's Roofing <ana@example.test>",
          "Reply-To": "Carl <carl@example.test>, Ana's Roofing <ana@example.test>",
          To: "ana@example.test",
          Subject: "Re: Roof bid",
          "Message-ID": "<m2@example.test>",
          References: "<m1@example.test>",
        }),
        body: { data: b64("Did you see the plans?") },
      },
    },
  ];
  mail.push({
    ...mail[1]!,
    id: "m0",
    threadId: "sent",
    labelIds: ["SENT"],
    payload: { ...mail[1]!.payload, headers: headers({ From: "Ana <office@example.test>" }) },
  });
  const requests: Array<string> = [];
  const searches: Array<[string | null, string | null]> = [];
  /** How many of the next requests Google turns away as too many, or sends without saying so. */
  const limit = { reads: 0, changes: 0, silent: 0 };
  let emptyAttachments = false;
  const sent: Array<{ readonly raw: string; readonly threadId: string }> = [];
  let version = 1;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname === "/api/google/token") {
      return json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 });
    }
    const [collection, id, call, attachment] = url.pathname
      .replace("/gmail/v1/users/me/", "")
      .split("/");
    if (collection === "profile") return json({ emailAddress: "ana@example.test" });
    requests.push(`${collection}${id === undefined ? "" : `/${id}`}${call ? `/${call}` : ""}`);
    const kind = init?.method === "POST" ? "changes" : "reads";
    if (limit[kind] > 0) {
      limit[kind] -= 1;
      return json({ error: { message: "User Rate Limit Exceeded" } }, 403);
    }
    if (collection === "threads" && id === undefined) {
      searches.push([url.searchParams.get("labelIds"), url.searchParams.get("q")]);
      if (url.searchParams.get("q")?.includes("has:attachment")) {
        return emptyAttachments
          ? new Response("", { status: 200 })
          : json({ threads: [{ id: "roof" }] });
      }
      return json({
        threads: [
          { id: "roof", historyId: String(version) },
          { id: "deleted-meanwhile", historyId: "1" },
        ],
        nextPageToken: url.searchParams.get("pageToken") === null ? "page-2" : undefined,
      });
    }
    if (collection === "threads" && call === "modify") {
      const { removeLabelIds = [] } = JSON.parse(String(init?.body)) as {
        readonly removeLabelIds?: ReadonlyArray<string>;
      };
      version += 1;
      for (const [index, message] of mail.entries()) {
        mail[index] = {
          ...message,
          labelIds: message.labelIds!.filter((label) => !removeLabelIds.includes(label)),
        };
      }
      return json({ id });
    }
    if (collection === "threads") {
      const messages = mail.filter(({ threadId }) => threadId === id);
      return messages.length === 0
        ? json({ error: { message: "Requested entity was not found." } }, 404)
        : json({ id, historyId: String(version), messages });
    }
    if (id === "send") {
      const body = JSON.parse(String(init?.body)) as { readonly raw: string; threadId: string };
      sent.push({ ...body, raw: Buffer.from(body.raw, "base64url").toString("utf8") });
      if (limit.silent > 0) {
        limit.silent -= 1;
        throw new TypeError("The connection was lost.");
      }
      return json({ id: "m3", threadId: body.threadId });
    }
    if (attachment !== undefined) return json({ data: b64("%PDF") });
    return json(mail.find((message) => message.id === id) ?? {});
  };
  return {
    requests,
    searches,
    sent,
    limit,
    setEmptyAttachments: (value: boolean) => {
      emptyAttachments = value;
    },
    broker: { url: "https://broker.example.test", fetch },
  };
};

const withEmail = <A, E>(
  use: (input: {
    readonly email: Email.Email["Service"];
    readonly connectors: Connectors.Connectors["Service"];
    readonly gmail: ReturnType<typeof fakeGmail>;
    readonly account: Parameters<Connectors.Connectors["Service"]["google"]>[0];
    readonly attachmentsDir: string;
  }) => Effect.Effect<A, E, FileSystem.FileSystem>,
) => {
  const gmail = fakeGmail();
  return Effect.gen(function* () {
    const connectors = yield* Connectors.Connectors;
    const { state } = yield* connectors.googleSignInStart("https://t4.example.test");
    const { id } = yield* connectors.signInFinish({ state, code: "code", error: undefined });
    return yield* use({
      email: yield* Email.Email,
      connectors,
      gmail,
      account: id,
      attachmentsDir: (yield* ServerConfig.ServerConfig).attachmentsDir,
    });
  }).pipe(
    Effect.provide(
      Email.layer.pipe(
        Layer.provideMerge(
          Connectors.layerWith({
            open: () => Promise.reject(new Error("Not an MCP server.")),
            google: gmail.broker,
            oauthFetch: gmail.broker.fetch,
          }),
        ),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t4-email-" }),
        ),
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(SecureRandom.layerWebCrypto),
      ),
    ),
    Effect.scoped,
  );
};

const roof = EmailConversationId.make("roof");

describe("Email", () => {
  it.effect("lists conversations, and asks Gmail again only about the ones that changed", () =>
    withEmail(({ email, gmail, account }) =>
      Effect.gen(function* () {
        const input = { connectorId: account, mailbox: "primary" } as const;
        const first = yield* email.list(input);
        expect(gmail.searches).toEqual(
          expect.arrayContaining([
            ["INBOX", "category:personal"],
            ["INBOX", "(category:personal) has:attachment"],
          ]),
        );
        expect(first).toEqual({
          conversations: [
            {
              id: "roof",
              subject: "Roof bid",
              snippet: `Did you see "the plans"? Isn't it due?`,
              people: [
                { name: "Fox, Dana", address: "dana@example.test" },
                { name: "Ana's Roofing", address: "ana@example.test" },
              ],
              at: "2026-12-25T10:00:00.000Z",
              messageCount: 2,
              unread: true,
              hasAttachments: true,
            },
          ],
          nextCursor: "page-2",
        });
        gmail.requests.length = 0;
        yield* email.list(input);
        expect(gmail.requests).toEqual(["threads", "threads", "threads/deleted-meanwhile"]);

        yield* email.update({ connectorId: account, conversationId: roof, change: "read" });
        const [again] = (yield* email.list(input)).conversations;
        expect(again?.unread).toBe(false);

        gmail.setEmptyAttachments(true);
        const [withoutFiles] = (yield* email.list(input)).conversations;
        expect(withoutFiles?.hasAttachments).toBe(false);
      }),
    ),
  );

  it.effect("reads who wrote, who gets the answers, and which files came along", () =>
    withEmail(({ email, account }) =>
      Effect.gen(function* () {
        const { messages, inInbox } = yield* email.read({
          connectorId: account,
          conversationId: roof,
        });
        expect(inInbox).toBe(true);
        expect(
          messages.map(({ from, mine, text }) => ({ from: from.address, mine, text })),
        ).toEqual([
          { from: "dana@example.test", mine: false, text: "The plans are attached.\n\n[picture]" },
          { from: "ana@example.test", mine: false, text: "Did you see the plans?" },
        ]);
        const sent = yield* email.read({
          connectorId: account,
          conversationId: EmailConversationId.make("sent"),
        });
        expect(sent.messages.map(({ mine }) => mine)).toEqual([true]);
        expect(messages[0]?.to).toEqual([
          { name: "", address: "ana@example.test" },
          { name: "Lee", address: "lee@example.test" },
        ]);
        expect(messages.map(({ replyTo }) => replyTo.map(({ address }) => address))).toEqual([
          [],
          ["carl@example.test", "ana@example.test"],
        ]);
        expect(messages[0]?.attachments).toMatchObject([
          { partId: "1", name: "Roof_plans.pdf", contentId: null },
          { partId: "2", name: "logo.png", contentId: "logo@x" },
        ]);
      }),
    ),
  );

  it.effect("puts an attachment where the app can load it", () =>
    withEmail(({ email, account, attachmentsDir }) =>
      Effect.gen(function* () {
        const file = yield* email.openAttachment({
          connectorId: account,
          messageId: EmailMessageId.make("m1"),
          partId: "1",
        });
        expect(file).toMatchObject({
          name: "Roof_plans.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
        });
        const path = resolveAttachmentPathById({ attachmentsDir, attachmentId: file.attachmentId });
        const fileSystem = yield* FileSystem.FileSystem;
        expect(yield* fileSystem.readFileString(path!)).toBe("%PDF");
      }),
    ),
  );

  it.effect("sends an answer in its conversation", () =>
    withEmail(({ email, account, gmail }) =>
      Effect.gen(function* () {
        const outcome = yield* email.reply({
          connectorId: account,
          conversationId: roof,
          messageId: EmailMessageId.make("m1"),
          to: ["Dana Fox <dana@example.test>"],
          cc: [],
          text: "Yes, thank you.",
        });
        expect(outcome).toEqual({ confirmed: true });
        expect(gmail.sent).toHaveLength(1);
        expect(gmail.sent[0]?.threadId).toBe("roof");
        expect(gmail.sent[0]?.raw.split("\r\n")).toEqual(
          expect.arrayContaining([
            "To: Dana Fox <dana@example.test>",
            "Subject: Re: Roof bid",
            "In-Reply-To: <m1@example.test>",
            "References: <m1@example.test>",
            "Yes, thank you.",
          ]),
        );
      }),
    ),
  );

  it.effect("does not send again by itself, and says when it cannot know", () =>
    withEmail(({ email, account, gmail }) =>
      Effect.gen(function* () {
        const answer = {
          connectorId: account,
          conversationId: roof,
          messageId: EmailMessageId.make("m1"),
          to: ["dana@example.test"],
          cc: [],
          text: "Yes",
        };
        gmail.limit.silent = 1;
        expect(yield* email.reply(answer)).toEqual({ confirmed: false });
        expect(gmail.sent).toHaveLength(1);

        gmail.sent.length = 0;
        gmail.limit.changes = 1;
        const refused = yield* Effect.flip(email.reply(answer));
        expect(refused.message).toBe(
          "Google is limiting this account for now: User Rate Limit Exceeded",
        );
        expect(gmail.sent).toEqual([]);
      }),
    ),
  );

  it.effect("says when a conversation is gone, and keeps the account working", () =>
    withEmail(({ email, account, connectors }) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          email.read({
            connectorId: account,
            conversationId: EmailConversationId.make("deleted-meanwhile"),
          }),
        );
        expect(failure.message).toBe("This email is no longer in Gmail.");
        expect((yield* connectors.list)[0]?.health).toEqual({ _tag: "ok" });
      }),
    ),
  );
});
