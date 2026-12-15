/* oxlint-disable shadcn/no-arbitrary-values -- This fork matches a pixel-measured reference sidebar, so these files use sizes off the design scale on purpose. */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  groupDifferences,
  threadGroups,
  type GroupDifferences,
} from "@t3tools/client-runtime/state/thread-groups";
import { canSnooze, threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useLayoutEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "../Sidebar.snooze";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import type { EnvironmentMachineKind, ScopedProjectRef, ThreadGroup } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  ClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  GitForkIcon,
  EllipsisIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  Undo2Icon,
  UngroupIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";
import {
  animateSidebarLayoutChanges,
  type SidebarSection,
  type ThreadGroupDestination,
} from "../Sidebar.logic";
import {
  SIDEBAR_GROUP_DRAG_OFFSET,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  SIDEBAR_SORTABLE_DRAG_ENABLED,
  RelativeTimeLabel,
  SidebarProviderStack,
  useThreadRowReadState,
  type SidebarProviderEntry,
} from "./SidebarThreadRow";
import {
  TREE_TOGGLE_HOLDS_OPEN_CLASS_NAME,
  TreeToggleSignal,
  useChildStatusLook,
  useTreeToggleNote,
} from "./SidebarOrchestratorTree";
import {
  TreeProjectIcon,
  TreeProjectIcons,
  TreeProjectNames,
  TreeProjectsTooltip,
  useTreeProjects,
} from "./SidebarTreeProjects";
import { useOrchestratorTreeStore } from "./orchestratorTreeStore";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
  MenuItemDetail,
} from "../ui/menu";

type Thread = EnvironmentThreadShell;
interface Outline {
  readonly id: string;
  readonly group: ThreadGroup;
  readonly members: readonly Thread[];
  /** The member the heading card stands for: it starts the others. Its own row is not listed. */
  readonly orchestrator: Thread;
  readonly orchestratorKey: string;
  /** The members listed under the card: every member but the orchestrator. */
  readonly children: readonly Thread[];
  /** The open thread is the orchestrator. */
  readonly orchestratorActive: boolean;
  /** The Settled page lists only some of the group's loaded settled threads. */
  readonly partial: boolean;
  readonly section: SidebarSection;
  readonly differences: GroupDifferences;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly sharedWakeAt: string | null;
}

/** The group of a heading's row id. Undefined for a thread row. */
export const outlineGroupId = (rowId: string) => /^group:[a-z]+:(.+)$/.exec(rowId)?.[1];
/** The section a heading's row id lists in. */
export const outlineSection = (rowId: string) => /^group:([a-z]+):/.exec(rowId)?.[1];

// Pinned and Active cannot list the same group together, so sharing the bare group id
// preserves collapse state across pin/unpin and keeps existing saved entries working.
// Parked shelves (Snoozed, Settled) keep section-scoped keys so toggling there never
// collapses or expands the same group above the viewport.
function collapseKey(section: SidebarSection, groupId: string) {
  return section === "pinned" || section === "active" ? groupId : `group:${section}:${groupId}`;
}

// A group card opens and closes like an orchestrator's tree, and shares its store of choices.
const groupTreeKey = (section: SidebarSection, groupId: string) =>
  `group:${collapseKey(section, groupId)}`;

