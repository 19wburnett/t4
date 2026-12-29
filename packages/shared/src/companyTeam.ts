/** Each AI employee (bot) is a record in this brain collection, `company/agents/`. */
export const TEAM_COLLECTION = "agents";

/** Each employee's working state markdown file: active items only, never their role or mission. */
export const employeeStatePath = (employeeId: string): string => `company/state/${employeeId}.md`;

const CHAT_ID_PREFIX = "employee:";

/**
 * The one chat an employee keeps for good. Its id says whose it is, so every client and the server
 * find it without asking. A chat someone deleted is replaced by the next `generation`.
 */
export const employeeChatId = (projectId: string, employeeId: string, generation = 1): string =>
  [
    `${CHAT_ID_PREFIX}${encodeURIComponent(projectId)}`,
    encodeURIComponent(employeeId),
    ...(generation === 1 ? [] : [String(generation)]),
  ].join(":");

export const isEmployeeChatId = (threadId: string): boolean => threadId.startsWith(CHAT_ID_PREFIX);

const WORK_CHAT_PREFIX = "work:";

/**
 * Where an employee works by themselves, next to the chat they talk in: the rounds T4 starts neither
 * fill that chat nor make its owner wait. Named after it, so whoever comes later gets a new one.
 */
export const employeeWorkChatId = (chatId: string, generation = 1): string =>
  `${WORK_CHAT_PREFIX}${generation === 1 ? "" : `${generation}:`}${chatId}`;

export const isEmployeeWorkChatId = (threadId: string): boolean =>
  /^work:(\d+:)?employee:/.test(threadId);

/** The chat people talk to them in, from the one they work in. */
export const employeeChatOf = (workChatId: string): string =>
  workChatId.replace(/^work:(\d+:)?/, "");

const DESIGN_CHAT_PREFIX = "design:";

/** A chat with whoever designs new employees, or makes one better, together with the owner. */
export const designChatId = (id: string): string => `${DESIGN_CHAT_PREFIX}${id}`;

export const isDesignChatId = (threadId: string): boolean =>
  threadId.startsWith(DESIGN_CHAT_PREFIX);

/** Where the policy rules for one employee live, next to those of its project and company. */
export const employeePolicyPlace = (projectId: string, employeeId: string): string =>
  employeeChatId(projectId, employeeId);

/** Providers a hand-written record may call by name. Any other value is a provider's instance id. */
const NAMED_PROVIDERS = {
  muse: { label: "Muse", instanceId: "museBot" },
  grok: { label: "Grok Bot", instanceId: "grokBot" },
  claude: { label: "Claude", driverKind: "claudeAgent" },
  codex: { label: "Codex", driverKind: "codex" },
  antigravity: { label: "Antigravity", driverKind: "antigravity" },
  neon: { label: "Gemini Neon", driverKind: "antigravity", model: "gemini-4-neon" },
} as const;

export interface EmployeeProvider {
  /** What the record says. */
  readonly name: string;
  readonly label: string;
  /** Exactly one of these is set. */
  readonly instanceId?: string;
  readonly driverKind?: string;
  readonly model?: string;
}

const textField = (fields: Readonly<Record<string, unknown>>, key: string): string => {
  const value = fields[key];
  return typeof value === "string" ? value.trim() : "";
};

/** The provider an employee's record names. Null leaves the choice to the company's default. */
export function employeeProviderOf(
  fields: Readonly<Record<string, unknown>>,
): EmployeeProvider | null {
  const name = textField(fields, "provider");
  if (name === "") return null;
  const model = textField(fields, "model");
  const chosen = model === "" ? {} : { model };
  const key = name.toLowerCase();
  return Object.hasOwn(NAMED_PROVIDERS, key)
    ? { name, ...NAMED_PROVIDERS[key as keyof typeof NAMED_PROVIDERS], ...chosen }
    : { name, label: name, instanceId: name, ...chosen };
}

export const employeeRoleOf = (record: {
  readonly title: string;
  readonly fields: Readonly<Record<string, unknown>>;
}): string => textField(record.fields, "role") || record.title;

/** The employee someone means by a name or an id. People and agents write names with capitals. */
export function findEmployee<T extends { readonly id: string; readonly title: string }>(
  records: ReadonlyArray<T>,
  called: string,
): T | undefined {
  const name = called.toLowerCase();
  return (
    records.find(({ id }) => id === called) ??
    records.find(({ id, title }) => id.toLowerCase() === name || title.toLowerCase() === name)
  );
}

/** In a record when this employee orchestrates and reviews teammates' work. */
export const MANAGER_FIELD = "manager";

