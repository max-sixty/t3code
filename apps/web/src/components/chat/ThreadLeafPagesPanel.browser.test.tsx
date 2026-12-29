import { RegistryContext } from "@effect/atom-react";
import type { ThreadLeafSummary } from "@t3tools/client-runtime/state/leaf-pages";
import { AuthPreviewOperateScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewSessionSnapshot, ThreadLeafPage } from "@t3tools/contracts/preview";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  applyPreviewServerSnapshot,
  readThreadPreviewState,
  resetPreviewStateForTests,
} from "../../previewStateStore";
import { selectActiveRightPanel, useRightPanelStore } from "../../rightPanelStore";
import { environmentLeafPagesAtom } from "../../state/leafPages";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { SidebarThreadLeafBadge } from "../sidebar/SidebarThreadLeafBadge";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { ThreadLeafIndicator } from "./ThreadLeafPagesIndicator";
import { ThreadLeafPagesPanel } from "./ThreadLeafPagesPanel";

const ENV_ID = EnvironmentId.make("env-leaf");
const THREAD_ID = ThreadId.make("thread-leaf");
const THREAD_REF = { environmentId: ENV_ID, threadId: THREAD_ID } as const;

const AUTHORIZED_SESSION: AuthSessionState = {
  authenticated: true,
  scopes: [AuthPreviewOperateScope],
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "t3_session",
  },
};

const samplePage = (overrides?: Partial<ThreadLeafPage>): ThreadLeafPage => ({
  pageKey: "leaf-plan",
  threadId: THREAD_ID,
  title: "Migration Plan",
  url: "http://127.0.0.1:43210/",
  questionCount: 2,
  unreadCount: 1,
  firstQuestionTitle: "Choose storage backend",
  ...overrides,
});

const summaryOf = (...pages: ReadonlyArray<ThreadLeafPage>): ThreadLeafSummary => ({
  pages,
  pageCount: pages.length,
  questionCount: pages.reduce((sum, entry) => sum + entry.questionCount, 0),
  unreadCount: pages.reduce((sum, entry) => sum + entry.unreadCount, 0),
  primaryPage: pages[0]!,
});

const existingTabFor = (url: string, tabId = "tab-leaf-1"): PreviewSessionSnapshot => ({
  tabId,
  threadId: THREAD_ID,
  runtime: "server",
  navStatus: { _tag: "Success", url, title: "Migration Plan" },
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
});

function makeFixture(
  pages: ReadonlyArray<ThreadLeafPage>,
  options: { readonly leafAvailable?: boolean } = {},
) {
  const byEnv = new Map<EnvironmentId, ReadonlyMap<ThreadId, ThreadLeafSummary>>(
    pages.length === 0 ? [] : [[ENV_ID, new Map([[THREAD_ID, summaryOf(...pages)]])]],
  );
  const registry = AtomRegistry.make({
    initialValues: [
      [environmentLeafPagesAtom, byEnv],
      [environmentSession.sessionStateAtom(ENV_ID), AsyncResult.success(AUTHORIZED_SESSION)],
      ...(options.leafAvailable === undefined
        ? []
        : [
            [
              serverEnvironment.configValueAtom(ENV_ID),
              {
                environment: {
                  platform: { os: "darwin", arch: "arm64" },
                  capabilities: { leafAvailable: options.leafAvailable },
                },
              } as never,
            ] as const,
          ]),
    ],
  });
  const previousRightPanelState = useRightPanelStore.getState();
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  resetPreviewStateForTests();
  const openExternal = vi.fn(async (_url: string) => true);
  const previousBridge = window.desktopBridge;
  window.desktopBridge = {
    ...previousBridge,
    openExternal,
  } as NonNullable<typeof window.desktopBridge>;
  return {
    registry,
    openExternal,
    [Symbol.dispose]() {
      if (previousBridge === undefined) {
        delete window.desktopBridge;
      } else {
        window.desktopBridge = previousBridge;
      }
      resetPreviewStateForTests();
      useRightPanelStore.setState(previousRightPanelState);
      registry.dispose();
    },
  };
}