// One outline for each group in each section. `expandedByKey` holds the user's open/close choices.
function sidebarOutlines(
  sections: ReadonlyArray<readonly [SidebarSection, readonly Thread[]]>,
  expandedByKey: Readonly<Record<string, boolean>>,
  activeKey: string | null,
  projects: ReadonlyMap<string, string>,
  settledThreads: readonly Thread[],
) {
  const result = new Map<string, Outline>();
  const settledGroups = threadGroups(settledThreads);
  const projectKey = (t: Thread) => {
    const key = `${t.environmentId}:${t.projectId}`;
    return projects.get(key) ?? key;
  };
  for (const [section, threads] of sections) {
    for (const [groupId, members] of threadGroups(threads)) {
      const keys = members.map((t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id)));
      const id = `group:${section}:${groupId}`;
      // The orchestrator is the member that started another member; with none, the first row.
      const parentKeys = new Set(
        members.map((t) =>
          t.delegatedFrom
            ? scopedThreadKey(
                scopeThreadRef(t.delegatedFrom.environmentId, t.delegatedFrom.threadId),
              )
            : t.lineage.parentThreadId
              ? scopedThreadKey(scopeThreadRef(t.environmentId, t.lineage.parentThreadId))
              : null,
        ),
      );
      const orchestratorIndex = Math.max(
        0,
        keys.findIndex((key) => parentKeys.has(key)),
      );
      const orchestrator = members[orchestratorIndex]!;
      const orchestratorKey = keys[orchestratorIndex]!;
      const active = activeKey !== null && keys.includes(activeKey);
      // As with an orchestrator's tree, only the user opens a group: holding the open thread or a
      // member that waits on the user shows on the closed card instead.
      const expanded = expandedByKey[groupTreeKey(section, groupId)] ?? false;
      const outline = {
        id,
        orchestrator,
        orchestratorKey,
        children: members.filter((t) => t !== orchestrator),
        orchestratorActive: activeKey === orchestratorKey,
        group: members[0]!.group!,
        section,
        members,
        partial:
          section === "settled" && (settledGroups.get(groupId)?.length ?? 0) > members.length,
        active,
        collapsed: !expanded,
        differences: groupDifferences(members, projectKey),
        sharedWakeAt:
          section === "snoozed" && members.every((t) => t.snoozedUntil === members[0]!.snoozedUntil)
            ? (members[0]!.snoozedUntil ?? null)
            : null,
      };
      for (const key of keys) result.set(key, outline);
    }
  }
  return result;
}

/**
 * The sidebar's group outlines and the collapse state they depend on. This is a hook so that
 * its maps are frozen for the sidebar: a map built in the sidebar's render and read on both
 * sides of a hook call stops the compiler from caching the drag callbacks.
 */
export function useSidebarOutlines(input: {
  readonly sections: ReadonlyArray<readonly [SidebarSection, readonly Thread[]]>;
  readonly routeKey: string | null;
  /** Every thread key the sections list, in order. */
  readonly threadKeys: readonly string[];
  /** The logical project of each `environmentId:projectId`. */
  readonly projects: ReadonlyMap<string, string>;
  /** Every loaded settled thread, to tell a group the Settled page shows in part. */
  readonly settledThreads: readonly Thread[];
}) {
  const { routeKey, threadKeys } = input;
  const expandedByKey = useOrchestratorTreeStore((state) => state.expandedByThreadKey);
  const outlines = sidebarOutlines(
    input.sections,
    expandedByKey,
    routeKey,
    input.projects,
    input.settledThreads,
  );
  return {
    /** By thread key. */
    outlines,
    /** By heading row id. */
    groupOutlines: new Map([...outlines.values()].map((outline) => [outline.id, outline])),
    /** By group id. A group with rows in two sections has two outlines; either names it. */
    groupOutlinesByGroup: new Map(
      [...outlines.values()].map((outline) => [outline.group.id, outline]),
    ),
    /** Flips the group's rows from what is shown now, and remembers that as the user's choice. */
    toggleGroup: (section: SidebarSection, groupId: string, collapsed: boolean) =>
      useOrchestratorTreeStore.getState().setExpanded(groupTreeKey(section, groupId), collapsed),
    /**
     * The listed rows, plus the open thread when a closed group hides it, so traversal and
     * settling find the thread after it. Not for jumps or selection, which count rows shown.
     */
    orderedThreadKeys: threadKeys.filter(
      (key) => key === routeKey || !outlines.get(key)?.collapsed,
    ),
    /** The rows shown, in order: what jump numbers and shift-click ranges count. */
    listedThreadKeys: threadKeys.filter((key) => !outlines.get(key)?.collapsed),
  };
}

