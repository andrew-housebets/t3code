import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, type ScopedProjectRef } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createRemoteProjectStore,
  watchRemoteProjectChanges,
  type RemoteProjectsAnswer,
} from "./remoteProjects";
import { noRemoteProject, resolveProjectLabel, type ProjectLabelLookups } from "./treeProjects";

const VPS = EnvironmentId.make("env-vps");
const DEVBOX = EnvironmentId.make("env-devbox");

const ref = (environmentId: EnvironmentId, projectId: string): ScopedProjectRef => ({
  environmentId,
  projectId: ProjectId.make(projectId),
});

const project = (environmentId: EnvironmentId, id: string, title: string): EnvironmentProject =>
  ({
    environmentId,
    id: ProjectId.make(id),
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
  }) as unknown as EnvironmentProject;

interface Deferred {
  readonly environmentId: EnvironmentId;
  readonly resolve: (answer: RemoteProjectsAnswer) => void;
  readonly reject: (error: unknown) => void;
}

function harness(options: { connected?: Set<EnvironmentId> } = {}) {
  let clock = 1_000;
  const calls: Deferred[] = [];
  const timers: Array<{ at: number; run: () => void; cleared: boolean }> = [];
  const connected = options.connected ?? new Set([VPS, DEVBOX]);
  const store = createRemoteProjectStore({
    canFetch: (environmentId) => connected.has(environmentId),
    fetchProjects: (environmentId) =>
      new Promise((resolve, reject) => calls.push({ environmentId, resolve, reject })),
    now: () => clock,
    failureRetryMs: 30_000,
    maxFailureRetryMs: 600_000,
    minRefetchMs: 10_000,
    setTimer: (run, ms) => {
      const timer = { at: clock + ms, run, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      (timer as { cleared: boolean }).cleared = true;
    },
  });
  let notifications = 0;
  store.subscribe(() => notifications++);
  return {
    store,
    calls,
    /** Timers still waiting to fire. */
    pendingTimers: () => timers.filter((timer) => !timer.cleared).length,
    connected,
    notifications: () => notifications,
    /** Moves the clock and fires the timers that come due. */
    advance: (ms: number) => {
      clock += ms;
      for (const timer of timers.splice(0)) {
        if (timer.cleared) continue;
        if (timer.at <= clock) timer.run();
        else timers.push(timer);
      }
    },
    /** Lets the store see a settled fetch: it settles two promise reactions later. */
    flush: async () => {
      for (let turn = 0; turn < 3; turn++) await Promise.resolve();
    },
  };
}

describe("createRemoteProjectStore", () => {
  it("asks each machine once for all its projects and dedupes requests in flight", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-a"), ref(VPS, "p-b"), ref(DEVBOX, "p-c")]);
    h.store.request([ref(VPS, "p-a"), ref(DEVBOX, "p-c")]);
    expect(h.calls.map((call) => call.environmentId)).toEqual([VPS, DEVBOX]);

    h.calls[0]!.resolve({
      kind: "projects",
      projects: [project(VPS, "p-a", "alpha"), project(VPS, "p-b", "beta")],
    });
    await h.flush();
    expect(h.store.snapshot().project(ref(VPS, "p-a"))?.title).toBe("alpha");
    expect(h.store.snapshot().project(ref(VPS, "p-b"))?.title).toBe("beta");
    expect(h.store.snapshot().project(ref(DEVBOX, "p-c"))).toBeNull();
  });

  it("serves later requests from the cache, including projects the machine lacks", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-a"), ref(VPS, "p-gone")]);
    h.calls[0]!.resolve({ kind: "projects", projects: [project(VPS, "p-a", "alpha")] });
    await h.flush();
    h.store.request([ref(VPS, "p-a")]);
    h.store.request([ref(VPS, "p-gone")]);
    h.advance(60_000);
    expect(h.calls).toHaveLength(1);
  });

  it("publishes a new view when an answer arrives, so readers re-render", async () => {
    const h = harness();
    const before = h.store.snapshot();
    h.store.request([ref(VPS, "p-a")]);
    expect(h.store.snapshot()).toBe(before);
    h.calls[0]!.resolve({ kind: "projects", projects: [project(VPS, "p-a", "alpha")] });
    await h.flush();
    expect(h.notifications()).toBe(1);
    const after = h.store.snapshot();
    expect(after).not.toBe(before);
    const lookups: ProjectLabelLookups = {
      projectByKey: new Map(),
      projectDisplayNameByKey: new Map(),
      projectIconFallbacksByKey: new Map(),
      environmentLabelById: new Map(),
      remoteProject: noRemoteProject,
      requestRemoteProjects: () => () => {},
    };
    expect(resolveProjectLabel(ref(VPS, "p-a"), lookups).name).toBeNull();
    expect(
      resolveProjectLabel(ref(VPS, "p-a"), { ...lookups, remoteProject: after.project }).name,
    ).toBe("alpha");
  });

  it("retries a failed machine by itself, backing off from 30s to at most 10 minutes", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-a")]);
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 7; attempt++) {
      h.calls.at(-1)!.reject(new Error("unauthorized"));
      await h.flush();
      // Step a second at a time until the retry goes out.
      let waited = 0;
      while (h.calls.length === attempt) {
        h.advance(1_000);
        waited += 1_000;
        if (waited > 700_000) throw new Error("no retry");
      }
      waits.push(waited);
    }
    expect(waits).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000]);
    expect(h.notifications()).toBe(0);

    // An answer ends the retries and resets the backoff.
    h.calls.at(-1)!.resolve({ kind: "projects", projects: [project(VPS, "p-a", "alpha")] });
    await h.flush();
    expect(h.store.snapshot().project(ref(VPS, "p-a"))?.title).toBe("alpha");
    expect(h.pendingTimers()).toBe(0);
    h.advance(3_600_000);
    expect(h.calls).toHaveLength(8);
  });

  it("stops retrying once no card wants the missing projects", async () => {
    const h = harness();
    const release = h.store.request([ref(VPS, "p-a")]);
    h.calls[0]!.resolve({ kind: "unavailable" });
    await h.flush();
    expect(h.pendingTimers()).toBe(1);
    release();
    expect(h.pendingTimers()).toBe(0);
    h.advance(3_600_000);
    expect(h.calls).toHaveLength(1);
  });

  it("stops retrying on dispose", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-a")]);
    h.calls[0]!.resolve({ kind: "unavailable" });
    await h.flush();
    h.store.dispose();
    h.advance(3_600_000);
    expect(h.calls).toHaveLength(1);
  });

  it("never polls a machine whose server lacks the request until it reconnects", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-a")]);
    h.calls[0]!.resolve({ kind: "unsupported" });
    await h.flush();
    expect(h.pendingTimers()).toBe(0);
    h.store.request([ref(VPS, "p-b")]);
    h.store.invalidate(VPS);
    h.advance(3_600_000);
    expect(h.calls).toHaveLength(1);
    // A reconnect may be to an upgraded server.
    h.store.invalidate(VPS, true);
    expect(h.calls).toHaveLength(2);
  });

  it("does not ask a machine it is not connected to, and asks once it reconnects", async () => {
    const h = harness({ connected: new Set() });
    h.store.request([ref(VPS, "p-a")]);
    expect(h.calls).toHaveLength(0);
    h.connected.add(VPS);
    h.store.invalidate(VPS, true);
    expect(h.calls).toHaveLength(1);
  });

  it("refetches at once on reconnect, even right after a fetch or failure", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-new")]);
    h.calls[0]!.resolve({ kind: "projects", projects: [] });
    await h.flush();
    h.store.invalidate(VPS, true);
    expect(h.calls).toHaveLength(2);
    h.calls[1]!.reject(new Error("dropped"));
    await h.flush();
    h.store.invalidate(VPS, true);
    expect(h.calls).toHaveLength(3);
    h.calls[2]!.resolve({ kind: "projects", projects: [project(VPS, "p-new", "fresh")] });
    await h.flush();
    expect(h.store.snapshot().project(ref(VPS, "p-new"))?.title).toBe("fresh");
  });

  it("asks again for a project a machine lacked only after it reconnects", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-gone")]);
    h.calls[0]!.resolve({ kind: "projects", projects: [] });
    await h.flush();
    // Changes to what is loaded from it do not bring the lacking project back.
    for (let change = 0; change < 5; change++) {
      h.store.invalidate(VPS);
      h.advance(60_000);
    }
    expect(h.calls).toHaveLength(1);
    h.store.invalidate(VPS, true);
    expect(h.calls).toHaveLength(2);
  });

  it("throttles a fetch for a project wanted right after an answer", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-a")]);
    h.calls[0]!.resolve({ kind: "projects", projects: [project(VPS, "p-a", "alpha")] });
    await h.flush();
    h.store.request([ref(VPS, "p-b")]);
    h.store.invalidate(VPS);
    expect(h.calls).toHaveLength(1);
    h.advance(10_000);
    expect(h.calls).toHaveLength(2);
  });

  it("asks for projects wanted while a fetch was out once it settles", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-a")]);
    // Wanted after the fetch went out: that answer does not say the machine lacks it.
    h.store.request([ref(VPS, "p-a"), ref(VPS, "p-b")]);
    expect(h.calls).toHaveLength(1);
    h.calls[0]!.resolve({ kind: "projects", projects: [project(VPS, "p-a", "alpha")] });
    await h.flush();
    expect(h.calls).toHaveLength(1);
    h.advance(10_000);
    expect(h.calls).toHaveLength(2);
    h.calls[1]!.resolve({ kind: "projects", projects: [project(VPS, "p-a", "alpha")] });
    await h.flush();
    // Now it is known to be lacking.
    h.advance(3_600_000);
    expect(h.calls).toHaveLength(2);
  });

  it("does not fetch when nothing is wanted", () => {
    const h = harness();
    h.store.request([])();
    h.store.invalidate(VPS);
    h.store.invalidate(VPS, true);
    expect(h.calls).toHaveLength(0);
  });

  it("holds a project while any card wants it", async () => {
    const h = harness();
    const first = h.store.request([ref(VPS, "p-a")]);
    const second = h.store.request([ref(VPS, "p-a")]);
    h.calls[0]!.resolve({ kind: "unavailable" });
    await h.flush();
    first();
    first();
    expect(h.pendingTimers()).toBe(1);
    second();
    expect(h.pendingTimers()).toBe(0);
  });

  it("keeps what a machine said when a later fetch fails", async () => {
    const h = harness();
    h.store.request([ref(VPS, "p-a"), ref(VPS, "p-b")]);
    h.calls[0]!.resolve({ kind: "projects", projects: [project(VPS, "p-a", "alpha")] });
    await h.flush();
    h.store.invalidate(VPS, true);
    h.calls[1]!.resolve({ kind: "unavailable" });
    await h.flush();
    expect(h.store.snapshot().project(ref(VPS, "p-a"))?.title).toBe("alpha");
  });
});

