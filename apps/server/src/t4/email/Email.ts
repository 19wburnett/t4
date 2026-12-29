import { ConnectorError, type ConnectorId } from "@t3tools/contracts/connectors";
import type {
  EmailAttachmentFile,
  EmailAttachmentInput,
  EmailChange,
  EmailConversation,
  EmailConversationInput,
  EmailList,
  EmailListInput,
  EmailReplyInput,
  EmailReplyResult,
  EmailUpdateInput,
} from "@t3tools/contracts/email";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import { resolveAttachmentRelativePath } from "../../attachmentPaths.ts";
import { attachmentFileExtension, createPendingAttachmentId } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as Connectors from "../../connectors/Connectors.ts";
import { attachmentParts, type GmailPart, headerOf } from "../../connectors/google/gmailBody.ts";
import { answerHeaders, buildRawMessage, GMAIL_API } from "../../connectors/google/googleTools.ts";
import {
  attachmentMimeType,
  attachmentName,
  conversationOf,
  conversationSummary,
  type GmailMessage,
  type GmailThread,
  type ParseAddresses,
} from "./gmailConversation.ts";

// Google counts what an account asks for in a minute. The headers of a conversation cost a third
// of what all of it does, so a list reads those, and only of conversations that changed.
const PAGE_SIZE = 25;
const CONCURRENCY = 8;
const REMEMBERED_MAX = 1_000;
const SUMMARY = "format=metadata&metadataHeaders=From&metadataHeaders=Subject";
/** The newest conversations with files, asked for at once: Gmail's most, for the price of any list. */
const WITH_FILES_MAX = 500;
const SLOW_DOWN = Schedule.exponential("1 second").pipe(Schedule.jittered);
const RETRIES = 4;

const CHANGES: Record<
  EmailChange,
  ReadonlyArray<{ readonly call: string; readonly body?: Record<string, ReadonlyArray<string>> }>
> = {
  read: [{ call: "modify", body: { removeLabelIds: ["UNREAD"] } }],
  unread: [{ call: "modify", body: { addLabelIds: ["UNREAD"] } }],
  archive: [{ call: "modify", body: { removeLabelIds: ["INBOX"] } }],
  unarchive: [{ call: "modify", body: { addLabelIds: ["INBOX"] } }],
  trash: [{ call: "trash" }],
  // Out of the trash, Gmail leaves a conversation in the archive.
  untrash: [{ call: "untrash" }, { call: "modify", body: { addLabelIds: ["INBOX"] } }],
};

/** The owner's mail in a connected Google account, for T4's own email screen. */
export class Email extends Context.Service<
  Email,
  {
    readonly list: (input: EmailListInput) => Effect.Effect<EmailList, ConnectorError>;
    readonly read: (
      input: EmailConversationInput,
    ) => Effect.Effect<EmailConversation, ConnectorError>;
    /** Fetches an attachment to this machine, where clients can load it for a day. */
    readonly openAttachment: (
      input: EmailAttachmentInput,
    ) => Effect.Effect<EmailAttachmentFile, ConnectorError>;
    readonly update: (input: EmailUpdateInput) => Effect.Effect<void, ConnectorError>;
    /** Sends what the owner wrote as an answer to one message. */
    readonly reply: (input: EmailReplyInput) => Effect.Effect<EmailReplyResult, ConnectorError>;
  }
>()("t3/t4/email/Email") {}

const failure = (message: string) => new ConnectorError({ reason: "provider_error", message });
const gone = Effect.fail(failure("This email is no longer in Gmail."));

/** nodemailer's parser, loaded with the first email that needs it. */
export const loadAddressParser = Effect.promise(async (): Promise<ParseAddresses> => {
  const { default: parse } = await import("nodemailer/lib/addressparser");
  return (header) =>
    parse(header, { flatten: true }).map(({ name, address }) => ({ name, address: address ?? "" }));
});

