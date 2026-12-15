import { create } from "zustand";
import { persist } from "zustand/middleware";

interface OrchestratorTreeState {
  /**
   * A choice the user made for a thread's tree, or for a thread group's rows under a `group:` key;
   * absent means closed. Nothing but the user's own toggle opens a tree.
   */
  readonly expandedByThreadKey: Record<string, boolean>;
  readonly setExpanded: (threadKey: string, expanded: boolean) => void;
}

const MAX_REMEMBERED_TREES = 500;

export const useOrchestratorTreeStore = create<OrchestratorTreeState>()(
  persist(
    (set) => ({
      expandedByThreadKey: {},
      setExpanded: (threadKey, expanded) =>
        set((state) => {
          const { [threadKey]: _previous, ...rest } = state.expandedByThreadKey;
          const entries = Object.entries(rest).slice(-(MAX_REMEMBERED_TREES - 1));
          return { expandedByThreadKey: { ...Object.fromEntries(entries), [threadKey]: expanded } };
        }),
    }),
    { name: "t3code:orchestrator-tree:v1" },
  ),
);

/** Whether a thread's tree is open: only when the user opened it. */
export function useOrchestratorTreeExpanded(threadKey: string): boolean {
  return useOrchestratorTreeStore((state) => state.expandedByThreadKey[threadKey]) ?? false;
}