export function SidebarThreadGroup(props: {
  outline: Outline;
  canEdit: boolean;
  canSettle: boolean;
  canPin: boolean;
  /** Pins the threads under the heading, or in Pinned unpins every pinned thread of the group. */
  onPin: (outlineId: string) => void;
  /** Dragging the heading moves the group. */
  draggable: boolean;
  /** The drag left the list, so the heading stays in place. */
  contextDrag: boolean;
  onToggle: () => void;
  /** Opens the orchestrator's thread: a click anywhere on the card but its tree toggle. */
  onOpen: (event: ReactMouseEvent) => void;
  onSettle: () => void;
  timestampFormat: TimestampFormat;
  snoozeNow: string;
  onSnooze: (choice: Pick<SnoozePreset, "snoozedUntil">) => void;
  onWake: () => void;
  onEdit: (action: "rename" | "dissolve") => void;
  /** Read when the menu opens: the projects and machines a new thread in the group can start in. */
  newThreadDestinations: () => readonly ThreadGroupDestination[];
  onNewThread: (projectRef: ScopedProjectRef) => void;
  /** Scrolls the card into view when it stands for the open thread, whose row it hides. */
  revealRef?: ((row: HTMLElement, threadKey: string) => (() => void) | undefined) | undefined;
  /** The open thread `revealRef` reveals the card for. */
  revealThreadKey?: string | null;
  /** What the heading card shows: the group's orchestrator, its projects and its machine. */
  card: {
    readonly orchestrator: Thread;
    /** The orchestrator's project, then each other member's: the card names every one. */
    readonly projects: {
      readonly own: ScopedProjectRef;
      readonly children: ReadonlyArray<ScopedProjectRef>;
    };
    readonly machine: { readonly label: string; readonly kind: EnvironmentMachineKind } | null;
    /** The orchestrator's environment's providers, for the icon before its machine. */
    readonly providerEntries: ReadonlyMap<string, SidebarProviderEntry>;
  };
}) {
  const gt = useGT();
  const { group, collapsed, members, id, section } = props.outline;
  const settled = section === "settled";
  const snoozed = section === "snoozed";
  // Pinning promotes snoozed and settled threads, so those sections do not offer it.
  const pinnable = !settled && !snoozed;
  const m = useMessages();
  const [presets, setPresets] = useState<readonly SnoozePreset[]>([]);
  const [destinations, setDestinations] = useState<readonly ThreadGroupDestination[]>([]);
  const { environmentId } = members[0]!;
  const [menuOpen, setMenuOpen] = useState(false);
  // Right click opens the menu at the pointer; the ⋯ button opens it under the button.
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);
  const prepareMenu = () => {
    setDestinations(props.newThreadDestinations());
    if (!snoozed)
      setPresets(resolveSnoozePresets(new Date(), props.timestampFormat, environmentId, m));
  };
  const sharedWake = props.outline.sharedWakeAt
    ? snoozeWakeLabel(props.outline.sharedWakeAt, { now: props.snoozeNow }, m)
    : null;
  const childStatuses = props.outline.children.map((member) => resolveThreadListRowStatus(member));
  const working = childStatuses.some((status) => status === "preparing" || status === "working");
  const attention = childStatuses.includes("approval")
    ? "approval"
    : childStatuses.includes("input")
      ? "input"
      : null;
  // Opening a member of a closed group leaves it closed; the toggle shows the thread is in it.
  const holdsOpenThread = collapsed && props.outline.active && !props.outline.orchestratorActive;
  // The card reads as its orchestrator's row would: opening the card visits the orchestrator, so
  // a finished run stays bright only until then. Members do not count; the toggle signals them.
  const read = useThreadRowReadState(props.card.orchestrator, {
    isActive: props.outline.orchestratorActive,
    wokeAt: threadWokeAt(props.card.orchestrator, { now: props.snoozeNow }),
  });
  const toggleNote = useTreeToggleNote(attention, holdsOpenThread);
  const { listeners, node, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: props.draggable ? SIDEBAR_SORTABLE_DRAG_ENABLED : SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const dragging = isDragging && !props.contextDrag;
  const offset = dragging ? (transform?.y ?? 0) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the lifted heading's offset to its member rows, so they move in the same frame
  useLayoutEffect(() => {
    const keys = new Set(
      members.map((t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id))),
    );
    for (
      let row = node.current?.nextElementSibling;
      row instanceof HTMLElement && keys.has(row.dataset.threadItem ?? "");
      row = row.nextElementSibling
    ) {
      if (offset === null) row.style.removeProperty(SIDEBAR_GROUP_DRAG_OFFSET);
      else row.style.setProperty(SIDEBAR_GROUP_DRAG_OFFSET, `${offset}px`);
    }
  }, [members, node, offset]);
  // Built from stable parts, so React keeps one ref and reveals once per card and open thread.
  const { revealRef, revealThreadKey } = props;
  const rowRef = (row: HTMLLIElement | null) => {
    setNodeRef(row);
    const stopReveal =
      row === null || revealThreadKey == null ? undefined : revealRef?.(row, revealThreadKey);
    return () => {
      stopReveal?.();
      setNodeRef(null);
    };
  };
  return (
    <li
      ref={rowRef}
      // The gap above is padding: the drag preview sums row heights and ignores margins.
      className={cn(
        "shrink-0 list-none py-[0.75px]",
        dragging && "relative z-20 rounded-[0.625rem] bg-sidebar shadow-lg",
      )}
      style={{
        transform: props.contextDrag ? undefined : CSS.Translate.toString(transform),
        transition,
        visibility: !dragging && transform?.scaleY === 0 ? "hidden" : undefined,
      }}
      // React bubbles events from the portaled menu here; only the heading's own DOM counts.
      onPointerDown={(event) => {
        if (event.currentTarget.contains(event.target as Node)) listeners?.onPointerDown?.(event);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!event.currentTarget.contains(event.target as Node)) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        // The keyboard menu key reports no pointer position.
        setMenuPoint(
          event.clientX === 0 && event.clientY === 0
            ? { x: bounds.left, y: bounds.bottom }
            : { x: event.clientX, y: event.clientY },
        );
        prepareMenu();
        setMenuOpen(true);
      }}
    >
      <div
        className={cn(
          "group/sidebar-row relative w-full rounded-[0.625rem] text-left select-none",
          props.outline.orchestratorActive
            ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
            : read.isSelected
              ? "bg-sidebar-row-selected text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
              : read.shouldRecede
                ? "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                : "text-sidebar-foreground hover:bg-sidebar-row-hover",
          read.shouldRecede &&
            (read.status === "preparing" || read.status === "working") &&
            "opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none",
        )}
      >
        {/* The card opens the orchestrator; the menu and the tree toggle sit above it. */}
        <button
          type="button"
          data-sidebar-row={id}
          data-sidebar-parent={
            section === "active" || section === "pinned" ? undefined : `shelf:${section}`
          }
          aria-current={props.outline.orchestratorActive ? "page" : undefined}
          aria-label={props.card.orchestrator.title}
          onClick={props.onOpen}
          className="absolute inset-0 cursor-pointer rounded-[0.625rem] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
        <div className="pointer-events-none relative flex flex-col ps-(--sidebar-row-content-inset) pe-3 py-1.5">
          <div className="flex h-5 min-w-0 items-center gap-1.5">
            <GroupCardProjects
              own={props.card.projects.own}
              childProjects={props.card.projects.children}
              onOpen={props.onOpen}
            />
            <span
              className={cn(
                "ms-auto flex h-5 shrink-0 items-center text-2xs",
                menuOpen ? "hidden" : "group-any-hover/sidebar-row:hidden",
              )}
            >
              <GroupCardStatus
                thread={props.card.orchestrator}
                lastVisitedAt={read.lastVisitedAt}
                status={read.status}
                isUnread={read.isUnread}
                isWoke={read.isWoke}
              />
            </span>
            <Menu
              open={menuOpen}
              onOpenChange={(open) => {
                if (open) {
                  setMenuPoint(null);
                  prepareMenu();
                }
                setMenuOpen(open);
              }}
            >
              <MenuTrigger
                render={
                  <Button
                    data-sidebar-action-for={id}
                    size="icon-xs"
                    variant="ghost-muted"
                    className={cn(
                      "pointer-events-auto ms-auto -me-1",
                      menuOpen
                        ? "inline-flex"
                        : "hidden group-any-hover/sidebar-row:inline-flex focus-visible:inline-flex",
                    )}
                    aria-label={gt`Group actions for ${{ name: group.name }}`}
                  />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup
                align={menuPoint ? "start" : "end"}
                {...(menuPoint
                  ? {
                      sideOffset: 0,
                      anchor: {
                        getBoundingClientRect: () =>
                          DOMRect.fromRect({ x: menuPoint.x, y: menuPoint.y, width: 0, height: 0 }),
                      },
                    }
                  : {})}
              >
                {destinations.length > 1 ? (
                  <MenuSub>
                    <MenuSubTrigger>
                      <SquarePenIcon />
                      <T>New thread in group</T>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      {destinations.map(({ projectRef, projectLabel, environmentLabel }) => (
                        <MenuItem
                          key={`${projectRef.environmentId}:${projectRef.projectId}`}
                          onClick={() => props.onNewThread(projectRef)}
                        >
                          {projectLabel}
                          {environmentLabel ? (
                            <MenuItemDetail>{environmentLabel}</MenuItemDetail>
                          ) : null}
                        </MenuItem>
                      ))}
                    </MenuSubPopup>
                  </MenuSub>
                ) : (
                  <MenuItem
                    disabled={destinations.length === 0}
                    onClick={() => {
                      const [destination] = destinations;
                      if (destination) props.onNewThread(destination.projectRef);
                    }}
                  >
                    <SquarePenIcon />
                    <T>New thread in group</T>
                  </MenuItem>
                )}
                <MenuSeparator />
                {pinnable ? (
                  <MenuItem disabled={!props.canPin} onClick={() => props.onPin(id)}>
                    {section === "pinned" ? <PinOffIcon /> : <PinIcon />}
                    {section === "pinned" ? <T>Unpin group</T> : <T>Pin group</T>}
                  </MenuItem>
                ) : null}
                <MenuItem disabled={!props.canSettle} onClick={props.onSettle}>
                  {settled ? <Undo2Icon /> : <CircleCheckIcon />}
                  {settled ? <T>Reopen group</T> : <T>Settle group</T>}
                </MenuItem>
                {snoozed ? (
                  <MenuItem disabled={!props.canSettle} onClick={props.onWake}>
                    <AlarmClockOffIcon />
                    <T>Wake group</T>
                  </MenuItem>
                ) : (
                  <MenuSub>
                    <MenuSubTrigger
                      disabled={
                        !props.canSettle ||
                        !members.every((t) => canSnooze(t, { now: props.snoozeNow }))
                      }
                    >
                      <ClockIcon />
                      <T>Snooze group</T>
                    </MenuSubTrigger>
                    <MenuSubPopup>
                      {presets.map((preset) => (
                        <MenuItem
                          key={preset.id}
                          onClick={() => {
                            const choice = pickSnoozePreset(
                              presets,
                              preset.id,
                              props.timestampFormat,
                              environmentId,
                              m,
                            );
                            if (choice) props.onSnooze(choice);
                          }}
                        >
                          {preset.label}
                          <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
                        </MenuItem>
                      ))}
                      {presets.length ? <MenuSeparator /> : null}
                      <MenuItem
                        onClick={async () => {
                          const choice = await requestCustomSnooze();
                          if (choice) props.onSnooze(choice);
                        }}
                      >
                        <T>Custom…</T>
                      </MenuItem>
                    </MenuSubPopup>
                  </MenuSub>
                )}
                <MenuSeparator />
                <MenuItem disabled={!props.canEdit} onClick={() => props.onEdit("rename")}>
                  <PencilIcon />
                  <T>Rename group</T>
                </MenuItem>
                <MenuItem disabled={!props.canEdit} onClick={() => props.onEdit("dissolve")}>
                  <UngroupIcon />
                  <T>Ungroup threads</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
          <span
            className={cn(
              "truncate text-[0.8125rem]",
              read.shouldRecede ? "font-normal" : "font-medium",
              read.shouldRecede
                ? "text-sidebar-foreground/75 group-hover/sidebar-row:text-sidebar-foreground group-focus-within/sidebar-row:text-sidebar-foreground"
                : read.status === "failed" && !read.isUnread && !read.isWoke
                  ? "text-sidebar-foreground/95"
                  : "text-sidebar-foreground",
            )}
          >
            {group.name}
          </span>
          <div className="mt-[3px] flex h-4 min-w-0 items-center gap-[5.5px] text-[0.65625rem] text-secondary-label">
            <SidebarProviderStack
              thread={props.card.orchestrator}
              providerEntryByInstanceId={props.card.providerEntries}
            />
            {props.card.machine ? (
              <>
                <EnvironmentMachineIcon
                  kind={props.card.machine.kind}
                  className="size-3 shrink-0 text-icon-muted"
                />
                <span className="min-w-0 truncate">{props.card.machine.label}</span>
                <span aria-hidden className="-ms-[0.5px] -me-[1.5px] shrink-0">
                  ·
                </span>
              </>
            ) : null}
            <span className="shrink-0 tabular-nums">
              <RelativeTimeLabel
                timestamp={resolveThreadActivityTimestamp(props.card.orchestrator)}
              />
            </span>
            {sharedWake ? (
              <span className="flex shrink-0 items-center gap-1 text-info-foreground">
                <ClockIcon className="size-3" />
                {sharedWake}
              </span>
            ) : null}
            {props.outline.children.length > 0 ? (
              <SharedTooltipTrigger
                side="top"
                disabled={toggleNote === null}
                label={toggleNote}
                render={
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    aria-label={
                      collapsed
                        ? gt`Show threads under ${{ name: group.name }}`
                        : gt`Hide threads under ${{ name: group.name }}`
                    }
                    aria-description={toggleNote ?? undefined}
                    data-holds-open-thread={holdsOpenThread ? "" : undefined}
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      props.onToggle();
                    }}
                    className={cn(
                      "pointer-events-auto -my-0.5 ms-auto -me-px inline-flex shrink-0 cursor-pointer items-center gap-[3px] rounded-sm py-0.5 ps-0.5 text-secondary-label outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      holdsOpenThread && TREE_TOGGLE_HOLDS_OPEN_CLASS_NAME,
                    )}
                  />
                }
              >
                <TreeToggleSignal attention={attention} working={working} />
                <GitForkIcon aria-hidden className="size-[0.8125rem] shrink-0 text-icon-muted" />
                <span className="tabular-nums">
                  {props.outline.children.length}
                  {props.outline.partial ? "+" : null}
                </span>
                {collapsed ? (
                  <ChevronRightIcon
                    aria-hidden
                    className="ms-[0.5px] size-3 shrink-0 text-icon-muted"
                  />
                ) : (
                  <ChevronDownIcon
                    aria-hidden
                    className="ms-[0.5px] size-3 shrink-0 text-icon-muted"
                  />
                )}
              </SharedTooltipTrigger>
            ) : null}
          </div>
        </div>
      </div>
    </li>
  );
}

