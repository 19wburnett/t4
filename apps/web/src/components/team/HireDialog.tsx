import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { type KpiDraft, kpiDraftsOf, kpisOf } from "@t3tools/client-runtime/state/team";
import { CompanyBrainRecordId } from "@t3tools/contracts/companyBrain";
import { DEFAULT_WORKDAY } from "@t3tools/contracts/team";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { findProviderModel, isProviderRunnable } from "@t3tools/shared/listedModels";
import { normalizeSelectionOptions } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, PencilRulerIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import type { CompanyWorkspaceEntry } from "~/companyWorkspace";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "~/rightPanelLayout";
import { useRightPanelStore } from "~/rightPanelStore";
import { useProject } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { hasEmployeeWorkAtom, teamEnvironment, type TeamPlace } from "~/state/team";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { DutyDays } from "./DutyDays";
import { EmployeeFace } from "./EmployeeFace";
import { EmployeeModelPicker } from "./EmployeeModelPicker";
import { KpiFields } from "./KpiFields";
import { type EmployeeTemplate, FIRST_HIRES, MORE_HIRES, SOMEONE_ELSE } from "./employeeTemplates";
import { reportTeamFailure } from "./reportTeamFailure";
import { useDesign } from "./useDesign";
import { placesOf, useTeam } from "./useTeam";

const NO_MANAGER = "__none__";

