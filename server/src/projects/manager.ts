import fs from "node:fs";
import path from "node:path";
import type { ProjectSummary } from "../network/protocol.js";

export interface ResolvedProject {
  summary: ProjectSummary;
  absolutePath: string;
}

/**
 * Lists and resolves project directories strictly under a configured root.
 * The phone only sends a single path segment ("project id"), never an absolute
 * filesystem path or a shell command.
 */
export class ProjectManager {
  private readonly root: string;
  private readonly realRoot: string;

  constructor(root: string, realRoot: string) {
    this.root = root;
    this.realRoot = realRoot;
  }

  list(): ProjectSummary[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true });
    } catch (error) {
      throw new Error(`Unable to read PROJECT_ROOT: ${(error as Error).message}`);
    }

    const projects: ProjectSummary[] = [];

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

      const candidate = path.join(this.root, entry.name);
      let realPath: string;
      try {
        realPath = fs.realpathSync(candidate);
      } catch {
        continue;
      }

      if (!this.isInsideRoot(realPath)) continue;

      let stats: fs.Stats;
      try {
        stats = fs.statSync(realPath);
      } catch {
        continue;
      }
      if (!stats.isDirectory()) continue;

      projects.push({
        id: entry.name,
        name: entry.name,
        isGit: fs.existsSync(path.join(realPath, ".git")),
        modifiedAt: Math.round(stats.mtimeMs),
      });
    }

    return projects.sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  resolve(projectId: string): ResolvedProject {
    const id = projectId.trim();
    if (
      !id ||
      id === "." ||
      id === ".." ||
      id.startsWith(".") ||
      id.includes("/") ||
      id.includes("\\") ||
      id.includes("\0") ||
      id.length > 255
    ) {
      throw new ProjectAccessError("Invalid project id");
    }

    const candidate = path.join(this.root, id);
    let realPath: string;
    try {
      realPath = fs.realpathSync(candidate);
    } catch {
      throw new ProjectAccessError("Project does not exist");
    }

    if (!this.isInsideRoot(realPath)) {
      throw new ProjectAccessError("Project resolves outside PROJECT_ROOT");
    }

    const stats = fs.statSync(realPath);
    if (!stats.isDirectory()) {
      throw new ProjectAccessError("Project is not a directory");
    }

    return {
      summary: {
        id,
        name: id,
        isGit: fs.existsSync(path.join(realPath, ".git")),
        modifiedAt: Math.round(stats.mtimeMs),
      },
      absolutePath: realPath,
    };
  }

  get rootPath(): string {
    return this.root;
  }

  private isInsideRoot(candidate: string): boolean {
    const relative = path.relative(this.realRoot, candidate);
    return (
      relative.length > 0 &&
      !relative.startsWith("..") &&
      !path.isAbsolute(relative)
    );
  }
}

export class ProjectAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectAccessError";
  }
}
