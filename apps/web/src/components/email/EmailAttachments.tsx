import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import type { EmailAttachment, EmailMessage } from "@t3tools/contracts/email";
import { useGT, useMessages } from "gt-react";
import { PaperclipIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import type { EmailAccount } from "~/state/email";

import { AttachmentFilePreview } from "../files/AttachmentFilePreview";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useEmailFile } from "./useEmailFiles";

/** The files that came with a message. One opens in the app's own viewer, which can save it. */
export function EmailAttachments(props: {
  readonly account: EmailAccount;
  readonly messageId: EmailMessage["id"];
  readonly attachments: ReadonlyArray<EmailAttachment>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const loadFile = useEmailFile(props.account);
  const [loading, setLoading] = useState<string | null>(null);
  const [open, setOpen] = useState<File | null>(null);
  if (props.attachments.length === 0) return null;
  const show = async (attachment: EmailAttachment) => {
    setLoading(attachment.partId);
    const loaded = await loadFile(props.messageId, attachment);
    setLoading((current) => (current === attachment.partId ? null : current));
    if (loaded.file !== null) setOpen(loaded.file);
    else if (loaded.failure !== null) {
      toastManager.add({
        type: "error",
        title: gt`Could not open ${{ name: attachment.name }}`,
        description: loaded.failure,
      });
    }
  };
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={gt`Attached files`}>
      {props.attachments.map((attachment) => (
        <li key={attachment.partId} className="max-w-full">
          <Button
            size="sm"
            variant="outline"
            className="max-w-full"
            disabled={loading === attachment.partId}
            onClick={() => void show(attachment)}
          >
            {loading === attachment.partId ? (
              <Spinner aria-hidden />
            ) : (
              <PaperclipIcon aria-hidden />
            )}
            <span dir="auto" className="truncate">
              {attachment.name}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatAttachmentSize(attachment.sizeBytes, messages, locale)}
            </span>
          </Button>
        </li>
      ))}
      {open === null ? null : (
        <Dialog
          open
          onOpenChange={(next) => {
            if (!next) setOpen(null);
          }}
        >
          <DialogPopup
            className="h-[min(85vh,52rem)] max-w-4xl overflow-hidden"
            showCloseButton={false}
          >
            <DialogTitle className="sr-only">{open.name}</DialogTitle>
            <AttachmentFilePreview
              name={open.name}
              mimeType={open.type}
              sizeBytes={open.size}
              file={open}
              origin={gt({ context: "where a file comes from: an email" })`Email`}
              onClose={() => setOpen(null)}
            />
          </DialogPopup>
        </Dialog>
      )}
    </ul>
  );
}