const make = Effect.gen(function* () {
  const connectors = yield* Connectors.Connectors;
  const fileSystem = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const parseAddresses = yield* Effect.cached(loadAddressParser);
  const openAccount = Effect.fnUntraced(function* (connectorId: ConnectorId) {
    const { email, request } = yield* connectors.google(connectorId);
    /** For what can be gone. Reading waits when Google asks for that; a change says so at once. */
    const askMaybe = (...input: Parameters<typeof request>) =>
      request(...input).pipe(
        Effect.retry({
          while: ({ _tag }) => _tag === "GoogleBusyError",
          schedule: SLOW_DOWN,
          times: input[1]?.method === undefined ? RETRIES : 0,
        }),
        Effect.catchTags({ GoogleBusyError: ({ message }) => Effect.fail(failure(message)) }),
      );
    return {
      email,
      askMaybe,
      ask: (...input: Parameters<typeof request>) =>
        askMaybe(...input).pipe(Effect.catchTags({ GoogleNotFoundError: () => gone })),
    };
  });
  /** Gmail gives a conversation a new `historyId` with every change, so an old summary holds. */
  const remembered = yield* Ref.make<
    ReadonlyMap<
      string,
      {
        readonly historyId: string;
        readonly summary: NonNullable<ReturnType<typeof conversationSummary>>;
      }
    >
  >(new Map());

  const summarize = Effect.fnUntraced(function* (
    connectorId: ConnectorId,
    askMaybe: Effect.Success<ReturnType<typeof openAccount>>["askMaybe"],
    { id, historyId }: GmailThread,
  ) {
    const key = `${connectorId}:${id}`;
    const known = (yield* Ref.get(remembered)).get(key);
    if (known !== undefined && known.historyId === historyId) return known.summary;
    const thread = (yield* askMaybe(`${GMAIL_API}/threads/${id}?${SUMMARY}`)) as GmailThread;
    const summary = conversationSummary(thread, yield* parseAddresses);
    if (summary !== null && historyId !== undefined) {
      yield* Ref.update(remembered, (current) => {
        const next = new Map(current);
        next.delete(key);
        next.set(key, { historyId, summary });
        for (const oldest of next.keys()) {
          if (next.size <= REMEMBERED_MAX) break;
          next.delete(oldest);
        }
        return next;
      });
    }
    return summary;
  });

  const list = Effect.fn("Email.list")(function* (input: EmailListInput) {
    const { ask, askMaybe } = yield* openAccount(input.connectorId);
    // Gmail calls the Primary tab CATEGORY_PERSONAL in its API.
    const search = input.query ?? (input.mailbox === "primary" ? "category:personal" : "");
    const threads = (terms: string, options: Record<string, string>) =>
      ask(
        `${GMAIL_API}/threads?${new URLSearchParams({
          ...(terms === "" ? {} : { q: terms }),
          ...(input.query === undefined ? { labelIds: "INBOX" } : {}),
          ...options,
        })}`,
      ) as Effect.Effect<
        { readonly threads?: ReadonlyArray<GmailThread>; readonly nextPageToken?: string },
        ConnectorError
      >;
    const [page, withFiles] = yield* Effect.all(
      [
        threads(search, {
          maxResults: String(PAGE_SIZE),
          ...(input.cursor === undefined ? {} : { pageToken: input.cursor }),
        }),
        // Headers do not tell whether something is attached.
        threads(`${search === "" ? "" : `(${search}) `}has:attachment`, {
          maxResults: String(WITH_FILES_MAX),
          fields: "threads/id",
        }),
      ],
      { concurrency: "unbounded" },
    );
    const summaries = yield* Effect.forEach(
      page.threads ?? [],
      (thread) =>
        summarize(input.connectorId, askMaybe, thread).pipe(
          // Deleted since Gmail listed it.
          Effect.catchTags({ GoogleNotFoundError: () => Effect.succeed(null) }),
        ),
      { concurrency: CONCURRENCY },
    );
    const filed = new Set(withFiles.threads?.map(({ id }) => id));
    return {
      conversations: summaries.flatMap((summary) =>
        summary === null ? [] : [{ ...summary, hasAttachments: filed.has(summary.id) }],
      ),
      nextCursor: page.nextPageToken ?? null,
    };
  });

  const read = Effect.fn("Email.read")(function* (input: EmailConversationInput) {
    const { email, ask } = yield* openAccount(input.connectorId);
    const thread = (yield* ask(
      `${GMAIL_API}/threads/${input.conversationId}?format=full`,
    )) as GmailThread;
    if ((thread.messages ?? []).length === 0) return yield* gone;
    return conversationOf(thread, email, yield* parseAddresses);
  });

  /** What is attached to a message: a chat asks for all of it within moments. */
  const attachedTo = yield* Cache.makeWith(
    (key: string) => {
      const [connectorId, messageId] = key.split("/") as [ConnectorId, string];
      return openAccount(connectorId).pipe(
        Effect.flatMap(({ ask }) => ask(`${GMAIL_API}/messages/${messageId}?format=full`)),
        Effect.map((message) => attachmentParts((message as GmailMessage).payload ?? {})),
      );
    },
    {
      capacity: 50,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? "5 minutes" : Duration.zero),
    },
  );

  const openAttachment = Effect.fn("Email.openAttachment")(function* (input: EmailAttachmentInput) {
    const { ask } = yield* openAccount(input.connectorId);
    const { connectorId, messageId } = input;
    const files = yield* Cache.get(attachedTo, `${connectorId}/${messageId}`);
    const part = files.find(({ partId }) => (partId ?? "") === input.partId);
    if (part === undefined) return yield* failure("This attachment is no longer in the email.");
    const name = attachmentName(part);
    const { data, attachmentId: gmailId } = part.body ?? {};
    if (data === undefined && gmailId === undefined) {
      return yield* failure(`Gmail does not hand out ${name}. Open the email in Gmail to get it.`);
    }
    const encoded =
      data ??
      (
        (yield* ask(`${GMAIL_API}/messages/${messageId}/attachments/${gmailId}`)) as {
          readonly data?: string;
        }
      ).data ??
      "";
    const bytes = Buffer.from(encoded, "base64url");
    const extension = attachmentFileExtension(name);
    const attachmentId = createPendingAttachmentId(extension);
    const path = resolveAttachmentRelativePath({
      attachmentsDir,
      relativePath: `${attachmentId}${extension}`,
    });
    if (path === null) return yield* failure(`Could not save ${name}.`);
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true }).pipe(
      Effect.andThen(fileSystem.writeFile(path, bytes)),
      Effect.catch((cause) =>
        Effect.logError("Could not save an email attachment.", { cause }).pipe(
          Effect.andThen(
            Effect.fail(
              new ConnectorError({ reason: "storage", message: `Could not save ${name}.` }),
            ),
          ),
        ),
      ),
    );
    return {
      attachmentId,
      name,
      mimeType: attachmentMimeType(part),
      sizeBytes: bytes.byteLength,
    };
  });

  const update = Effect.fn("Email.update")(function* (input: EmailUpdateInput) {
    const { ask } = yield* openAccount(input.connectorId);
    for (const { call, body } of CHANGES[input.change]) {
      yield* ask(`${GMAIL_API}/threads/${input.conversationId}/${call}`, {
        method: "POST",
        ...(body === undefined ? {} : { body }),
      });
    }
  });

  const reply = Effect.fn("Email.reply")(function* (input: EmailReplyInput) {
    const { ask } = yield* openAccount(input.connectorId);
    const answered = (yield* ask(
      `${GMAIL_API}/messages/${input.messageId}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Subject`,
    )) as { readonly payload?: GmailPart };
    const headers = answered.payload?.headers;
    const subject = headerOf(headers, "Subject");
    return yield* ask(`${GMAIL_API}/messages/send`, {
      method: "POST",
      body: {
        threadId: input.conversationId,
        raw: buildRawMessage({
          to: input.to,
          cc: input.cc,
          subject: /^re\s*:/i.test(subject) ? subject : `Re: ${subject}`,
          body: input.text,
          ...answerHeaders(headers),
        }),
      },
    }).pipe(
      Effect.as({ confirmed: true }),
      Effect.catchIf(
        ({ reason }) => reason === "unreachable",
        () => Effect.succeed({ confirmed: false }),
      ),
    );
  });

  return Email.of({ list, read, openAttachment, update, reply });
});

export const layer = Layer.effect(Email, make);
