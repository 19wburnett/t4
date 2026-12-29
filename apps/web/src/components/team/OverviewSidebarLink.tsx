import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { LayoutDashboardIcon } from "lucide-react";

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";

/** Opens the company at a glance. */
export function OverviewSidebarLink(props: { readonly pathname: string }) {
  const { isMobile, setOpenMobile } = useSidebar();
  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={props.pathname.startsWith("/team")}
            render={<Link to="/team" />}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
            }}
          >
            <LayoutDashboardIcon aria-hidden />
            <span>
              <T>Overview</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
