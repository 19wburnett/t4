import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { TeamMember } from "@t3tools/client-runtime/state/team";
import type { EmailConversation } from "@t3tools/contracts/email";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, MessageSquarePlusIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useSidebarPendingFileDropStore } from "~/sidebarPendingFileDropStore";
import type { EmailAccount } from "~/state/email";

import { EmployeeFace } from "../team/EmployeeFace";
import { placesOf, useOpenEmployee, useShownCompanies, useTeam } from "../team/useTeam";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useEmailAsFiles } from "./useEmailFiles";
import { useStillOpen } from "./useStillOpen";

/**
 * Puts the email into a chat's message box, as if its files were dropped there. The person says
 * what they want in the same box as always, so talking, models and sending work as they know them.
 */
export function EmailWorkActions(props: {
  readonly account: EmailAccount;
  readonly conversation: EmailConversation;
}) {
  const gt = useGT();
  const team = useTeam(useShownCompanies().map(placesOf));
  const openEmployee = useOpenEmployee();
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();
  const scratchOn = scratchEnvironmentId(props.account.environmentId);
  const asFiles = useEmailAsFiles(props.account);
  const [busy, setBusy] = useState(false);
  const stillOpen = useStillOpen();

  /** The files first: they can take a moment, and the chat opens with everything in it. */
  const bringTo = async (openChat: () => Promise<ComposerThreadTarget | null>) => {
    setBusy(true);
    const files = await asFiles(props.conversation);
    if (!stillOpen.current) return;
    const target = await openChat();
    if (target !== null) {
      useSidebarPendingFileDropStore.getState().queuePendingFileDrop({ target, files: [...files] });
    }
    setBusy(false);
  };
  /** Where a new chat goes anyway, or without a project for someone who has none yet. */
  const newChat = async () => {
    const scratch =
      defaultProjectRef === null && scratchOn !== null ? await openScratchProject(scratchOn) : null;
    const place =
      defaultProjectRef ??
      (scratch === null ? null : scopeProjectRef(scratch.environmentId, scratch.id));
    if (place === null) return null;
    const opened = await handleNewThread(place).catch(() => null);
    if (opened === null) {
      toastManager.add({ type: "error", title: gt`Could not start a new thread` });
      return null;
    }
    return opened.draftId;
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        disabled={busy || (defaultProjectRef === null && scratchOn === null)}
        onClick={() => void bringTo(newChat)}
      >
        {busy ? <Spinner aria-hidden /> : <MessageSquarePlusIcon aria-hidden />}
        <T context="button on an email: starts a chat with an agent about it">New chat</T>
      </Button>
      {team.length === 0 ? null : (
        <Menu>
          <MenuTrigger render={<Button size="sm" variant="outline" disabled={busy} />}>
            <UsersIcon aria-hidden />
            <T context="button on an email: opens a list of the AI employees to pass it to">
              Give to
            </T>
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuGroup>
              <MenuGroupLabel>
                <T context="a company's AI employees">Team</T>
              </MenuGroupLabel>
              {team.map((member: TeamMember) => (
                <MenuItem
                  key={`${member.environmentId}:${member.projectId}:${member.id}`}
                  onClick={() => void bringTo(() => openEmployee(member))}
                >
                  <EmployeeFace employeeId={member.id} className="size-5" />
                  <span dir="auto" className="truncate">
                    {member.name}
                  </span>
                  <MenuItemDetail>{member.role}</MenuItemDetail>
                </MenuItem>
              ))}
            </MenuGroup>
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}
