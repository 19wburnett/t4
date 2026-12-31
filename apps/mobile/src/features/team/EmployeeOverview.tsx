import { useAppForeground } from "../../lib/appState";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { teamMeshEnvironment } from "../../state/teamMesh.ts";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { useIsFocused } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { type EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  buildEmployeeOrgTree,
  type EmployeeOrgNode,
  teamOverview,
  improvementRequest,
  inviteCounts,
  machineReadings,
  PERFORMANCE,
  performanceDraft,
  editablePerformanceFields,
  financialSources,
  performanceFields,
  performanceMetrics,
  performanceEdit,
  monthlyPerformance,
  performanceChart,
  performanceTrend,
  type PerformanceMonth,
  employeeSettingsChange,
  employeeSettingsDraft,
  newKpiDraft,
  toggleKpiFocus,
  toggleKpiSource,
  workItemMark,
  COUNTED_BY_T4,
  kpiSourceText,
  kpiStandingText,
  type TeamMember,
  type KpiDraft,
} from "@t3tools/client-runtime/state/team";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TeamUpdateInput } from "@t3tools/contracts/team";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { serverEnvironment } from "../../state/server.ts";
import {
  coverageAtom,
  companyBrainEnvironment,
  hasEmployeeWorkAtom,
  placeTeamAtom,
  teamEnvironment,
} from "../../state/team.ts";
import { msg, useMessages, useLocale } from "gt-react-native";
import { appAtomRegistry } from "../../state/atom-registry";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SettingsSection as Section } from "../settings/components/SettingsSection";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { View } from "react-native";

