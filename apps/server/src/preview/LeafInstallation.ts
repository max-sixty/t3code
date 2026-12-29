import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { expandHomePath } from "../os-jank.ts";

const RESOLVE_CACHE_TTL = Duration.seconds(10);

interface LeafInstallationInfo {
  readonly binPath: string;
  readonly binDir: string;
  readonly skillPath: string | null;
}

const ClaudeInstalledPluginsSchema = Schema.fromJsonString(
  Schema.Struct({
    plugins: Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Array(
          Schema.Struct({
            installPath: Schema.optionalKey(Schema.String),
            lastUpdated: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    ),
  }),
);
const decodeClaudeInstalledPlugins = Schema.decodeUnknownOption(ClaudeInstalledPluginsSchema);

export class LeafInstallation extends Context.Service<
  LeafInstallation,
  {
    readonly resolve: Effect.Effect<LeafInstallationInfo | null>;
  }
>()("t3/preview/LeafInstallation") {}

const parsedTimestamp = (value: string | undefined): number => {
  if (value === undefined) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;

  // Leaf's launcher explicitly refuses native Windows (macOS, Linux, and WSL only).
  if (platform === "win32") {
    return LeafInstallation.of({ resolve: Effect.succeed(null) });
  }

  const isExistingFile = (filePath: string): Effect.Effect<boolean> =>
    fs.stat(filePath).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );

  const findSkillPath = Effect.fnUntraced(function* (
    candidatePath: string,
    realBinPath: string,
  ): Effect.fn.Return<string | null> {
    const roots = [
      pathService.dirname(pathService.dirname(candidatePath)),
      pathService.dirname(pathService.dirname(realBinPath)),
    ];
    const seen = new Set<string>();
    for (const root of roots) {
      const skillPath = pathService.join(root, "skills", "leaf", "SKILL.md");
      if (seen.has(skillPath)) continue;
      seen.add(skillPath);
      if (yield* isExistingFile(skillPath)) {
        return skillPath;
      }
    }
    return null;
  });

  const inspectExecutable = Effect.fnUntraced(function* (
    resolvedPath: string,
  ): Effect.fn.Return<LeafInstallationInfo | null> {
    const verified = yield* resolveCommandPath(resolvedPath, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(Path.Path, pathService),
    );
    if (verified === null) return null;
    const realBinPath = yield* fs.realPath(verified).pipe(Effect.orElseSucceed(() => verified));
    const skillPath = yield* findSkillPath(verified, realBinPath);
    return {
      binPath: verified,
      binDir: pathService.dirname(verified),
      skillPath,
    };
  });

  const claudePluginCandidates = Effect.gen(function* () {
    const configDirs: Array<string> = [];
    const envConfigDir = env.CLAUDE_CONFIG_DIR?.trim();
    if (envConfigDir) {
      configDirs.push(pathService.resolve(envConfigDir));
    }
    const defaultClaudeDir = pathService.join(homeDir, ".claude");
    if (!configDirs.includes(defaultClaudeDir)) {
      configDirs.push(defaultClaudeDir);
    }

    const candidates: Array<string> = [];
    for (const configDir of configDirs) {
      const registryPath = pathService.join(configDir, "plugins", "installed_plugins.json");
      const raw = yield* fs.readFileString(registryPath).pipe(Effect.orElseSucceed(() => null));
      if (raw === null) continue;
      const decoded = decodeClaudeInstalledPlugins(raw);
      if (decoded._tag !== "Some" || decoded.value.plugins === undefined) continue;
      const plugins = decoded.value.plugins;
      const keys = Object.keys(plugins)
        .filter((key) => key === "leaf@leaf" || key === "leaf" || key.startsWith("leaf@"))
        .toSorted((a, b) => (a === "leaf@leaf" ? -1 : b === "leaf@leaf" ? 1 : a.localeCompare(b)));
      for (const key of keys) {
        const entries = [...(plugins[key] ?? [])].toSorted(
          (a, b) => parsedTimestamp(b.lastUpdated) - parsedTimestamp(a.lastUpdated),
        );
        for (const entry of entries) {
          const installPath = entry.installPath?.trim();
          if (!installPath) continue;
          candidates.push(pathService.join(installPath, "bin", "leaf"));
        }
      }
    }
    return candidates;
  });

  const resolveUncached: Effect.Effect<LeafInstallationInfo | null> = Effect.gen(function* () {
    const seen = new Set<string>();
    const tryPath = Effect.fnUntraced(function* (
      candidate: string,
    ): Effect.fn.Return<LeafInstallationInfo | null> {
      const trimmed = candidate.trim();
      if (trimmed.length === 0) return null;
      const resolved = pathService.resolve(trimmed);
      if (seen.has(resolved)) return null;
      seen.add(resolved);
      return yield* inspectExecutable(resolved);
    });

    // 1. Explicit LEAF_BIN override.
    const leafBin = env.LEAF_BIN?.trim();
    if (leafBin) {
      const expanded = yield* expandHomePath(leafBin).pipe(
        Effect.provideService(HostProcess.HomeDirectory, homeDir),
        Effect.provideService(Path.Path, pathService),
      );
      const found = yield* tryPath(expanded);
      if (found !== null) return found;
    }

    // 2. Existing PATH entries (uses shared X_OK resolution).
    const onPath = yield* resolveCommandPath("leaf", { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(Path.Path, pathService),
    );
    if (onPath !== null) {
      const found = yield* tryPath(onPath);
      if (found !== null) return found;
    }

    // 3. Claude Code plugin cache (~/.claude/plugins/installed_plugins.json).
    for (const candidate of yield* claudePluginCandidates) {
      const found = yield* tryPath(candidate);
      if (found !== null) return found;
    }

    // 4. Codex, Antigravity, Pi, and ~/.local/bin install locations from Leaf's installers.
    const codexHome = env.CODEX_HOME?.trim() ? pathService.resolve(env.CODEX_HOME.trim()) : null;
    const geminiHome = env.GEMINI_HOME?.trim() ? pathService.resolve(env.GEMINI_HOME.trim()) : null;
    const fallbackPaths = [
      ...(codexHome ? [pathService.join(codexHome, "leaf", "bin", "leaf")] : []),
      pathService.join(homeDir, ".codex", "leaf", "bin", "leaf"),
      ...(geminiHome
        ? [pathService.join(geminiHome, "config", "plugins", "leaf", "bin", "leaf")]
        : []),
      pathService.join(homeDir, ".gemini", "config", "plugins", "leaf", "bin", "leaf"),
      pathService.join(
        homeDir,
        ".pi",
        "agent",
        "git",
        "github.com",
        "max-sixty",
        "leaf",
        "bin",
        "leaf",
      ),
      pathService.join(homeDir, ".local", "bin", "leaf"),
    ];
    for (const candidate of fallbackPaths) {
      const found = yield* tryPath(candidate);
      if (found !== null) return found;
    }

    return null;
  }).pipe(Effect.withSpan("LeafInstallation.resolve"));

  const resolve = yield* Effect.cachedWithTTL(resolveUncached, RESOLVE_CACHE_TTL);

  return LeafInstallation.of({ resolve });
});

export const layer = Layer.effect(LeafInstallation, make);