export function HireDialog(props: {
  readonly companies: ReadonlyArray<CompanyWorkspaceEntry>;
  readonly onClose: () => void;
}) {
  const [template, setTemplate] = useState<EmployeeTemplate | null>(null);
  return (
    <Dialog
      open
      // A click beside the window must not throw away a job someone just wrote.
      disablePointerDismissal={template !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Hire an AI employee</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              They remember what you teach them, start work by themselves, and ask you before
              anything reaches other people.
            </T>
          </DialogDescription>
        </DialogHeader>
        {template === null ? (
          <JobPicker companies={props.companies} onPick={setTemplate} onDesigning={props.onClose} />
        ) : (
          <HireForm
            template={template}
            companies={props.companies}
            onBack={() => setTemplate(null)}
            onHired={props.onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function JobPicker(props: {
  readonly companies: ReadonlyArray<CompanyWorkspaceEntry>;
  readonly onPick: (template: EmployeeTemplate) => void;
  readonly onDesigning: () => void;
}) {
  const messages = useMessages();
  return (
    <DialogPanel>
      <DesignForm companies={props.companies} onStarted={props.onDesigning} />
      <p className="text-xs text-muted-foreground">
        <T>Or start from a job</T>
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {FIRST_HIRES.map((template) => (
          <button
            key={template.id}
            type="button"
            onClick={() => props.onPick(template)}
            className="flex cursor-pointer flex-col items-start gap-2 rounded-xl border border-border bg-background p-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:flex-row max-sm:items-center"
          >
            <EmployeeFace employeeId={template.name.toLowerCase()} className="size-9" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium">{messages(template.role)}</span>
              <span className="text-xs text-muted-foreground">{messages(template.summary)}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="grid gap-x-2 gap-y-0.5 sm:grid-cols-2">
        {[...MORE_HIRES, SOMEONE_ELSE].map((template) => (
          <button
            key={template.id}
            type="button"
            onClick={() => props.onPick(template)}
            className="flex min-w-0 cursor-pointer flex-col rounded-lg px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="text-sm">
              {template === SOMEONE_ELSE ? <T>Someone else</T> : messages(template.role)}
            </span>
            <span className="text-xs text-muted-foreground">{messages(template.summary)}</span>
          </button>
        ))}
      </div>
    </DialogPanel>
  );
}

/** The owner says what they want off their hands, and an agent works out the rest with them. */
function DesignForm(props: {
  readonly companies: ReadonlyArray<CompanyWorkspaceEntry>;
  readonly onStarted: () => void;
}) {
  const { place, picker } = useCompanyPicker(props.companies);
  const id = useId();
  const gt = useGT();
  const hasWork = useAtomValue(hasEmployeeWorkAtom(place.environmentId));
  const { design, starting, canDesign } = useDesign(place);
  const [wish, setWish] = useState("");
  return (
    <form
      className="flex flex-col gap-2 rounded-xl border border-border bg-background p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (wish.trim() === "" || starting) return;
        void design(wish.trim()).then((started) => {
          if (started) props.onStarted();
        });
      }}
    >
      <Label htmlFor={`${id}-wish`}>
        <PencilRulerIcon aria-hidden className="size-4 text-primary" />
        <T>What should someone take off your hands?</T>
      </Label>
      <Textarea
        id={`${id}-wish`}
        autoFocus
        rows={3}
        maxLength={8_000}
        placeholder={gt`I spend an hour a day chasing unpaid invoices, and I forget half of them.`}
        value={wish}
        onChange={(event) => setWish(event.target.value)}
      />
      {picker}
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {hasWork ? (
            <T>AI looks at how you do it today, asks a few questions, and hires on your yes.</T>
          ) : (
            <OlderMachine />
          )}
        </p>
        <Button
          type="submit"
          size="sm"
          className="shrink-0"
          disabled={wish.trim() === "" || !canDesign || starting}
        >
          {starting ? <Spinner /> : null}
          <T>Design with AI</T>
        </Button>
      </div>
    </form>
  );
}

function Field(props: {
  readonly label: ReactNode;
  readonly htmlFor?: string;
  readonly hint?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={props.htmlFor}>{props.label}</Label>
      {props.children}
      {props.hint === undefined ? null : (
        <p className="text-xs text-muted-foreground">{props.hint}</p>
      )}
    </div>
  );
}

const placeKey = (place: TeamPlace) => JSON.stringify([place.environmentId, place.projectId]);

/** Which company, and on which machine, for whoever has more than one. */
function useCompanyPicker(companies: ReadonlyArray<CompanyWorkspaceEntry>) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const machineName = (environmentId: string) =>
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    environmentId;
  const places = companies.flatMap((company) =>
    placesOf(company).map((place) => ({
      ...place,
      label:
        placesOf(company).length === 1
          ? company.company.displayName
          : `${company.company.displayName} · ${machineName(place.environmentId)}`,
    })),
  );
  const [chosen, setChosen] = useState(() => placeKey(places[0]!));
  const place = places.find((candidate) => placeKey(candidate) === chosen) ?? places[0]!;
  const picker =
    places.length < 2 ? null : (
      <Field label={<T>Company</T>}>
        <Select
          value={placeKey(place)}
          onValueChange={(value) => {
            if (value !== null) setChosen(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Company`}>
            <SelectValue>{place.label}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {places.map((option) => (
              <SelectItem key={placeKey(option)} value={placeKey(option)}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </Field>
    );
  return { place, picker };
}

const OlderMachine = () => <T>That machine runs an older T4. Update it to use this.</T>;

function HireForm(props: {
  readonly template: EmployeeTemplate;
  readonly companies: ReadonlyArray<CompanyWorkspaceEntry>;
  readonly onBack: () => void;
  readonly onHired: () => void;
}) {
  const { template, companies } = props;
  const id = useId();
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const isNarrow = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const { place, picker } = useCompanyPicker(companies);
  const hasWork = useAtomValue(hasEmployeeWorkAtom(place.environmentId));
  const project = useProject(scopeProjectRef(place.environmentId, place.projectId));

  const settings = useEnvironmentSettings(place.environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(place.environmentId));
  const managedPolicy = useManagedPolicy(place.environmentId);
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const preferredSelection = (() => {
    const preferred = template.preferredModel;
    if (preferred === undefined) return null;
    const source = { settings, providers, managedPolicy };
    const provider = providers.find(
      (candidate) =>
        candidate.driver === preferred.driverKind &&
        isProviderRunnable(source, place.projectId, candidate) &&
        findProviderModel(candidate, preferred.model) !== undefined,
    );
    if (provider === undefined) return null;
    const model = findProviderModel(provider, preferred.model);
    return normalizeSelectionOptions(
      { instanceId: provider.instanceId, model: preferred.model },
      provider.driver,
      model?.capabilities,
    );
  })();
  const modelSelection =
    picked !== null && providers.some(({ instanceId }) => instanceId === picked.instanceId)
      ? picked
      : (preferredSelection ??
        scheduledTaskDefaultModel({ settings, providers, managedPolicy }, project));

  const [name, setName] = useState(template.name);
  const [role, setRole] = useState(() => (template.role === "" ? "" : messages(template.role)));
  const [job, setJob] = useState(template.job);
  const [duties, setDuties] = useState(() =>
    template.duties.map((duty) => ({ ...duty, on: duty.optional !== true })),
  );
  const [numbers, setNumbers] = useState<ReadonlyArray<KpiDraft>>(() =>
    kpiDraftsOf(template.kpis ?? []).map((draft) => ({ ...draft, name: messages(draft.name) })),
  );
  const kpis = kpisOf(numbers);
  const [worksOnCode, setWorksOnCode] = useState(template.worksOnCode === true);
  const [manager, setManager] = useState(template.manager === true);
  const [reportsTo, setReportsTo] = useState<CompanyBrainRecordId | null>(null);
  const teammates = useTeam([[place]]);
  const selectedManager =
    reportsTo === null ? null : (teammates.find((candidate) => candidate.id === reportsTo) ?? null);
  const hasCode = project?.codebaseProjectId != null;

  const canHire = useAtomValue(teamEnvironment.hire.permissionAtom(place.environmentId));
  const hire = useAtomCommand(teamEnvironment.hire, { reportFailure: false });
  const [hiring, setHiring] = useState(false);
  const isComplete =
    name.trim() !== "" &&
    role.trim() !== "" &&
    job.trim() !== "" &&
    modelSelection !== null &&
    kpis !== null;

  const submit = async () => {
    if (!isComplete || !canHire || hiring) return;
    setHiring(true);
    const hired = await hire({
      environmentId: place.environmentId,
      input: {
        projectId: place.projectId,
        name: name.trim(),
        role: role.trim(),
        job: job.trim(),
        modelSelection,
        ...(hasCode && worksOnCode ? { worksOnCode } : {}),
        ...(manager ? { manager: true } : {}),
        ...(selectedManager !== null ? { reportsTo: selectedManager.id } : {}),
        ...(hasWork
          ? {
              kpis,
              workday: { ...DEFAULT_WORKDAY, ...template.workday },
              ...(template.lead === true ? { lead: true } : {}),
            }
          : {}),
        duties: duties
          .filter(({ on }) => on)
          .map(({ title, prompt, timeOfDay, weekdays }) => ({
            title: messages(title),
            prompt,
            timeOfDay,
            ...(weekdays === undefined ? {} : { weekdays }),
          })),
      },
    });
    setHiring(false);
    if (hired._tag === "Failure") {
      reportTeamFailure(gt`Could not hire ${{ name: name.trim() }}`, hired);
      return;
    }
    const { threadId, missingDuties } = hired.value;
    if (missingDuties.length > 0) {
      toastManager.add({
        type: "warning",
        title: gt`${{ name: name.trim() }} is hired, but some duties could not be scheduled`,
        description: missingDuties.join(", "),
      });
    }
    const threadRef = { environmentId: place.environmentId, threadId };
    if (!isNarrow) useRightPanelStore.getState().open(threadRef, "employee");
    props.onHired();
    await navigate({ to: "/$environmentId/$threadId", params: threadRef });
  };

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogPanel>
        <div className="flex items-start gap-3 sm:items-end">
          <EmployeeFace
            employeeId={name.trim().toLowerCase().replace(/\s+/g, "-") || "someone"}
            className="mb-0.5 size-12 max-sm:mt-6"
          />
          <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
            <Field label={<T>Name</T>} htmlFor={`${id}-name`}>
              <Input
                id={`${id}-name`}
                autoFocus={template.name === ""}
                maxLength={60}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label={<T context="what an AI employee does">Role</T>} htmlFor={`${id}-role`}>
              <Input
                id={`${id}-role`}
                maxLength={80}
                value={role}
                onChange={(event) => setRole(event.target.value)}
              />
            </Field>
          </div>
        </div>
        <Field
          label={<T>Their job</T>}
          htmlFor={`${id}-job`}
          hint={<T>Write it as you would to a new colleague. You can change it any time.</T>}
        >
          <Textarea
            id={`${id}-job`}
            className="max-h-64 overflow-y-auto"
            rows={6}
            maxLength={20_000}
            value={job}
            onChange={(event) => setJob(event.target.value)}
          />
        </Field>
        <Field
          label={<T context="the provider and model an AI employee uses">Runs on</T>}
          hint={
            template.lead === true ? (
              <T>
                Best on another model than most of the team, so they do not miss the same mistakes.
              </T>
            ) : (
              <T>Your own plan. Switch whenever you like: they keep what they remember.</T>
            )
          }
        >
          <EmployeeModelPicker
            environmentId={place.environmentId}
            projectId={place.projectId}
            value={modelSelection}
            onChange={setPicked}
          />
        </Field>
        {picker}
        <Field
          label={<T context="the numbers an AI employee is measured by">Numbers</T>}
          hint={
            hasWork ? (
              <T>Results, not activity. They work towards these by themselves.</T>
            ) : (
              <OlderMachine />
            )
          }
        >
          {hasWork ? <KpiFields drafts={numbers} onChange={setNumbers} /> : null}
        </Field>
        {duties.length === 0 ? null : (
          <Field
            label={<T context="work an AI employee starts by themselves">Duties</T>}
            hint={<T>They start these by themselves and tell you what came of it.</T>}
          >
            <ul className="flex flex-col divide-y divide-border/60 rounded-lg border border-border">
              {duties.map((duty, index) => {
                const change = (next: Partial<typeof duty>) =>
                  setDuties((current) =>
                    current.map((entry, at) => (at === index ? { ...entry, ...next } : entry)),
                  );
                return (
                  <li key={duty.title} className="flex items-center gap-3 px-3 py-2">
                    <Label className="min-w-0 flex-1 cursor-pointer">
                      <Checkbox
                        checked={duty.on}
                        onCheckedChange={(checked) => change({ on: checked === true })}
                      />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="truncate">{messages(duty.title)}</span>
                        <span className="text-xs font-normal text-muted-foreground">
                          <DutyDays weekdays={duty.weekdays} />
                        </span>
                      </span>
                    </Label>
                    <div className="w-32 shrink-0">
                      <Input
                        nativeInput
                        size="sm"
                        type="time"
                        disabled={!duty.on}
                        aria-label={gt`When to start: ${{ duty: messages(duty.title) }}`}
                        value={duty.timeOfDay}
                        onChange={(event) => {
                          if (event.target.value !== "") change({ timeOfDay: event.target.value });
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </Field>
        )}
        {teammates.length > 0 ? (
          <Field label={<T>Reports to</T>}>
            <Select
              value={selectedManager?.id ?? NO_MANAGER}
              onValueChange={(value) => {
                if (value === null || value === NO_MANAGER) setReportsTo(null);
                else setReportsTo(CompanyBrainRecordId.make(value));
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Reports to`}>
                <SelectValue>
                  {selectedManager === null
                    ? gt`Top level (none)`
                    : `${selectedManager.name} · ${selectedManager.role}`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={NO_MANAGER}>
                  <T>Top level (none)</T>
                </SelectItem>
                {teammates.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.name} · {candidate.role}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
        ) : null}
        <Label className="cursor-pointer">
          <Checkbox checked={manager} onCheckedChange={(checked) => setManager(checked === true)} />
          <T>Manages teammates (orchestrates and reviews their work)</T>
        </Label>
        {hasCode ? (
          <Label className="cursor-pointer">
            <Checkbox
              checked={worksOnCode}
              onCheckedChange={(checked) => setWorksOnCode(checked === true)}
            />
            <T>Can work in the company's code</T>
          </Label>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button type="button" size="sm" variant="outline" onClick={props.onBack}>
          <ArrowLeftIcon aria-hidden />
          <T>Other jobs</T>
        </Button>
        <Button type="submit" size="sm" disabled={!isComplete || !canHire || hiring}>
          {hiring ? <Spinner /> : null}
          {name.trim() === "" ? <T context="verb">Hire</T> : gt`Hire ${{ name: name.trim() }}`}
        </Button>
      </DialogFooter>
    </form>
  );
}
