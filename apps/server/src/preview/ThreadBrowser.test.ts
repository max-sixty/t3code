import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { CLIENT_SETTINGS_FILE_NAME } from "@t3tools/shared/clientSettingsFile";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as PreviewManager from "./Manager.ts";
import * as ThreadBrowser from "./ThreadBrowser.ts";

const layerFor = (mode: ServerConfig.RuntimeMode) =>
  ThreadBrowser.layer.pipe(
    Layer.provideMerge(PreviewManager.layer),
    Layer.provideMerge(
      Layer.effect(
        ServerConfig.ServerConfig,
        ServerConfig.ServerConfig.useSync((config) => ({ ...config, mode })),
      ).pipe(
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-browser-" })),
      ),
    ),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );

it.effect.each([
  { label: "a standalone server", mode: "web", settings: undefined, target: "app" },
  { label: "the desktop app by default", mode: "desktop", settings: undefined, target: "system" },
  {
    label: "the desktop app set to open links in the app",
    mode: "desktop",
    settings: { settings: { browserLinkTarget: "app" } },
    target: "app",
  },
] as const)("opens a shown server tab no agent controls for $label", ({ mode, settings, target }) =>
  Effect.gen(function* () {
    const threadBrowser = yield* ThreadBrowser.ThreadBrowser;
    const previews = yield* PreviewManager.PreviewManager;
    const config = yield* ServerConfig.ServerConfig;
    const url = "https://github.com/login/device";
    if (settings !== undefined) {
      yield* FileSystem.FileSystem.use((fs) =>
        fs.writeFileString(
          `${config.stateDir}/${CLIENT_SETTINGS_FILE_NAME}`,
          JSON.stringify(settings),
        ),
      );
    }

    expect(yield* threadBrowser.open({ threadId: ThreadId.make("thread-1"), url })).toBe(target);
    const { sessions } = yield* previews.list({ threadId: ThreadId.make("thread-1") });
    if (target === "system") return expect(sessions).toEqual([]);
    expect(sessions).toHaveLength(1);
    // An automation owner would show the tab as held by an agent and isolate its cookies.
    expect(sessions[0]).not.toHaveProperty("automationOwner");
    expect(sessions[0]).toMatchObject({ runtime: "server", reveal: true });
    expect(sessions[0]?.navStatus).toMatchObject({ _tag: "Loading", url });
  }).pipe(Effect.provide(layerFor(mode))),
);

it.effect(
  "target='app' opens in desktop app regardless of browserLinkTarget and reuse reveals existing tab",
  () =>
    Effect.gen(function* () {
      const threadBrowser = yield* ThreadBrowser.ThreadBrowser;
      const previews = yield* PreviewManager.PreviewManager;
      const threadId = ThreadId.make("thread-leaf");
      const url = "http://127.0.0.1:41234/?t=secret";

      expect(yield* threadBrowser.open({ threadId, url, target: "app", reuse: true })).toBe("app");
      const afterFirst = yield* previews.list({ threadId });
      expect(afterFirst.sessions).toHaveLength(1);
      const first = afterFirst.sessions[0]!;
      expect(first.revealRequest?.force).toBe(true);

      // Re-opening the same page (even with a different fragment) reuses and re-reveals the tab.
      expect(
        yield* threadBrowser.open({
          threadId,
          url: `${url}#section-2`,
          target: "app",
          reuse: true,
        }),
      ).toBe("app");
      const afterSecond = yield* previews.list({ threadId });
      expect(afterSecond.sessions).toHaveLength(1);
      expect(afterSecond.sessions[0]?.tabId).toBe(first.tabId);
      expect(afterSecond.sessions[0]?.revealRequest?.id).not.toBe(first.revealRequest?.id);

      // A failed tab is not reused; opening again replaces it with a fresh loading tab.
      yield* previews.reportStatus({
        threadId,
        tabId: first.tabId,
        serverControlled: true,
        navStatus: {
          _tag: "LoadFailed",
          url,
          title: "",
          code: -102,
          description: "ERR_CONNECTION_REFUSED",
        },
        canGoBack: false,
        canGoForward: false,
      });
      expect(yield* threadBrowser.open({ threadId, url, target: "app", reuse: true })).toBe("app");
      const afterFailed = yield* previews.list({ threadId });
      expect(afterFailed.sessions).toHaveLength(2);
    }).pipe(Effect.provide(layerFor("desktop"))),
);
