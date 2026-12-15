import appCss from "../index.css?inline";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as shelfHooks from "../state/olderSettledShelf";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteRef, useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { I18nProvider } from "../i18n/I18nProvider";
import {
  readEnvironmentServerConfigLoaded,
  readThreadShell,
  useOrchestratorChildren,
  useOrchestratorTreeSummary,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../state/entities";
import { projectFaviconUrlAtom } from "../state/assets";
import { useEnvironmentIdentities } from "../state/environments";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { useOrchestratorTreeStore } from "./sidebar/orchestratorTreeStore";
import { CardProjectItem, ProjectLabelLookupsContext } from "./sidebar/SidebarTreeProjects";
import { noRemoteProject, type ProjectLabelLookups } from "./sidebar/treeProjects";
import { SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock("../state/assets", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  // The desktop defaults: holding Mod alone already matches a thread jump.
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
    { key: "mod+2", command: "thread.jump.2" },
    { key: "mod+shift+[", command: "thread.previous" },
  ]);
  return { ...(await original()), primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("sidebar header new thread", () => {
  it.each([
    { mode: "normal", count: 2, shift: false, picker: true },
    { mode: "boring", count: 1, shift: false, picker: false },
  ] as const)("$mode sidebar, $count projects, shift=$shift: picker=$picker", async (scenario) => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    const projects = [project("active"), project("idle")].slice(0, scenario.count);
    const currentProjectRef = {
      environmentId: projects[0]!.environmentId,
      projectId: projects[0]!.id,
    };
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: currentProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    vi.mocked(openCommandPalette).mockClear();
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "New thread", exact: true }), {
      modifiers: scenario.shift ? ["Shift"] : [],
    });

    if (scenario.picker) {
      expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
      expect(startThread).not.toHaveBeenCalled();
    } else {
      expect(openCommandPalette).not.toHaveBeenCalled();
      expect(startThread).toHaveBeenCalledExactlyOnceWith(currentProjectRef);
    }
  });
});

// regression: #38623 unsent drafts are listed above threads but mod+1..9 skipped them
describe("sidebar numbered jumps", () => {
  it("numbers the unsent draft at the top before the threads below it", async () => {
    const initial = useComposerDraftStore.getState();
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.setState(initial, true));
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const web = project("web");
    vi.mocked(useProjects).mockReturnValue([web]);
    const thread = threadShell(web.id, 0);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    const draftId = DraftId.make("unsent-draft");
    initial.setProjectDraftThreadId(scopeProjectRef(web.environmentId, web.id), draftId, {
      threadId: ThreadId.make("unsent-draft-thread"),
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    initial.setPrompt(draftId, "Unsent prompt");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const draftRow = screen.getByTestId("sidebar-draft-row");
    await expect.element(draftRow).toBeInTheDocument();
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await userEvent.keyboard("{Control>}");
    await expect.element(screen.getByText("Ctrl+1")).toBeVisible();
    await expect.element(draftRow.getByText("Ctrl+1")).toBeVisible();
    await expect.element(screen.getByText("Ctrl+2")).toBeVisible();
    await userEvent.keyboard("{/Control}");

    // Previous thread from the open thread steps up to the draft above it.
    await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}2{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).not.toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}1{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
  });
});

function threadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
}