describe("watchRemoteProjectChanges", () => {
  function sources() {
    let phases: (value: ReadonlyMap<EnvironmentId, string | undefined>) => void = () => {};
    let projects: (
      value: ReadonlyArray<{ environmentId: EnvironmentId; id: ProjectId }>,
    ) => void = () => {};
    const stopped: string[] = [];
    return {
      sources: {
        subscribePhases: (listener: typeof phases) => {
          phases = listener;
          return () => stopped.push("phases");
        },
        subscribeProjects: (listener: typeof projects) => {
          projects = listener;
          return () => stopped.push("projects");
        },
      },
      phases: (entries: Array<[EnvironmentId, string]>) => phases(new Map(entries)),
      projects: (entries: Array<[EnvironmentId, string]>) =>
        projects(entries.map(([environmentId, id]) => ({ environmentId, id: ProjectId.make(id) }))),
      stopped,
    };
  }

  it("reports a reconnect for the machine that reconnected only", () => {
    const s = sources();
    const invalidate = vi.fn();
    watchRemoteProjectChanges({ invalidate }, s.sources);
    s.phases([
      [VPS, "connected"],
      [DEVBOX, "connecting"],
    ]);
    expect(invalidate).not.toHaveBeenCalled();
    s.phases([
      [VPS, "connected"],
      [DEVBOX, "connected"],
    ]);
    expect(invalidate.mock.calls).toEqual([[DEVBOX, true]]);
  });

  it("reports a change in loaded projects for that machine only", () => {
    const s = sources();
    const invalidate = vi.fn();
    const stop = watchRemoteProjectChanges({ invalidate }, s.sources);
    s.projects([
      [VPS, "p-a"],
      [DEVBOX, "p-b"],
    ]);
    expect(invalidate).not.toHaveBeenCalled();
    // A new array with the same projects, reordered: nothing changed.
    s.projects([
      [DEVBOX, "p-b"],
      [VPS, "p-a"],
    ]);
    expect(invalidate).not.toHaveBeenCalled();
    s.projects([
      [VPS, "p-a"],
      [DEVBOX, "p-b"],
      [DEVBOX, "p-c"],
    ]);
    expect(invalidate.mock.calls).toEqual([[DEVBOX]]);
    s.projects([[DEVBOX, "p-b"]]);
    expect(invalidate.mock.calls).toEqual([[DEVBOX], [VPS], [DEVBOX]]);
    stop();
    expect(s.stopped).toEqual(["phases", "projects"]);
  });

  it("with the store, refetches a machine on reconnect but not when another machine changes", async () => {
    const h = harness();
    const s = sources();
    watchRemoteProjectChanges(h.store, s.sources);
    s.phases([
      [VPS, "connected"],
      [DEVBOX, "connected"],
    ]);
    s.projects([[DEVBOX, "p-x"]]);
    h.store.request([ref(VPS, "p-gone")]);
    h.calls[0]!.resolve({ kind: "projects", projects: [] });
    await h.flush();
    for (let change = 0; change < 5; change++) {
      s.projects([
        [DEVBOX, "p-x"],
        [DEVBOX, `p-new-${change}`],
      ]);
      h.advance(60_000);
    }
    expect(h.calls).toHaveLength(1);
    s.phases([
      [VPS, "reconnecting"],
      [DEVBOX, "connected"],
    ]);
    s.phases([
      [VPS, "connected"],
      [DEVBOX, "connected"],
    ]);
    expect(h.calls).toHaveLength(2);
  });
});
