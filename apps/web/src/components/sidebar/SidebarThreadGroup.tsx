/* oxlint-disable shadcn/no-arbitrary-values -- This fork matches a pixel-measured reference sidebar, so these files use sizes off the design scale on purpose. */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  groupDifferences,
  threadGroups,
  type GroupDifferences,
} from "@t3tools/client-runtime/state/thread-groups";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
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
  AlarmClockOffIcon,
  ClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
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
  type SidebarProviderEntry,
} from "./SidebarThreadRow";
import { useChildStatusLook } from "./SidebarOrchestratorTree";
import { useOrchestratorTreeStore } from "./orchestratorTreeStore";
import { Button } from "../ui/button";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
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
      // As with an orchestrator's tree: the user's choice, else open while the group holds the
      // open thread or a member waits on the user.
      const expanded =
        expandedByKey[groupTreeKey(section, groupId)] ??
        (active ||
          members.some((t) => {
            const status = resolveThreadListRowStatus(t);
            return status === "approval" || status === "input";
          }));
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
    // A collapsed group still shows the open thread's row, so settling it finds the thread after it.
    orderedThreadKeys: threadKeys.filter(
      (key) => key === routeKey || !outlines.get(key)?.collapsed,
    ),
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
  /** What the heading card shows: the group's orchestrator, its project and its machine. */
  card: {
    readonly orchestrator: Thread;
    /** Null when the members span projects: their rows then show their own project icons. */
    readonly project: {
      readonly icon: ProjectFaviconProject | null;
      readonly iconFallbacks: ReadonlyArray<ProjectFaviconProject> | undefined;
      readonly name: string;
    } | null;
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
  const working = props.outline.children.some((member) => {
    const status = resolveThreadListRowStatus(member);
    return status === "preparing" || status === "working";
  });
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
  return (
    <li
      ref={setNodeRef}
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
            : "text-sidebar-foreground hover:bg-sidebar-row-hover",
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
            {props.card.project?.icon ? (
              <ProjectFavicon
                project={props.card.project.icon}
                {...(props.card.project.iconFallbacks
                  ? { fallbackProjects: props.card.project.iconFallbacks }
                  : {})}
                className="me-[0.5px] size-[0.90625rem] shrink-0"
              />
            ) : null}
            {props.card.project ? (
              <span className="min-w-0 truncate text-xs font-normal text-secondary-label">
                {props.card.project.name}
              </span>
            ) : null}
            <span
              className={cn(
                "ms-auto flex h-5 shrink-0 items-center text-2xs",
                menuOpen ? "hidden" : "group-any-hover/sidebar-row:hidden",
              )}
            >
              <GroupCardStatus thread={props.card.orchestrator} />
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
          <span className="truncate text-[0.8125rem] font-medium text-sidebar-foreground">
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
              <button
                type="button"
                aria-expanded={!collapsed}
                aria-label={
                  collapsed
                    ? gt`Show threads under ${{ name: group.name }}`
                    : gt`Hide threads under ${{ name: group.name }}`
                }
                onPointerDown={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  props.onToggle();
                }}
                className="pointer-events-auto -my-0.5 ms-auto -me-px inline-flex shrink-0 cursor-pointer items-center gap-[3px] rounded-sm py-0.5 ps-0.5 text-secondary-label outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {working ? (
                  <CircleDashedIcon
                    aria-hidden
                    className="-me-[0.75px] size-3.5 shrink-0 text-info-foreground"
                  />
                ) : null}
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
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </li>
  );
}

/** The orchestrator's status as a card shows it: a dot for Approval and Input, else an icon. */
function GroupCardStatus(props: { thread: Thread }) {
  const look = useChildStatusLook(props.thread);
  const status = resolveThreadListRowStatus(props.thread);
  // An idle orchestrator shows nothing here: its age is on the line below.
  if (look.label === "" || (status === "ready" && props.thread.latestRun == null)) return null;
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