describe("sidebar render isolation", () => {
  // regression: #33100 Cmd+J re-rendered every sidebar row, which took hundreds of ms with many threads
  it("does not re-render thread rows when a quick Mod shortcut opens and focuses the terminal", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 5 }, (_, index) => threadShell(activeProject.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    threads.unshift(threadShell(activeProject.id, 100));
    // A real wall-clock minute tick mid-test re-renders every row and reads as a leak.
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    const terminalInput = document.createElement("textarea");
    terminal.append(terminalInput);
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    stack.defer(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, false));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeShortcut = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, true));
    await act(() => terminalInput.focus());
    await userEvent.keyboard(`{/${modifier}}`);
    await act(() => terminalInput.blur());
    expect(
      rowRenders() - beforeShortcut,
      "thread rows re-rendered while opening the terminal with a quick Mod shortcut",
    ).toBe(0);

    const jumpLabelsSince = (start: number) =>
      vi
        .mocked(SortableThreadRow)
        .mock.calls.slice(start)
        .map(([props]) => props.jumpLabel)
        .filter((label) => label !== null);
    const beforeHold = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    expect(jumpLabelsSince(beforeHold), "holding Mod showed no jump hints").toHaveLength(2);
    expect(rowRenders() - beforeHold, "rows without a jump hint re-rendered").toBe(2);
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });

  it("virtualizes a large projects menu, isolates thread rows, and defers offscreen and flyby favicons", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());

    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarProjectSortOrder: "manual" });

    const previousScopeKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
    useUiStateStore.getState().setSidebarProjectScopeKeys([]);
    stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(previousScopeKeys));

    const projects = Array.from({ length: 120 }, (_, index) =>
      project(`project-${String(index).padStart(3, "0")}`),
    );
    const threads = Array.from({ length: 4 }, (_, index) => threadShell(projects[0]!.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: projects[0]!.environmentId,
      threadId: threads[0]!.id,
    };

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: projects[0]!.environmentId,
        projectId: projects[0]!.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    vi.mocked(projectFaviconUrlAtom).mockClear();
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useThreadRouteTarget).mockReset();
      vi.mocked(useHandleNewThread).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[640px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 3").first()).toBeInTheDocument();

    const requestedMenuProjectCwds = () =>
      new Set(
        vi
          .mocked(projectFaviconUrlAtom)
          .mock.calls.map(([target]) => target.cwd)
          .filter((cwd) => cwd !== projects[0]!.workspaceRoot),
      );
    expect(requestedMenuProjectCwds().size).toBe(0);

    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;
    const beforeOpen = rowRenders();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects", exact: true }));
    const searchInput = page.getByPlaceholder("Search projects...");
    await expect.element(searchInput).toBeVisible();

    await vi.waitFor(() => {
      const items = document.querySelectorAll('[data-slot="combobox-item"]');
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThan(35);
      expect(requestedMenuProjectCwds().size).toBeGreaterThan(0);
    });
    expect(rowRenders() - beforeOpen, "opening Projects menu re-rendered thread rows").toBe(0);

    const mountedOnOpen = document.querySelectorAll('[data-slot="combobox-item"]');
    expect(mountedOnOpen[0]?.getAttribute("aria-setsize")).toBe("122");
    expect(requestedMenuProjectCwds().size).toBeLessThan(mountedOnOpen.length);

    // Highlight an early option via keyboard before manually scrolling far away;
    // aria-activedescendant must keep resolving to that same mounted option.
    const searchInputEl = searchInput.element() as HTMLInputElement;
    await userEvent.keyboard("{ArrowDown}");
    let activeIdBeforeScroll = "";
    await vi.waitFor(() => {
      const activeId = searchInputEl.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      const activeOption = document.getElementById(activeId!);
      expect(activeOption?.textContent).toContain("project-000");
      activeIdBeforeScroll = activeId!;
    });

    // Jumping past middle rows settles on the destination without fetching skipped rows.
    const listRoot = document.querySelector<HTMLElement>('[data-slot="combobox-list"]')!;
    const scrollEl = Array.from(listRoot.querySelectorAll<HTMLElement>("*")).find(
      (element) => element.scrollHeight > element.clientHeight,
    )!;
    await act(() => {
      scrollEl.scrollTop = 960;
      scrollEl.dispatchEvent(new Event("scroll"));
      scrollEl.scrollTop = 2560;
      scrollEl.dispatchEvent(new Event("scroll"));
    });

    await vi.waitFor(() => {
      const hasDeepLoaded = Array.from(requestedMenuProjectCwds()).some((cwd) => {
        const match = /^\/projects\/project-(\d+)$/.exec(cwd);
        return match !== null && Number(match[1]) >= 65;
      });
      expect(hasDeepLoaded).toBe(true);
    });
    expect(requestedMenuProjectCwds().has("/projects/project-030")).toBe(false);
    expect(searchInputEl.getAttribute("aria-activedescendant")).toBe(activeIdBeforeScroll);
    const activeOptionAfterScroll = document.getElementById(activeIdBeforeScroll);
    expect(activeOptionAfterScroll).not.toBeNull();
    expect(activeOptionAfterScroll?.textContent).toContain("project-000");
    // Only the active row stays pinned offscreen; neighboring top rows still unmount.
    expect(
      Array.from(document.querySelectorAll('[data-slot="combobox-item"]')).some((item) =>
        item.textContent?.includes("project-002"),
      ),
    ).toBe(false);

    // Search stays isolated from thread rows, commits via Enter, and deep reopen skips row 0..5.
    const beforeSearch = rowRenders();
    await userEvent.type(searchInput, "project-095");
    await expect.element(page.getByText("project-095")).toBeVisible();
    expect(rowRenders() - beforeSearch, "searching projects re-rendered thread rows").toBe(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(searchInput).not.toBeInTheDocument();
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
      "local:/projects/project-095",
    ]);

    vi.mocked(projectFaviconUrlAtom).mockClear();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects: project-095" }));
    const reopenedSearch = page.getByPlaceholder("Search projects...");
    await expect.element(page.getByText("project-095")).toBeVisible();
    await vi.waitFor(() => expect(requestedMenuProjectCwds().size).toBeGreaterThan(0));
    expect(requestedMenuProjectCwds().has("/projects/project-002")).toBe(false);

    await userEvent.type(reopenedSearch, "project-001");
    await expect.element(page.getByText("project-001")).toBeVisible();
    await userEvent.clear(reopenedSearch);
    await expect.element(page.getByText("project-095")).toBeVisible();

    await userEvent.keyboard("{ArrowDown}{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() =>
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
        "local:/projects/project-095",
        "local:/projects/project-096",
      ]),
    );
    await expect.element(reopenedSearch).toBeVisible();
  });

  it("only re-renders affected thread rows when switching threads", async () => {
    // Keep visibility subscriptions fixed while counting route-driven renders.
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const settledThread = threads[1]!;
    const selection = useThreadSelectionStore.getState();
    selection.clearSelection();
    stack.defer(() => selection.clearSelection());
    stack.defer(() => ThreadUndo.invalidate("settle", keys[1]!));

    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReset();
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.threadId === settledThread.id && settle.mock.calls.length > 0
        ? { ...settledThread, settledOverride: "settled", settledAt: settledThread.createdAt }
        : (threads.find((thread) => thread.id === ref.threadId) ?? null),
    );
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
      vi.mocked(readThreadShell).mockReset();
    });

    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/local/thread-0"] }),
      disableGlobalCatchBoundary: true,
    });
    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      {
        // The sidebar needs real route params for each navigation.
        router: false,
      },
    );
    const row = (index: number) =>
      page.elementLocator(screen.container.querySelector(`[data-sidebar-row="${keys[index]}"]`)!);
    const unaffectedRowRenders = () =>
      vi.mocked(useThreadRunningTerminalIds).mock.calls.filter(([ref]) => {
        return ref.threadId === threads[2]!.id || ref.threadId === threads[3]!.id;
      }).length;
    await expect.element(row(0)).toHaveAttribute("aria-current", "page");
    const beforeSwitch = unaffectedRowRenders();
    expect(beforeSwitch).toBeGreaterThan(0);

    await userEvent.click(screen.getByText("Thread 1", { exact: true }));
    await expect.element(row(1)).toHaveAttribute("aria-current", "page");
    expect(unaffectedRowRenders() - beforeSwitch, "unaffected row renders").toBe(0);

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(screen.getByText("Thread 3", { exact: true }), { modifiers: [modifier] });
    expect(useThreadSelectionStore.getState().selectedThreadKeys).toEqual(
      new Set([keys[1], keys[3]]),
    );
    expect(router.state.location.pathname).toBe("/local/thread-1");

    await act(() => selection.clearSelection());
    await userEvent.click(row(1).getByRole("button", { name: "Settle thread", exact: true }));
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      environmentId: settledThread.environmentId,
      input: { threadId: settledThread.id },
    });
    await expect.element(row(2)).toHaveAttribute("aria-current", "page");
  });
});

describe("sidebar thread click", () => {
  // regression: #40715 macOS counts quick clicks on different rows, so the next row got detail 2 and was ignored
  it("opens another thread when the click arrives with a double-click count", async () => {
    const activeProject = project("active");
    const threads = [threadShell(activeProject.id, 0), threadShell(activeProject.id, 1)];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    const openRow = screen.getByText("Thread 0").first().element();
    await act(() => {
      openRow.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }),
      );
    });
    expect(navigate).not.toHaveBeenCalled();

    const row = screen.getByText("Thread 1").first().element();
    await act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });

    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ threadId: "thread-1" }) }),
    );
  });
});

