import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, type ScopedProjectRef } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  noRemoteProject,
  resolveProjectLabel,
  treeProjectList,
  treeProjectNames,
  treeProjects,
  unloadedProjects,
  type ProjectLabelLookups,
} from "./treeProjects";

const LAPTOP = EnvironmentId.make("env-laptop");
const VPS = EnvironmentId.make("env-vps");

const ref = (environmentId: EnvironmentId, projectId: string): ScopedProjectRef => ({
  environmentId,
  projectId: ProjectId.make(projectId),
});

function project(
  environmentId: EnvironmentId,
  id: string,
  title: string,
  repository?: string,
): EnvironmentProject {
  return {
    environmentId,
    id: ProjectId.make(id),
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: repository
      ? {
          canonicalKey: repository,
          locator: { source: "git-remote", remoteName: "origin", remoteUrl: repository },
        }
      : null,
  } as unknown as EnvironmentProject;
}

function lookups(
  projects: readonly EnvironmentProject[],
  overrides: Partial<ProjectLabelLookups> = {},
): ProjectLabelLookups {
  return {
    projectByKey: new Map(projects.map((p) => [`${p.environmentId}:${p.id}`, p])),
    projectDisplayNameByKey: new Map(),
    projectIconFallbacksByKey: new Map(),
    environmentLabelById: new Map([
      [LAPTOP, "Laptop"],
      [VPS, "VPS"],
    ]),
    remoteProject: noRemoteProject,
    requestRemoteProjects: () => () => {},
    ...overrides,
  };
}

const UNKNOWN = "Unknown project";

describe("resolveProjectLabel", () => {
  it("prefers the sidebar's display name, then the title", () => {
    const wager = project(LAPTOP, "p-wager", "wagerstack-frontend");
    expect(resolveProjectLabel(ref(LAPTOP, "p-wager"), lookups([wager])).name).toBe(
      "wagerstack-frontend",
    );
    expect(
      resolveProjectLabel(
        ref(LAPTOP, "p-wager"),
        lookups([wager], {
          projectDisplayNameByKey: new Map([[`${LAPTOP}:p-wager`, "Wagerstack"]]),
        }),
      ).name,
    ).toBe("Wagerstack");
  });

  it("falls back to the folder name, never the project id", () => {
    const untitled = {
      ...project(LAPTOP, "p-x", "wagerstack"),
      title: "",
    } as EnvironmentProject;
    expect(resolveProjectLabel(ref(LAPTOP, "p-x"), lookups([untitled])).name).toBe("wagerstack");
    // A project with no title or folder name is not named by its id.
    const bare = { ...untitled, workspaceRoot: "" } as EnvironmentProject;
    expect(resolveProjectLabel(ref(LAPTOP, "p-x"), lookups([bare])).name).toBeNull();
  });

  it("asks the remote source for a project it has not loaded, else knows none", () => {
    const target = ref(VPS, "p-remote");
    expect(resolveProjectLabel(target, lookups([])).name).toBeNull();
    const remote = project(VPS, "p-remote", "arbitrium-frontend");
    const resolved = resolveProjectLabel(target, lookups([], { remoteProject: () => remote }));
    expect(resolved).toEqual({ name: "arbitrium-frontend", project: remote });
  });

  it("ignores a remote answer that only knows the id", () => {
    const target = ref(VPS, "p-remote");
    const idOnly = {
      ...project(VPS, "p-remote", "p-remote"),
      workspaceRoot: "/work/p-remote",
    } as EnvironmentProject;
    expect(
      resolveProjectLabel(target, lookups([], { remoteProject: () => idOnly })).name,
    ).toBeNull();
  });

  it("prefers the loaded project over its machine's description", () => {
    const loaded = project(LAPTOP, "p-wager", "wagerstack-frontend");
    const remote = project(LAPTOP, "p-wager", "renamed-elsewhere");
    expect(
      resolveProjectLabel(
        ref(LAPTOP, "p-wager"),
        lookups([loaded], { remoteProject: () => remote }),
      ).name,
    ).toBe("wagerstack-frontend");
  });

  it("lists only the projects not loaded here", () => {
    const wager = project(LAPTOP, "p-wager", "wagerstack-frontend");
    expect(
      unloadedProjects([ref(LAPTOP, "p-wager"), ref(VPS, "p-remote")], lookups([wager])),
    ).toEqual([ref(VPS, "p-remote")]);
  });
});

