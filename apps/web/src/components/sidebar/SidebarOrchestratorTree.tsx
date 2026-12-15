/* oxlint-disable shadcn/no-arbitrary-values -- This fork matches a pixel-measured reference sidebar, so these files use sizes off the design scale on purpose. */
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveThreadProviderStack } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  CircleIcon,
  CircleSlashIcon,
  GitForkIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  UnplugIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { memo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { useEnvironmentIdentities, useEnvironmentMachines } from "~/state/environments";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  useOrchestratorChildren,
  useOrchestratorTreeSummary,
  useThreadShell,
  type OrchestratorChild,
} from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { deriveProviderEntriesByEnvironment } from "~/providerInstances";
import type { SidebarThreadSummary } from "~/types";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { RelativeTimeLabel } from "./SidebarThreadRow";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useOrchestratorTreeExpanded, useOrchestratorTreeStore } from "./orchestratorTreeStore";

// Child rows can sit in another environment than their card, so they resolve providers for every
// environment. The sidebar's own atom lives in Sidebar, which imports this file through its rows.
const providerEntriesByEnvironmentAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  return deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
}).pipe(Atom.withLabel("sidebar-orchestrator-tree-provider-entries"));

// One rail column per nesting level, in rem: where the rail sits and how far rows step in.
const RAIL_START_REM = 0.96875;
const RAIL_STEP_REM = 0.875;
const RAIL_STUB_REM = 0.625;
const ROW_START_REM = 1.6875;

interface ChildStatusLook {
  readonly icon: LucideIcon;
  readonly className: string;
  /** Shown beside the icon when the child is waiting on the user. */
  readonly text: string | null;
  readonly label: string;
}

export function useChildStatusLook(thread: SidebarThreadSummary): ChildStatusLook {
  const gt = useGT();
  const status: ThreadListStatus = resolveThreadListRowStatus(thread);
  switch (status) {
    case "approval":
      return {
        icon: ShieldQuestionIcon,
        className: "text-warning-foreground",
        text: gt({ context: "thread status: needs approval" })`Approval`,
        label: gt`Needs approval`,
      };
    case "input":
      return {
        icon: MessageCircleQuestionIcon,
        className: "text-indigo-600 dark:text-indigo-300",
        text: gt({ context: "thread status: needs user input" })`Input`,
        label: gt`Needs input`,
      };
    case "request":
      return {
        icon: UserRoundIcon,
        className: "text-guest-foreground",
        text: gt({ context: "thread status: guest request" })`Request`,
        label: gt`Guest request`,
      };
    case "preparing":
    case "working":
      return {
        icon: CircleDashedIcon,
        className: "text-info-foreground",
        text: null,
        label: gt({ context: "thread status" })`Working`,
      };
    case "waiting":
      return {
        icon: CircleDotDashedIcon,
        className: "text-muted-foreground",
        text: null,
        label: gt({ context: "thread status" })`Waiting`,
      };
    case "connecting":
    case "reconnecting":
    case "offline":
      return {
        icon: UnplugIcon,
        className: "text-muted-foreground",
        text: null,
        label: gt`Offline`,
      };
    case "failed":
    case "limited":
      return {
        icon: CircleAlertIcon,
        className: status === "limited" ? "text-warning-foreground" : "text-error-foreground",
        text: null,
        label:
          status === "limited"
            ? gt({ context: "thread status: usage limited" })`Limited`
            : gt({ context: "thread status" })`Failed`,
      };
    case "ready":
      break;
  }
  switch (thread.latestRun?.status) {
    case "completed":
      return {
        icon: CircleCheckIcon,
        className: "text-success-foreground",
        text: null,
        label: gt({ context: "thread status" })`Done`,
      };
    case "failed":
      return {
        icon: CircleAlertIcon,
        className: "text-error-foreground/70",
        text: null,
        label: gt({ context: "thread status" })`Failed`,
      };
    case "interrupted":
    case "cancelled":
      return {
        icon: CircleSlashIcon,
        className: "text-muted-foreground/70",
        text: null,
        label: gt({ context: "thread status" })`Stopped`,
      };
    default:
      return {
        icon: CircleIcon,
        className: "text-muted-foreground/50",
        text: null,
        label: gt({ context: "thread status" })`Idle`,
      };
  }
}

/** Per level, whether a later sibling at that level follows, so its rail runs on past this row. */
function railContinuations(
  rows: ReadonlyArray<Pick<OrchestratorChild, "depth">>,
  index: number,
  hasFooter: boolean,
): ReadonlyArray<boolean> {
  const depth = rows[index]!.depth;
  const continues: boolean[] = [];
  for (let level = 0; level <= depth; level += 1) {
    let found = level === 0 && hasFooter;
    for (let next = index + 1; next < rows.length; next += 1) {
      const nextDepth = rows[next]!.depth;
      if (nextDepth < level) {
        found = level === 0 && hasFooter;
        break;
      }
      if (nextDepth === level) {
        found = true;
        break;
      }
    }
    continues.push(found);
  }
  return continues;
}

