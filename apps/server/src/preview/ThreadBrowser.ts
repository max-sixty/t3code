import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewError, PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { type BrowserLinkTarget, DEFAULT_BROWSER_LINK_TARGET } from "@t3tools/contracts/settings";
import {
  CLIENT_SETTINGS_FILE_NAME,
  decodeClientSettingsJson,
} from "@t3tools/shared/clientSettingsFile";
import { samePreviewPageUrl } from "@t3tools/shared/preview";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as PreviewManager from "./Manager.ts";

const reusableSessionUrl = (session: PreviewSessionSnapshot): string | null =>
  session.navStatus._tag === "Idle" || session.navStatus._tag === "LoadFailed"
    ? null
    : session.navStatus.url;

export class ThreadBrowser extends Context.Service<
  ThreadBrowser,
  {
    /**
     * Opens `url` in a shown tab of the thread's browser and returns `"app"`. Without an explicit
     * `target`, a desktop server follows its "Open links in" setting and may return `"system"`
     * with no tab. When `reuse` is true, an existing non-failed tab already on the same page is
     * revealed instead of opening a duplicate.
     */
    readonly open: (input: {
      readonly threadId: ThreadId;
      readonly url: string;
      readonly target?: BrowserLinkTarget | undefined;
      readonly reuse?: boolean | undefined;
    }) => Effect.Effect<BrowserLinkTarget, PreviewError>;
  }
>()("t3/preview/ThreadBrowser") {}

const make = Effect.gen(function* () {
  const previews = yield* PreviewManager.PreviewManager;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // Other servers have no "Open links in" setting, and their users may be on any device.
  const linkTarget =
    config.mode === "desktop"
      ? fs.readFileString(path.join(config.stateDir, CLIENT_SETTINGS_FILE_NAME)).pipe(
          Effect.flatMap(decodeClientSettingsJson),
          Effect.map((settings) => settings.browserLinkTarget),
          Effect.orElseSucceed(() => DEFAULT_BROWSER_LINK_TARGET),
        )
      : Effect.succeed<BrowserLinkTarget>("app");

  const open: ThreadBrowser["Service"]["open"] = Effect.fn("ThreadBrowser.open")(function* (input) {
    const target = input.target ?? (yield* linkTarget);
    if (target === "system") return target;
    if (input.reuse === true) {
      const { sessions } = yield* previews.list({ threadId: input.threadId });
      const existing = sessions.findLast((session) => {
        if (session.automationOwner !== undefined) return false;
        const url = reusableSessionUrl(session);
        return url !== null && samePreviewPageUrl(url, input.url);
      });
      if (existing !== undefined) {
        yield* previews.requestReveal({
          threadId: input.threadId,
          tabId: existing.tabId,
          force: true,
        });
        return target;
      }
    }
    // A server tab with no automation owner: every client can show it, and no agent holds it.
    yield* previews.open({
      threadId: input.threadId,
      url: input.url,
      runtime: "server",
      reveal: true,
      ...(input.target === "app" ? { revealForce: true } : {}),
    });
    return target;
  });

  return ThreadBrowser.of({ open });
});

export const layer = Layer.effect(ThreadBrowser, make);