export function EmployeeOverview({
  company,
  onOpenThread,
  inbox,
}: {
  readonly inbox: boolean;
  readonly company: EnvironmentProject;
  readonly onOpenThread: (threadId: ThreadId, title: string) => void;
}) {
  const m = useMessages();

  const locale = useLocale();
  const { environmentId, id: projectId } = company;
  const supported = useAtomValue(hasEmployeeWorkAtom(environmentId));
  const canChange = useAtomValue(teamEnvironment.update.permissionAtom(environmentId));
  const canDesign = useAtomValue(teamEnvironment.design.permissionAtom(environmentId));
  const canPause = useAtomValue(teamEnvironment.setPaused.permissionAtom(environmentId));
  const team = useAtomValue(placeTeamAtom(JSON.stringify([environmentId, projectId])));
  const orgTree = buildEmployeeOrgTree(team);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const modelSelection = scheduledTaskDefaultModel(config, company);
  const gaps = useAtomValue(coverageAtom(JSON.stringify([environmentId, projectId])));
  const { stats, refinements, changes } = teamOverview(team, m);
  const questions = inbox
    ? team.flatMap((member) =>
        (member.board?.work ?? [])
          .filter((item) => item.state === "needs_owner")
          .map((item) => ({ member, item, key: item.id })),
      )
    : [];
  const [wish, setWish] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [expandedManagers, setExpandedManagers] = useState<ReadonlySet<string>>(() => new Set());
  if (!supported) return null;
  const toggleManager = (employeeId: string) => {
    setExpandedManagers((current) => {
      const next = new Set(current);
      if (next.has(employeeId)) next.delete(employeeId);
      else next.add(employeeId);
      return next;
    });
  };

  const report = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      m(msg("Something went wrong")),
      error instanceof Error ? error.message : m(msg("Try again.")),
    );
  };
  const run = async (operation: () => Promise<boolean>) => {
    if (busy) return false;
    setBusy(true);
    return operation().finally(() => setBusy(false));
  };
  const save = (employee: TeamMember, changes: Omit<TeamUpdateInput, "employeeId" | "projectId">) =>
    run(async () => {
      const result = await runAtomCommand(
        appAtomRegistry,
        teamEnvironment.update,
        { environmentId, input: { projectId, employeeId: employee.id, ...changes } },
        { reportFailure: false },
      );
      if (result._tag === "Failure") {
        report(result);
        return false;
      }
      return true;
    });
  const design = (request: string) =>
    run(async () => {
      if (!modelSelection) return false;
      const result = await runAtomCommand(
        appAtomRegistry,
        teamEnvironment.design,
        { environmentId, input: { projectId, modelSelection, wish: request.trim() } },
        { reportFailure: false },
      );
      if (result._tag === "Failure") {
        report(result);
        return false;
      }
      onOpenThread(result.value.threadId, m(msg("Design with AI")));
      return true;
    });
  const pause = (member: TeamMember) =>
    run(async () => {
      const result = await runAtomCommand(
        appAtomRegistry,
        teamEnvironment.setPaused,
        { environmentId, input: { projectId, employeeId: member.id, paused: !member.paused } },
        { reportFailure: false },
      );
      if (result._tag === "Failure") {
        report(result);
        return false;
      }
      return true;
    });
  if (inbox)
    return (
      <>
        {questions.length > 0 ? (
          <Section title={m(msg("Needs you"))} separated>
            {questions.map(({ key, member, item }) => (
              <View className="gap-3 p-4" key={key}>
                <Text className="text-base font-medium text-foreground">
                  {member.name} · {item.title}
                </Text>
                {item.note ? (
                  <Text className="text-sm text-foreground-muted">{item.note}</Text>
                ) : null}
                {canChange ? (
                  <WorkEntry
                    label={m(msg("Your answer"))}
                    busy={busy}
                    send={(note) => save(member, { work: { _tag: "answer", id: item.id, note } })}
                  />
                ) : null}
              </View>
            ))}
          </Section>
        ) : null}
      </>
    );
  return (
    <>
      <Section title={m(msg("Employee KPIs"))}>
        <View className="gap-2 p-4">
          {stats.map((stat) => (
            <Gauge
              key={stat.label}
              label={stat.label}
              value={stat.total ? stat.count + " / " + stat.total : "–"}
              percent={stat.total ? (100 * stat.count) / stat.total : 0}
            />
          ))}
        </View>
      </Section>
      {refinements.length || gaps.length ? (
        <Section title={m(msg("Things to refine"))} separated>
          {gaps.map((item) => (
            <Text key={item.key} className="p-4 text-sm text-foreground">
              {m(item.label)}
            </Text>
          ))}
          {refinements.map(({ member, issue }) => (
            <View key={member.id} className="gap-2 p-4">
              <Text className="text-sm text-foreground">
                {member.name} · {issue}
              </Text>
              {canDesign && modelSelection ? (
                <Button
                  fullWidth
                  disabled={busy}
                  label={m(msg("Improve with AI"))}
                  onPress={() => void design(improvementRequest(member, issue, m))}
                />
              ) : null}
            </View>
          ))}
        </Section>
      ) : null}
      {changes.length ? (
        <Section title={m(msg("Instruction changes"))} separated>
          {changes.map(({ member, at, readings }) => (
            <View key={member.id + at} className="gap-2 p-4">
              <Text className="text-sm text-foreground">
                {member.name} · {at.slice(0, 10)}
              </Text>
              {readings.map((r) => (
                <Text key={r.name} className="text-sm text-foreground">
                  {r.name} · {String(r.before)}
                  {r.unit ?? ""} → {String(r.after)}
                  {r.unit ?? ""}
                </Text>
              ))}
            </View>
          ))}
        </Section>
      ) : null}
      {(() => {
        const renderBranch = (
          node: EmployeeOrgNode<TeamMember>,
          managerName?: string,
        ): ReactNode => {
          const { member, reports, totalReports } = node;
          const { name, board, id } = member;
          const reportsOpen = expandedManagers.has(id);
          return (
            <View key={id} className={managerName ? "gap-3 pl-4" : "gap-3"}>
              <Section
                title={[
                  name,
                  member.role,
                  managerName ? m(msg`Reports to ${{ name: managerName }}`) : "",
                  member.paused ? m(msg("Paused")) : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <View className="gap-3 p-4">
                  {member.lead ? (
                    <Text className="text-base font-medium text-foreground">
                      {m(msg("Runs the team"))}
                    </Text>
                  ) : null}
                  {board?.kpis.map((kpi) => (
                    <View className="gap-2" key={kpi.name}>
                      <Text className="text-base font-medium text-foreground">{kpi.name}</Text>
                      <Text className="text-sm text-foreground-muted">
                        {kpiStandingText(kpi, locale, m)}
                        {kpi.focus ? ` · ${m(msg("Team focus"))}` : ""}
                        {kpiSourceText(kpi, m) === null ? "" : ` · ${kpiSourceText(kpi, m)}`}
                      </Text>
                    </View>
                  ))}
                  {reports.length > 0 ? (
                    <Button
                      fullWidth
                      label={
                        reportsOpen
                          ? m(msg`Hide ${{ count: totalReports }} direct reports`)
                          : m(msg`Show ${{ count: totalReports }} direct reports`)
                      }
                      onPress={() => toggleManager(id)}
                    />
                  ) : null}
                  {board && canChange ? (
                    <Button
                      fullWidth
                      label={editing === id ? m(msg("Close")) : m(msg("Manage"))}
                      onPress={() => setEditing(editing === id ? null : id)}
                    />
                  ) : null}
                  {editing === id && board && canChange ? (
                    <View className="gap-2">
                      <Editor
                        member={member}
                        busy={busy}
                        save={async (changes) => {
                          if (await save(member, changes)) setEditing(null);
                        }}
                      />
                      <WorkEntry
                        label={m(msg("Something to do"))}
                        busy={busy}
                        add
                        send={(title) => save(member, { work: { _tag: "add", title } })}
                      />
                      {board.work
                        .filter((item) => item.state !== "done" && item.state !== "dropped")
                        .map((item) => (
                          <View className="gap-2" key={item.id}>
                            <Text className="text-base font-medium text-foreground">
                              {[item.title, workItemMark(item, m)]
                                .filter((part) => part !== null)
                                .join(" · ")}
                            </Text>
                            {item.note ? (
                              <Text className="text-sm text-foreground-muted">{item.note}</Text>
                            ) : null}
                            <Button
                              fullWidth
                              disabled={busy}
                              tone="danger"
                              label={m(msg("Remove"))}
                              onPress={() =>
                                void save(member, { work: { _tag: "drop", id: item.id } })
                              }
                            />
                          </View>
                        ))}
                      {canDesign && modelSelection ? (
                        <Button
                          fullWidth
                          disabled={busy}
                          label={m(msg("Improve with AI"))}
                          onPress={() =>
                            void design(m(msg`Help me make ${{ name }} better at their job.`))
                          }
                        />
                      ) : null}
                      {canPause ? (
                        <Button
                          fullWidth
                          disabled={busy}
                          label={member.paused ? m(msg("Resume")) : m(msg("Pause"))}
                          onPress={() => void pause(member)}
                        />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </Section>
              {reportsOpen ? reports.map((child) => renderBranch(child, name)) : null}
            </View>
          );
        };
        return orgTree.map((node) => renderBranch(node));
      })()}
      {canDesign ? (
        <Section title={m(msg("Hire an AI employee"))}>
          <View className="gap-3 p-4">
            <Text className="text-sm text-foreground-muted">
              {m(msg("What should someone take off your hands?"))}
            </Text>
            <Field label={m(msg("Job"))} value={wish} change={setWish} />
            {!modelSelection ? (
              <Text className="text-sm text-foreground-muted">
                {m(msg("Connect a provider in Settings > Providers first."))}
              </Text>
            ) : null}
            <Button
              label={m(msg("Design with AI"))}
              tone="primary"
              fullWidth
              disabled={busy || !modelSelection || !wish.trim() || wish.trim().length > 8000}
              onPress={() => void design(wish)}
            />
          </View>
        </Section>
      ) : null}
    </>
  );
}

function WorkEntry(props: {
  readonly busy: boolean;
  readonly label: string;
  readonly add?: boolean;
  readonly send: (text: string) => Promise<boolean>;
}) {
  const m = useMessages();
  const [text, setText] = useState("");
  const [version, setVersion] = useState(0);
  return (
    <View className="gap-2">
      <Field key={version} label={props.label} value={text} change={setText} />
      <Button
        fullWidth
        tone="primary"
        label={props.add ? m(msg("Add")) : m(msg("Send"))}
        disabled={props.busy || !text.trim() || text.trim().length > (props.add ? 200 : 900)}
        onPress={() =>
          void props.send(text.trim()).then((ok) => {
            if (ok) {
              setText("");
              setVersion((v) => v + 1);
            }
          })
        }
      />
    </View>
  );
}

function Editor(props: {
  readonly member: TeamMember;
  readonly busy: boolean;
  readonly save: (change: Omit<TeamUpdateInput, "projectId" | "employeeId">) => Promise<void>;
}) {
  const m = useMessages();
  const [draft, set] = useState(() => employeeSettingsDraft(props.member));
  const change = employeeSettingsChange(draft, props.member);
  const edit = (key: number, patch: Partial<KpiDraft>) =>
    set((d) => ({ ...d, numbers: d.numbers.map((n) => (n.key === key ? { ...n, ...patch } : n)) }));
  return (
    <View className="gap-2">
      <Button
        fullWidth
        label={(draft.lead ? "✓ " : "") + m(msg("Runs the team"))}
        onPress={() => set({ ...draft, lead: !draft.lead })}
      />
      <Field
        label={m(msg("Rounds of work a day"))}
        value={draft.rounds}
        change={(rounds) => set({ ...draft, rounds })}
      />
      <Field
        label={m(msg("New people they email a day"))}
        value={draft.emails}
        change={(emails) => set({ ...draft, emails })}
      />
      <Field
        label={m(msg("Gmail search"))}
        value={draft.search}
        change={(search) => set({ ...draft, search })}
      />
      <SegmentedControl
        options={[
          { value: "workdays", label: m(msg("Workdays, 7 to 7")) },
          { value: "always", label: m(msg("Around the clock")) },
        ]}
        selected={draft.hours}
        onSelect={(hours) => set({ ...draft, hours })}
      />
      {draft.numbers.map(({ key, name, target, kpi }) => (
        <View className="gap-2" key={key}>
          <Field
            label={m(msg("What to count"))}
            value={name}
            change={(value) => edit(key, { name: value })}
          />
          <Field
            label={m(msg("Number to reach"))}
            value={target}
            change={(value) => edit(key, { target: value })}
          />
          <SegmentedControl
            options={[
              { value: "higher", label: m(msg("At least")) },
              { value: "lower", label: m(msg("At most")) },
            ]}
            selected={kpi.better ?? "higher"}
            onSelect={(better) => edit(key, { kpi: { ...kpi, better } })}
          />
          <SegmentedControl
            options={[
              { value: "day", label: m(msg("a day")) },
              { value: "week", label: m(msg("a week")) },
              { value: "month", label: m(msg("a month")) },
            ]}
            selected={kpi.per}
            onSelect={(per) => edit(key, { kpi: { ...kpi, per } })}
          />
          <Button
            fullWidth
            label={(kpi.focus ? "✓ " : "") + m(msg("The whole team works towards this"))}
            onPress={() => set({ ...draft, numbers: toggleKpiFocus(draft.numbers, key) })}
          />
          {COUNTED_BY_T4.map(({ source, label }) => (
            <Button
              key={source}
              fullWidth
              label={(kpi.source === source ? "✓ " : "") + m(label)}
              onPress={() => edit(key, { kpi: toggleKpiSource(kpi, source) })}
            />
          ))}
          <Button
            tone="text"
            label={m(msg("Remove"))}
            onPress={() => set({ ...draft, numbers: draft.numbers.filter((n) => n.key !== key) })}
          />
        </View>
      ))}
      {draft.numbers.length < 6 ? (
        <Button
          fullWidth
          label={m(msg("Add a number"))}
          onPress={() => set({ ...draft, numbers: [...draft.numbers, newKpiDraft()] })}
        />
      ) : null}
      <Button
        fullWidth
        tone="primary"
        label={m(msg("Save"))}
        disabled={!change || props.busy}
        onPress={() => {
          if (change) void props.save(change);
        }}
      />
    </View>
  );
}

function Field(props: {
  readonly label: string;
  readonly value: string;
  readonly change: (next: string) => void;
}) {
  return (
    <ListInputRow label={props.label} value={props.value} onChangeText={props.change} multiline />
  );
}

function Gauge({ label, value, percent }: { label: string; value: string; percent: number }) {
  return (
    <>
      <Text className="text-sm text-foreground">
        {label} · {value}
      </Text>
      <View className="h-1.5 overflow-hidden rounded-full bg-border">
        <View className="h-1.5 rounded-full bg-primary" style={{ width: `${percent}%` }} />
      </View>
    </>
  );
}

export function ResourceView({
  environmentId,
  projectId,
  name,
  open,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  name: string;
  open: (tab: "machines" | "links") => void;
}) {
  const m = useMessages();
  const connected = useAtomValue(connectedEnvironmentIdsAtom).includes(environmentId);
  const canInvite = useAtomValue(teamMeshEnvironment.createJoinLink.permissionAtom(environmentId));
  const focused = useIsFocused();
  const foreground = useAppForeground();

  return (
    <>
      <Section title={m(msg("Machine load"))}>
        <View className="gap-2 p-4">
          {connected && focused && foreground ? <Machine environmentId={environmentId} /> : null}
          <Button
            fullWidth
            label={connected ? name : name + " · " + m(msg("Disconnected"))}
            onPress={() => open("machines")}
          />
        </View>
      </Section>
      {canInvite && projectId ? (
        <Invites
          environmentId={environmentId}
          projectId={projectId}
          onPress={() => open("links")}
        />
      ) : null}
    </>
  );
}

function Machine({ environmentId }: { environmentId: EnvironmentId }) {
  const m = useMessages();
  const result = useAtomValue(serverEnvironment.liveHostResources({ environmentId, input: {} }));
  const readings = machineReadings(AsyncResult.isSuccess(result) ? result.value : null, m);
  return (
    <>
      {readings.map(({ label, value }) => (
        <Gauge
          key={label}
          label={label}
          value={value === null ? "–" : value + "%"}
          percent={value ?? 0}
        />
      ))}
    </>
  );
}

function Invites({
  environmentId,
  projectId,
  onPress,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  onPress: () => void;
}) {
  const m = useMessages();

  const target = { environmentId, input: { companyProjectId: projectId } };
  const links = useAtomValue(teamMeshEnvironment.joinLinks(target));
  const requests = useAtomValue(teamMeshEnvironment.joinRequests(target));
  const now = useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot);
  const { active, pending } = inviteCounts(links, requests, now);
  return (
    <Section title={m(msg("Invites"))}>
      <View className="gap-2 p-4">
        <Text className="text-sm text-foreground">
          {m(msg("Active links"))} {String(active ?? "–")} · {m(msg("Pending requests"))}{" "}
          {String(pending ?? "–")}
        </Text>
        <Button fullWidth label={m(msg("Manage"))} onPress={onPress} />
      </View>
    </Section>
  );
}

export function PerformanceView({ company }: { company: EnvironmentProject }) {
  const m = useMessages();

  const locale = useLocale();
  const { environmentId, id: projectId } = company;
  const records = useAtomValue(
    companyBrainEnvironment.records({
      environmentId,
      input: { projectId, collection: PERFORMANCE },
    }),
  );
  const months = monthlyPerformance(AsyncResult.getOrElse(records, () => null)?.records ?? []);
  const canEdit = useAtomValue(companyBrainEnvironment.saveRecord.permissionAtom(environmentId));
  const [selected, setSelected] = useState<string | null>(null);
  const row = months.find((month) => month.month === selected) ?? months.at(-1);
  const now = useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot);
  const sources = financialSources(row, locale, m);
  const [editing, setEditing] = useState<PerformanceMonth | "new" | null>(null);
  const [draft, setDraft] = useState(() => performanceDraft(now.slice(0, 7)));
  const [busy, setBusy] = useState(false);
  const edit = editing === "new" ? undefined : (editing ?? undefined);
  const { input, error } = performanceEdit(draft, months, edit, m);
  const save = async () => {
    if (!input || busy) return;
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      companyBrainEnvironment.saveRecord,
      { environmentId, input: { projectId, ...input } },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(m(msg("Could not save the changes")), String(failure));
      return;
    }
    setSelected(input.set.month);
    setEditing(null);
  };
  if (editing)
    return (
      <Section title={m(msg("Monthly performance"))}>
        <View className="gap-2 p-4">
          <Text className="text-sm text-foreground">
            {m(msg("Saved in shared company records. Outcomes and review counts are optional."))}
          </Text>
          {editablePerformanceFields(edit).map((key) => (
            <Field
              key={key}
              label={m(performanceFields[key])}
              value={draft[key]}
              change={(value) => setDraft({ ...draft, [key]: value })}
            />
          ))}
          {error ? <Text className="text-sm text-foreground">{error}</Text> : null}
          <Button
            fullWidth
            disabled={!input || busy}
            label={m(msg("Save"))}
            onPress={() => void save()}
          />
          <Button
            fullWidth
            disabled={busy}
            label={m(msg("Cancel"))}
            onPress={() => setEditing(null)}
          />
        </View>
      </Section>
    );
  return (
    <>
      <Section title={m(msg("Company performance"))}>
        <View className="gap-2 p-4">
          {row ? (
            <Text className="text-sm text-foreground">{row.month}</Text>
          ) : (
            <Text className="text-sm text-foreground">{m(msg("No monthly figures yet"))}</Text>
          )}
          {performanceMetrics(row, locale, m).map((metric) => {
            const change = performanceTrend(months, row, metric.key, locale)?.change;
            return (
              <Text key={metric.key} className="text-sm text-foreground">
                {metric.label} · {metric.value}{" "}
                {change ? [change, m(msg("vs last month"))].join(" ") : ""}
              </Text>
            );
          })}
          {canEdit && row ? (
            <Button
              fullWidth
              label={m(msg("Edit"))}
              onPress={() => {
                setDraft(performanceDraft(row.month, row.record));
                setEditing(row);
              }}
            />
          ) : null}
          {canEdit ? (
            <Button
              fullWidth
              label={m(msg("Add month"))}
              onPress={() => {
                setDraft(performanceDraft(now.slice(0, 7)));
                setEditing("new");
              }}
            />
          ) : null}
        </View>
      </Section>
      {sources ? (
        <Section title={m(msg("Financial sources"))}>
          <View className="gap-2 p-4">
            <Text className="text-sm text-foreground">
              {sources.basis} · {sources.time}
            </Text>
            {sources.failed ? (
              <Text className="text-sm text-foreground">{sources.failed}</Text>
            ) : null}
            {sources.expenses.map(({ name, value, percent }) => (
              <Gauge key={name} label={name} value={value} percent={percent} />
            ))}
            {sources.lines.map(({ name, value }) => (
              <Text key={name} className="text-sm text-foreground">
                {name} · {value}
              </Text>
            ))}
          </View>
        </Section>
      ) : null}
      {months.length ? (
        <Section title={m(msg("Monthly performance"))} separated>
          {performanceChart(months)
            .reverse()
            .map(({ row: item, revenue, costs }) => (
              <View key={item.month} className="gap-2 p-4">
                <Button fullWidth label={item.month} onPress={() => setSelected(item.month)} />
                <Gauge
                  label={m(msg("Revenue"))}
                  value={performanceMetrics(item, locale, m)[0].value}
                  percent={revenue}
                />
                <Gauge
                  label={m(msg("Costs"))}
                  value={performanceMetrics(item, locale, m)[1].value}
                  percent={costs}
                />
              </View>
            ))}
        </Section>
      ) : null}
    </>
  );
}