/**
 * The top line's project slot: the orchestrator's project as before when every member shares it,
 * else every project the group spans, stacked, so the slot is never blank.
 */
function GroupCardProjects(props: {
  own: ScopedProjectRef;
  childProjects: ReadonlyArray<ScopedProjectRef>;
  onOpen: (event: ReactMouseEvent) => void;
}) {
  const projects = useTreeProjects(props.own, props.childProjects);
  const iconClassName = "me-[0.5px] size-[0.90625rem] shrink-0";
  const nameClassName = "min-w-0 truncate text-xs font-normal text-secondary-label";
  if (projects.length === 1) {
    return (
      <>
        <TreeProjectIcon project={projects[0]!} className={iconClassName} />
        <span className={nameClassName}>{projects[0]!.name}</span>
      </>
    );
  }
  return (
    // The card's content lets clicks through to its button; this takes them for its tooltip, so
    // it passes them on.
    <TreeProjectsTooltip
      projects={projects}
      onClick={props.onOpen}
      className="pointer-events-auto flex min-w-0 cursor-pointer items-center gap-1.5"
    >
      <TreeProjectIcons projects={projects} iconClassName={iconClassName} />
      <TreeProjectNames projects={projects} className="text-xs font-normal text-secondary-label" />
    </TreeProjectsTooltip>
  );
}

