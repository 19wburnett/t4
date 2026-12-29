import { describe, expect, it } from "vite-plus/test";

import {
  buildEmployeeOrgTree,
  changeMemory,
  employeeChatId,
  employeeProviderOf,
  employeeReportsTo,
  hasMatchingOrgDescendant,
  isEmployeeChatId,
  isEmployeeManager,
  MEMORY_MAX_CHARS,
  readEmployeeFile,
  writeEmployeeFile,
} from "./companyTeam.ts";

const FILE = `# Instructions

Chase subs for bids.

## Tone

Short and friendly.

## Memory

- Concrete subs get one extra day.
* Never show one sub another's price.

## Log

- 2026-12-20 You: Hired.
`;

describe("an employee's file", () => {
  it("keeps the owner's own headings in the job, apart from memory and log", () => {
    expect(readEmployeeFile(FILE)).toEqual({
      job: "Chase subs for bids.\n\n## Tone\n\nShort and friendly.",
      memory: ["Concrete subs get one extra day.", "Never show one sub another's price."],
    });
  });

  it("changes memory or job without touching the rest", () => {
    const remembered = writeEmployeeFile(FILE, { memory: ["Reminders stay short."] });
    expect(readEmployeeFile(remembered)).toEqual({
      job: "Chase subs for bids.\n\n## Tone\n\nShort and friendly.",
      memory: ["Reminders stay short."],
    });
    expect(remembered).toContain("- 2026-12-20 You: Hired.");
    expect(readEmployeeFile(writeEmployeeFile(remembered, { job: "Sell." }))).toEqual({
      job: "Sell.",
      memory: ["Reminders stay short."],
    });
  });

  it("reads a record written before employees had a memory", () => {
    expect(readEmployeeFile("# Instructions\n\nFind leads.\n")).toEqual({
      job: "Find leads.",
      memory: [],
    });
  });
});

describe("changeMemory", () => {
  const memory = ["Concrete subs get one extra day.", "Reminders stay short."];

  it("adds one line per fact and skips what it already knows", () => {
    expect(
      changeMemory(memory, {
        remember: ["- Mark signs\n  the contracts.", "reminders stay short."],
      }),
    ).toEqual({ _tag: "changed", memory: [...memory, "Mark signs the contracts."] });
  });

  it("forgets by part of a line only when that names one line", () => {
    expect(changeMemory(memory, { forget: ["concrete"] })).toEqual({
      _tag: "changed",
      memory: ["Reminders stay short."],
    });
    expect(changeMemory(memory, { forget: ["s"] })._tag).toBe("refused");
    expect(changeMemory(memory, { forget: ["plumbers"] })._tag).toBe("refused");
  });

  it("asks for room instead of dropping old lines", () => {
    const full = Array.from({ length: 13 }, (_, index) => `${index} ${"x".repeat(380)}`);
    expect(full.join("\n").length).toBeLessThan(MEMORY_MAX_CHARS + 1);
    expect(changeMemory(full, { remember: ["y".repeat(300)] })._tag).toBe("refused");
    expect(changeMemory(full, { forget: [full[0]!], remember: ["y".repeat(300)] })._tag).toBe(
      "changed",
    );
  });
});

describe("employeeProviderOf", () => {
  it("knows providers by name, by instance, and leaves an unnamed one to the default", () => {
    expect(employeeProviderOf({ provider: "Claude", model: "opus" })).toMatchObject({
      label: "Claude",
      driverKind: "claudeAgent",
      model: "opus",
    });
    expect(employeeProviderOf({ provider: "antigravity" })).toMatchObject({
      driverKind: "antigravity",
    });
    expect(employeeProviderOf({ provider: "neon" })).toMatchObject({
      driverKind: "antigravity",
      model: "gemini-4-neon",
    });
    expect(employeeProviderOf({ provider: "neon", model: "gemini-4-carbon" })).toMatchObject({
      driverKind: "antigravity",
      model: "gemini-4-carbon",
    });
    expect(employeeProviderOf({ provider: "constructor" })).toMatchObject({
      instanceId: "constructor",
    });
    expect(employeeProviderOf({})).toBeNull();
  });
});

describe("isEmployeeManager", () => {
  it("is true only when the manager flag is enabled", () => {
    expect(isEmployeeManager({ manager: true })).toBe(true);
    expect(isEmployeeManager({ manager: "true" })).toBe(true);
    expect(isEmployeeManager({ manager: false })).toBe(false);
    expect(isEmployeeManager({ manager: "yes" })).toBe(false);
    expect(isEmployeeManager({})).toBe(false);
  });
});

describe("employeeChatId", () => {
  it("names one chat per employee, whatever the file is called", () => {
    const id = employeeChatId("p:1", "Ana: sales");
    expect(isEmployeeChatId(id)).toBe(true);
    expect(id).not.toBe(employeeChatId("p", "1:Ana: sales"));
    expect(id).not.toBe(employeeChatId("p:1", "Ana: sales", 2));
  });
});

describe("buildEmployeeOrgTree", () => {
  const member = (
    id: string,
    name: string,
    options: {
      readonly env?: string;
      readonly project?: string;
      readonly lead?: boolean;
      readonly manager?: boolean;
      readonly reportsTo?: string | null;
    } = {},
  ) => ({
    environmentId: options.env ?? "env-1",
    projectId: options.project ?? "proj-1",
    id,
    name,
    lead: options.lead ?? false,
    manager: options.manager ?? false,
    reportsTo: options.reportsTo ?? null,
  });

  it("parses reports_to and reportsTo fields cleanly", () => {
    expect(employeeReportsTo({ reports_to: "bea" })).toBe("bea");
    expect(employeeReportsTo({ reportsTo: "otto" })).toBe("otto");
    expect(employeeReportsTo({ reports_to: "  " })).toBeNull();
    expect(employeeReportsTo({})).toBeNull();
  });

  it("nests direct reports under managers, sorts leads first, and counts descendants", () => {
    const tree = buildEmployeeOrgTree([
      member("nora", "Nora", { reportsTo: "bea" }),
      member("cal", "Cal", { reportsTo: "bea" }),
      member("bea", "Bea", { manager: true }),
      member("cleo", "Cleo", { lead: true, manager: true }),
      member("sloane", "Sloane", { reportsTo: "cleo" }),
    ]);
    expect(tree.map((node) => node.member.id)).toEqual(["cleo", "bea"]);
    expect(tree[0]?.totalReports).toBe(1);
    expect(tree[0]?.reports.map((node) => node.member.id)).toEqual(["sloane"]);
    expect(tree[1]?.totalReports).toBe(2);
    expect(tree[1]?.reports.map((node) => node.member.id)).toEqual(["cal", "nora"]);
    expect(hasMatchingOrgDescendant(tree[1]!, (entry) => entry.id === "nora")).toBe(true);
    expect(hasMatchingOrgDescendant(tree[0]!, (entry) => entry.id === "nora")).toBe(false);
  });

  it("promotes cyclic, self-referential, missing, or cross-company references to top level", () => {
    const tree = buildEmployeeOrgTree([
      member("a", "Alice", { reportsTo: "b" }),
      member("b", "Bob", { reportsTo: "a" }),
      member("c", "Carl", { reportsTo: "c" }),
      member("d", "Dana", { reportsTo: "missing" }),
      member("e", "Eli", { project: "proj-2", reportsTo: "a" }),
    ]);
    expect(tree.map((node) => node.member.id)).toEqual(["a", "b", "c", "d", "e"]);
  });
});
