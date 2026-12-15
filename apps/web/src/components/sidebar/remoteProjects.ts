import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";

/**
 * What a machine said about its projects: the list, that it could not answer now (disconnected,
 * unauthorized, a dropped request), or that its server has no such request at all.
 */
export type RemoteProjectsAnswer =
  | { readonly kind: "projects"; readonly projects: ReadonlyArray<EnvironmentProject> }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unsupported" };

/** A point-in-time view of the projects learned from their machines. */
export interface RemoteProjectsSnapshot {
  readonly project: (ref: ScopedProjectRef) => EnvironmentProject | null;
}

export interface RemoteProjectStore {
  /** The current view; a new object each time what it knows changes. */
  readonly snapshot: () => RemoteProjectsSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Wants these until the returned release runs: each machine is asked, once for all its
   * projects, for those it has neither described nor said it lacks.
   */
  readonly request: (refs: ReadonlyArray<ScopedProjectRef>) => () => void;
  /**
   * Its machine's list may have changed. `reconnected` asks at once, again for projects it said it
   * lacked and despite an earlier failure; otherwise only still-unasked projects are fetched, and
   * no sooner than the throttle allows.
   */
  readonly invalidate: (environmentId: EnvironmentId, reconnected?: boolean) => void;
  /** Stops pending retries. */
  readonly dispose: () => void;
}

export interface RemoteProjectStoreOptions {
  readonly fetchProjects: (environmentId: EnvironmentId) => Promise<RemoteProjectsAnswer>;
  /** False while the machine has no connection to ask over; nothing is requested then. */
  readonly canFetch: (environmentId: EnvironmentId) => boolean;
  readonly now?: () => number;
  /** How long a machine is left alone after its first failure; doubled for each one after. */
  readonly failureRetryMs?: number;
  /** The longest wait between retries of a failing machine. */
  readonly maxFailureRetryMs?: number;
  /** The least time between two fetches from one machine, unless it reconnected. */
  readonly minRefetchMs?: number;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
}

interface EnvironmentEntry {
  /** The last list the machine gave, kept across failures. */
  projects: ReadonlyMap<string, EnvironmentProject> | null;
  /** Projects an answer was asked for and lacked: asked again only after a reconnect. */
  absent: Set<string>;
  /** When the last fetch started, for the throttle. */
  fetchedAt: number;
  /** Failures in a row, for the backoff; 0 after an answer. */
  failures: number;
  failedAt: number | null;
  /** The machine's server has no request for its projects: not asked until it reconnects. */
  unsupported: boolean;
  inFlight: boolean;
  /** Projects mounted cards want, by how many want each. */
  wanted: Map<string, number>;
  timer: unknown;
}

const EMPTY_SNAPSHOT: RemoteProjectsSnapshot = { project: () => null };

