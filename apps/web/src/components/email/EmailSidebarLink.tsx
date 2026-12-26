import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { MailIcon } from "lucide-react";

import { emailAccountsAtom } from "~/state/email";

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";

/** Opens the owner's mail. Hidden until a Google account is connected. */
export function EmailSidebarLink(props: { readonly pathname: string }) {
  const { isMobile, setOpenMobile } = useSidebar();
  const { accounts } = useAtomValue(emailAccountsAtom);
  if (accounts.length === 0) return null;
  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={props.pathname.startsWith("/email")}
            render={<Link to="/email" search={{}} />}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
            }}
          >
            <MailIcon aria-hidden />
            <span>
              <T context="page with someone's email">Email</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
