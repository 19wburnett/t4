import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";

import { selectActiveRightPanel, useRightPanelStore } from "~/rightPanelStore";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { EmployeeFace } from "./EmployeeFace";
import { useEmployeeOf } from "./useTeam";

/** In an employee's chat: whose it is, and the way to their duties, memory and limits. */
export function EmployeeHeaderButton(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const employee = useEmployeeOf(props.threadRef);
  const isShown = useRightPanelStore(
    (state) => selectActiveRightPanel(state.byThreadKey, props.threadRef) === "employee",
  );
  if (employee === null) return null;
  const label = gt`${{ name: employee.name }}'s duties, memory and limits`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          size="xs"
          variant="outline"
          aria-label={label}
          aria-pressed={isShown}
          onClick={() => {
            const panel = useRightPanelStore.getState();
            if (isShown) panel.close(props.threadRef);
            else panel.open(props.threadRef, "employee");
          }}
        />
      }
    >
      <EmployeeFace employeeId={employee.id} dimmed={employee.paused} className="size-4.5" />
      <span className="max-w-40 truncate max-sm:hidden">{employee.role}</span>
    </SharedTooltipTrigger>
  );
}