describe("treeProjects", () => {
  const wager = project(LAPTOP, "p-wager", "wagerstack-frontend", "github.com/acme/wager");
  const arbitrium = project(LAPTOP, "p-arb", "arbitrium-frontend", "github.com/acme/arb");
  const arbitriumOnVps = project(VPS, "p-arb-vps", "arbitrium-frontend", "github.com/acme/arb");
  const docs = project(LAPTOP, "p-docs", "docs");

  it("is the card's own project alone when every child shares it", () => {
    const result = treeProjects({
      own: ref(LAPTOP, "p-wager"),
      children: [ref(LAPTOP, "p-wager"), ref(LAPTOP, "p-wager")],
      lookups: lookups([wager]),
      unknownLabel: UNKNOWN,
    });
    expect(result.map((p) => p.name)).toEqual(["wagerstack-frontend"]);
    expect(result[0]!.project).toBe(wager);
    expect(treeProjectNames(result, false)).toBe("wagerstack-frontend");
    expect(treeProjectNames(result, true)).toBe("wagerstack-frontend");
  });

  it("lists the own project first, then others by how many children each holds", () => {
    const result = treeProjects({
      own: ref(LAPTOP, "p-wager"),
      children: [
        ref(LAPTOP, "p-docs"),
        ref(LAPTOP, "p-arb"),
        ref(LAPTOP, "p-arb"),
        ref(LAPTOP, "p-arb"),
      ],
      lookups: lookups([wager, arbitrium, docs]),
      unknownLabel: UNKNOWN,
    });
    expect(result.map((p) => [p.name, p.threads])).toEqual([
      ["wagerstack-frontend", 0],
      ["arbitrium-frontend", 3],
      ["docs", 1],
    ]);
    expect(treeProjectNames(result, false)).toBe("wagerstack-frontend + arbitrium-frontend +1");
    expect(treeProjectNames(result, true)).toBe("wagerstack-frontend +2");
  });

  it("keeps the own project first even when it holds no children", () => {
    const result = treeProjects({
      own: ref(LAPTOP, "p-wager"),
      children: Array.from({ length: 6 }, () => ref(LAPTOP, "p-arb")),
      lookups: lookups([wager, arbitrium]),
      unknownLabel: UNKNOWN,
    });
    expect(treeProjectNames(result, false)).toBe("wagerstack-frontend + arbitrium-frontend");
    expect(treeProjectNames(result, true)).toBe("wagerstack-frontend +1");
  });

  it("counts one repository on two machines once and names both machines", () => {
    const result = treeProjects({
      own: ref(LAPTOP, "p-wager"),
      children: [ref(LAPTOP, "p-arb"), ref(VPS, "p-arb-vps")],
      lookups: lookups([wager, arbitrium, arbitriumOnVps]),
      unknownLabel: UNKNOWN,
    });
    expect(result.map((p) => [p.name, p.machines, p.threads])).toEqual([
      ["wagerstack-frontend", ["Laptop"], 0],
      ["arbitrium-frontend", ["Laptop", "VPS"], 2],
    ]);
    expect(treeProjectList(result)).toBe(
      "wagerstack-frontend (Laptop), arbitrium-frontend (Laptop, VPS)",
    );
  });

  it("keeps projects with no repository apart per machine", () => {
    const local = project(LAPTOP, "p-notes", "notes");
    const remote = project(VPS, "p-notes", "notes");
    const result = treeProjects({
      own: ref(LAPTOP, "p-notes"),
      children: [ref(VPS, "p-notes")],
      lookups: lookups([local, remote]),
      unknownLabel: UNKNOWN,
    });
    expect(result.map((p) => p.machines)).toEqual([["Laptop"], ["VPS"]]);
  });

  it("names a project on another machine it cannot resolve 'Unknown project', never its id", () => {
    const result = treeProjects({
      own: ref(LAPTOP, "p-wager"),
      children: [ref(VPS, "p-unloaded")],
      lookups: lookups([wager]),
      unknownLabel: UNKNOWN,
    });
    expect(result[1]).toMatchObject({ name: UNKNOWN, known: false, project: null });
    expect(treeProjectList(result)).not.toContain("p-unloaded");
    expect(treeProjectNames(result, false)).toBe("wagerstack-frontend + Unknown project");
  });

  it("uses the remote source for a project another machine holds", () => {
    const remote = project(VPS, "p-unloaded", "arbitrium-frontend", "github.com/acme/arb");
    const result = treeProjects({
      own: ref(LAPTOP, "p-wager"),
      children: [ref(VPS, "p-unloaded")],
      lookups: lookups([wager], {
        remoteProject: (target) => (target.projectId === "p-unloaded" ? remote : null),
      }),
      unknownLabel: UNKNOWN,
    });
    expect(result[1]).toMatchObject({ name: "arbitrium-frontend", known: true, project: remote });
  });

  it("counts a remote project once with a loaded copy of its repository", () => {
    const remote = project(VPS, "p-unloaded", "arbitrium-frontend", "github.com/acme/arb");
    const result = treeProjects({
      own: ref(LAPTOP, "p-arb"),
      children: [ref(VPS, "p-unloaded"), ref(LAPTOP, "p-arb")],
      lookups: lookups([arbitrium], { remoteProject: () => remote }),
      unknownLabel: UNKNOWN,
    });
    expect(result.map((p) => [p.name, p.machines, p.threads])).toEqual([
      ["arbitrium-frontend", ["Laptop", "VPS"], 2],
    ]);
  });

  it("joins an unknown copy to the loaded copy of its repository once its machine names it", () => {
    const input = {
      own: ref(LAPTOP, "p-arb"),
      children: [ref(VPS, "p-unloaded")],
      unknownLabel: UNKNOWN,
    };
    const before = treeProjects({ ...input, lookups: lookups([arbitrium]) });
    expect(before.map((p) => [p.name, p.known])).toEqual([
      ["arbitrium-frontend", true],
      [UNKNOWN, false],
    ]);
    const remote = project(VPS, "p-unloaded", "arb-checkout", "github.com/acme/arb");
    const after = treeProjects({
      ...input,
      lookups: lookups([arbitrium], { remoteProject: () => remote }),
    });
    expect(after.map((p) => [p.name, p.machines, p.threads])).toEqual([
      ["arbitrium-frontend", ["Laptop", "VPS"], 1],
    ]);
  });

  it("shows names trimmed", () => {
    const padded = project(VPS, "p-padded", "  notes  ");
    const result = treeProjects({
      own: ref(LAPTOP, "p-wager"),
      children: [ref(VPS, "p-padded")],
      lookups: lookups([wager], { remoteProject: () => padded }),
      unknownLabel: UNKNOWN,
    });
    expect(treeProjectNames(result, false)).toBe("wagerstack-frontend + notes");
  });

  it("names a card whose own project is not loaded rather than leaving it blank", () => {
    const result = treeProjects({
      own: ref(VPS, "p-unloaded"),
      children: [],
      lookups: lookups([]),
      unknownLabel: UNKNOWN,
    });
    expect(result.map((p) => p.name)).toEqual([UNKNOWN]);
  });
});
