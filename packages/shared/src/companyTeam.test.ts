import { describe, expect, it } from "vite-plus/test";

import {
  changeMemory,
  employeeChatId,
  employeeProviderOf,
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
