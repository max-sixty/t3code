import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentLeafPagesAtom,
  findExistingLeafTab,
  type ThreadLeafSummary,
} from "@t3tools/client-runtime/state/leaf-pages";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadLeafPage } from "@t3tools/contracts/preview";
import { isLoopbackHost } from "@t3tools/shared/preview";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";
import type { MouseEvent } from "react";

import {
  resolveDiscoveredServerUrl,
  resolveExternalServerUrl,
  resolveReachableExternalServerUrl,
  tunnelsEnvironmentLoopback,
} from "../browser/browserTargetResolver";
import type { BrowserSettingsReadError, OpenPreviewMutation } from "../browser/openFileInPreview";
import { previewRuntimeFor } from "../browser/previewRuntime";
import { recordVisitForThread } from "../browserHistoryStore";
import { openPreviewSession } from "../components/preview/openPreviewSession";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { readLocalApi } from "../localApi";
import { readThreadPreviewState, setActivePreviewTab } from "../previewStateStore";
import { startPanelOpen, useRightPanelStore } from "../rightPanelStore";
import { readEnvironment } from "./environments";
import { canForwardPorts, forwardedUrl, forwardPort, useForwardLocality } from "./portForwards";
import { environmentSummaries, useEnvironmentPresentation } from "./presentation";
import { previewEnvironment } from "./preview";
import { serverEnvironment } from "./server";
import { useEnvironmentScope } from "./session";
import { useAtomCommand } from "./use-atom-command";

export const environmentLeafPagesAtom = createEnvironmentLeafPagesAtom({
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  supportsLeafPages: (environmentId, get) =>
    get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities.leafPages ===
    true,
  leafPages: previewEnvironment.leafPages,
  label: "web-environment-leaf-pages",
});

/** True while this environment's server has a discovered `leaf` binary. */
export function useEnvironmentLeafAvailable(environmentId: EnvironmentId): boolean {
  return useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.leafAvailable === true,
  );
}

/** Selects only this thread's summary so unrelated thread rows never re-render. */
export function useThreadLeafSummary(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ThreadLeafSummary | null {
  return useAtomValue(
    environmentLeafPagesAtom,
    (byEnvironment) => byEnvironment.get(environmentId)?.get(threadId) ?? null,
  );
}

/** Opens a held Leaf page in the thread's built-in browser panel, reusing an existing tab if open. */
async function openLeafPageInPreview<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly page: ThreadLeafPage;
  readonly openPreview: OpenPreviewMutation<E>;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  const resolvedUrl =
    previewRuntimeFor(input.threadRef.environmentId) === "server"
      ? input.page.url
      : resolveDiscoveredServerUrl(input.threadRef.environmentId, input.page.url);
  const previewState = readThreadPreviewState(input.threadRef);
  const existing = findExistingLeafTab(
    Object.values(previewState.sessions),
    [resolvedUrl, input.page.url],
    previewState.closingTabIds,
  );
  if (existing !== undefined) {
    setActivePreviewTab(input.threadRef, existing.tabId);
    useRightPanelStore.getState().openBrowser(input.threadRef, existing.tabId);
    return AsyncResult.success(undefined);
  }
  const openPanel = startPanelOpen();
  const result = await openPreviewSession({
    openPreview: input.openPreview,
    threadRef: input.threadRef,
    url: resolvedUrl,
  });
  return mapAtomCommandResult(result, (snapshot) => {
    recordVisitForThread(input.threadRef, input.page.url);
    openPanel(() => useRightPanelStore.getState().openBrowser(input.threadRef, snapshot.tabId));
  });
}

const parseLoopbackPort = (rawUrl: string): number | null => {
  try {
    const parsed = new URL(rawUrl);
    if (!isLoopbackHost(parsed.hostname)) return null;
    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
};

/**
 * Shared click/aux-click handler for opening a Leaf page in T3's browser panel or safely in the
 * system browser (forwarding or refusing remote loopback URLs rather than leaking tokens locally).
 */
export function useOpenLeafPage(
  threadRef: ScopedThreadRef,
  options?: { readonly onBeforeOpen?: () => void },
) {
  const gt = useGT();
  const m = useMessages();
  const canOpen = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const locality = useForwardLocality(threadRef.environmentId);
  const { presentation } = useEnvironmentPresentation(threadRef.environmentId);
  const forwardable =
    presentation?.connection.phase === "connected" && canForwardPorts(presentation);

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      }),
    );
  };

  const openPage = async (page: ThreadLeafPage, event: MouseEvent<HTMLElement>) => {
    if (event.button > 1) return;
    if (event.metaKey || event.ctrlKey || event.button === 1) {
      event.preventDefault();
      event.stopPropagation();
      const loopbackPort = parseLoopbackPort(page.url);
      const env = readEnvironment(threadRef.environmentId);
      const isRemote = env != null && locality !== "local";
      const forwarding = loopbackPort !== null && forwardable && isRemote;
      let url: string | null;
      if (forwarding) {
        url = await forwardPort(threadRef.environmentId, loopbackPort, m).then(
          (forward) => forwardedUrl(forward, page.url),
          (error: unknown) => {
            reportFailure(gt`Could not forward port ${{ port: loopbackPort }}`, error);
            return null;
          },
        );
      } else if (isRemote) {
        try {
          url = tunnelsEnvironmentLoopback(env.entry.target)
            ? resolveExternalServerUrl(threadRef.environmentId, page.url)
            : resolveReachableExternalServerUrl(threadRef.environmentId, page.url);
        } catch (error: unknown) {
          reportFailure(gt`Unable to open in browser`, error);
          return;
        }
        if (loopbackPort !== null && isLoopbackHost(new URL(url).hostname)) {
          reportFailure(
            gt`Unable to open in browser`,
            new Error(
              gt`localhost:${{ port: loopbackPort }} runs on another machine, and port forwarding isn't available for it right now.`,
            ),
          );
          return;
        }
      } else {
        url = resolveExternalServerUrl(threadRef.environmentId, page.url);
      }
      if (url === null) return;
      await readLocalApi()
        ?.shell.openExternal(url)
        .catch((error: unknown) => reportFailure(gt`Unable to open in browser`, error));
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    options?.onBeforeOpen?.();
    if (!canOpen) return;
    const result = await openLeafPageInPreview({ threadRef, page, openPreview });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Unable to open Leaf page`, squashAtomCommandFailure(result));
    }
  };

  return { canOpen, openPage };
}
