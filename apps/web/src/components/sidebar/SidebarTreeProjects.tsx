import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ScopedProjectRef } from "@t3tools/contracts";
import { FolderIcon } from "lucide-react";
import { useGT } from "gt-react";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { ProjectFavicon } from "../ProjectFavicon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  noRemoteProject,
  TREE_PROJECT_ICON_LIMIT,
  treeProjectList,
  treeProjectNames,
  treeProjects,
  unloadedProjects,
  type ProjectLabelLookups,
  type TreeProject,
} from "./treeProjects";

const EMPTY_LOOKUPS: ProjectLabelLookups = {
  projectByKey: new Map(),
  projectDisplayNameByKey: new Map(),
  projectIconFallbacksByKey: new Map(),
  environmentLabelById: new Map(),
  remoteProject: noRemoteProject,
  requestRemoteProjects: () => () => {},
};

/** The sidebar's project lookups, read only by cards that must name a project themselves. */
export const ProjectLabelLookupsContext = createContext<ProjectLabelLookups>(EMPTY_LOOKUPS);

function distinctProjectRefs(
  pairs: ReadonlyArray<readonly [EnvironmentId, ProjectId]>,
): ScopedProjectRef[] {
  const seen = new Set<string>();
  return pairs.flatMap(([environmentId, projectId]) => {
    const ref = { environmentId, projectId };
    const key = scopedProjectKey(ref);
    if (seen.has(key)) return [];
    seen.add(key);
    return [ref];
  });
}

/** The projects a card and the threads under it span, its own first. */
export function useTreeProjects(
  own: ScopedProjectRef,
  children: ReadonlyArray<ScopedProjectRef>,
): readonly TreeProject[] {
  const gt = useGT();
  const lookups = use(ProjectLabelLookupsContext);
  // Ask the machines of projects not loaded here. "Unknown project" shows until one answers,
  // which re-renders this through the lookups. The effect keys on the refs' content, so renders
  // that change nothing in them keep one registration.
  const unloadedSignature = JSON.stringify(
    unloadedProjects([own, ...children], lookups).map((ref) => [ref.environmentId, ref.projectId]),
  );
  const { requestRemoteProjects } = lookups;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the unloaded projects this card shows with the store that asks their machines, and releases them when it stops showing them
  useEffect(() => {
    const unloaded = distinctProjectRefs(
      JSON.parse(unloadedSignature) as Array<[EnvironmentId, ProjectId]>,
    );
    if (unloaded.length === 0) return undefined;
    return requestRemoteProjects(unloaded);
  }, [unloadedSignature, requestRemoteProjects]);
  return treeProjects({ own, children, lookups, unknownLabel: gt`Unknown project` });
}

/** The tooltip and accessible name of a card's projects: every one, with its machines. */
function useTreeProjectsLabel(projects: readonly TreeProject[]): string {
  const gt = useGT();
  const list = treeProjectList(projects);
  return projects.length > 1 ? gt`Projects: ${{ list }}` : list;
}

export function TreeProjectIcon(props: { project: TreeProject; className: string }) {
  const { project } = props;
  // A project its machine described draws as a loaded one does: favicon, else monogram.
  if (project.project) {
    return (
      <ProjectFavicon
        project={project.project}
        {...(project.iconFallbacks ? { fallbackProjects: project.iconFallbacks } : {})}
        className={props.className}
      />
    );
  }
  return <FolderIcon aria-hidden className={cn("shrink-0 text-icon-muted", props.className)} />;
}

/**
 * One icon for one project; for several, up to three overlapping, the card's own first. Each
 * earlier icon is cut where the next one lies over it, so the stack reads on any row background.
 */
export function TreeProjectIcons(props: {
  projects: readonly TreeProject[];
  iconClassName: string;
  className?: string;
}) {
  const shown = props.projects.slice(0, TREE_PROJECT_ICON_LIMIT);
  if (shown.length === 1) {
    return <TreeProjectIcon project={shown[0]!} className={props.iconClassName} />;
  }
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center", props.className)}>
      {shown.map((project, index) => (
        <span
          key={project.key}
          className={cn(
            "inline-flex shrink-0",
            index > 0 && "-ms-1",
            index < shown.length - 1 &&
              "[mask-image:linear-gradient(to_right,#000_calc(100%-5.5px),transparent_calc(100%-5.5px))] rtl:[mask-image:linear-gradient(to_left,#000_calc(100%-5.5px),transparent_calc(100%-5.5px))]",
          )}
        >
          <TreeProjectIcon project={project} className={props.iconClassName} />
        </span>
      ))}
    </span>
  );
}

/**
 * The projects' names, `own + other`, or `own +N` when that does not fit. The full names keep
 * the element's width, so it can tell when they fit again.
 */
export function TreeProjectNames(props: { projects: readonly TreeProject[]; className?: string }) {
  const wide = treeProjectNames(props.projects, false);
  const compact = treeProjectNames(props.projects, true);
  const ref = useRef<HTMLSpanElement>(null);
  const [narrow, setNarrow] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures whether the full names fit the width the line leaves them
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || wide === compact) {
      setNarrow(false);
      return undefined;
    }
    const measure = () => setNarrow(element.scrollWidth > element.clientWidth + 0.5);
    measure();
    return observeResize(element, measure);
  }, [wide, compact]);
  return (
    <span
      ref={ref}
      className={cn(
        "relative min-w-0 overflow-hidden whitespace-nowrap",
        !narrow && "text-ellipsis",
        props.className,
      )}
    >
      <span className={narrow ? "invisible" : undefined}>{wide}</span>
      {narrow ? <span className="absolute inset-0 truncate">{compact}</span> : null}
    </span>
  );
}

/** Wraps a card's project items in their tooltip, which lists every project and its machines. */
export function TreeProjectsTooltip(props: {
  projects: readonly TreeProject[];
  className?: string;
  onClick?: (event: ReactMouseEvent) => void;
  children: ReactNode;
}) {
  const label = useTreeProjectsLabel(props.projects);
  return (
    <SharedTooltipTrigger
      side="top"
      label={label}
      render={
        <span
          role="img"
          aria-label={label}
          data-tree-projects=""
          className={props.className}
          onClick={props.onClick}
        />
      }
    >
      {props.children}
    </SharedTooltipTrigger>
  );
}

/**
 * A card's project icon or name when the sidebar's own lookup cannot give it: the card's tree
 * spans projects, or its project is not loaded here. Either part stands alone, as the row layout
 * places and hides them independently.
 */
export function CardProjectItem(props: {
  part: "icon" | "name";
  own: ScopedProjectRef;
  childProjects: ReadonlyArray<ScopedProjectRef>;
  className: string;
}) {
  const projects = useTreeProjects(props.own, props.childProjects);
  if (projects.length === 1) {
    return props.part === "icon" ? (
      <TreeProjectIcon project={projects[0]!} className={props.className} />
    ) : (
      <span className={cn("truncate", props.className)}>{projects[0]!.name}</span>
    );
  }
  return (
    <TreeProjectsTooltip
      projects={projects}
      className={cn(
        "inline-flex items-center",
        props.part === "icon" ? "shrink-0" : "min-w-0 max-w-max basis-0 grow-[100]",
      )}
    >
      {props.part === "icon" ? (
        <TreeProjectIcons projects={projects} iconClassName={props.className} />
      ) : (
        <TreeProjectNames projects={projects} className={props.className} />
      )}
    </TreeProjectsTooltip>
  );
}
