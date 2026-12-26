import type { EmailMessageId } from "@t3tools/contracts/email";
import { create } from "zustand";

export interface UnsentReply {
  /** What it answers and who gets it, as that was when the owner started writing. */
  readonly messageId: EmailMessageId;
  readonly to: ReadonlyArray<string>;
  readonly cc: ReadonlyArray<string>;
  readonly text: string;
  /** `unsure` once it was sent and nobody could say whether it went out. */
  readonly state: "writing" | "sending" | "unsure";
}

interface EmailReplyStore {
  readonly replies: ReadonlyMap<string, UnsentReply>;
  readonly setReply: (key: string, reply: UnsentReply | null) => void;
}

/**
 * Answers being written or sent, by account and conversation. They live here and not in the reply
 * box, so another email in between neither loses one nor lets it be sent a second time.
 */
export const useEmailReplyStore = create<EmailReplyStore>()((set) => ({
  replies: new Map(),
  setReply: (key, reply) =>
    set(({ replies }) => {
      const next = new Map(replies);
      if (reply === null) next.delete(key);
      else next.set(key, reply);
      return { replies: next };
    }),
}));
