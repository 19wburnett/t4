import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { HandIcon } from "lucide-react";

import { needsYouCountAtom } from "~/state/needsYou";
import { Badge } from "../ui/badge";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";

/** Everything that waits for the user on every machine. Hidden while nothing does. */
export function NeedsYouLink(props: { readonly pathname: string }) {
  const count = useAtomValue(needsYouCountAtom);
  const { isMobile, setOpenMobile } = useSidebar();
  const isActive = props.pathname.startsWith("/needs-you");
  if (count === 0 && !isActive) return null;
  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={isActive}
            render={<Link to="/needs-you" />}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
            }}
          >
            <HandIcon aria-hidden />
            <span className="min-w-0 flex-1 truncate">
              <T context="page of threads waiting on the user">Needs you</T>
            </span>
            {count === 0 ? null : <Badge size="sm">{count}</Badge>}
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
