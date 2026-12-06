import * as HomeProjectScopes from "@t3tools/client-runtime/state/home-project-scopes";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, SidebarProjectGroupingMode } from "@t3tools/contracts";

import { m, type MessageResolver } from "../../i18n/messages";
import { scopedProjectKey } from "../../lib/scopedEntities";
import type { ThreadListV2ProjectGroup } from "../threads/threadListV2";

export {
  findHomeProjectScope,
  homeProjectIconFallbacksByKey,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
  type HomeProjectScope,
  type HomeProjectSortOrder,
} from "@t3tools/client-runtime/state/home-project-scopes";

export function buildHomeProjectScopes(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<HomeProjectScopes.HomeProjectScope> {
  return HomeProjectScopes.buildHomeProjectScopes(input, resolve);
}

/** The project group each thread's list row sits under when the list is grouped by project. */
export function resolveHomeProjectGroupOf(
  scopes: ReadonlyArray<HomeProjectScopes.HomeProjectScope>,
): (
  thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId">,
) => ThreadListV2ProjectGroup | null {
  const groupByProjectKey = new Map<string, ThreadListV2ProjectGroup>();
  for (const scope of scopes) {
    const group: ThreadListV2ProjectGroup = {
      key: scope.key,
      title: scope.title,
      environmentId: scope.representative.environmentId,
      projectId: scope.representative.id,
    };
    for (const ref of scope.projectRefs) {
      groupByProjectKey.set(scopedProjectKey(ref.environmentId, ref.projectId), group);
    }
  }
  return (thread) =>
    groupByProjectKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null;
}
