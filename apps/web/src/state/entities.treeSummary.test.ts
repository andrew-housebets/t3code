import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import { summarizeOrchestratorTree, type OrchestratorChild } from "./entities";

const LOCAL = EnvironmentId.make("env-local");
const VPS = EnvironmentId.make("env-vps");

type ShellOverrides = Partial<EnvironmentThreadShell> & {
  readonly environmentId?: EnvironmentId;
  readonly project?: string;
};

function shell(id: string, overrides: ShellOverrides = {}): EnvironmentThreadShell {
  const { project, ...rest } = overrides;
  const base = makeThreadFixture({
    environmentId: overrides.environmentId ?? LOCAL,
    id: ThreadId.make(id),
    projectId: ProjectId.make(project ?? "p-main"),
  }) as unknown as EnvironmentThreadShell;
  return { ...base, ...rest } as EnvironmentThreadShell;
}

const child = (
  id: string,
  options: { settled?: boolean; environmentId?: EnvironmentId } = {},
): OrchestratorChild => ({
  environmentId: options.environmentId ?? LOCAL,
  threadId: ThreadId.make(id),
  depth: 0,
  settled: options.settled ?? false,
});

function summarize(
  children: OrchestratorChild[],
  shells: Record<string, EnvironmentThreadShell | null>,
  previous?: Parameters<typeof summarizeOrchestratorTree>[2],
) {
  return summarizeOrchestratorTree(children, (c) => shells[c.threadId] ?? null, previous);
}

const running = { runtime: { status: "running" } } as unknown as ShellOverrides;

describe("summarizeOrchestratorTree", () => {
  it("ranks approval over input, whichever comes first", () => {
    const children = [child("a"), child("b"), child("c")];
    const summary = summarize(children, {
      a: shell("a", { hasPendingUserInput: true }),
      b: shell("b", { hasPendingApprovals: true }),
      c: shell("c", { hasPendingUserInput: true }),
    });
    expect(summary.attention).toBe("approval");
    expect(
      summarize(children, {
        a: shell("a", { hasPendingUserInput: true }),
        b: shell("b"),
        c: shell("c"),
      }).attention,
    ).toBe("input");
  });

  it("lists a settled child's project but none of its waits or work", () => {
    const summary = summarize([child("a", { settled: true })], {
      a: shell("a", { project: "p-other", hasPendingApprovals: true, ...running }),
    });
    expect(summary.projects).toEqual([{ environmentId: LOCAL, projectId: "p-other" }]);
    expect(summary.attention).toBeNull();
    expect(summary.working).toBe(false);
  });

  it("leaves out a child whose shell is not loaded", () => {
    const summary = summarize([child("a"), child("gone", { environmentId: VPS })], {
      a: shell("a"),
      gone: null,
    });
    expect(summary.projects).toEqual([{ environmentId: LOCAL, projectId: "p-main" }]);
  });

  it("marks a tree working when an unsettled child is preparing or working", () => {
    expect(summarize([child("a")], { a: shell("a") }).working).toBe(false);
    expect(summarize([child("a")], { a: shell("a", running) }).working).toBe(true);
    expect(
      summarize([child("a")], {
        a: shell("a", { runtime: { status: "preparing" } } as unknown as ShellOverrides),
      }).working,
    ).toBe(true);
  });

  it("marks a tree working when a delegated child works on its own connected machine", () => {
    const remote = shell("r", { environmentId: VPS });
    const working = {
      ...remote,
      connectionPhase: "connected",
      source: {
        ...remote.source,
        latestRunId: RunId.make("run-1"),
        status: "running",
        blockedOnThreadWait: false,
      },
    } as unknown as EnvironmentThreadShell;
    const children = [child("r", { environmentId: VPS })];
    expect(summarize(children, { r: working }).working).toBe(true);
    // Blocked on a thread wait, it is not at work.
    expect(
      summarize(children, {
        r: {
          ...working,
          source: { ...working.source, blockedOnThreadWait: true },
        } as unknown as EnvironmentThreadShell,
      }).working,
    ).toBe(false);
  });

  it("keeps the previous summary while nothing in it changes", () => {
    const children = [child("a"), child("b")];
    const shells = { a: shell("a", running), b: shell("b", { project: "p-other" }) };
    const first = summarize(children, shells);
    expect(summarize(children, { ...shells }, first)).toBe(first);
    const stopped = summarize(children, { ...shells, a: shell("a") }, first);
    expect(stopped).not.toBe(first);
    expect(stopped.working).toBe(false);
  });

  it("is the shared empty summary for a tree without children", () => {
    const empty = summarize([], {});
    expect(empty).toEqual({ projects: [], attention: null, working: false });
    expect(summarize([], {})).toBe(empty);
  });
});