export const isEmployeeManager = (fields: Readonly<Record<string, unknown>>): boolean =>
  fields[MANAGER_FIELD] === true || fields[MANAGER_FIELD] === "true";

/** In a record when this employee works under another employee (their manager's record id). */
export const REPORTS_TO_FIELD = "reports_to";

export const employeeReportsTo = (fields: Readonly<Record<string, unknown>>): string | null => {
  const value = textField(fields, REPORTS_TO_FIELD) || textField(fields, "reportsTo");
  return value === "" ? null : value;
};

export interface EmployeeOrgMember {
  readonly environmentId: string;
  readonly projectId: string;
  readonly id: string;
  readonly name: string;
  readonly lead?: boolean;
  readonly manager?: boolean;
  readonly reportsTo: string | null;
}

export interface EmployeeOrgNode<T extends EmployeeOrgMember> {
  readonly member: T;
  readonly reports: ReadonlyArray<EmployeeOrgNode<T>>;
  readonly totalReports: number;
}

/**
 * Organizes employees into an org tree using `reportsTo` within each company.
 * Missing, self-referential, or cyclic `reportsTo` references promote to top level so nobody disappears.
 */
export function buildEmployeeOrgTree<T extends EmployeeOrgMember>(
  employees: ReadonlyArray<T>,
): ReadonlyArray<EmployeeOrgNode<T>> {
  const keyOf = (member: Pick<T, "environmentId" | "projectId" | "id">) =>
    `${member.environmentId}\u0000${member.projectId}\u0000${member.id}`;
  const byKey = new Map<string, T>();
  for (const member of employees) byKey.set(keyOf(member), member);

  const parentKeyOf = (member: T): string | null => {
    const parentId = member.reportsTo?.trim() ?? "";
    if (parentId === "" || parentId === member.id) return null;
    const candidateKey = `${member.environmentId}\u0000${member.projectId}\u0000${parentId}`;
    return byKey.has(candidateKey) ? candidateKey : null;
  };

  // Break any cycles deterministically before assembling children.
  const effectiveParent = new Map<string, string | null>();
  for (const member of employees) {
    const startKey = keyOf(member);
    const parentKey = parentKeyOf(member);
    if (parentKey === null) {
      effectiveParent.set(startKey, null);
      continue;
    }
    const seen = new Set<string>([startKey]);
    let cursor: string | null = parentKey;
    let cyclic = false;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        cyclic = true;
        break;
      }
      seen.add(cursor);
      const next = byKey.get(cursor);
      cursor = next === undefined ? null : parentKeyOf(next);
    }
    effectiveParent.set(startKey, cyclic ? null : parentKey);
  }

  const childrenByParent = new Map<string, Array<T>>();
  const roots: Array<T> = [];
  for (const member of employees) {
    const parentKey = effectiveParent.get(keyOf(member)) ?? null;
    if (parentKey === null) {
      roots.push(member);
    } else {
      const list = childrenByParent.get(parentKey);
      if (list === undefined) childrenByParent.set(parentKey, [member]);
      else list.push(member);
    }
  }

  const compare = (left: T, right: T): number =>
    Number(Boolean(right.lead)) - Number(Boolean(left.lead)) ||
    Number(Boolean(right.manager) || (childrenByParent.get(keyOf(right))?.length ?? 0) > 0) -
      Number(Boolean(left.manager) || (childrenByParent.get(keyOf(left))?.length ?? 0) > 0) ||
    left.name.localeCompare(right.name);

  const buildNode = (member: T): EmployeeOrgNode<T> => {
    const direct = [...(childrenByParent.get(keyOf(member)) ?? [])].sort(compare);
    const reports = direct.map(buildNode);
    const totalReports = reports.reduce((sum, child) => sum + 1 + child.totalReports, 0);
    return { member, reports, totalReports };
  };

  return [...roots].sort(compare).map(buildNode);
}

export function hasMatchingOrgDescendant<T extends EmployeeOrgMember>(
  node: EmployeeOrgNode<T>,
  predicate: (member: T) => boolean,
): boolean {
  return node.reports.some(
    (child) => predicate(child.member) || hasMatchingOrgDescendant(child, predicate),
  );
}

/** "80%" and "$5", but "3 calls". */
export const withUnit = (amount: string | number, unit = ""): string =>
  `${amount}${/^\p{L}{2,}/u.test(unit) ? " " : ""}${unit}`;

/** In the record of the one who runs the team. */
export const LEAD_FIELD = "lead";

export const isTeamLead = (fields: Readonly<Record<string, unknown>>): boolean =>
  fields[LEAD_FIELD] === true || fields[LEAD_FIELD] === "true";

