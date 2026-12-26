import { emailMailbox, emailPersonName, splitQuotedEmail } from "@t3tools/client-runtime/email";
import type { EmailMessage, EmailPerson } from "@t3tools/contracts/email";
import { T, Var } from "gt-react";
import { PaperclipIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import type { EmailAccount } from "~/state/email";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { EarlierMessagesButton } from "./EarlierMessagesButton";
import { EmailAttachments } from "./EmailAttachments";
import { EmailFrame } from "./EmailFrame";
import { useEmailFile } from "./useEmailFiles";

const LINK = /(https?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?])/g;

/** Plain text with its web addresses made clickable. */
const withLinks = (text: string): ReactNode =>
  text.split(LINK).map((part, index) =>
    index % 2 === 1 ? (
      <a
        // oxlint-disable-next-line react/no-array-index-key -- the parts of one text never move
        key={index}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-2"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );

function PlainText(props: { readonly text: string; readonly foldQuotes: boolean }) {
  const [open, setOpen] = useState(false);
  const { own, quoted } = props.foldQuotes
    ? splitQuotedEmail(props.text)
    : { own: props.text, quoted: "" };
  return (
    <div dir="auto" className="flex flex-col gap-2 text-sm whitespace-pre-wrap wrap-anywhere">
      <p>{withLinks(own)}</p>
      {quoted === "" ? null : <EarlierMessagesButton open={open} onClick={() => setOpen(!open)} />}
      {open ? <p className="text-muted-foreground">{withLinks(quoted)}</p> : null}
    </div>
  );
}

/** Links to the pictures a mail shows in its text, as each arrives from Gmail. */
function useInlinePictures(account: EmailAccount, message: EmailMessage) {
  const [pictures, setPictures] = useState<ReadonlyMap<string, string>>(new Map());
  const loadFile = useEmailFile(account);
  const load = useEffectEvent(loadFile);
  // The conversation is read again while it is open, which must not fetch its pictures again.
  const wanted = JSON.stringify(
    message.attachments.flatMap(({ partId, contentId }) =>
      contentId === null ? [] : [[partId, contentId]],
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the pictures once the mail is on screen, and lets go of them when it is gone
  useEffect(() => {
    let isOpen = true;
    const urls: Array<string> = [];
    for (const [partId, contentId] of JSON.parse(wanted) as ReadonlyArray<[string, string]>) {
      void load(message.id, { partId }).then(({ file }) => {
        if (file === null || !isOpen) return;
        const url = URL.createObjectURL(file);
        urls.push(url);
        setPictures((current) => new Map(current).set(contentId, url));
      });
    }
    return () => {
      isOpen = false;
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, [message.id, wanted]);
  return pictures;
}

function MessageBody(props: {
  readonly account: EmailAccount;
  readonly message: EmailMessage;
  readonly foldQuotes: boolean;
}) {
  const { message, foldQuotes } = props;
  const inline = useInlinePictures(props.account, message);
  if (message.html !== null) {
    return <EmailFrame html={message.html} inline={inline} foldQuotes={foldQuotes} />;
  }
  return message.text === "" ? (
    <p className="text-sm text-muted-foreground">
      <T>This message has no text.</T>
    </p>
  ) : (
    <PlainText text={message.text} foldQuotes={foldQuotes} />
  );
}

const mailboxes = (people: ReadonlyArray<EmailPerson>) => people.map(emailMailbox).join(", ");

/** One message. Only its first line shows until it is opened, unless it starts out open. */
export function EmailMessageCard(props: {
  readonly account: EmailAccount;
  readonly message: EmailMessage;
  readonly startsOpen: boolean;
  /** The first message holds the only copy of what it quotes. */
  readonly isFirst: boolean;
}) {
  const { message } = props;
  const [open, setOpen] = useState(props.startsOpen);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const files = message.attachments.filter(({ contentId }) => contentId === null);
  return (
    <article className="flex flex-col rounded-xl border border-border/60 bg-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full cursor-pointer items-baseline gap-2 rounded-xl px-3 pt-2.5 pb-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span dir="auto" className="max-w-1/2 shrink-0 truncate text-sm font-medium">
          {message.mine ? (
            <T context="who wrote an email: the person reading this">You</T>
          ) : (
            emailPersonName(message.from)
          )}
        </span>
        {message.draft ? (
          <Badge size="sm" variant="outline">
            <T context="an email that is not sent yet">Draft</T>
          </Badge>
        ) : null}
        <span dir="auto" className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {open ? null : splitQuotedEmail(message.text).own.slice(0, 200)}
        </span>
        {!open && files.length > 0 ? (
          <PaperclipIcon aria-hidden className="size-3.5 shrink-0 self-center opacity-60" />
        ) : null}
        <time dateTime={message.at} className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {open ? (
            formatDateTimeTimestamp(message.at, timestampFormat)
          ) : (
            <RelativeTime timestamp={message.at} />
          )}
        </time>
      </button>
      {open ? (
        <div className="flex flex-col gap-3 px-3 pb-3">
          <p dir="auto" className="-mt-2 text-xs wrap-anywhere text-muted-foreground">
            {message.from.name === "" || message.mine ? null : `${message.from.address} · `}
            {message.to.length === 0 ? null : (
              <T>
                To <Var>{mailboxes(message.to)}</Var>
              </T>
            )}
            {message.cc.length === 0 ? null : (
              <>
                {" · "}
                <T context="who else got a copy of an email">
                  Cc <Var>{mailboxes(message.cc)}</Var>
                </T>
              </>
            )}
            {message.replyTo.length === 0 ? null : (
              <>
                {" · "}
                <T>
                  Answers go to <Var>{mailboxes(message.replyTo)}</Var>
                </T>
              </>
            )}
          </p>
          <MessageBody account={props.account} message={message} foldQuotes={!props.isFirst} />
          <EmailAttachments account={props.account} messageId={message.id} attachments={files} />
        </div>
      ) : null}
    </article>
  );
}