describe("sidebar settled pagination", () => {
  it("retries a failed page without revealing another one", async () => {
    // Threads below `loaded` are listed; a page past them fails while `failing` is set.
    let loaded = 0;
    let failing = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => {
      const [, setVersion] = useState(0);
      if (!failing) loaded = Math.max(loaded, input.visibleCount);
      return {
        ...originalShelf(input),
        isListed: (thread) => Number(thread.id.split("-")[1]) < loaded,
        failed: input.visibleCount > loaded,
        retry: () => {
          if (input.visibleCount <= loaded) return;
          failing = false;
          setVersion((version) => version + 1);
        },
      };
    });
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRows = () =>
      screen.container.querySelectorAll(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      ).length;
    const retryButton = screen.getByRole("button", {
      name: "Could not load older threads. Retry",
      exact: true,
    });
    const moreButton = screen.getByRole("button", { name: /^Show \d+ more$/ });

    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);

    failing = true;
    await act(() => (moreButton.element() as HTMLButtonElement).click());
    await expect.element(retryButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);
    await act(() => (retryButton.element() as HTMLButtonElement).click());
    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(35);
  });
});

async function useDesktopViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

/** Elements that poke out of the card, which would paint over the card next to it. */
function overflowingParts(card: HTMLElement) {
  const box = card.getBoundingClientRect();
  return [...card.querySelectorAll<HTMLElement>("*")].flatMap((node) => {
    const rect = node.getBoundingClientRect();
    const past = Math.max(
      rect.right - box.right,
      box.left - rect.left,
      rect.bottom - box.bottom,
      box.top - rect.top,
    );
    return rect.width > 0 && rect.height > 0 && past > 0.5
      ? [`${Math.round(past)}px ${node.outerHTML.slice(0, 60)}`]
      : [];
  });
}

