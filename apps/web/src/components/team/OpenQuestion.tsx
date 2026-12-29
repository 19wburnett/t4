import { useAtomValue } from "@effect/atom-react";
import type { EmployeeWorkItem } from "@t3tools/contracts/team";
import type { CompanyBrainRecordId } from "@t3tools/contracts/companyBrain";
import { useGT } from "gt-react";
import { MessageCircleQuestionIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { teamEnvironment, type TeamPlace } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { LineForm } from "./LineForm";
import { reportTeamFailure } from "./reportTeamFailure";

/** What an AI employee needs from the owner to go on, with room for the answer. */
export function OpenQuestion(props: {
  readonly place: TeamPlace;
  readonly employeeId: CompanyBrainRecordId;
  readonly item: EmployeeWorkItem;
  /** Who asks, where that is not clear from the chat it is in. */
  readonly from?: ReactNode;
}) {
  const { place, employeeId, item, from } = props;
  const { environmentId, projectId } = place;
  const gt = useGT();
  const canAnswer = useAtomValue(teamEnvironment.update.permissionAtom(environmentId));
  const update = useAtomCommand(teamEnvironment.update, { reportFailure: false });
  const [answering, setAnswering] = useState(false);

  const answer = async (note: string) => {
    setAnswering(true);
    const result = await update({
      environmentId,
      input: { projectId, employeeId, work: { _tag: "answer", id: item.id, note } },
    });
    setAnswering(false);
    if (result._tag === "Success") return true;
    reportTeamFailure(gt`Could not send your answer`, result);
    return false;
  };

  return (
    <div
      role="group"
      aria-label={item.title}
      className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border/60 bg-card p-3"
    >
      {from}
      <div className="flex min-w-0 items-start gap-2">
        <MessageCircleQuestionIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <span dir="auto" className="min-w-0 text-sm font-medium text-foreground wrap-anywhere">
          {item.title}
        </span>
      </div>
      <p dir="auto" className="text-sm wrap-anywhere whitespace-pre-wrap text-foreground/85">
        {item.note}
      </p>
      {canAnswer ? (
        <LineForm
          label={gt`Your answer`}
          placeholder={gt`Your answer`}
          maxLength={900}
          busy={answering}
          onSubmit={answer}
        />
      ) : null}
    </div>
  );
}
