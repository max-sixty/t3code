import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as LeafInstallation from "./LeafInstallation.ts";

const makeLeafTree = Effect.fn("makeLeafTree")(function* (
  root: string,
  options: { readonly executable?: boolean; readonly withSkill?: boolean } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const binDir = path.join(root, "bin");
  const binPath = path.join(binDir, "leaf");
  yield* fs.makeDirectory(binDir, { recursive: true });
  yield* fs.writeFileString(binPath, "#!/bin/sh\nexit 0\n");
  yield* fs.chmod(binPath, options.executable === false ? 0o644 : 0o755);

  let skillPath: string | null = null;
  if (options.withSkill !== false) {
    const skillDir = path.join(root, "skills", "leaf");
    yield* fs.makeDirectory(skillDir, { recursive: true });
    skillPath = path.join(skillDir, "SKILL.md");
    yield* fs.writeFileString(skillPath, "# Leaf\n");
  }
  return { binPath, binDir, skillPath };
});

const runResolve = (input: {
  readonly homeDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
}) =>
  Effect.gen(function* () {
    const leaf = yield* LeafInstallation.LeafInstallation;
    return yield* leaf.resolve;
  }).pipe(
    Effect.provide(
      LeafInstallation.layer.pipe(
        Layer.provide(Layer.succeed(HostProcess.HomeDirectory, input.homeDir)),
        Layer.provide(Layer.succeed(HostProcess.Environment, input.env)),
        Layer.provide(Layer.succeed(HostProcess.Platform, input.platform ?? "darwin")),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

describe("LeafInstallation", () => {
  it.effect("returns null when no Leaf binary is installed or on native Windows", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-leaf-none-" });
      expect(yield* runResolve({ homeDir, env: { PATH: "" } })).toBeNull();

      // Even if a POSIX `bin/leaf` file exists on disk, native Windows cannot execute Leaf.
      yield* makeLeafTree(path.join(homeDir, ".codex", "leaf"));
      expect(yield* runResolve({ homeDir, env: { PATH: "" }, platform: "win32" })).toBeNull();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "discovers Leaf from Claude Code installed_plugins.json and orders timestamps by Date.parse",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-leaf-claude-" });
        const olderRoot = path.join(homeDir, ".claude", "plugins", "cache", "leaf", "leaf", "old");
        const newerRoot = path.join(homeDir, ".claude", "plugins", "cache", "leaf", "leaf", "new");
        yield* makeLeafTree(olderRoot);
        const newer = yield* makeLeafTree(newerRoot);

        const pluginsDir = path.join(homeDir, ".claude", "plugins");
        yield* fs.makeDirectory(pluginsDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(pluginsDir, "installed_plugins.json"),
          JSON.stringify({
            version: 2,
            plugins: {
              "leaf@leaf": [
                { installPath: path.join(homeDir, "deleted"), lastUpdated: "2026-12-30T00:00:00Z" },
                // Lexicographically larger string, but earlier instant than -08:00 timestamp below!
                { installPath: olderRoot, lastUpdated: "2026-12-29T18:00:00Z" },
                { installPath: newerRoot, lastUpdated: "2026-12-29T12:00:00-08:00" },
              ],
            },
          }),
        );

        expect(yield* runResolve({ homeDir, env: { PATH: "" } })).toEqual({
          binPath: newer.binPath,
          binDir: newer.binDir,
          skillPath: newer.skillPath,
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("prefers LEAF_BIN over PATH and resolves sibling SKILL.md through symlinks", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-leaf-symlink-" }),
      );
      const realRoot = path.join(homeDir, "real-leaf");
      const realLeaf = yield* makeLeafTree(realRoot);
      const pathDir = path.join(homeDir, "path-bin");
      yield* fs.makeDirectory(pathDir, { recursive: true });
      const symlinkPath = path.join(pathDir, "leaf");
      yield* fs.symlink(realLeaf.binPath, symlinkPath);

      const fromPath = yield* runResolve({ homeDir, env: { PATH: pathDir } });
      expect(fromPath).toEqual({
        binPath: symlinkPath,
        binDir: pathDir,
        skillPath: realLeaf.skillPath,
      });

      const overrideRoot = path.join(homeDir, "override");
      const override = yield* makeLeafTree(overrideRoot, { withSkill: false });
      const fromEnv = yield* runResolve({
        homeDir,
        env: { LEAF_BIN: "~/override/bin/leaf", PATH: pathDir },
      });
      expect(fromEnv).toEqual({
        binPath: override.binPath,
        binDir: override.binDir,
        skillPath: null,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("discovers Codex and Antigravity plugin installs and skips non-executable files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-leaf-fallbacks-" });

      // Non-executable Codex file must be skipped in favor of executable Antigravity plugin.
      yield* makeLeafTree(path.join(homeDir, ".codex", "leaf"), { executable: false });
      const agy = yield* makeLeafTree(path.join(homeDir, ".gemini", "config", "plugins", "leaf"));

      expect(yield* runResolve({ homeDir, env: { PATH: "" } })).toEqual({
        binPath: agy.binPath,
        binDir: agy.binDir,
        skillPath: agy.skillPath,
      });

      // Executable Codex install takes precedence over Antigravity plugin.
      const codex = yield* makeLeafTree(path.join(homeDir, ".codex", "leaf"));
      expect(yield* runResolve({ homeDir, env: { PATH: "" } })).toEqual({
        binPath: codex.binPath,
        binDir: codex.binDir,
        skillPath: codex.skillPath,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