describe("sidebar thread card layout", () => {
  const states = ["plain", "long", "linked", "working", "pinned"] as const;
  const RUNNING_TERMINALS = ["term-1"];
  // Heights per thread state, in the order above, including the li's py-0.5.
  it.each([
    { name: "default", layout: {}, heights: [82, 82, 82, 82, 82] },
    // Heights are measured back at the 16px default, so the card must scale with its contents.
    {
      name: "default, 20px interface font",
      layout: {},
      fontSize: 20,
      heights: [82, 82, 82, 82, 82],
    },
    {
      name: "title beside the project icon",
      layout: {
        top: ["projectIcon", "title", "spacer", "time"],
        middle: ["projectName"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      name: "everything on one line",
      layout: {
        top: [
          "projectIcon",
          "projectName",
          "title",
          "branch",
          "terminals",
          "pullRequest",
          "issues",
          "agents",
          "spacer",
          "time",
        ],
        middle: [],
        bottom: [],
        hidden: ["environment"],
      },
      heights: [40, 40, 40, 40, 40],
    },
    {
      name: "fixed height",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "agents"],
        // An older layout that kept only one line still means a fixed height.
        keep: ["bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A kept line with nothing on it still folds.
      name: "fixed height, title on top, empty middle",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
        hidden: ["projectName", "terminals", "issues"],
        keep: ["middle", "bottom"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      name: "fixed height with only the title",
      layout: {
        top: [],
        middle: ["title"],
        bottom: [],
        hidden: [
          "projectIcon",
          "projectName",
          "branch",
          "agents",
          "environment",
          "terminals",
          "subagents",
          "pullRequest",
          "issues",
        ],
        keep: ["middle", "bottom"],
      },
      heights: [64, 64, 64, 64, 64],
    },
    {
      name: "fixed height with only agents under the title",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["spacer", "agents"],
        hidden: ["branch", "terminals", "pullRequest", "issues", "time"],
        keep: ["middle", "bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // The time keeps a sparse card's last line, so that line never folds.
      name: "time on the bottom line",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["branch", "spacer", "time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // Under Fit, only the long title takes a second line; the hint stays at one line.
      name: "title wrapping onto two lines",
      layout: { middle: ["title:wrap"] },
      heights: [82, 102, 82, 82, 82],
      reserved: [82, 82, 82, 82, 82],
    },
    {
      // Same height reserves the second line on every card.
      name: "title wrapping, same height",
      layout: { middle: ["title:wrap"], keep: ["middle", "bottom"] },
      heights: [102, 102, 102, 102, 102],
    },
    {
      // On the top line hover controls narrow the title, so it reserves both lines to not jump.
      name: "title wrapping on the top line",
      layout: {
        top: ["projectIcon", "title:wrap", "time"],
        middle: [],
        bottom: ["environment:wide", "spacer", "pullRequest", "agents"],
        hidden: ["projectName"],
      },
      heights: [78, 78, 78, 78, 78],
    },
    {
      // With the time hidden, a status still shows, at the end of the top line.
      name: "time hidden",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
        hidden: ["time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A time that ends the top line sits in the status slot, even after agents fold into it.
      name: "title on top, agents folding into its line",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "agents"],
        hidden: ["projectName", "terminals", "pullRequest", "issues", "environment"],
      },
      heights: [40, 58, 58, 58, 58],
    },
    {
      name: "compact forms",
      layout: {
        top: ["projectIcon", "projectName", "branch:compact", "spacer", "time"],
        middle: ["title", "environment:compact"],
        bottom: ["terminals", "pullRequest", "issues", "spacer", "agents"],
      },
      heights: [64, 64, 82, 64, 64],
    },
    {
      name: "spacers in odd places",
      layout: {
        top: ["spacer", "spacer", "projectIcon", "time", "spacer"],
        middle: ["spacer", "title", "spacer", "agents"],
        bottom: ["spacer", "projectName", "spacer", "branch", "spacer"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      name: "empty middle, title on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: [],
        bottom: ["title", "branch", "pullRequest", "issues", "agents"],
      },
      heights: [62, 62, 62, 62, 62],
    },
    // Threads on two machines show the environment; the long thread lives on the second one.
    {
      name: "two environments, default layout",
      layout: {},
      heights: [82, 82, 82, 82, 82],
      environments: 2,
    },
    {
      name: "two environments, wide environment on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: ["title"],
        bottom: ["environment:wide", "branch", "spacer", "pullRequest", "issues", "agents"],
      },
      heights: [82, 82, 82, 82, 82],
      environments: 2,
    },
    {
      name: "two environments, wide environment crowding the title's line",
      layout: {
        top: ["projectIcon", "title", "environment:wide", "spacer", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
      },
      heights: [40, 58, 58, 58, 58],
      environments: 2,
    },
  ])("$name: every card fits the height it reserves", async (row) => {
    const { layout, heights } = row;
    const environments = "environments" in row ? row.environments : 1;
    const scale = ("fontSize" in row ? row.fontSize : 16) / 16;
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const root = document.documentElement;
    const previousFontSize = root.style.fontSize;
    root.style.fontSize = `${16 * scale}px`;
    stack.defer(() => {
      root.style.fontSize = previousFontSize;
    });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: layout });
    const shortProject = project("web");
    const longName = "a-project-name-long-enough-to-crowd-any-line-it-is-placed-on";
    const remoteId = EnvironmentId.make("remote");
    const remoteLabel = "Studio Mac mini in the back office";
    const longProject = {
      ...project("long"),
      title: longName,
      ...(environments === 2 && { environmentId: remoteId }),
    };
    const environmentId = shortProject.environmentId;
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId, label: "This Mac" },
      ...(environments === 2 ? [{ environmentId: remoteId, label: remoteLabel }] : []),
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    const thread = (state: (typeof states)[number]) =>
      makeThreadFixture({
        environmentId: state === "long" ? longProject.environmentId : environmentId,
        id: ThreadId.make(`thread-${state}`),
        projectId: state === "long" ? longProject.id : shortProject.id,
        title:
          state === "long"
            ? "A thread title long enough that it can never fit on one sidebar line at all"
            : `Thread ${state}`,
        branch:
          state === "long"
            ? "feature/a-branch-name-long-enough-to-crowd-the-line-it-sits-on-too"
            : state === "plain"
              ? null
              : "fix/login",
        pinnedAt: state === "pinned" ? "2026-01-01T00:00:00.000Z" : null,
        ...(state === "working" && {
          runtime: {
            status: "running" as const,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        ...(state === "linked" && {
          pullRequests: [
            {
              host: "github.com",
              repository: "pingdotgg/t3code",
              number: 4242,
              url: "https://github.com/pingdotgg/t3code/pull/4242",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              snapshot: null,
              stack: null,
            },
          ],
          issues: [
            {
              tracker: IssueTrackerKind.make("linear"),
              host: "linear.app",
              scope: "example",
              key: "ABCDE-1234",
              projectId: shortProject.id,
              url: "https://linear.app/example/issue/ABCDE-1234",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              displayKey: "ABCDE-1234",
              title: "Login redirect loops",
            },
          ],
        }),
      });
    vi.mocked(useThreadRunningTerminalIds).mockImplementation(({ threadId }) =>
      threadId === ThreadId.make("thread-linked") ? RUNNING_TERMINALS : [],
    );
    stack.defer(() => vi.mocked(useThreadRunningTerminalIds).mockRestore());
    // A server config is what lets rows show linked pull requests and issues.
    const serverConfig = {
      environment: { capabilities: {} },
    } as unknown as EnvironmentServerConfig;
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [environmentId, serverConfig],
        [remoteId, serverConfig],
      ]),
    );
    vi.mocked(useProjects).mockReturnValue([shortProject, longProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(states.map(thread));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId, projectId: shortProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        {/* The app sidebar's width, so crowded lines have to fit it. */}
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const working = screen.getByRole("button", { name: "Working 1" });
    if (working.element().getAttribute("aria-expanded") !== "true") await userEvent.click(working);
    for (const state of states) {
      await expect.element(screen.getByText(thread(state).title).first()).toBeVisible();
    }
    if (!("hidden" in layout && layout.hidden.includes("pullRequest"))) {
      await expect.element(screen.getByRole("link", { name: /PR #4242/ })).toBeInTheDocument();
    }
    for (const [index, state] of states.entries()) {
      const item = screen.container.querySelector<HTMLElement>(
        `[data-thread-item$="thread-${state}"]`,
      )!;
      const card = item.querySelector<HTMLElement>("[data-testid=sidebar-row-card] > div")!;
      const reserved =
        Number.parseFloat(getComputedStyle(item).containIntrinsicSize.replace("auto ", "")) / scale;
      expect(Math.round(item.getBoundingClientRect().height / scale), state).toBe(heights[index]);
      expect(reserved + 4, `${state} reserved`).toBe(
        ("reserved" in row ? row.reserved : heights)[index],
      );
      expect(overflowingParts(card), state).toEqual([]);
      const issueKey = card.querySelector<HTMLElement>(
        '[aria-label^="Issue ABCDE-1234"] span > span',
      );
      if (issueKey) {
        const button = issueKey.closest("button")!;
        const siblings = [...button.parentElement!.children].filter((child) => child !== button);
        // Past its old 64px cap (78px with the icon) the key takes only room the line's other
        // text leaves over.
        const grown = button.getBoundingClientRect().width / scale - 78;
        const clippedText = siblings.filter(
          (child) =>
            child.classList.contains("basis-0") &&
            [child, ...child.querySelectorAll("*")].some(
              (node) => node.scrollWidth > node.clientWidth,
            ),
        );
        if (clippedText.length > 0)
          expect(grown, `${state}: issue key took a label's room`).toBeLessThan(1.5);
        // And it is clipped only when it got at least the spacers' share of that room.
        if (issueKey.scrollWidth > issueKey.clientWidth) {
          const freeRoom = siblings
            .filter((child) => child.classList.contains("flex-1"))
            .reduce((sum, child) => sum + child.getBoundingClientRect().width / scale, 0);
          expect(freeRoom, `${state}: issue key clipped beside free room`).toBeLessThanOrEqual(
            Math.max(grown, 0) + 1,
          );
        }
      }
      if ("top" in layout && layout.top.at(-1) === "time") {
        const inlineTime = card.querySelector(":scope > div:first-child > .tabular-nums");
        expect(inlineTime, `${state}: time outside the status slot`).toBeNull();
      }
      if (state === "working") {
        // The status takes the time's place: on its line, or the top line when the time is hidden.
        const timeLine =
          (["middle", "bottom"] as const).find(
            (line) =>
              line in layout && (layout as Record<string, string[]>)[line]!.includes("time"),
          ) ?? "top";
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let working: Node | null = null;
        while (working === null && walker.nextNode()) {
          if (walker.currentNode.textContent === "Working") working = walker.currentNode;
        }
        const lines = [...card.children];
        const statusLine = lines.findIndex((line) => line.contains(working));
        expect(statusLine, "working: line holding the status").toBe(
          timeLine === "top" ? 0 : timeLine === "bottom" ? lines.length - 1 : 1,
        );
      }
      // The environment shows wherever the layout places it, as on main, even with one machine.
      const resolved = resolveSidebarRowLayout(layout);
      const placesEnvironment = (["top", "middle", "bottom"] as const).some((line) =>
        resolved[line].some((token) => token.id === "environment"),
      );
      const environmentLabel = state === "long" && environments === 2 ? remoteLabel : "This Mac";
      const showsEnvironment =
        card.querySelector(`[aria-label="${environmentLabel}"]`) !== null ||
        card.textContent?.includes(environmentLabel) === true;
      expect(showsEnvironment, `${state}: environment shown`).toBe(placesEnvironment);
      const title = screen.getByText(thread(state).title, { exact: true }).first().element();
      expect(title.getBoundingClientRect().width, state).toBeGreaterThan(0);
      // Hover swaps the status label for the row's controls.
      await userEvent.hover(card);
      expect(overflowingParts(card), `${state} hovered`).toEqual([]);
    }
  });

  it("shows the running subagents badge on a Working thread with no pending background tasks", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const proj = project("t3code");
    const workingWithSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-subagents"),
      projectId: proj.id,
      title: "J: Three-Tier Telemetry Privacy Audit",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-active"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
      runningSubagentCount: 4,
    });
    const workingWithoutSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-solo"),
      projectId: proj.id,
      title: "Solo working thread",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-solo"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-solo"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
    });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      workingWithSubagents,
      workingWithoutSubagents,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const workingToggle = screen.getByRole("button", { name: /^Working\s*2$/ });
    if (workingToggle.element().getAttribute("aria-expanded") !== "true") {
      await userEvent.click(workingToggle);
    }

    await expect.element(screen.getByText(workingWithSubagents.title)).toBeVisible();
    await expect.element(screen.getByText(workingWithoutSubagents.title)).toBeVisible();

    const withBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-subagents"]',
    )!;
    const withoutBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-solo"]',
    )!;

    const badge = withBadgeRow.querySelector('[role="img"][aria-label="4 subagents running"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("4");
    expect(withoutBadgeRow.querySelector('[role="img"][aria-label*="subagent"]')).toBeNull();
  });
});

describe("sidebar thread group collapse", () => {
  // regression: #51884 toggling a group in Snoozed collapsed the same group in Active above it
  it("collapses a group in Snoozed without collapsing it in Active", async () => {
    using stack = new DisposableStack();
    for (const key of ["t3code:sidebar:snoozed-expanded"]) {
      const previous = window.localStorage.getItem(key);
      stack.defer(() =>
        previous === null
          ? window.localStorage.removeItem(key)
          : window.localStorage.setItem(key, previous),
      );
    }
    window.localStorage.setItem("t3code:sidebar:snoozed-expanded", "true");
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));

    const proj = project("t3code");
    const group = { id: "shared-group", name: "Shared Group" };
    const thread = (id: string, snoozed: boolean) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
        group,
        ...(snoozed
          ? { snoozedAt: "2026-01-01T00:00:00.000Z", snoozedUntil: "2099-01-01T00:00:00.000Z" }
          : {}),
      });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      thread("active-1", false),
      thread("active-2", false),
      thread("snoozed-1", true),
      thread("snoozed-2", true),
    ]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [proj.environmentId, { environment: { environmentId: proj.environmentId } } as never],
      ]),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    // The count toggle on each section's group card.
    const heading = (section: string) =>
      screen.container
        .querySelector(`button[data-sidebar-row="group:${section}:shared-group"]`)!
        .parentElement!.querySelector<HTMLButtonElement>(
          'button[aria-label$="threads under Shared Group"]',
        )!;
    await userEvent.click(heading("snoozed"));
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "true");
    expect(heading("active").getAttribute("aria-expanded")).toBe("false");
  });

  // The open thread, a member waiting on approval, or anything else never opens a card's rows.
  function orchestratedGroup(options: {
    readonly childProject?: (id: string) => Project;
    readonly childEnvironment?: (id: string) => EnvironmentId;
    readonly waiting?: string;
    /** Overrides for the orchestrator's own thread. */
    readonly orchestrator?: Partial<Parameters<typeof makeThreadFixture>[0]>;
  }) {
    const proj = project("t3code");
    const group = { id: "orch-group", name: "Orchestrated" };
    // child-1 names the orchestrator, so it is the card and the others are its rows. child-2 was
    // grouped by hand, so it has a row of its own to open.
    const member = (id: string) =>
      makeThreadFixture({
        environmentId:
          id === "orch"
            ? proj.environmentId
            : (options.childEnvironment?.(id) ?? proj.environmentId),
        id: ThreadId.make(id),
        projectId: id === "orch" ? proj.id : (options.childProject?.(id).id ?? proj.id),
        title: id,
        group,
        ...(options.waiting === id ? { hasPendingApprovals: true } : {}),
        ...(id === "child-1"
          ? {
              delegatedFrom: {
                environmentId: proj.environmentId,
                threadId: ThreadId.make("orch"),
              },
            }
          : {}),
        ...(id === "orch" ? options.orchestrator : {}),
      } as Parameters<typeof makeThreadFixture>[0]);
    const elsewhere = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("elsewhere"),
      projectId: proj.id,
      title: "elsewhere",
    });
    return {
      proj,
      threads: [member("orch"), member("child-1"), member("child-2"), elsewhere],
    };
  }

  function mockSidebar(
    proj: Project,
    projects: readonly Project[],
    threads: EnvironmentThreadShell[],
  ) {
    vi.mocked(useProjects).mockReturnValue([...projects]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [proj.environmentId, { environment: { environmentId: proj.environmentId } } as never],
      ]),
    );
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    return (id: string) =>
      vi.mocked(useThreadRouteTarget).mockReturnValue({
        kind: "server",
        threadRef: scopeThreadRef(proj.environmentId, ThreadId.make(id)),
      });
  }

  const sidebarView = () => (
    <SidebarProvider>
      <div className="flex w-[330px] min-w-0 flex-col overflow-hidden">
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </div>
    </SidebarProvider>
  );

  it("keeps a group card closed until the user opens it, and remembers that", async () => {
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    using stack = new DisposableStack();
    stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
    const { proj, threads } = orchestratedGroup({ waiting: "child-2" });
    const routeTo = mockSidebar(proj, [proj], threads);
    routeTo("elsewhere");

    await using screen = await render(sidebarView());
    const toggle = () =>
      screen.container.querySelector<HTMLButtonElement>(
        'button[aria-label$="threads under Orchestrated"]',
      )!;
    const shown = (id: string) =>
      screen.container.querySelector(`[data-thread-item$="${id}"]`) !== null;

    // A member waits on approval: the closed card says so instead of opening.
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(shown("child-1")).toBe(false);
    expect(toggle().querySelector('[data-tree-attention="approval"]')).not.toBeNull();

    // Opening the orchestrator leaves its rows closed.
    routeTo("orch");
    await screen.rerender(sidebarView());
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(shown("child-1")).toBe(false);

    // Opening a thread the orchestrator started leaves them closed and lights the card, which
    // stands for the thread's listed ancestor.
    const card = () =>
      screen.container.querySelector('button[data-sidebar-row="group:active:orch-group"]')!;
    routeTo("child-1");
    await screen.rerender(sidebarView());
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(shown("child-1")).toBe(false);
    expect(card().getAttribute("aria-current")).toBe("page");

    // Opening a member grouped by hand leaves them closed too: the toggle marks it is inside.
    routeTo("child-2");
    await screen.rerender(sidebarView());
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(shown("child-2")).toBe(false);
    expect(card().getAttribute("aria-current")).toBeNull();
    await expect.poll(() => toggle().hasAttribute("data-holds-open-thread")).toBe(true);

    // Only the user's toggle opens them, and the choice is remembered.
    await userEvent.click(toggle());
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => shown("child-1")).toBe(true);
    expect(toggle().hasAttribute("data-holds-open-thread")).toBe(false);
    expect(useOrchestratorTreeStore.getState().expandedByThreadKey["group:orch-group"]).toBe(true);
    routeTo("elsewhere");
    await screen.rerender(sidebarView());
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(toggle());
    await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => shown("child-1")).toBe(false);
  });

  describe("group card read state", () => {
    const completedRun = {
      runId: RunId.make("run-orch"),
      status: "completed" as const,
      requestedAt: "2026-06-20T00:00:00.000Z",
      startedAt: "2026-06-20T00:00:00.000Z",
      completedAt: "2026-06-20T00:10:00.000Z",
      assistantMessageId: null,
    };
    const runningRuntime = {
      status: "running" as const,
      activeRunId: RunId.make("run-orch"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "codex",
      lastError: null,
      updatedAt: "2026-06-20T00:05:00.000Z",
    };
    // A finished run leaves the runtime at the run's own end status, as the server reports it.
    const finishedRuntime = {
      ...runningRuntime,
      status: "completed" as const,
      activeRunId: null,
      updatedAt: completedRun.completedAt,
    };
    const RECEDED = "text-sidebar-muted-foreground/75";

    function renderCard(
      orchestrator: Partial<Parameters<typeof makeThreadFixture>[0]>,
      route = "elsewhere",
    ) {
      useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
      const { proj, threads } = orchestratedGroup({ orchestrator });
      mockSidebar(proj, [proj], threads)(route);
      return render(sidebarView());
    }
    const surface = (container: HTMLElement) =>
      container.querySelector<HTMLElement>('button[data-sidebar-row="group:active:orch-group"]')
        ?.parentElement ?? null;
    const title = (container: HTMLElement) =>
      [...(surface(container)?.querySelectorAll("span") ?? [])].find(
        (span) => span.textContent === "Orchestrated",
      )!;

    it("stays bright and shows Done until the orchestrator is visited, then recedes", async () => {
      using stack = new DisposableStack();
      stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
      await using screen = await renderCard({
        runtime: finishedRuntime,
        latestRun: completedRun,
        lastVisitedAt: "2026-06-20T00:05:00.000Z",
      });
      await expect.poll(() => surface(screen.container)?.textContent ?? "").toContain("Done");
      expect(surface(screen.container)!.classList.contains("text-sidebar-foreground")).toBe(true);
      expect(surface(screen.container)!.classList.contains(RECEDED)).toBe(false);
      expect(title(screen.container).classList.contains("font-medium")).toBe(true);

      // Opening the card visits the orchestrator: the finished run is no longer news.
      const { proj, threads } = orchestratedGroup({
        orchestrator: {
          runtime: finishedRuntime,
          latestRun: completedRun,
          lastVisitedAt: "2026-06-20T00:20:00.000Z",
        },
      });
      mockSidebar(proj, [proj], threads)("elsewhere");
      await screen.rerender(sidebarView());
      await expect.poll(() => surface(screen.container)?.classList.contains(RECEDED)).toBe(true);
      expect(surface(screen.container)!.textContent).not.toContain("Done");
      expect(title(screen.container).classList.contains("font-normal")).toBe(true);
      expect(title(screen.container).classList.contains("text-sidebar-foreground/75")).toBe(true);
    });

    it("recedes a never-visited idle orchestrator like a read thread row", async () => {
      using stack = new DisposableStack();
      stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
      await using screen = await renderCard({ runtime: finishedRuntime, latestRun: completedRun });
      await expect.poll(() => surface(screen.container)?.classList.contains(RECEDED)).toBe(true);
      expect(surface(screen.container)!.textContent).not.toContain("Done");
    });

    it("still shows a working or approval-waiting orchestrator's status", async () => {
      using stack = new DisposableStack();
      stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
      {
        await using working = await renderCard({
          runtime: runningRuntime,
          lastVisitedAt: "2026-06-20T00:20:00.000Z",
        });
        await expect.poll(() => surface(working.container)?.textContent ?? "").toContain("Working");
        // A busy row steps back, as an ordinary working row does.
        expect(surface(working.container)!.classList.contains("opacity-70")).toBe(true);
      }

      await using approval = await renderCard({
        hasPendingApprovals: true,
        runtime: finishedRuntime,
        latestRun: completedRun,
        lastVisitedAt: "2026-06-20T00:20:00.000Z",
      });
      await expect.poll(() => surface(approval.container)?.textContent ?? "").toContain("Approval");
    });

    it("keeps the open orchestrator's card styled as active, read or not", async () => {
      using stack = new DisposableStack();
      stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
      await using screen = await renderCard(
        {
          runtime: finishedRuntime,
          latestRun: completedRun,
          lastVisitedAt: "2026-06-20T00:20:00.000Z",
        },
        "orch",
      );
      await expect
        .poll(() => surface(screen.container)?.classList.contains("bg-sidebar-row-active"))
        .toBe(true);
      expect(surface(screen.container)!.classList.contains("text-sidebar-foreground")).toBe(true);
      expect(surface(screen.container)!.classList.contains(RECEDED)).toBe(false);
      expect(title(screen.container).classList.contains("font-medium")).toBe(true);
    });
  });

  it("names every project a group card's members span, the orchestrator's first", async () => {
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    using stack = new DisposableStack();
    stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
    const other = project("arbitrium-frontend");
    const remote = EnvironmentId.make("remote-vps");
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: other.environmentId, label: "This Mac" },
      { environmentId: remote, label: "VPS" },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    // child-1 is in a loaded project; child-2 is on a machine whose projects are not loaded here.
    const { proj, threads } = orchestratedGroup({
      childProject: (id) => (id === "child-1" ? other : project("not-loaded")),
      childEnvironment: (id) => (id === "child-2" ? remote : other.environmentId),
    });
    mockSidebar(proj, [proj, other], threads)("elsewhere");

    await using screen = await render(sidebarView());
    const projects = () =>
      screen.container.querySelector<HTMLElement>('li [data-tree-projects][role="img"]');
    await expect
      .poll(() => projects()?.getAttribute("aria-label"))
      .toBe("Projects: t3code (This Mac), arbitrium-frontend (This Mac), Unknown project (VPS)");
    // Three stacked icons: the orchestrator's, the loaded child project's, a generic folder.
    expect(projects()!.firstElementChild!.children.length).toBe(3);
    // The full names always hold the line's width; where they do not fit, the compact names
    // cover them. Which one shows depends on the font, so check both, not the fit.
    const names = projects()!.lastElementChild!;
    expect(names.firstElementChild!.textContent).toBe("t3code + arbitrium-frontend +1");
    const compact = names.children[1];
    if (compact) {
      expect(names.firstElementChild!.classList.contains("invisible")).toBe(true);
      expect(compact.textContent).toBe("t3code +2");
    }
    expect(projects()!.textContent).not.toContain("not-loaded");
  });

  it("shows a single-project group card's project as before", async () => {
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    using stack = new DisposableStack();
    stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
    const { proj, threads } = orchestratedGroup({});
    mockSidebar(proj, [proj], threads)("elsewhere");

    await using screen = await render(sidebarView());
    const card = () =>
      screen.container.querySelector('button[data-sidebar-row="group:active:orch-group"]')
        ?.parentElement;
    await expect.poll(() => card()?.textContent ?? "").toContain("t3code");
    expect(card()!.querySelector("[data-tree-projects]")).toBeNull();
  });

  it("keeps an orchestrator card's tree closed and names the projects it spans", async () => {
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    using stack = new DisposableStack();
    stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
    const proj = project("t3code");
    const other = project("arbitrium-frontend");
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: proj.environmentId, label: "This Mac" },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    // The orchestrator is open and a subagent waits on approval: both used to open the tree.
    const orchestrator = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("orch"),
      projectId: proj.id,
      title: "orch",
      pendingSubagentRequest: "approval",
    } as Parameters<typeof makeThreadFixture>[0]);
    const childRef = { environmentId: proj.environmentId, threadId: ThreadId.make("child") };
    vi.mocked(useOrchestratorChildren).mockImplementation((ref) =>
      ref?.threadId === orchestrator.id ? [{ ...childRef, depth: 0, settled: false }] : [],
    );
    vi.mocked(useOrchestratorTreeSummary).mockImplementation((ref) =>
      ref?.threadId === orchestrator.id
        ? {
            projects: [
              { environmentId: other.environmentId, projectId: other.id },
              { environmentId: other.environmentId, projectId: other.id },
            ],
            attention: "approval",
            working: false,
          }
        : { projects: [], attention: null, working: false },
    );
    stack.defer(() => {
      vi.mocked(useOrchestratorChildren).mockRestore();
      vi.mocked(useOrchestratorTreeSummary).mockRestore();
    });
    mockSidebar(proj, [proj, other], [orchestrator])("orch");

    await using screen = await render(sidebarView());
    const toggle = () =>
      screen.container.querySelector<HTMLButtonElement>("button[data-orchestrator-toggle]");
    await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(screen.container.querySelector("[data-orchestrator-tree]")).toBeNull();
    expect(toggle()!.querySelector('[data-tree-attention="approval"]')).not.toBeNull();

    const projects = () => [
      ...screen.container.querySelectorAll<HTMLElement>('[data-tree-projects][role="img"]'),
    ];
    await expect.poll(() => projects().length).toBe(2);
    expect(projects().map((element) => element.getAttribute("aria-label"))).toEqual([
      "Projects: t3code (This Mac), arbitrium-frontend (This Mac)",
      "Projects: t3code (This Mac), arbitrium-frontend (This Mac)",
    ]);

    // The user's toggle opens it.
    await userEvent.click(toggle()!);
    await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(useOrchestratorTreeStore.getState().expandedByThreadKey).toEqual({
      [`${proj.environmentId}:orch`]: true,
    });
  });

  it("scrolls a closed group card into view when it holds the open thread", async () => {
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    using stack = new DisposableStack();
    stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
    using scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    const { proj, threads } = orchestratedGroup({});
    // child-2 is a member with no row of its own while the card is closed.
    mockSidebar(proj, [proj], threads)("child-2");

    await using screen = await render(sidebarView());
    const card = () =>
      screen.container
        .querySelector('button[data-sidebar-row="group:active:orch-group"]')
        ?.closest("li");
    await expect.poll(() => card() ?? null).not.toBeNull();
    expect(screen.container.querySelector('[data-thread-item$="child-2"]')).toBeNull();
    await vi.waitFor(() => expect(scrollIntoView.mock.contexts).toContain(card()));
  });

  it("gives a closed group's hidden open thread no jump number or selection anchor", async () => {
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    using stack = new DisposableStack();
    stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const { proj, threads } = orchestratedGroup({});
    // The hidden open thread is listed first, ahead of the only rows shown.
    const shown = ["shown-1", "shown-2"].map((id) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
      }),
    );
    mockSidebar(proj, [proj], [...threads.slice(0, 3), ...shown])("child-2");
    const selection = useThreadSelectionStore.getState();
    stack.defer(() => selection.clearSelection());

    await using screen = await render(sidebarView());
    await expect.element(screen.getByText("shown-2").first()).toBeInTheDocument();
    const rowCalls = () => vi.mocked(SortableThreadRow).mock.calls;
    {
      using _timers = fakeTimers();
      const before = rowCalls().length;
      await userEvent.keyboard("{Control>}");
      await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
      const labels = new Map(
        rowCalls()
          .slice(before)
          .filter(([props]) => props.jumpLabel !== null)
          .map(([props]) => [props.thread.id, props.jumpLabel]),
      );
      await userEvent.keyboard("{/Control}");
      expect(labels).toEqual(
        new Map([
          ["shown-1", "Ctrl+1"],
          ["shown-2", "Ctrl+2"],
        ]),
      );
    }

    // A shift-click with nothing selected starts the range at the clicked row, not at the
    // hidden open thread.
    selection.clearSelection();
    await userEvent.click(screen.getByText("shown-2").first(), { modifiers: ["Shift"] });
    expect([...useThreadSelectionStore.getState().selectedThreadKeys]).toEqual([
      `${proj.environmentId}:shown-2`,
    ]);
  });

  function orchestratorRow(summary: { working: boolean }) {
    const proj = project("t3code");
    const orchestrator = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("orch"),
      projectId: proj.id,
      title: "orch",
    } as Parameters<typeof makeThreadFixture>[0]);
    const elsewhere = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("elsewhere"),
      projectId: proj.id,
      title: "elsewhere",
    });
    // The child runs on another machine: the orchestrator counts no subagent of its own.
    const childRef = {
      environmentId: EnvironmentId.make("remote-vps"),
      threadId: ThreadId.make("child"),
    };
    vi.mocked(useOrchestratorChildren).mockImplementation((ref) =>
      ref?.threadId === orchestrator.id ? [{ ...childRef, depth: 0, settled: false }] : [],
    );
    vi.mocked(useOrchestratorTreeSummary).mockImplementation((ref) =>
      ref?.threadId === orchestrator.id
        ? {
            projects: [{ environmentId: proj.environmentId, projectId: proj.id }],
            attention: null,
            working: summary.working,
          }
        : { projects: [], attention: null, working: false },
    );
    return { proj, orchestrator, elsewhere, childRef };
  }

  it("marks a closed orchestrator toggle that holds the open thread, and spins while a remote child works", async () => {
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    using stack = new DisposableStack();
    stack.defer(() => useOrchestratorTreeStore.setState({ expandedByThreadKey: {} }));
    stack.defer(() => {
      vi.mocked(useOrchestratorChildren).mockRestore();
      vi.mocked(useOrchestratorTreeSummary).mockRestore();
    });
    const { proj, orchestrator, elsewhere, childRef } = orchestratorRow({ working: true });
    const routeTo = mockSidebar(proj, [proj], [orchestrator, elsewhere]);
    // The toggle reads the open thread from the route's params.
    const openChild = () => {
      vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: childRef });
      vi.mocked(useThreadRouteRef).mockReturnValue(childRef);
    };
    stack.defer(() => vi.mocked(useThreadRouteRef).mockRestore());
    openChild();

    {
      await using screen = await render(sidebarView());
      const toggle = () =>
        screen.container.querySelector<HTMLButtonElement>("button[data-orchestrator-toggle]");
      await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("false");
      expect(orchestrator.runningSubagentCount ?? 0).toBe(0);
      expect(toggle()!.hasAttribute("data-holds-open-thread")).toBe(true);
      expect(toggle()!.getAttribute("aria-description")).toBe("The open thread is in it");
      expect(toggle()!.querySelector("svg.lucide-circle-dashed")).not.toBeNull();

      // An open tree shows the thread's own row, so the toggle no longer marks it.
      await userEvent.click(toggle()!);
      await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("true");
      expect(toggle()!.hasAttribute("data-holds-open-thread")).toBe(false);
    }

    // Another thread open and the child idle: neither mark.
    useOrchestratorTreeStore.setState({ expandedByThreadKey: {} });
    orchestratorRow({ working: false });
    routeTo("elsewhere");
    vi.mocked(useThreadRouteRef).mockReturnValue(
      scopeThreadRef(proj.environmentId, ThreadId.make("elsewhere")),
    );
    await using screen = await render(sidebarView());
    const toggle = () =>
      screen.container.querySelector<HTMLButtonElement>("button[data-orchestrator-toggle]");
    await expect.poll(() => toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle()!.hasAttribute("data-holds-open-thread")).toBe(false);
    expect(toggle()!.getAttribute("aria-description")).toBeNull();
    expect(toggle()!.querySelector("svg.lucide-circle-dashed")).toBeNull();
  });
});

