import { readFileSync, statSync } from "node:fs";
import * as NodeFS from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { cloneOf, tempFolder } from "../files.fixtures.js";
import { createProjectFinder, type ProjectFileSystem } from "./projectRoots.js";
import { createProjectResolver, paseoWorktreeId, type ProjectMemory } from "./projectResolver.js";
import { decodeScanCache, encodeScanCache } from "./scanCache.js";

it("names a clone Paseo made after its repository, and any other after its folder", async () => {
  const hub = cloneOf("https://github.com/acme/token-tally-hub.git");
  const root = await tempFolder({
    ".paseo/workspaces/wks_a65b58b686ff2284/.git/config": hub,
    "my-custom-folder/.git/config": hub,
  });
  const nameOf = (folder: string) => createProjectFinder()(join(root, folder))?.name;
  expect(nameOf(".paseo/workspaces/wks_a65b58b686ff2284")).toBe("token-tally-hub");
  expect(nameOf("my-custom-folder")).toBe("my-custom-folder");
});

it.each([
  [
    "https://alice:ghp_topsecret@github.com/acme/app.git?token=abc#frag",
    "https://github.com/acme/app.git",
  ],
  ["https://ghp_onlytoken@github.com/acme/app.git", "https://github.com/acme/app.git"],
  ["ssh://git:sshpass@github.com/acme/app.git", "ssh://git@github.com/acme/app.git"],
  ["git:scppass@github.com:acme/app.git", "git@github.com:acme/app.git"],
  ["git:p@ss:word@github.com:acme/app.git", "git@github.com:acme/app.git"],
  ["git:pw@github.com:acme/@scope/my repo.git", "git@github.com:acme/@scope/my repo.git"],
])("shows the remote %s as %s", async (remote, shown) => {
  const found = createProjectFinder()(await tempFolder({ ".git/config": cloneOf(remote) }));
  expect(found?.remote).toBe(shown);
  expect(found?.key).toMatch(/^git:github\.com\/acme\/(app|%40scope\/my%20repo)$/);
});

it("takes credentials out of remotes and keys an older version saved", () => {
  const project = { name: "app", root: "/app" };
  const saved = encodeScanCache(
    new Map(),
    new Map([
      [
        "/plain",
        {
          ...project,
          key: "git:git:leakedpw@github.com:acme/app",
          remote: "https://bob:ghp_cached@github.com/acme/app.git?x=1",
        },
      ],
      [
        "/encoded",
        {
          ...project,
          key: "git:git/examplepass%40github.com%3aacme/app",
          remote: "git:examplepass@github.com:acme/app.git",
        },
      ],
    ]),
  );
  const { projects } = decodeScanCache(saved, new Map());
  expect([...projects.values()].map(({ key, remote }) => [key, remote])).toEqual([
    ["git:github.com/acme/app", "https://github.com/acme/app.git"],
    ["git:github.com/acme/app", "git@github.com:acme/app.git"],
  ]);
});

it("reads the configuration of a repository once for all folders in it", async () => {
  const root = await tempFolder();
  const repository = join(root, "repo");
  const git = join(repository, ".git");
  const looked: string[] = [];
  const missing = () => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  };
  const fs: ProjectFileSystem = {
    statSync(path) {
      looked.push(path);
      return path === git ? { isDirectory: () => true, isFile: () => false } : missing();
    },
    readFileSync(path) {
      if (path !== join(git, "config")) return missing();
      looked.push(path);
      return cloneOf("https://github.com/acme/demo.git");
    },
  };
  const find = createProjectFinder(fs, join(root, "no-ssh-config"));
  const first = find(join(repository, "packages/a/src"));
  expect(first?.key).toBe("git:github.com/acme/demo");
  expect(looked.filter((path) => path.endsWith("config"))).toHaveLength(1);
  // A sibling looks at itself and stops at the folder above it, which is known.
  looked.length = 0;
  expect(find(join(repository, "packages/a/tests"))).toEqual(first);
  expect(find(join(repository, "packages/b"))).toEqual(first);
  expect(looked).toHaveLength(2);
});

it("takes no home for a project, also one that is a worktree or was saved as a project", async () => {
  const root = await tempFolder({
    "home/my-app/.keep": "",
    "dotfiles/.git/config": cloneOf("https://github.com/example/home-dots.git"),
    "dotfiles/.git/worktrees/home/commondir": "../..\n",
  });
  const [home, dotfiles] = [join(root, "home"), join(root, "dotfiles")];
  const app = join(home, "my-app");
  await NodeFS.writeFile(join(home, ".git"), `gitdir: ${join(dotfiles, ".git/worktrees/home")}\n`);
  const saved = { key: "git:github.com/example/home-dots", name: "home-dots", remote: null };
  const memory: ProjectMemory = new Map([
    [home, { ...saved, root: dotfiles }],
    [app, { ...saved, root: home }],
  ]);
  const fs: ProjectFileSystem = { statSync, readFileSync };
  const resolver = () =>
    createProjectResolver({
      find: createProjectFinder(fs, join(root, "no-ssh-config"), home),
      fs,
      memory,
      home,
      conventions: { paseoWorktrees: [join(root, "wt")], t3Home: join(root, "t3") },
    });
  const ofApp = { key: "dir:my-app", name: "my-app", root: app };

  const first = resolver();
  first.prime([home]);
  first.remember(home);
  expect(first.resolve(home)).toBeNull();
  expect(memory.has(home)).toBe(false);
  expect(first.resolve(join(root, "wt", paseoWorktreeId(dotfiles), "feat"))).toBeNull();
  expect(first.resolve(app)).toMatchObject(ofApp);

  // As a repository of its own, home leaves the app a folder, which is remembered once deleted.
  await NodeFS.rm(join(home, ".git"));
  await NodeFS.mkdir(join(home, ".git"));
  resolver().remember(app);
  expect(memory.get(app)).toMatchObject(ofApp);
  await NodeFS.rm(app, { recursive: true });
  expect(resolver().resolve(app)).toMatchObject(ofApp);
});