export function createRemoteProjectStore(options: RemoteProjectStoreOptions): RemoteProjectStore {
  const now = options.now ?? Date.now;
  const failureRetryMs = options.failureRetryMs ?? 30_000;
  const maxFailureRetryMs = options.maxFailureRetryMs ?? 600_000;
  const minRefetchMs = options.minRefetchMs ?? 10_000;
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer =
    options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const entries = new Map<EnvironmentId, EnvironmentEntry>();
  const listeners = new Set<() => void>();
  let current = EMPTY_SNAPSHOT;
  let disposed = false;

  const publish = () => {
    const known = new Map<EnvironmentId, ReadonlyMap<string, EnvironmentProject>>();
    for (const [environmentId, entry] of entries) {
      if (entry.projects !== null) known.set(environmentId, entry.projects);
    }
    current = {
      project: (ref) => known.get(ref.environmentId)?.get(ref.projectId) ?? null,
    };
    for (const listener of listeners) listener();
  };

  const entryFor = (environmentId: EnvironmentId): EnvironmentEntry => {
    let entry = entries.get(environmentId);
    if (!entry) {
      entry = {
        projects: null,
        absent: new Set(),
        fetchedAt: Number.NEGATIVE_INFINITY,
        failures: 0,
        failedAt: null,
        unsupported: false,
        inFlight: false,
        wanted: new Map(),
        timer: null,
      };
      entries.set(environmentId, entry);
    }
    return entry;
  };

  const cancelTimer = (entry: EnvironmentEntry) => {
    if (entry.timer === null) return;
    clearTimer(entry.timer);
    entry.timer = null;
  };

  const schedule = (environmentId: EnvironmentId, entry: EnvironmentEntry, at: number) => {
    if (entry.timer !== null || disposed) return;
    entry.timer = setTimer(
      () => {
        entry.timer = null;
        consider(environmentId);
      },
      Math.max(0, at - now()),
    );
  };

  /** Wanted projects the machine has neither described nor said it lacks. */
  const unasked = (entry: EnvironmentEntry): string[] =>
    [...entry.wanted.keys()].filter(
      (projectId) => !entry.projects?.has(projectId) && !entry.absent.has(projectId),
    );

  const fetch = (environmentId: EnvironmentId, entry: EnvironmentEntry, asked: string[]) => {
    entry.inFlight = true;
    entry.fetchedAt = now();
    const settle = (answer: RemoteProjectsAnswer) => {
      entry.inFlight = false;
      if (disposed) return;
      if (answer.kind === "unsupported") {
        entry.unsupported = true;
        return;
      }
      if (answer.kind === "unavailable") {
        entry.failures += 1;
        entry.failedAt = now();
      } else {
        entry.failures = 0;
        entry.failedAt = null;
        entry.projects = new Map(answer.projects.map((project) => [project.id, project]));
        for (const projectId of asked) {
          if (!entry.projects.has(projectId)) entry.absent.add(projectId);
        }
        publish();
      }
      // Retries after a failure, and asks for projects wanted while this was out.
      consider(environmentId);
    };
    void options.fetchProjects(environmentId).then(settle, () => settle({ kind: "unavailable" }));
  };

  /** Fetches the machine's list if a wanted project is unasked and nothing holds it back. */
  function consider(environmentId: EnvironmentId) {
    if (disposed) return;
    const entry = entryFor(environmentId);
    if (entry.inFlight || entry.unsupported) return;
    const asked = unasked(entry);
    if (asked.length === 0) {
      cancelTimer(entry);
      return;
    }
    if (!options.canFetch(environmentId)) return;
    const at = now();
    if (entry.failedAt !== null) {
      const backoff = Math.min(failureRetryMs * 2 ** (entry.failures - 1), maxFailureRetryMs);
      if (at - entry.failedAt < backoff) {
        schedule(environmentId, entry, entry.failedAt + backoff);
        return;
      }
    } else if (at - entry.fetchedAt < minRefetchMs) {
      schedule(environmentId, entry, entry.fetchedAt + minRefetchMs);
      return;
    }
    cancelTimer(entry);
    fetch(environmentId, entry, asked);
  }

  return {
    snapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    request: (refs) => {
      const held = refs.map((ref) => ({
        environmentId: ref.environmentId,
        projectId: ref.projectId,
      }));
      const environments = new Set<EnvironmentId>();
      for (const ref of held) {
        const entry = entryFor(ref.environmentId);
        entry.wanted.set(ref.projectId, (entry.wanted.get(ref.projectId) ?? 0) + 1);
        environments.add(ref.environmentId);
      }
      for (const environmentId of environments) consider(environmentId);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        for (const ref of held) {
          const entry = entryFor(ref.environmentId);
          const count = (entry.wanted.get(ref.projectId) ?? 0) - 1;
          if (count > 0) entry.wanted.set(ref.projectId, count);
          else entry.wanted.delete(ref.projectId);
        }
        // A retry waiting on projects no one wants any more is dropped.
        for (const environmentId of environments) {
          const entry = entryFor(environmentId);
          if (unasked(entry).length === 0) cancelTimer(entry);
        }
      };
    },
    invalidate: (environmentId, reconnected = false) => {
      const entry = entries.get(environmentId);
      if (!entry) return;
      if (reconnected) {
        entry.absent.clear();
        entry.unsupported = false;
        entry.failures = 0;
        entry.failedAt = null;
        entry.fetchedAt = Number.NEGATIVE_INFINITY;
        cancelTimer(entry);
      }
      consider(environmentId);
    },
    dispose: () => {
      disposed = true;
      for (const entry of entries.values()) cancelTimer(entry);
      listeners.clear();
    },
  };
}

/** Where the watcher hears of connections and loaded projects; each calls back at once. */
export interface RemoteProjectChangeSources {
  /** Each enabled machine's connection phase. */
  readonly subscribePhases: (
    listener: (phases: ReadonlyMap<EnvironmentId, string | undefined>) => void,
  ) => () => void;
  /** The projects loaded here, from every machine. */
  readonly subscribeProjects: (
    listener: (projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id">>) => void,
  ) => () => void;
}

/**
 * Tells the store when a machine reconnects, and when the projects loaded from one machine change,
 * that machine only. Loaded changes on other machines leave it alone.
 */
export function watchRemoteProjectChanges(
  store: Pick<RemoteProjectStore, "invalidate">,
  sources: RemoteProjectChangeSources,
): () => void {
  let previousPhases: ReadonlyMap<EnvironmentId, string | undefined> | null = null;
  const stopPhases = sources.subscribePhases((phases) => {
    const before = previousPhases;
    previousPhases = phases;
    if (before === null) return;
    for (const [environmentId, phase] of phases) {
      if (phase === "connected" && before.get(environmentId) !== "connected") {
        store.invalidate(environmentId, true);
      }
    }
  });
  let previousIds: ReadonlyMap<EnvironmentId, string> | null = null;
  const stopProjects = sources.subscribeProjects((projects) => {
    const grouped = new Map<EnvironmentId, string[]>();
    for (const project of projects) {
      const ids = grouped.get(project.environmentId);
      if (ids) ids.push(project.id);
      else grouped.set(project.environmentId, [project.id]);
    }
    const next = new Map(
      [...grouped].map(([environmentId, ids]) => [environmentId, ids.toSorted().join("\n")]),
    );
    const before = previousIds;
    previousIds = next;
    if (before === null) return;
    for (const environmentId of new Set([...before.keys(), ...next.keys()])) {
      if (before.get(environmentId) !== next.get(environmentId)) store.invalidate(environmentId);
    }
  });
  return () => {
    stopPhases();
    stopProjects();
  };
}
