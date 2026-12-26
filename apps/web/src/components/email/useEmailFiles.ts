import { distinctFileNames, emailAttachedFiles, emailFile } from "@t3tools/client-runtime/email";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EmailAttachment, EmailConversation, EmailMessage } from "@t3tools/contracts/email";
import { msg } from "gt-react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { randomUUID } from "~/lib/utils";
import { assetEnvironment } from "~/state/assets";
import { type EmailAccount, emailEnvironment } from "~/state/email";
import { usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { m } from "~/t4/messages";

import { composerFilesHaveSameBytes } from "../chat/composerAttachmentFiles";
import { toastManager } from "../ui/toast";

type LoadedFile =
  | { readonly file: File }
  /** Why it is missing, or null when there is nothing to say, such as after a cancel. */
  | { readonly file: null; readonly failure: string | null };

/** Gets one attachment from Gmail through the machine that is signed in to it. */
export function useEmailFile({ environmentId, connectorId }: EmailAccount) {
  const openAttachment = useAtomCommand(emailEnvironment.openAttachment, { reportFailure: false });
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, { reportFailure: false });
  const connection = usePreparedConnection(environmentId);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  return async (
    messageId: EmailMessage["id"],
    { partId }: Pick<EmailAttachment, "partId">,
  ): Promise<LoadedFile> => {
    const opened = await openAttachment({
      environmentId,
      input: { connectorId, messageId, partId },
    });
    if (opened._tag === "Failure") {
      return {
        file: null,
        failure: isAtomCommandInterrupted(opened)
          ? null
          : thrownErrorMessage(squashAtomCommandFailure(opened), m),
      };
    }
    const { attachmentId, name, mimeType } = opened.value;
    const link = await createUrl({
      environmentId,
      input: {
        resource: {
          _tag: "attachment",
          attachmentId,
          fileName: name,
          mimeType,
          disposition: "inline",
        },
      },
    });
    const url =
      link._tag === "Success" && httpBaseUrl !== null
        ? resolveAssetUrl(httpBaseUrl, link.value.relativeUrl)
        : null;
    const response = url === null ? null : await fetch(url).catch(() => null);
    const bytes = response?.ok ? await response.blob().catch(() => null) : null;
    return bytes === null
      ? { file: null, failure: m(msg("The connection was lost while loading it.")) }
      : { file: new File([bytes], name, { type: mimeType }) };
  };
}

/** A conversation as files for a chat: the email itself, then what came along with it. */
export function useEmailAsFiles(account: EmailAccount) {
  const loadFile = useEmailFile(account);
  return async (conversation: EmailConversation): Promise<ReadonlyArray<File>> => {
    const loaded = await Promise.all(
      emailAttachedFiles(conversation).map(async ({ messageId, attachment }) => {
        const { file, ...missing } = await loadFile(messageId, attachment);
        if ("failure" in missing) {
          toastManager.add({
            type: "warning",
            title: m(msg`${{ name: attachment.name }} is not attached`),
            description: missing.failure ?? undefined,
          });
        }
        return { messageId, file };
      }),
    );
    const files: Array<{ readonly messageId: EmailMessage["id"]; readonly file: File }> = [];
    for (const { messageId, file } of loaded) {
      if (file === null) continue;
      const isCopy = await Promise.all(
        files
          .filter((other) => other.file.name === file.name)
          .map((other) => composerFilesHaveSameBytes(other.file, file)),
      );
      if (!isCopy.includes(true)) files.push({ messageId, file });
    }
    const names = distinctFileNames(files.map(({ file }) => file.name));
    const { name, text } = emailFile(conversation, {
      code: randomUUID().slice(0, 8),
      files: files.map(({ messageId }, index) => ({ messageId, name: names[index]! })),
    });
    return [
      new File([text], name, { type: "message/rfc822" }),
      ...files.map(({ file }, index) =>
        file.name === names[index] ? file : new File([file], names[index]!, { type: file.type }),
      ),
    ];
  };
}
