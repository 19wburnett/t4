import { emailMailbox, emailReplyRecipients } from "@t3tools/client-runtime/email";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
} from "@t3tools/client-runtime/state/runtime";
import type { EmailConversation } from "@t3tools/contracts/email";
import { T, useGT, Var } from "gt-react";
import { ReplyAllIcon, ReplyIcon, SendHorizontalIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import { type EmailAccount, emailEnvironment } from "~/state/email";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { useEmailReplyStore } from "./emailReplyStore";
import { reportEmailFailure } from "./reportEmailFailure";

/** Answers the newest message. The owner writes and sends it, so nobody is asked to approve it. */
export function EmailReply(props: {
  readonly account: EmailAccount;
  readonly conversation: EmailConversation;
}) {
  const { account, conversation } = props;
  const gt = useGT();
  const key = `${conversation.account}:${conversation.id}`;
  const reply = useEmailReplyStore(({ replies }) => replies.get(key));
  const setReply = useEmailReplyStore((store) => store.setReply);
  const send = useAtomCommand(emailEnvironment.reply, { reportFailure: false });
  if (reply === undefined) {
    const newest = conversation.messages.findLast(({ draft }) => !draft);
    if (newest === undefined) return null;
    const start = (everyone: boolean) => {
      const { to, cc } = emailReplyRecipients(newest, conversation.account, everyone);
      setReply(key, {
        messageId: newest.id,
        to: to.map(emailMailbox),
        cc: cc.map(emailMailbox),
        text: "",
        state: "writing",
      });
    };
    const hasOthers = emailReplyRecipients(newest, conversation.account, true).cc.length > 0;
    return (
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => start(false)}>
          <ReplyIcon aria-hidden />
          <T context="button, answers an email">Reply</T>
        </Button>
        {hasOthers ? (
          <Button size="sm" variant="outline" onClick={() => start(true)}>
            <ReplyAllIcon aria-hidden />
            <T>Reply to all</T>
          </Button>
        ) : null}
      </div>
    );
  }
  const isSending = reply.state === "sending";
  const canSend = reply.text.trim() !== "" && reply.to.length > 0 && !isSending;
  const submit = async () => {
    if (!canSend) return;
    setReply(key, { ...reply, state: "sending" });
    const sent = await send({
      environmentId: account.environmentId,
      input: {
        connectorId: account.connectorId,
        conversationId: conversation.id,
        messageId: reply.messageId,
        to: reply.to,
        cc: reply.cc,
        text: reply.text.trim(),
      },
    });
    if (sent._tag === "Success" && sent.value.confirmed) {
      setReply(key, null);
      toastManager.add({ type: "success", title: gt`Answer sent` });
    } else if (
      sent._tag === "Success" ||
      isAtomCommandInterrupted(sent) ||
      isAtomCommandOutcomeUnknown(sent)
    ) {
      setReply(key, { ...reply, state: "unsure" });
      toastManager.add({
        type: "warning",
        title: gt`Your answer may have gone out`,
        description: gt`Look at the conversation before you send it again.`,
      });
    } else {
      setReply(key, { ...reply, state: "writing" });
      reportEmailFailure(gt`Your answer was not sent`, sent);
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    void submit();
  };
  return (
    <form
      className="flex flex-col gap-2 rounded-xl border border-border/60 bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p dir="auto" className="text-xs wrap-anywhere text-muted-foreground">
        <T>
          To <Var>{reply.to.join(", ")}</Var>
        </T>
        {reply.cc.length === 0 ? null : (
          <>
            {" · "}
            <T context="who else got a copy of an email">
              Cc <Var>{reply.cc.join(", ")}</Var>
            </T>
          </>
        )}
      </p>
      <Textarea
        autoFocus
        rows={5}
        value={reply.text}
        disabled={isSending}
        aria-label={gt`Your answer`}
        placeholder={gt`Write your answer`}
        onChange={(event) => setReply(key, { ...reply, text: event.currentTarget.value })}
        onKeyDown={onKeyDown}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {reply.state === "unsure" ? (
          <p role="status" className="min-w-0 flex-1 basis-60 text-xs text-warning-foreground">
            <T>
              This may have gone out already. Look at the conversation before you send it again.
            </T>
          </p>
        ) : null}
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={isSending}
          onClick={() => setReply(key, null)}
        >
          <T context="button, throws away an answer that is being written">Discard</T>
        </Button>
        <Button size="sm" type="submit" disabled={!canSend}>
          {isSending ? <Spinner aria-hidden /> : <SendHorizontalIcon aria-hidden />}
          {reply.state === "unsure" ? (
            <T>Send again</T>
          ) : (
            <T context="button, sends an email">Send</T>
          )}
        </Button>
      </div>
    </form>
  );
}
