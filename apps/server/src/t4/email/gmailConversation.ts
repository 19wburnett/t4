import {
  type EmailAttachment,
  type EmailConversation,
  EmailConversationId,
  type EmailConversationSummary,
  type EmailMessage,
  EmailMessageId,
  type EmailPerson,
} from "@t3tools/contracts/email";
import * as DateTime from "effect/DateTime";

import {
  attachmentParts,
  type GmailPart,
  headerOf,
  messageHtml,
  messageText,
} from "../../connectors/google/gmailBody.ts";
import { headerLine } from "../../connectors/google/googleTools.ts";

export interface GmailMessage {
  readonly id: string;
  readonly labelIds?: ReadonlyArray<string>;
  /** With HTML entities in it. */
  readonly snippet?: string;
  /** Milliseconds since 1970, as text. */
  readonly internalDate?: string;
  readonly payload?: GmailPart;
}

export interface GmailThread {
  readonly id: string;
  readonly historyId?: string;
  readonly messages?: ReadonlyArray<GmailMessage>;
}

/** Splits a header such as `"Fox, Dana" <dana@example.com>, lee@example.com`. */
export type ParseAddresses = (header: string) => ReadonlyArray<EmailPerson>;

/** Room for the styling of a conversation. The oldest messages of a very long one show as text. */
const HTML_MAX_CHARS = 2_000_000;
const NAME_MAX_CHARS = 200;
const TEXT_MAX_CHARS = 200_000;
const EXTENSIONS: Readonly<Record<string, string>> = {
  "application/ics": "ics",
  "message/delivery-status": "txt",
  "message/rfc822": "eml",
  "text/calendar": "ics",
  "text/rfc822-headers": "txt",
  "text/html": "html",
  "text/plain": "txt",
};

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  nbsp: " ",
};
const plainSnippet = (snippet: string | undefined) =>
  (snippet ?? "")
    .replace(/&(?:#(\d{1,6})|(amp|lt|gt|quot|nbsp));/g, (_, code?: string, name?: string) =>
      name === undefined ? String.fromCodePoint(Number(code)) : ENTITIES[name]!,
    )
    .replace(/[\u00ad\u034f\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();

const has = (message: GmailMessage, label: string) => message.labelIds?.includes(label) === true;
/**
 * Gmail's word for it, not the sender's: anyone can write the owner's address into From, and the
 * contact form on their website does.
 */
const isMine = (message: GmailMessage) => has(message, "SENT") || has(message, "DRAFT");
const isoAt = (message: GmailMessage) =>
  DateTime.formatIso(DateTime.makeUnsafe(Number(message.internalDate ?? 0)));
/** One line without direction controls, whatever the sender put into it. */
const lineOf = (payload: GmailPart | undefined, name: string) =>
  headerLine(headerOf(payload?.headers, name));

/** What someone sees of a conversation in Gmail: not what is in the trash, unless all of it is. */
const shownMessages = (thread: GmailThread) => {
  const messages = thread.messages ?? [];
  const kept = messages.filter((message) => !has(message, "TRASH"));
  return kept.length > 0 ? kept : messages;
};

export const attachmentName = (part: GmailPart) => {
  const name = headerLine(part.filename ?? "")
    .replace(/[\\/]/g, "_")
    .slice(-NAME_MAX_CHARS);
  if (name !== "") return name;
  const extension = EXTENSIONS[part.mimeType?.toLowerCase() ?? ""] ?? "bin";
  return extension === "ics" ? "invite.ics" : `attachment-${part.partId ?? "1"}.${extension}`;
};

export const attachmentMimeType = (part: GmailPart) =>
  /^[\w.+-]+\/[\w.+-]+$/.test(part.mimeType ?? "") && part.mimeType!.length <= 100
    ? part.mimeType!
    : "application/octet-stream";

const contentIdOf = (part: GmailPart) =>
  headerOf(part.headers, "Content-ID").trim().replace(/^<|>$/g, "");

/** A picture a message can show in its text, as opposed to a file someone added to it. */
const isInline = (part: GmailPart) =>
  contentIdOf(part) !== "" && part.mimeType?.startsWith("image/") === true;

const attachmentsOf = (payload: GmailPart, html: string | null): ReadonlyArray<EmailAttachment> =>
  attachmentParts(payload).map((part) => {
    const contentId = contentIdOf(part);
    const isShown = isInline(part) && html?.includes(`cid:${contentId}`) === true;
    return {
      partId: part.partId ?? "",
      name: attachmentName(part),
      mimeType: attachmentMimeType(part),
      sizeBytes: part.body?.size ?? 0,
      contentId: isShown ? contentId : null,
    };
  });

/** What a list shows of a conversation. The headers of its messages are enough for it. */
export const conversationSummary = (
  thread: GmailThread,
  parse: ParseAddresses,
): Omit<EmailConversationSummary, "hasAttachments"> | null => {
  const messages = shownMessages(thread);
  const newest = messages.at(-1);
  if (newest === undefined) return null;
  const people = new Map<string, EmailPerson>();
  for (const message of messages) {
    if (isMine(message)) continue;
    for (const person of parse(lineOf(message.payload, "From"))) {
      const key = person.address.toLowerCase();
      if (!people.has(key)) people.set(key, person);
    }
  }
  return {
    id: EmailConversationId.make(thread.id),
    subject: lineOf(messages[0]?.payload, "Subject"),
    snippet: plainSnippet(newest.snippet),
    people: [...people.values()],
    at: isoAt(newest),
    messageCount: messages.length,
    unread: messages.some((message) => has(message, "UNREAD")),
  };
};

const toMessage = (
  message: GmailMessage,
  html: string | null,
  parse: ParseAddresses,
): EmailMessage => {
  const payload = message.payload ?? {};
  const people = (name: string) => parse(lineOf(payload, name));
  const answersTo = people("Reply-To");
  const text = messageText(payload);
  const from = people("From")[0] ?? { name: "", address: "" };
  return {
    id: EmailMessageId.make(message.id),
    from,
    to: people("To"),
    cc: people("Cc"),
    // All of them, the sender included: whoever is missing here gets no answer.
    replyTo: answersTo.some(({ address }) => address.toLowerCase() !== from.address.toLowerCase())
      ? answersTo
      : [],
    at: isoAt(message),
    mine: isMine(message),
    draft: has(message, "DRAFT"),
    unread: has(message, "UNREAD"),
    text:
      text.length > TEXT_MAX_CHARS
        ? `${text.slice(0, TEXT_MAX_CHARS)}\n\n[The rest is in Gmail.]`
        : text,
    html,
    attachments: attachmentsOf(payload, html),
  };
};

export const conversationOf = (
  thread: GmailThread,
  account: string,
  parse: ParseAddresses,
): EmailConversation => {
  const messages = shownMessages(thread);
  let room = HTML_MAX_CHARS;
  const styled = new Map(
    messages.toReversed().map((message) => {
      const html = messageHtml(message.payload ?? {});
      room -= html?.length ?? 0;
      return [message.id, room < 0 ? null : html] as const;
    }),
  );
  return {
    id: EmailConversationId.make(thread.id),
    account,
    subject: lineOf(messages[0]?.payload, "Subject"),
    url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#all/${thread.id}`,
    inInbox: messages.some((message) => has(message, "INBOX")),
    inTrash: messages.some((message) => has(message, "TRASH")),
    messages: messages.map((message) => toMessage(message, styled.get(message.id) ?? null, parse)),
  };
};