describe("card projects remote requests", () => {
  it("wants a card's unloaded projects once while it shows them and releases them on unmount", async () => {
    const loaded = project("t3code");
    const remote = EnvironmentId.make("remote-vps");
    const unloaded = { environmentId: remote, projectId: ProjectId.make("p-unloaded") };
    const release = vi.fn();
    const requestRemoteProjects = vi.fn((_refs: ReadonlyArray<unknown>) => release);
    const lookups: ProjectLabelLookups = {
      projectByKey: new Map([[`${loaded.environmentId}:${loaded.id}`, loaded as never]]),
      projectDisplayNameByKey: new Map(),
      projectIconFallbacksByKey: new Map(),
      environmentLabelById: new Map(),
      remoteProject: noRemoteProject,
      requestRemoteProjects,
    };
    const own = { environmentId: loaded.environmentId, projectId: loaded.id };
    // Fresh arrays and refs each render, the way a card's props arrive.
    const view = () => (
      <ProjectLabelLookupsContext value={lookups}>
        <CardProjectItem
          part="name"
          own={{ ...own }}
          childProjects={[{ ...unloaded }, { ...unloaded }, { ...own }]}
          className=""
        />
      </ProjectLabelLookupsContext>
    );

    await using screen = await render(view());
    await vi.waitFor(() => expect(requestRemoteProjects).toHaveBeenCalledTimes(1));
    // Only the unloaded project, once, as a structured ref.
    expect(requestRemoteProjects.mock.calls[0]![0]).toEqual([unloaded]);
    await screen.rerender(view());
    await screen.rerender(view());
    expect(requestRemoteProjects).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    await screen.unmount();
    expect(release).toHaveBeenCalledTimes(1);
  });
});
