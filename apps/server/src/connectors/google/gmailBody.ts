import { htmlToText } from "./htmlToText.ts";

export interface GmailHeader {
  readonly name: string;
  readonly value: string;
}

/** A message, or a part of one, as Gmail's API describes it. */
export interface GmailPart {
  readonly partId?: string;
  readonly mimeType?: string;
  readonly filename?: string;
  readonly headers?: ReadonlyArray<GmailHeader>;
  readonly body?: {
    readonly data?: string;
    readonly attachmentId?: string;
    readonly size?: number;
  };
  readonly parts?: ReadonlyArray<GmailPart>;
}

export const headerOf = (headers: ReadonlyArray<GmailHeader> | undefined, name: string) =>
  headers?.find((entry) => entry.name.toLowerCase() === name.toLowerCase())?.value ?? "";

const TEXT_TYPES = new Set(["text/plain", "text/html"]);
const typeOf = (part: GmailPart) => part.mimeType?.toLowerCase() ?? "";
const isNamed = (part: GmailPart) => (part.filename ?? "") !== "";
const isCalendar = (part: GmailPart) => /^(?:text\/calendar|application\/ics)$/.test(typeOf(part));

/**
 * A part to open rather than to read: a named file, what Gmail wants fetched separately, and
 * whatever is not text, such as an invitation or the report about a mail that did not arrive.
 */
const isAttachment = (part: GmailPart) =>
  isNamed(part) ||
  (part.body?.attachmentId !== undefined && part.body.data === undefined) ||
  ((part.body?.data ?? "") !== "" && !TEXT_TYPES.has(typeOf(part)));

/** Gmail mostly answers in UTF-8, whatever character set the part names. */
const decodeText = (part: GmailPart) => {
  const bytes = Buffer.from(part.body?.data ?? "", "base64url");
  const named = /charset\s*=\s*"?([^\s";]+)/i.exec(headerOf(part.headers, "Content-Type"))?.[1];
  const decode = (charset: string) => {
    try {
      return new TextDecoder(charset, { fatal: true }).decode(bytes);
    } catch {
      return undefined;
    }
  };
  const utf8 = decode("utf-8");
  // ISO-2022-JP is written in ASCII with escapes, so it also reads as UTF-8.
  return (
    (utf8 === undefined || utf8.includes("\u001b") ? decode(named ?? "windows-1252") : undefined) ??
    utf8 ??
    new TextDecoder("windows-1252").decode(bytes)
  );
};

interface Body {
  readonly html: boolean;
  readonly text: string;
}

/** The parts someone reads, in order. Of the same text in several types, the wanted one. */
const bodies = (part: GmailPart, wantsHtml: boolean): ReadonlyArray<Body> => {
  if (isAttachment(part)) return [];
  const type = typeOf(part);
  if (part.parts === undefined || part.parts.length === 0) {
    const text = TEXT_TYPES.has(type) ? decodeText(part) : "";
    return text.trim() === "" ? [] : [{ html: type === "text/html", text }];
  }
  const inside = part.parts.map((child) => bodies(child, wantsHtml));
  if (type !== "multipart/alternative") return inside.flat();
  return (
    inside.find((option) => option.some(({ html }) => html === wantsHtml)) ??
    inside.findLast((option) => option.length > 0) ??
    []
  );
};

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** The message as its sender styled it, or null when it is only plain text. */
export const messageHtml = (payload: GmailPart): string | null => {
  const parts = bodies(payload, true);
  return parts.some(({ html }) => html)
    ? parts
        .map(({ html, text }) =>
          html ? text : `<div style="white-space:pre-wrap">${escapeHtml(text)}</div>`,
        )
        .join("\n")
    : null;
};

/** How much there is to read, without the addresses of links: only one of the two may have them. */
const readingLength = (text: string) => text.replace(/https?:\S+/g, "").length;

/**
 * The message in plain text. Programs often send no more than "Open this in your browser" as the
 * plain text of a styled mail, so the styled text counts where it says a good deal more.
 */
export const messageText = (payload: GmailPart): string => {
  const parts = bodies(payload, false);
  const plain = parts
    .map(({ html, text }) => (html ? htmlToText(text) : text.replace(/\r\n?/g, "\n").trim()))
    .join("\n\n");
  if (parts.every(({ html }) => html)) return plain;
  const styled = bodies(payload, true)
    .map(({ html, text }) => (html ? htmlToText(text) : text.replace(/\r\n?/g, "\n").trim()))
    .join("\n\n");
  return readingLength(styled) > 2 * readingLength(plain) + 200 ? styled : plain;
};

const attachmentsIn = (part: GmailPart, isAlternative: boolean): ReadonlyArray<GmailPart> => {
  if (!isAttachment(part)) {
    const holdsAlternatives = typeOf(part) === "multipart/alternative";
    return (part.parts ?? []).flatMap((child) => attachmentsIn(child, holdsAlternatives));
  }
  // The same message once more, for a kind of program T4 is not. An invitation is more than that.
  return isAlternative && !isNamed(part) && !isCalendar(part) ? [] : [part];
};

/** Everything that came along with a message, with where in it that is. */
export const attachmentParts = (payload: GmailPart): ReadonlyArray<GmailPart> => {
  const parts = attachmentsIn(payload, false);
  // Calendars send an invitation as a file too.
  const hasInvitation = parts.some((part) => isCalendar(part) && isNamed(part));
  return hasInvitation ? parts.filter((part) => !isCalendar(part) || isNamed(part)) : parts;
};