function TreeRails(props: {
  depth: number;
  continues: ReadonlyArray<boolean>;
  /** The first row's rail starts at the row; later rails also cross the gap above them. */
  first: boolean;
  /** Where the branch meets the row, in rem from the row's top. Unset, it meets the middle. */
  branchRem?: number;
}) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 start-0 text-sidebar-foreground opacity-[0.14]"
    >
      {props.continues.map((continues, level) => {
        const own = level === props.depth;
        if (!own && !continues) return null;
        // The rail span starts 0.125rem above the row unless it is the first row's own rail.
        const branchTop =
          props.branchRem === undefined
            ? undefined
            : `${props.branchRem + (props.first && own ? 0 : 0.125)}rem`;
        return (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- One rail per nesting level; the level is its identity.
            key={level}
            data-rail={own ? "own" : "through"}
            className={cn("absolute bottom-0", props.first && own ? "top-0" : "-top-0.5")}
            style={{
              insetInlineStart: `${RAIL_START_REM + level * RAIL_STEP_REM}rem`,
              width: `${RAIL_STUB_REM}rem`,
            }}
          >
            <span
              className={cn(
                "absolute start-0 top-0 w-px bg-current",
                continues ? "bottom-0" : branchTop === undefined && "bottom-1/2",
              )}
              style={continues || branchTop === undefined ? undefined : { height: branchTop }}
            />
            {own ? (
              <span
                className={cn(
                  "absolute start-px end-0 h-px -translate-y-1/2 bg-current",
                  branchTop === undefined && "top-1/2",
                )}
                style={branchTop === undefined ? undefined : { top: branchTop }}
              />
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

const OrchestratorChildRow = memo(function OrchestratorChildRow(props: {
  child: OrchestratorChild;
  parentKey: string;
  continues: ReadonlyArray<boolean>;
  isRouteThread: boolean;
  first: boolean;
  machine: { readonly label: string; readonly kind: EnvironmentMachineKind } | null;
  onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const { child } = props;
  const threadRef = scopeThreadRef(child.environmentId, child.threadId);
  const thread = useThreadShell(threadRef);
  const providerInstanceId = thread === null ? null : resolveThreadProviderStack(thread).at(-1)!;
  const providerEntry = useAtomValue(providerEntriesByEnvironmentAtom, (entries) =>
    providerInstanceId === null
      ? null
      : (entries.get(child.environmentId)?.get(providerInstanceId) ?? null),
  );
  if (thread === null) return null;
  return (
    <OrchestratorChildRowBody
      {...props}
      thread={thread}
      threadRef={threadRef}
      providerEntry={providerEntry}
    />
  );
});

function OrchestratorChildRowBody(props: {
  child: OrchestratorChild;
  thread: SidebarThreadSummary;
  threadRef: ScopedThreadRef;
  parentKey: string;
  continues: ReadonlyArray<boolean>;
  isRouteThread: boolean;
  first: boolean;
  machine: { readonly label: string; readonly kind: EnvironmentMachineKind } | null;
  providerEntry: {
    readonly driverKind: Parameters<typeof ProviderInstanceIcon>[0]["driverKind"];
    readonly displayName: string;
    readonly accentColor?: string | undefined;
    readonly acpRegistryAgentId?: string | undefined;
    readonly acpRegistryIconUrl?: string | undefined;
  } | null;
  onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const { child, thread, threadRef } = props;
  const look = useChildStatusLook(thread);
  const StatusIcon = look.icon;
  const needsUser = look.text !== null;
  const handleClick = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    props.onOpen(threadRef);
  };
  return (
    <li
      className="relative list-none"
      style={{ paddingInlineStart: `${ROW_START_REM + child.depth * RAIL_STEP_REM}rem` }}
    >
      {/* The branch meets the middle of the title line: py-1 above a 1.25rem line. */}
      <TreeRails
        depth={child.depth}
        continues={props.continues}
        first={props.first}
        branchRem={0.875}
      />
      <button
        type="button"
        data-sidebar-row={scopedThreadKey(threadRef)}
        data-sidebar-parent={props.parentKey}
        data-orchestrator-child=""
        aria-current={props.isRouteThread ? "page" : undefined}
        onClick={handleClick}
        className={cn(
          "group/orchestrator-child flex w-full min-w-0 cursor-pointer flex-col rounded-md py-1 ps-2 pe-[7px] text-left text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.isRouteThread
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : needsUser
              ? "bg-warning/8 text-sidebar-foreground hover:bg-warning/12"
              : child.settled
                ? "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                : "text-sidebar-foreground/90 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <span dir="auto" className="flex h-5 min-w-0 items-center">
          <span className="min-w-0 truncate">{thread.title}</span>
        </span>
        {/* As on group rows: provider, machine and age under the title, the status at the end. */}
        <span className="mt-px flex h-4 min-w-0 items-center gap-[5.5px] text-[0.65625rem] text-secondary-label">
          {props.providerEntry ? (
            <span aria-hidden className="pointer-events-none inline-flex shrink-0 items-center">
              <ProviderInstanceIcon
                driverKind={props.providerEntry.driverKind}
                displayName={props.providerEntry.displayName}
                accentColor={props.providerEntry.accentColor}
                acpRegistryAgentId={props.providerEntry.acpRegistryAgentId}
                acpRegistryIconUrl={props.providerEntry.acpRegistryIconUrl}
                showBadge={false}
                size="compact"
                iconClassName={needsUser || props.isRouteThread ? "opacity-100" : "opacity-70"}
              />
            </span>
          ) : null}
          {props.machine ? (
            <>
              <EnvironmentMachineIcon
                kind={props.machine.kind}
                className="size-3 shrink-0 text-icon-muted"
              />
              <span className="min-w-0 truncate">{props.machine.label}</span>
              <span aria-hidden className="-ms-[0.5px] -me-[1.5px] shrink-0">
                ·
              </span>
            </>
          ) : null}
          <span className="shrink-0 tabular-nums">
            <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
          </span>
          <span
            role="img"
            aria-label={look.label}
            className={cn(
              "ms-auto inline-flex shrink-0 items-center text-[0.65625rem] font-semibold",
              look.text !== null && "mx-px",
              look.className,
            )}
          >
            {look.text}
            {look.text === null ? (
              <StatusIcon aria-hidden className="size-[0.9375rem] shrink-0" />
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}

/** The threads an orchestrator started, drawn as a tree under its sidebar card. */
export const SidebarOrchestratorTree = memo(function SidebarOrchestratorTree(props: {
  thread: SidebarThreadSummary;
  onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { thread } = props;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const parentKey = scopedThreadKey(threadRef);
  const children = useOrchestratorChildren(threadRef);
  const expanded = useOrchestratorTreeExpanded(parentKey);
  if (!expanded || children.length === 0) return null;
  return (
    <OrchestratorTreeRows
      thread={thread}
      parentKey={parentKey}
      rows={children}
      onOpen={props.onOpen}
      label={gt`Threads started by ${{ title: thread.title }}`}
    />
  );
});

function OrchestratorTreeRows(props: {
  thread: SidebarThreadSummary;
  parentKey: string;
  rows: ReadonlyArray<OrchestratorChild>;
  onOpen: (threadRef: ScopedThreadRef) => void;
  label: string;
}) {
  const gt = useGT();
  const { rows } = props;
  const [showsSettled, setShowsSettled] = useState(false);
  const routeRef = useThreadRouteRef();
  const routeKey = routeRef === null ? null : scopedThreadKey(routeRef);
  const identities = useEnvironmentIdentities();
  const machines = useEnvironmentMachines();
  // Every row names its machine, as cards and group rows do.
  const machineOf = (environmentId: OrchestratorChild["environmentId"]) => {
    const label = identities.find((identity) => identity.environmentId === environmentId)?.label;
    return label ? { label, kind: machines.get(environmentId) ?? ("server" as const) } : null;
  };
  // A settled thread folds away with its settled subtree; one still holding live work stays.
  const folded = rows.map((row, index) => {
    if (!row.settled) return false;
    for (let next = index + 1; next < rows.length && rows[next]!.depth > row.depth; next += 1) {
      if (!rows[next]!.settled) return false;
    }
    return scopedThreadKey(scopeThreadRef(row.environmentId, row.threadId)) !== routeKey;
  });
  const foldedCount = folded.filter(Boolean).length;
  const shown = showsSettled ? rows : rows.filter((_, index) => !folded[index]);
  const hasFooter = foldedCount > 0;
  return (
    <ul
      aria-label={props.label}
      data-orchestrator-tree={props.parentKey}
      className="relative flex flex-col gap-0.5 pt-1 pb-[2.25px]"
    >
      {shown.map((child, index) => {
        const childKey = scopedThreadKey(scopeThreadRef(child.environmentId, child.threadId));
        return (
          <OrchestratorChildRow
            key={childKey}
            child={child}
            parentKey={props.parentKey}
            continues={railContinuations(shown, index, hasFooter)}
            isRouteThread={routeKey === childKey}
            first={index === 0}
            machine={machineOf(child.environmentId)}
            onOpen={props.onOpen}
          />
        );
      })}
      {hasFooter ? (
        <li className="relative list-none" style={{ paddingInlineStart: `${ROW_START_REM}rem` }}>
          <TreeRails depth={0} continues={[false]} first={shown.length === 0} />
          <button
            type="button"
            data-sidebar-row={`${props.parentKey}:settled`}
            data-sidebar-parent={props.parentKey}
            aria-expanded={showsSettled}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setShowsSettled(!showsSettled);
            }}
            className="flex h-[1.4375rem] w-full cursor-pointer items-center rounded-md px-2 text-left text-[0.65625rem] text-secondary-label outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {showsSettled ? gt`Hide settled` : gt`+${{ count: foldedCount }} settled`}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

// The colors the threads' own Approval and Input statuses use.
const ATTENTION_CLASS_NAME = {
  approval: "text-warning-foreground",
  input: "text-indigo-600 dark:text-indigo-300",
} as const;

/**
 * Marks for a tree toggle: a dot while a thread in the tree waits on the user, else a spinner
 * while one works. A tree opens only when the user opens it, so these speak for its rows.
 */
export function TreeToggleSignal(props: {
  attention: "approval" | "input" | null;
  working: boolean;
}) {
  if (props.attention !== null) {
    return (
      <span
        aria-hidden
        data-tree-attention={props.attention}
        className={cn(
          "me-[1.5px] size-[7px] shrink-0 rounded-full bg-current",
          ATTENTION_CLASS_NAME[props.attention],
        )}
      />
    );
  }
  return props.working ? (
    <CircleDashedIcon aria-hidden className="-me-[0.75px] size-3.5 shrink-0 text-info-foreground" />
  ) : null;
}

/** What a toggle adds to its count: a thread in the tree waits on the user, or is the open one. */
export function useTreeToggleNote(
  attention: "approval" | "input" | null,
  holdsOpenThread: boolean,
): string | null {
  const gt = useGT();
  if (attention === "approval") return gt`A thread in it needs approval`;
  if (attention === "input") return gt`A thread in it needs input`;
  return holdsOpenThread ? gt`The open thread is in it` : null;
}

function TreeToggleTooltip(props: { label: string; note: string }) {
  return (
    <span className="flex flex-col">
      <span>{props.label}</span>
      <span className="opacity-70">{props.note}</span>
    </span>
  );
}

/** A closed toggle whose tree holds the open thread reads as selected, so the user can find it. */
export const TREE_TOGGLE_HOLDS_OPEN_CLASS_NAME =
  "bg-sidebar-row-active pe-1 text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70";

/** The count of threads an orchestrator started; opens and closes its tree. */
export function SidebarOrchestratorTreeToggle(props: { thread: SidebarThreadSummary }) {
  const gt = useGT();
  const { thread } = props;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const parentKey = scopedThreadKey(threadRef);
  const children = useOrchestratorChildren(threadRef);
  const summary = useOrchestratorTreeSummary(threadRef);
  const expanded = useOrchestratorTreeExpanded(parentKey);
  const routeRef = useThreadRouteRef();
  // Opening a thread in a closed tree leaves it closed; the toggle shows where that thread is.
  const holdsOpenThread =
    !expanded &&
    routeRef !== null &&
    children.some(
      (child) =>
        child.environmentId === routeRef.environmentId && child.threadId === routeRef.threadId,
    );
  const note = useTreeToggleNote(summary.attention, holdsOpenThread);
  if (children.length === 0) return null;
  const active = children.filter((child) => !child.settled).length;
  const settled = children.length - active;
  // Local subagents count in the thread itself; a delegated child works on its own machine.
  const running = (thread.runningSubagentCount ?? 0) > 0 || summary.working;
  const label =
    active > 0 && settled > 0
      ? gt`${{ active }} active and ${{ settled }} settled threads under this one`
      : gt`${{ count: children.length }} threads under this one`;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <SharedTooltipTrigger
      side="top"
      label={note ? <TreeToggleTooltip label={label} note={note} /> : label}
      render={
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={label}
          aria-description={note ?? undefined}
          data-orchestrator-toggle=""
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            useOrchestratorTreeStore.getState().setExpanded(parentKey, !expanded);
          }}
          data-holds-open-thread={holdsOpenThread ? "" : undefined}
          className={cn(
            "-my-0.5 me-px inline-flex shrink-0 cursor-pointer items-center gap-[3px] rounded-sm py-0.5 ps-0.5 text-secondary-label text-[0.65625rem] outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            holdsOpenThread && TREE_TOGGLE_HOLDS_OPEN_CLASS_NAME,
          )}
        />
      }
    >
      <TreeToggleSignal attention={summary.attention} working={running} />
      <GitForkIcon aria-hidden className="size-[0.8125rem] shrink-0 text-icon-muted" />
      <span className="tabular-nums">{active > 0 ? active : children.length}</span>
      <Chevron aria-hidden className="ms-[0.5px] size-3 shrink-0 text-icon-muted" />
    </SharedTooltipTrigger>
  );
}