/**
 * The orchestrator's status as a card shows it: a dot for Approval and Input, else an icon. As on
 * a thread row, a finished run shows Done only until the user opens it, and Woke until then too.
 */
function GroupCardStatus(props: {
  thread: Thread;
  lastVisitedAt: string | undefined;
  status: ThreadListStatus;
  isUnread: boolean;
  isWoke: boolean;
}) {
  const gt = useGT();
  const childLook = useChildStatusLook({
    ...props.thread,
    lastVisitedAt: props.lastVisitedAt ?? null,
  });
  const { status } = props;
  // A ready orchestrator shows only what is new since the last visit, as a thread row does; with
  // nothing new it shows nothing here, since its age is on the line below.
  const look =
    status !== "ready"
      ? childLook
      : props.isWoke
        ? {
            icon: AlarmClockIcon,
            className: "text-warning-foreground",
            text: gt({ context: "thread status: woke from snooze" })`Woke`,
            label: "",
          }
        : props.isUnread
          ? {
              icon: CircleCheckIcon,
              className: "text-success-foreground",
              text: gt({ context: "thread status" })`Done`,
              label: "",
            }
          : null;
  if (look === null || (look.text ?? look.label) === "") return null;
  const Icon = look.icon;
  return (
    <span className={cn("inline-flex items-center gap-[4.5px] font-medium", look.className)}>
      {status === "approval" || status === "input" ? (
        <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-current" />
      ) : (
        <Icon aria-hidden className="size-3.5 shrink-0" />
      )}
      {look.text ?? look.label}
    </span>
  );
}
