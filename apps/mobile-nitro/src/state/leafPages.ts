import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentLeafPagesAtom,
  type ThreadLeafSummary,
} from "@t3tools/client-runtime/state/leaf-pages";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { previewEnvironment } from "./preview.ts";
import { serverEnvironment } from "./server.ts";
import { connectedEnvironmentIdsAtom } from "./threadList.ts";

const EMPTY_LEAF_PAGES_ATOM = Atom.make<
  ReadonlyMap<EnvironmentId, ReadonlyMap<ThreadId, ThreadLeafSummary>>
>(new Map());

export const environmentLeafPagesAtom = createEnvironmentLeafPagesAtom({
  connectedEnvironmentIdsAtom,
  supportsLeafPages: (environmentId, get) =>
    get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities.leafPages ===
    true,
  leafPages: previewEnvironment.leafPages,
  label: "nitro-environment-leaf-pages",
});

/** True while this environment's server has a discovered `leaf` binary. */
export function useEnvironmentLeafAvailable(environmentId: EnvironmentId): boolean {
  return useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.leafAvailable === true,
  );
}

/** Live held Leaf pages for one thread, or null when none are running. */
export function useThreadLeafSummary(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  enabled = true,
): ThreadLeafSummary | null {
  return useAtomValue(enabled ? environmentLeafPagesAtom : EMPTY_LEAF_PAGES_ATOM, (byEnv) =>
    enabled ? (byEnv.get(environmentId)?.get(threadId) ?? null) : null,
  );
}
