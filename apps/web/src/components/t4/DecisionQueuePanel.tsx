import type {
  DecisionItem,
  DecisionItemId,
  DecisionKind,
  DecisionResolution,
  DecisionStatus,
} from "@t3tools/contracts/decisionQueue";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { CheckIcon, InboxIcon, LockIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { ensureLocalApi } from "~/localApi";
import { ApprovalText } from "../chat/ApprovalText";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import {
  ALL_FILTER_VALUE,
  collectDistinctAgents,
  collectDistinctCompanies,
  companyKeyForDecision,
  companyLabelForKey,
  DECISION_KIND_LABELS,
  DECISION_STATUS_LABELS,
  filterDecisions,
  groupDecisions,
  isOwnerReviewHeldReply,
  type DecisionGroupBy,
} from "./decisionQueuePanel.logic";

export interface DecisionResolvePayload {
  readonly decisionId: DecisionItemId;
  readonly resolution: DecisionResolution;
  readonly decisionNote: string | null;
  readonly expectedPayloadHash: string;
}

export interface DecisionQueuePanelProps {
  readonly decisions: ReadonlyArray<DecisionItem>;
  readonly companyLabels?: Readonly<Record<string, string>>;
  readonly busyDecisionIds?: ReadonlySet<DecisionItemId>;
  readonly initialGroupBy?: DecisionGroupBy;
  readonly onResolve: (payload: DecisionResolvePayload) => void | Promise<void>;
}

const STATUS_BADGE_VARIANTS: Record<
  DecisionStatus,
  "warning" | "info" | "secondary" | "error" | "success"
> = {
  pending: "warning",
  approved: "info",
  declined: "secondary",
  quarantined: "error",
  expired: "secondary",
  executed: "success",
};

/** A list this short is quicker to read than to filter. */
const READ_WITHOUT_FILTERS = 6;

const ALL_DECISION_KINDS: ReadonlyArray<DecisionKind> = [
  "agent-reply-review",
  "website-action",
  "channel-send",
  "connector-mutation",
  "file-transfer",
  "release-approval",
];

const GROUP_BY_OPTIONS: ReadonlyArray<{
  readonly value: DecisionGroupBy;
  readonly label: string | Msg;
}> = [
  { value: "company", label: msg({ context: "decision queue group" })`Company` },
  { value: "kind", label: msg({ context: "decision queue group" })`Kind` },
  { value: "agent", label: msg({ context: "decision queue group" })`Agent` },
];

export function DecisionQueuePanel({
  decisions,
  companyLabels,
  busyDecisionIds,
  initialGroupBy = "company",
  onResolve,
}: DecisionQueuePanelProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const [companyFilter, setCompanyFilter] = useState<string>(ALL_FILTER_VALUE);
  const [kindFilter, setKindFilter] = useState<string>(ALL_FILTER_VALUE);
  const [agentFilter, setAgentFilter] = useState<string>(ALL_FILTER_VALUE);
  const [groupBy, setGroupBy] = useState<DecisionGroupBy>(initialGroupBy);
  const [includeResolved, setIncludeResolved] = useState(false);
  const [notesById, setNotesById] = useState<Readonly<Record<string, string>>>({});

  const pendingCount = decisions.filter((item) => item.status === "pending").length;
  const quarantinedCount = decisions.filter((item) => item.status === "quarantined").length;
  const companies = collectDistinctCompanies(decisions, companyLabels, resolveMessage);
  const agents = collectDistinctAgents(decisions);

  const visibleDecisions = filterDecisions(decisions, {
    companyKey: companyFilter,
    kind: kindFilter,
    actorAgent: agentFilter,
    includeResolved,
  });

  const groups = groupDecisions(visibleDecisions, groupBy, companyLabels, resolveMessage);
  const isLong =
    decisions.filter((item) => includeResolved || item.status === "pending").length >
    READ_WITHOUT_FILTERS;

  const hasActiveFilters =
    companyFilter !== ALL_FILTER_VALUE ||
    kindFilter !== ALL_FILTER_VALUE ||
    agentFilter !== ALL_FILTER_VALUE;

  const selectedGroupOption = GROUP_BY_OPTIONS.find((option) => option.value === groupBy);
  const selectedGroupLabel = selectedGroupOption
    ? resolveMessage(selectedGroupOption.label)
    : resolveMessage(GROUP_BY_OPTIONS[0]!.label);

  function handleNoteChange(decisionId: DecisionItemId, nextValue: string) {
    setNotesById((current) => ({ ...current, [decisionId]: nextValue }));
  }

  function handleResolveClick(item: DecisionItem, resolution: DecisionResolution) {
    const rawNote = notesById[item.id] ?? "";
    const trimmed = rawNote.trim();
    return onResolve({
      decisionId: item.id,
      resolution,
      decisionNote: trimmed.length > 0 ? trimmed : null,
      expectedPayloadHash: item.payloadHash,
    });
  }

  /** Each is on this page in full, and each is answered by itself, so one that fails stops no other. */
  async function approveAll(items: ReadonlyArray<DecisionItem>) {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Approve all ${{ count: items.length }}? They are done right away.`,
    );
    if (!confirmed) return;
    for (const item of items) await handleResolveClick(item, "approved");
  }

  function handleResetFilters() {
    setCompanyFilter(ALL_FILTER_VALUE);
    setKindFilter(ALL_FILTER_VALUE);
    setAgentFilter(ALL_FILTER_VALUE);
  }

  return (
    <section aria-labelledby="t4-decision-queue-heading" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 id="t4-decision-queue-heading" className="text-base font-semibold text-foreground">
            <T>Waiting for your OK</T>
          </h2>
          <Badge size="sm" variant={pendingCount > 0 ? "warning" : "secondary"}>
            {pendingCount}
          </Badge>
          {quarantinedCount > 0 ? (
            <Badge size="sm" variant="error">
              <ShieldAlertIcon aria-hidden />
              <T>
                <Var>{quarantinedCount}</Var> quarantined
              </T>
            </Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <Button
            aria-pressed={includeResolved}
            size="xs"
            variant={includeResolved ? "secondary" : "outline"}
            onClick={() => setIncludeResolved((current) => !current)}
          >
            {includeResolved ? gt`Showing all` : gt`Pending only`}
          </Button>
        </div>
      </header>

      {isLong || hasActiveFilters ? (
        <div
          aria-label={gt`Decision Queue filters`}
          className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card/50 p-3"
          role="region"
        >
          <div className="flex min-w-36 flex-col gap-1">
            <Label htmlFor="dq-filter-company">
              <T>Company</T>
            </Label>
            <Select
              value={companyFilter}
              onValueChange={(value) => setCompanyFilter(value ?? ALL_FILTER_VALUE)}
            >
              <SelectTrigger
                aria-label={gt`Filter by company`}
                id="dq-filter-company"
                size="compact"
              >
                <SelectValue>
                  {companyFilter === ALL_FILTER_VALUE
                    ? gt`All companies`
                    : companyLabelForKey(companyFilter, companyLabels, resolveMessage)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ALL_FILTER_VALUE}>
                  <T>All companies</T>
                </SelectItem>
                {companies.map((company) => (
                  <SelectItem key={company.key} value={company.key}>
                    {company.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex min-w-40 flex-col gap-1">
            <Label htmlFor="dq-filter-kind">
              <T>Kind</T>
            </Label>
            <Select
              value={kindFilter}
              onValueChange={(value) => setKindFilter(value ?? ALL_FILTER_VALUE)}
            >
              <SelectTrigger aria-label={gt`Filter by kind`} id="dq-filter-kind" size="compact">
                <SelectValue>
                  {kindFilter === ALL_FILTER_VALUE
                    ? gt`All kinds`
                    : resolveMessage(DECISION_KIND_LABELS[kindFilter as DecisionKind])}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ALL_FILTER_VALUE}>
                  <T>All kinds</T>
                </SelectItem>
                {ALL_DECISION_KINDS.map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {resolveMessage(DECISION_KIND_LABELS[kind])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex min-w-36 flex-col gap-1">
            <Label htmlFor="dq-filter-agent">
              <T>Agent</T>
            </Label>
            <Select
              value={agentFilter}
              onValueChange={(value) => setAgentFilter(value ?? ALL_FILTER_VALUE)}
            >
              <SelectTrigger aria-label={gt`Filter by agent`} id="dq-filter-agent" size="compact">
                <SelectValue>
                  {agentFilter === ALL_FILTER_VALUE ? gt`All agents` : agentFilter}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ALL_FILTER_VALUE}>
                  <T>All agents</T>
                </SelectItem>
                {agents.map((agent) => (
                  <SelectItem key={agent} value={agent}>
                    {agent}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="flex min-w-32 flex-col gap-1">
            <Label htmlFor="dq-group-by">
              <T>Group by</T>
            </Label>
            <Select
              value={groupBy}
              onValueChange={(value) => setGroupBy((value as DecisionGroupBy | null) ?? "company")}
            >
              <SelectTrigger aria-label={gt`Group decisions by`} id="dq-group-by" size="compact">
                <SelectValue>{selectedGroupLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {GROUP_BY_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {resolveMessage(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          {hasActiveFilters ? (
            <Button size="xs" variant="ghost" onClick={handleResetFilters}>
              <T>Reset filters</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      {groups.length === 0 ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <InboxIcon aria-hidden />
            </EmptyMedia>
            <EmptyTitle>
              <T>Nothing waits for your OK</T>
            </EmptyTitle>
            <EmptyDescription>
              {hasActiveFilters ? (
                <T>No decisions match the active filters.</T>
              ) : (
                <T>
                  When an agent wants to reach someone or change something for you, it asks here.
                </T>
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-5">
          {groups.map((group) => {
            const headingId = `dq-group-${groupBy}-${group.key}`;
            const pending = group.items.filter(({ status }) => status === "pending");
            return (
              <section
                key={group.key}
                aria-labelledby={headingId}
                className="flex flex-col gap-2.5"
              >
                <div className="flex items-center gap-2">
                  <h3
                    id={headingId}
                    className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    {group.label}
                  </h3>
                  <Badge size="sm" variant="secondary">
                    {group.items.length}
                  </Badge>
                  {pending.length > 1 ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={pending.some(({ id }) => busyDecisionIds?.has(id))}
                      onClick={() => void approveAll(pending)}
                    >
                      <CheckIcon aria-hidden />
                      {gt`Approve all ${{ count: pending.length }}`}
                    </Button>
                  ) : null}
                </div>

                <div className="flex flex-col gap-3">
                  {group.items.map((item) => {
                    const isHeldReply = isOwnerReviewHeldReply(item);
                    const isBusy = busyDecisionIds?.has(item.id) ?? false;
                    const noteValue = notesById[item.id] ?? "";
                    const noteInputId = `dq-note-${item.id}`;
                    const companyName = companyLabelForKey(
                      companyKeyForDecision(item),
                      companyLabels,
                      resolveMessage,
                    );

                    return (
                      <article
                        key={item.id}
                        aria-label={item.summary}
                        className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 shadow-xs"
                        data-decision-id={item.id}
                        data-decision-status={item.status}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-medium text-foreground">
                                {item.summary}
                              </span>
                              {item.status === "pending" ? null : (
                                <Badge size="sm" variant={STATUS_BADGE_VARIANTS[item.status]}>
                                  {resolveMessage(DECISION_STATUS_LABELS[item.status])}
                                </Badge>
                              )}
                              {isHeldReply ? (
                                <Badge size="sm" variant="warning">
                                  <LockIcon aria-hidden />
                                  <T>Owner review · Private</T>
                                </Badge>
                              ) : null}
                            </div>
                            <p dir="auto" className="text-xs text-muted-foreground">
                              {[item.actorAgent, companyName].join(" · ")}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-col gap-1.5">
                          {item.proposedAction === item.summary ? null : (
                            <p className="text-xs font-medium text-muted-foreground">
                              <T>
                                Proposed action:{" "}
                                <span className="font-normal text-foreground">
                                  <Var>{item.proposedAction}</Var>
                                </span>
                              </T>
                            </p>
                          )}
                          <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-muted/40 p-2.5">
                            <ApprovalText
                              text={item.payloadPreview}
                              label={item.summary}
                              className="max-h-96"
                            />
                          </div>
                        </div>

                        {item.privateContent !== undefined ? (
                          <div
                            aria-label={gt`Held owner-review reply`}
                            className="flex flex-col gap-1.5 rounded-md border border-warning/30 bg-warning/5 p-3"
                            data-slot="private-reply-preview"
                          >
                            <div className="flex items-center gap-1.5 text-xs font-medium text-warning-foreground">
                              <LockIcon aria-hidden className="size-3.5" />
                              <span>
                                <T>
                                  Held reply (Owner review: hidden from non-owners until approved)
                                </T>
                              </span>
                            </div>
                            <p className="text-xs whitespace-pre-wrap break-words text-foreground">
                              {item.privateContent}
                            </p>
                          </div>
                        ) : null}

                        {item.status === "quarantined" ? (
                          <p className="text-xs text-destructive-foreground">
                            {item.decisionNote ? (
                              <T>
                                Quarantined for owner-only review: <Var>{item.decisionNote}</Var>
                              </T>
                            ) : (
                              <T>Quarantined for owner-only review.</T>
                            )}
                          </p>
                        ) : null}

                        {item.status === "pending" ? (
                          <div className="flex flex-col gap-2 border-t border-border pt-3">
                            <div className="flex flex-col gap-1">
                              <Label htmlFor={noteInputId}>
                                <T>Note to them (optional)</T>
                              </Label>
                              <Textarea
                                disabled={isBusy}
                                id={noteInputId}
                                rows={1}
                                size="sm"
                                value={noteValue}
                                onChange={(event) => handleNoteChange(item.id, event.target.value)}
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <Button
                                disabled={isBusy}
                                size="sm"
                                variant="destructive-outline"
                                onClick={() => void handleResolveClick(item, "declined")}
                              >
                                <XIcon aria-hidden />
                                <T>Decline</T>
                              </Button>
                              <Button
                                disabled={isBusy}
                                size="sm"
                                variant="default"
                                onClick={() => void handleResolveClick(item, "approved")}
                              >
                                <CheckIcon aria-hidden />
                                <T>Approve</T>
                              </Button>
                            </div>
                          </div>
                        ) : item.decidedBy !== null || item.decisionNote !== null ? (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
                            {item.decidedBy !== null ? (
                              <span>
                                <T>
                                  Decided by <Var>{item.decidedBy}</Var>
                                </T>
                              </span>
                            ) : null}
                            {item.decisionNote !== null ? (
                              <span>
                                <T>
                                  Note: <Var>{item.decisionNote}</Var>
                                </T>
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