/** In a record while its employee is paused: the ids of the duties to start again afterwards. */
export const PAUSED_FIELD = "paused";

/** Null while they work. A paused employee may have had no duty running. */
export function pausedDuties(
  fields: Readonly<Record<string, unknown>>,
): ReadonlyArray<string> | null {
  const value = fields[PAUSED_FIELD];
  if (value === undefined || value === null || value === false) return null;
  return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
}

const JOB_HEADING = "# Instructions";
const MEMORY_HEADING = "## Memory";
const LOG_HEADING = "## Log";

const isHeading = (line: string, heading: string) =>
  line.trim().toLowerCase() === heading.toLowerCase();

/** The lines under `heading`, up to the next heading of its level or above. */
function sectionOf(lines: ReadonlyArray<string>, heading: string) {
  const start = lines.findIndex((line) => isHeading(line, heading));
  if (start === -1) return null;
  const next = lines.findIndex((line, index) => index > start && /^##?\s/.test(line));
  return { start, end: next === -1 ? lines.length : next };
}

export interface EmployeeFile {
  /** What the owner asked of them. */
  readonly job: string;
  /** What they wrote down themselves, one line each. */
  readonly memory: ReadonlyArray<string>;
}

/** An employee's record holds their job, their memory and their log, so one file is all of them. */
export function readEmployeeFile(body: string): EmployeeFile {
  const lines = body.split("\n");
  const memory = sectionOf(lines, MEMORY_HEADING);
  const log = sectionOf(lines, LOG_HEADING);
  const job = lines
    .filter(
      (line, index) =>
        ![memory, log].some(
          (section) => section !== null && index >= section.start && index < section.end,
        ) && !isHeading(line, JOB_HEADING),
    )
    .join("\n")
    .trim();
  return {
    job,
    memory:
      memory === null
        ? []
        : lines.slice(memory.start + 1, memory.end).flatMap((line) => {
            const text = line.replace(/^\s*[-*]\s+/, "").trim();
            return text === "" ? [] : [text];
          }),
  };
}

/** Changes the job or the memory and leaves the log as it was. */
export function writeEmployeeFile(body: string, change: Partial<EmployeeFile>): string {
  const lines = body.split("\n");
  const log = sectionOf(lines, LOG_HEADING);
  const { job, memory } = { ...readEmployeeFile(body), ...change };
  return `${[
    `${JOB_HEADING}\n\n${job.trim()}`,
    ...(memory.length === 0
      ? []
      : [`${MEMORY_HEADING}\n\n${memory.map((line) => `- ${line}`).join("\n")}`]),
    ...(log === null ? [] : [lines.slice(log.start, log.end).join("\n").trim()]),
  ].join("\n\n")}\n`;
}

const MEMORY_LINE_MAX_CHARS = 400;
/** They read all of it every time they start, so it stays a page. */
export const MEMORY_MAX_CHARS = 5_000;

export type MemoryChange =
  | { readonly _tag: "changed"; readonly memory: ReadonlyArray<string> }
  | { readonly _tag: "refused"; readonly reason: string };

export function changeMemory(
  memory: ReadonlyArray<string>,
  change: {
    readonly remember?: ReadonlyArray<string> | undefined;
    readonly forget?: ReadonlyArray<string> | undefined;
  },
): MemoryChange {
  const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
  const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
  let next = [...memory];
  for (const wanted of (change.forget ?? []).map(oneLine)) {
    const exact = next.filter((line) => same(line, wanted));
    const found =
      exact.length > 0
        ? exact
        : next.filter((line) => line.toLowerCase().includes(wanted.toLowerCase()));
    if (found.length !== 1 && exact.length === 0) {
      return {
        _tag: "refused",
        reason:
          found.length === 0
            ? `Nothing in memory says "${wanted}".`
            : `${found.length} lines contain "${wanted}". Give the whole line to forget.`,
      };
    }
    next = next.filter((line) => !found.includes(line));
  }
  for (const line of (change.remember ?? []).map((text) => oneLine(text.replace(/^[-*]\s+/, "")))) {
    if (line === "" || next.some((known) => same(known, line))) continue;
    if (line.length > MEMORY_LINE_MAX_CHARS) {
      return {
        _tag: "refused",
        reason: `Keep each line under ${MEMORY_LINE_MAX_CHARS} characters, one fact per line.`,
      };
    }
    next.push(line);
  }
  if (next.join("\n").length > MEMORY_MAX_CHARS) {
    return {
      _tag: "refused",
      reason: `Memory is full (${MEMORY_MAX_CHARS} characters). Forget what no longer matters or join lines that belong together, in the same call.`,
    };
  }
  return { _tag: "changed", memory: next };
}
