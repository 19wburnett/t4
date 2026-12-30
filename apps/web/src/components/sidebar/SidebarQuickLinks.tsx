import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { LayersIcon, LayoutDashboardIcon, MailIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { emailAccountsAtom } from "~/state/email";
import { useServerConfigs } from "~/state/entities";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";

function QuickLink(props: {
  readonly icon: ReactNode;
  readonly isActive: boolean;
  readonly label: string;
  readonly link: ReactElement<Record<string, unknown>>;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={props.label}
            isActive={props.isActive}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
            }}
            render={props.link}
            size="icon"
          >
            {props.icon}
          </SidebarMenuButton>
        }
        label={props.label}
      />
    </SidebarMenuItem>
  );
}

/** Pages of the whole company, as one row of icons. */
export function SidebarQuickLinks({ pathname }: { readonly pathname: string }) {
  const gt = useGT();
  const { accounts } = useAtomValue(emailAccountsAtom);
  const hasArtifacts = [...useServerConfigs().values()].some(
    (config) => config.environment.capabilities.artifacts === true,
  );
  return (
    <SidebarGroup>
      <SidebarMenu className="flex-row items-center">
        <QuickLink
          icon={<LayoutDashboardIcon aria-hidden />}
          isActive={pathname.startsWith("/team")}
          label={gt`Overview`}
          link={<Link to="/team" />}
        />
        {accounts.length === 0 ? null : (
          <QuickLink
            icon={<MailIcon aria-hidden />}
            isActive={pathname.startsWith("/email")}
            label={gt({ context: "page with someone's email" })`Email`}
            link={<Link to="/email" search={{}} />}
          />
        )}
        {hasArtifacts ? (
          <QuickLink
            icon={<LayersIcon aria-hidden />}
            isActive={pathname.startsWith("/artifacts")}
            label={gt`Artifacts`}
            link={<Link to="/artifacts" search={{}} />}
          />
        ) : null}
      </SidebarMenu>
    </SidebarGroup>
  );
}