describe("Thread Leaf UI", () => {
  it("renders nothing when the thread holds no Leaf pages", async () => {
    using fixture = makeFixture([]);
    await using screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <ThreadLeafPagesPanel environmentId={ENV_ID} threadId={THREAD_ID} />
        <ThreadLeafIndicator threadRef={THREAD_REF} />
        <SidebarThreadLeafBadge
          environmentId={ENV_ID}
          threadId={THREAD_ID}
          isRouteThread
          onThreadActivate={() => undefined}
        />
      </RegistryContext.Provider>,
    );
    expect(screen.container.textContent).toBe("");
  });

  it("shows held Leaf pages in Thread Details and opens in-app or externally on modifier click", async () => {
    const entry = samplePage();
    using fixture = makeFixture([entry]);
    applyPreviewServerSnapshot(THREAD_REF, existingTabFor(entry.url, "tab-leaf-1"));

    await using _screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <ThreadLeafPagesPanel environmentId={ENV_ID} threadId={THREAD_ID} />
      </RegistryContext.Provider>,
    );

    await expect.element(page.getByText("Migration Plan")).toBeVisible();
    await expect.element(page.getByText(/2 questions/)).toBeVisible();

    await page.getByText("Migration Plan").click();
    await vi.waitFor(() => {
      expect(readThreadPreviewState(THREAD_REF).activeTabId).toBe("tab-leaf-1");
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, THREAD_REF)).toBe(
        "preview",
      );
    });

    await page.getByText("Migration Plan").click({ modifiers: ["ControlOrMeta"] });
    await vi.waitFor(() =>
      expect(fixture.openExternal).toHaveBeenCalledWith("http://127.0.0.1:43210/"),
    );
  });

  it("shows the sidebar badge question count, activates the thread, and opens the browser panel", async () => {
    const entry = samplePage();
    using fixture = makeFixture([entry]);
    applyPreviewServerSnapshot(THREAD_REF, existingTabFor(entry.url, "tab-leaf-sidebar"));
    const onThreadActivate = vi.fn();

    await using _screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <SidebarThreadLeafBadge
          environmentId={ENV_ID}
          threadId={THREAD_ID}
          isRouteThread={false}
          onThreadActivate={onThreadActivate}
        />
      </RegistryContext.Provider>,
    );

    const badge = page.getByTestId(`sidebar-leaf-badge-${THREAD_ID}`);
    await expect.element(badge).toBeVisible();
    await expect.element(badge).toHaveTextContent("2");
    await badge.click();

    expect(onThreadActivate).toHaveBeenCalledWith(THREAD_REF);
    await vi.waitFor(() => {
      expect(readThreadPreviewState(THREAD_REF).activeTabId).toBe("tab-leaf-sidebar");
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, THREAD_REF)).toBe(
        "preview",
      );
    });
  });

  it("shows the header pill with page title and open question count", async () => {
    const entry = samplePage();
    using fixture = makeFixture([entry]);
    applyPreviewServerSnapshot(THREAD_REF, existingTabFor(entry.url, "tab-leaf-header"));

    await using _screen = await render(
      <RegistryContext.Provider value={fixture.registry}>
        <ThreadLeafIndicator threadRef={THREAD_REF} />
      </RegistryContext.Provider>,
    );

    const trigger = page.getByTestId(`chat-header-leaf-${THREAD_ID}`);
    await expect.element(trigger).toBeVisible();
    await expect.element(trigger.getByText("Migration Plan")).toBeVisible();
    await expect.element(trigger.getByText("2")).toBeVisible();
    await trigger.click();

    await vi.waitFor(() => {
      expect(readThreadPreviewState(THREAD_REF).activeTabId).toBe("tab-leaf-header");
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, THREAD_REF)).toBe(
        "preview",
      );
    });
  });

  it("shows Open in Leaf on ProposedPlanCard only when leafAvailable is true and invokes handler", async () => {
    const onOpenInLeaf = vi.fn(async () => undefined);
    {
      using unavailable = makeFixture([], { leafAvailable: false });
      await using _screen = await render(
        <RegistryContext.Provider value={unavailable.registry}>
          <ProposedPlanCard
            planMarkdown={"# Rollout Plan\n\nStep 1"}
            environmentId={ENV_ID}
            threadRef={THREAD_REF}
            cwd="/repo"
            workspaceRoot="/repo"
            onOpenInLeaf={onOpenInLeaf}
          />
        </RegistryContext.Provider>,
      );
      await expect.element(page.getByText("Rollout Plan")).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Open in Leaf" }))
        .not.toBeInTheDocument();
    }

    {
      using available = makeFixture([], { leafAvailable: true });
      await using _screen = await render(
        <RegistryContext.Provider value={available.registry}>
          <ProposedPlanCard
            planMarkdown={"# Rollout Plan\n\nStep 1"}
            environmentId={ENV_ID}
            threadRef={THREAD_REF}
            cwd="/repo"
            workspaceRoot="/repo"
            onOpenInLeaf={onOpenInLeaf}
          />
        </RegistryContext.Provider>,
      );
      const button = page.getByRole("button", { name: "Open in Leaf" });
      await expect.element(button).toBeVisible();
      await button.click();
      await vi.waitFor(() => expect(onOpenInLeaf).toHaveBeenCalledTimes(1));
    }
  });
});
