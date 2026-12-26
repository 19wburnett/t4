import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ConnectorId } from "./connectors.ts";

/**
 * The owner's mail, read live from the Google account a connector is signed in to. T4 keeps no
 * copy of it.
 */
const GmailId = TrimmedNonEmptyString.check(Schema.isPattern(/^[\w-]{1,128}$/));
export const EmailConversationId = GmailId.pipe(Schema.brand("EmailConversationId"));
export type EmailConversationId = typeof EmailConversationId.Type;
export const EmailMessageId = GmailId.pipe(Schema.brand("EmailMessageId"));
export type EmailMessageId = typeof EmailMessageId.Type;

export const EmailPerson = Schema.Struct({
  /** Blank when the message names only an address. */
  name: Schema.String,
  address: Schema.String,
});
export type EmailPerson = typeof EmailPerson.Type;

export const EmailConversationSummary = Schema.Struct({
  id: EmailConversationId,
  subject: Schema.String,
  /** How the newest message starts. */
  snippet: Schema.String,
  /** Who wrote in it besides the owner, each once, in the order they joined. */
  people: Schema.Array(EmailPerson),
  /** When the newest message came. */
  at: IsoDateTime,
  messageCount: NonNegativeInt,
  unread: Schema.Boolean,
  hasAttachments: Schema.Boolean,
});
export type EmailConversationSummary = typeof EmailConversationSummary.Type;

export const EmailListInput = Schema.Struct({
  connectorId: ConnectorId,
  /** `primary` leaves out what Gmail files under Promotions, Social and the like. */
  mailbox: Schema.Literals(["primary", "inbox"]),
  /** Gmail search over all mail, whatever the mailbox. */
  query: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
  /** From the page before. */
  cursor: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
});
export type EmailListInput = typeof EmailListInput.Type;

export const EmailList = Schema.Struct({
  conversations: Schema.Array(EmailConversationSummary),
  nextCursor: Schema.NullOr(Schema.String),
});
export type EmailList = typeof EmailList.Type;

export const EmailAttachment = Schema.Struct({
  /** Where in the message it is. Gmail's own attachment ids change with every read. */
  partId: Schema.String,
  name: TrimmedNonEmptyString,
  mimeType: TrimmedNonEmptyString,
  sizeBytes: NonNegativeInt,
  /** Set for a picture the message shows in its text, as `cid:` names it there. */
  contentId: Schema.NullOr(Schema.String),
});
export type EmailAttachment = typeof EmailAttachment.Type;

export const EmailMessage = Schema.Struct({
  id: EmailMessageId,
  from: EmailPerson,
  to: Schema.Array(EmailPerson),
  cc: Schema.Array(EmailPerson),
  /** Who its sender wants answers to go to, when that is not just `from`. */
  replyTo: Schema.Array(EmailPerson),
  at: IsoDateTime,
  /** The account's owner sent it, or is writing it. */
  mine: Schema.Boolean,
  draft: Schema.Boolean,
  unread: Schema.Boolean,
  text: Schema.String,
  /** As the sender made it: never show it outside a frame that cannot run scripts. */
  html: Schema.NullOr(Schema.String),
  attachments: Schema.Array(EmailAttachment),
});
export type EmailMessage = typeof EmailMessage.Type;

export const EmailConversationInput = Schema.Struct({
  connectorId: ConnectorId,
  conversationId: EmailConversationId,
});
export type EmailConversationInput = typeof EmailConversationInput.Type;

export const EmailConversation = Schema.Struct({
  id: EmailConversationId,
  /** The address of the account it is in. */
  account: Schema.String,
  subject: Schema.String,
  /** Opens it in Gmail. */
  url: Schema.String,
  inInbox: Schema.Boolean,
  inTrash: Schema.Boolean,
  /** Oldest first. */
  messages: Schema.Array(EmailMessage),
});
export type EmailConversation = typeof EmailConversation.Type;

export const EmailAttachmentInput = Schema.Struct({
  connectorId: ConnectorId,
  messageId: EmailMessageId,
  partId: Schema.String.check(Schema.isMaxLength(64)),
});
export type EmailAttachmentInput = typeof EmailAttachmentInput.Type;

/** An attachment on this machine for a day, served like any other chat attachment. */
export const EmailAttachmentFile = Schema.Struct({
  attachmentId: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  mimeType: TrimmedNonEmptyString,
  sizeBytes: NonNegativeInt,
});
export type EmailAttachmentFile = typeof EmailAttachmentFile.Type;

export const EmailChange = Schema.Literals([
  "read",
  "unread",
  "archive",
  "unarchive",
  "trash",
  "untrash",
]);
export type EmailChange = typeof EmailChange.Type;

export const EmailUpdateInput = Schema.Struct({
  ...EmailConversationInput.fields,
  change: EmailChange,
});
export type EmailUpdateInput = typeof EmailUpdateInput.Type;

const Recipients = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)));

export const EmailReplyInput = Schema.Struct({
  ...EmailConversationInput.fields,
  /** The message it answers. */
  messageId: EmailMessageId,
  to: Recipients.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  cc: Recipients.check(Schema.isMaxLength(100)),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(200_000)),
});
export type EmailReplyInput = typeof EmailReplyInput.Type;

export const EmailReplyResult = Schema.Struct({
  /** False when Google took the answer and then said nothing: it may have gone out. */
  confirmed: Schema.Boolean,
});
export type EmailReplyResult = typeof EmailReplyResult.Type;
