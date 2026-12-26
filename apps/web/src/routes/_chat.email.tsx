import { EmailConversationId } from "@t3tools/contracts/email";
import { createFileRoute } from "@tanstack/react-router";

import { EmailPage } from "../components/email/EmailPage";

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() !== "" && value.length <= max ? value : undefined;

export const Route = createFileRoute("/_chat/email")({
  validateSearch: (search): { readonly account?: string; readonly id?: EmailConversationId } => {
    const account = text(search.account, 320);
    const id = text(search.id, 128);
    return {
      ...(account === undefined ? {} : { account }),
      ...(id === undefined || !/^[\w-]+$/.test(id) ? {} : { id: EmailConversationId.make(id) }),
    };
  },
  component: EmailPage,
});
