import type { ProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { vendorCliInstallDirectories } from "@t3tools/shared/vendorCliInstall";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import { expandHomeVariable } from "./pathExpansion.ts";

/**
 * Extra CLI bin directories appended after PATH's own entries when spawning providers and
 * integrated terminals (for example, a discovered Leaf installation outside the login PATH).
 * Never shadows existing PATH entries and leaves PATH-less environment overlays untouched.
 */
export const ExtraCliBinDirectories = Context.Reference<Effect.Effect<ReadonlyArray<string>>>(
  "@t3tools/provider-core/server/ExtraCliBinDirectories",
  { defaultValue: () => Effect.succeed([]) },
);

function appendPathDirectories(
  env: NodeJS.ProcessEnv,
  directories: ReadonlyArray<string>,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  if (directories.length === 0) return env;
  const windows = platform === "win32";
  const key = windows
    ? Object.keys(env).findLast((name) => name.toUpperCase() === "PATH")
    : "PATH" in env
      ? "PATH"
      : undefined;
  const current = key === undefined ? undefined : env[key];
  if (key === undefined || current === undefined) return env;
  const delimiter = windows ? ";" : ":";
  const normalize = (entry: string) => {
    const trimmed = entry.replace(/[\\/]+$/u, "");
    return windows ? trimmed.toLowerCase() : trimmed;
  };
  const present = new Set(current.split(delimiter).map(normalize));
  const missing: Array<string> = [];
  for (const directory of directories) {
    const normalized = normalize(directory);
    if (normalized.length === 0 || present.has(normalized)) continue;
    present.add(normalized);
    missing.push(directory);
  }
  if (missing.length === 0) return env;
  return { ...env, [key]: [current, ...missing].join(delimiter) };
}

/**
 * Appends the vendor CLI install folders after PATH's own entries, so a CLI T3 Code just installed
 * resolves by name without a restart and never shadows the user's copy. A PATH-less env stays so.
 * Only for envs that run those CLIs. `installEnv` locates the folders when `env` is an overlay.
 */
export const withVendorCliInstallPath = Effect.fnUntraced(function* (
  env: NodeJS.ProcessEnv,
  installEnv: NodeJS.ProcessEnv = env,
) {
  const platform = yield* HostProcess.Platform;
  return appendPathDirectories(
    env,
    vendorCliInstallDirectories({
      platform,
      home: yield* HostProcess.HomeDirectory,
      env: installEnv,
    }),
    platform,
  );
});

/**
 * Appends `ExtraCliBinDirectories` after PATH's own entries without shadowing user entries or
 * modifying PATH-less env overlays.
 */
export const withExtraCliBinPath = Effect.fnUntraced(function* (env: NodeJS.ProcessEnv) {
  const extraDirectories = yield* yield* ExtraCliBinDirectories;
  if (extraDirectories.length === 0) return env;
  return appendPathDirectories(env, extraDirectories, yield* HostProcess.Platform);
});

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const hostEnv = stripAppImageRuntimeEnv(baseEnv);
  if (!environment || environment.length === 0) {
    return yield* withExtraCliBinPath(hostEnv);
  }

  const home = yield* HostProcess.HomeDirectory;
  const windows = (yield* HostProcess.Platform) === "win32";
  const next: NodeJS.ProcessEnv = { ...hostEnv };
  for (const variable of environment) {
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    // An unresolved secret reference carries no value (the registry resolves it for the
    // provider), and an inherited value of the same name must not stand in for it.
    if (typeof variable.value !== "string") delete next[name];
    else next[name] = expandHomeVariable(name, variable.value, home);
  }
  return yield* withExtraCliBinPath(next);
});
