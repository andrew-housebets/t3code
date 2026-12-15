import { request } from "@t3tools/client-runtime/rpc";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { scopeProject } from "@t3tools/client-runtime/state/models";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { ORCHESTRATION_V2_WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { useSyncExternalStore } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentProjects } from "../../state/projects";
import { environmentPresentations } from "../../state/presentation";
import {
  createRemoteProjectStore,
  type RemoteProjectsAnswer,
  type RemoteProjectsSnapshot,
  type RemoteProjectStore,
  watchRemoteProjectChanges,
} from "./remoteProjects";

/**
 * A machine's projects over the connection the client already has. Stock servers answer the
 * archive snapshot with every project they hold, archived threads aside; there is no lighter
 * request for the list.
 */
const environmentProjectsRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:sidebar:remote-projects",
  tag: ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  execute: () =>
    request(ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot, {
      compactShell: true,
      compactIds: true,
    }),
});

const UNAVAILABLE: RemoteProjectsAnswer = { kind: "unavailable" };
const UNSUPPORTED: RemoteProjectsAnswer = { kind: "unsupported" };

/** A server without the request answers with this defect; asking again would get the same. */
const isUnknownRequest = (cause: Cause.Cause<unknown>) =>
  Cause.pretty(cause).includes("Unknown request tag");

const store: RemoteProjectStore = createRemoteProjectStore({
  canFetch: (environmentId) =>
    appAtomRegistry.get(environmentPresentations.connectionPhaseAtom(environmentId)) ===
    "connected",
  // Failures are expected (an older or unreachable machine) and fall back to "Unknown project".
  fetchProjects: (environmentId) =>
    Effect.runPromise(
      environmentProjectsRead.run(appAtomRegistry, { environmentId, input: {} }).pipe(
        Effect.map((snapshot): RemoteProjectsAnswer => ({
          kind: "projects",
          projects: snapshot.projects.map((project) => scopeProject(environmentId, project)),
        })),
        Effect.catchCause((cause) =>
          Effect.succeed(isUnknownRequest(cause) ? UNSUPPORTED : UNAVAILABLE),
        ),
      ),
    ),
});

/** Each enabled machine's connection phase, to tell when one reconnects. */
const connectionPhasesAtom = Atom.make((get) => {
  const phases = new Map<EnvironmentId, string | undefined>();
  for (const environmentId of enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))) {
    phases.set(environmentId, get(environmentPresentations.connectionPhaseAtom(environmentId)));
  }
  return phases;
}).pipe(Atom.withLabel("web-sidebar-remote-project-phases"));

/** Refetches a machine's list when it reconnects, or when the projects loaded from it change. */
function watchForChanges(): () => void {
  return watchRemoteProjectChanges(store, {
    subscribePhases: (listener) =>
      appAtomRegistry.subscribe(connectionPhasesAtom, listener, { immediate: true }),
    subscribeProjects: (listener) =>
      appAtomRegistry.subscribe(environmentProjects.projectsAtom, listener, { immediate: true }),
  });
}

let subscribers = 0;
let stopWatching: (() => void) | null = null;

function subscribe(listener: () => void): () => void {
  const unsubscribe = store.subscribe(listener);
  if (subscribers++ === 0) stopWatching = watchForChanges();
  return () => {
    unsubscribe();
    if (--subscribers === 0) {
      stopWatching?.();
      stopWatching = null;
    }
  };
}

/**
 * Projects the client has not loaded, as their machines describe them. The view changes, and
 * re-renders its readers, when an answer arrives.
 */
export function useRemoteProjects(): {
  readonly snapshot: RemoteProjectsSnapshot;
  readonly request: RemoteProjectStore["request"];
} {
  const snapshot = useSyncExternalStore(subscribe, store.snapshot, store.snapshot);
  return { snapshot, request: store.request };
}
