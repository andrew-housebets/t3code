import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
  type ScopedProjectRef,
} from "@t3tools/contracts";

/**
 * A project this client has not loaded, as its own machine describes it. The default knows none;
 * the sidebar's asks each machine over its connection.
 */
export type RemoteProjectSource = (ref: ScopedProjectRef) => EnvironmentProject | null;
export const noRemoteProject: RemoteProjectSource = () => null;

/** What the sidebar knows about projects, keyed by `environmentId:projectId`. */
export interface ProjectLabelLookups {
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  /** The name of the logical project a project belongs to, when the sidebar groups it. */
  readonly projectDisplayNameByKey: ReadonlyMap<string, string>;
  readonly projectIconFallbacksByKey: ReadonlyMap<string, ReadonlyArray<EnvironmentProject>>;
  readonly environmentLabelById: ReadonlyMap<string, string>;
  readonly remoteProject: RemoteProjectSource;
  /**
   * Asks the machines of projects not loaded here for them, until the returned release runs;
   * answers reach `remoteProject`.
   */
  readonly requestRemoteProjects: (refs: ReadonlyArray<ScopedProjectRef>) => () => void;
}

export interface ResolvedProjectLabel {
  /** Null when nothing names the project: show "Unknown project" with a generic icon. */
  readonly name: string | null;
  /** The loaded project, else its machine's description of it, for its icon. */
  readonly project: EnvironmentProject | null;
}

const projectKeyOf = (ref: ScopedProjectRef) => `${ref.environmentId}:${ref.projectId}`;

function basename(path: string | undefined): string | null {
  if (!path) return null;
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? null;
}

/**
 * A project's name, never its id: the loaded project's title, repository or folder name, else the
 * same from its machine's description of it, else null.
 */
export function resolveProjectLabel(
  ref: ScopedProjectRef,
  lookups: ProjectLabelLookups,
): ResolvedProjectLabel {
  const key = projectKeyOf(ref);
  const loaded = lookups.projectByKey.get(key) ?? null;
  const project = loaded ?? lookups.remoteProject(ref);
  if (project === null) return { name: null, project: null };
  const identity = project.repositoryIdentity ?? null;
  const candidates = [
    // The sidebar groups only projects it has loaded.
    loaded ? lookups.projectDisplayNameByKey.get(key) : undefined,
    project.title,
    identity ? repositoryGroupingDisplayNameOf(identity) : undefined,
    identity?.name,
    basename(project.workspaceRoot),
  ];
  // A machine that answers with only the id names nothing; a loaded project may be titled so.
  const name = candidates.find(
    (candidate): candidate is string =>
      typeof candidate === "string" &&
      candidate.trim() !== "" &&
      (loaded !== null || candidate !== ref.projectId),
  );
  return { name: name?.trim() ?? null, project };
}

/** The projects of these that are not loaded here, for `requestRemoteProjects`. */
export function unloadedProjects(
  refs: ReadonlyArray<ScopedProjectRef>,
  lookups: Pick<ProjectLabelLookups, "projectByKey">,
): ScopedProjectRef[] {
  return refs.filter((ref) => !lookups.projectByKey.has(projectKeyOf(ref)));
}

export interface TreeProject {
  /** The repository's canonical key when known, else `environmentId:projectId`. */
  readonly key: string;
  readonly name: string;
  /** False when nothing named the project and `name` is the "Unknown project" label. */
  readonly known: boolean;
  /** The loaded project, else its machine's description of it, for its icon. */
  readonly project: EnvironmentProject | null;
  readonly iconFallbacks: ReadonlyArray<EnvironmentProject> | undefined;
  /** The machines it was seen on, by label, in the order first seen. */
  readonly machines: readonly string[];
  /** How many of the listed children sit in it. */
  readonly threads: number;
}

/**
 * The projects an orchestrator and the threads under it span: its own first, then by how many of
 * the children each holds. The same repository on two machines counts once.
 */
export function treeProjects(input: {
  readonly own: ScopedProjectRef;
  readonly children: ReadonlyArray<ScopedProjectRef>;
  readonly lookups: ProjectLabelLookups;
  readonly unknownLabel: string;
}): readonly TreeProject[] {
  const { lookups } = input;
  const byKey = new Map<
    string,
    { -readonly [K in keyof TreeProject]: TreeProject[K] } & { machines: string[]; order: number }
  >();
  const add = (ref: ScopedProjectRef, child: boolean) => {
    const resolved = resolveProjectLabel(ref, lookups);
    const identity = resolved.project?.repositoryIdentity;
    const key = identity ? `repo:${repositoryGroupingKeyOf(identity)}` : projectKeyOf(ref);
    // An unnamed copy keys by its own ref: once its machine describes it, it keys by its
    // repository and joins any loaded copy of that.
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        key,
        name: resolved.name ?? input.unknownLabel,
        known: resolved.name !== null,
        project: resolved.project,
        iconFallbacks: lookups.projectIconFallbacksByKey.get(projectKeyOf(ref)),
        machines: [],
        threads: 0,
        order: byKey.size,
      };
      byKey.set(key, entry);
    }
    entry.project ??= resolved.project;
    const machine = lookups.environmentLabelById.get(ref.environmentId);
    if (machine && !entry.machines.includes(machine)) entry.machines.push(machine);
    if (child) entry.threads += 1;
  };
  add(input.own, false);
  for (const ref of input.children) add(ref, true);
  const [own, ...others] = [...byKey.values()];
  return [own!, ...others.toSorted((a, b) => b.threads - a.threads || a.order - b.order)].map(
    ({ order: _order, ...project }) => project,
  );
}

/** At most this many icons; the rest are counted once, after the names. */
export const TREE_PROJECT_ICON_LIMIT = 3;

/** The names on the line: `own + other` with any more counted, or narrowly `own +N`. */
export function treeProjectNames(projects: readonly TreeProject[], narrow: boolean): string {
  const [own, second] = projects;
  if (!own) return "";
  if (!second) return own.name;
  if (narrow) return `${own.name} +${projects.length - 1}`;
  const rest = projects.length - 2;
  return rest > 0 ? `${own.name} + ${second.name} +${rest}` : `${own.name} + ${second.name}`;
}

/** Every project with its machines, for a tooltip or label. */
export function treeProjectList(projects: readonly TreeProject[]): string {
  return projects
    .map((project) =>
      project.machines.length > 0
        ? `${project.name} (${project.machines.join(", ")})`
        : project.name,
    )
    .join(", ");
}
