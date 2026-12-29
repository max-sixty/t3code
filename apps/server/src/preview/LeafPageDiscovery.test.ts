import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as LeafPageDiscovery from "./LeafPageDiscovery.ts";

const makeDiscoveryLayer = (stateHome: string, reachableUrls: ReadonlySet<string>) => {
  const stubFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (reachableUrls.has(url)) {
      return new Response(null, { status: 200 });
    }
    throw new TypeError("fetch failed: ECONNREFUSED");
  };
  return LeafPageDiscovery.layer.pipe(
    Layer.provide(Layer.succeed(HostProcess.Environment, { XDG_STATE_HOME: stateHome })),
    Layer.provide(
      FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, stubFetch))),
    ),
    Layer.provide(NodeServices.layer),
  );
};

it.live(
  "filters stale, crashed, relative-path, and malformed listings, trims URLs, and streams updates",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-leaf-discovery-" });
      const stateHome = path.join(tempRoot, "state");
      const listingsDir = path.join(stateHome, "leaf", "page-listings");
      const livePageDir = path.join(tempRoot, "live-page");
      const stalePageDir = path.join(tempRoot, "stale-page");
      const crashedPageDir = path.join(tempRoot, "crashed-page");
      yield* fs.makeDirectory(listingsDir, { recursive: true });
      yield* fs.makeDirectory(livePageDir, { recursive: true });
      yield* fs.makeDirectory(stalePageDir, { recursive: true });
      yield* fs.makeDirectory(crashedPageDir, { recursive: true });

      const liveUrl = "http://127.0.0.1:41234/?t=secret";
      const crashedUrl = "http://127.0.0.1:41236/?t=dead";
      const reachable = new Set([liveUrl]);

      yield* fs.writeFileString(path.join(livePageDir, "server.lock"), "srv-live\n");
      yield* fs.writeFileString(path.join(stalePageDir, "server.lock"), "srv-other\n");
      // Simulates SIGKILL: server.lock still holds server_id, but HTTP port refuses connections.
      yield* fs.writeFileString(path.join(crashedPageDir, "server.lock"), "srv-crashed\n");

      // Valid live listing with surrounding URL whitespace (must be trimmed cleanly).
      yield* fs.writeFileString(
        path.join(listingsDir, "live-key.json"),
        JSON.stringify({
          page: livePageDir,
          server_id: "srv-live",
          url: `  ${liveUrl}  `,
          title: "Design Review",
          claim_session: "thread-1",
          questions: [{ title: "Pick storage engine" }, { title: "Confirm API" }],
          threads: { unread: 1 },
        }),
      );
      // Stale lock mismatch -> ignored.
      yield* fs.writeFileString(
        path.join(listingsDir, "stale-key.json"),
        JSON.stringify({
          page: stalePageDir,
          server_id: "srv-stale",
          url: "http://127.0.0.1:41235/",
          title: "Stale Page",
          claim_session: "thread-1",
        }),
      );
      // Crashed server (lock matches, socket dead) -> ignored.
      yield* fs.writeFileString(
        path.join(listingsDir, "crashed-key.json"),
        JSON.stringify({
          page: crashedPageDir,
          server_id: "srv-crashed",
          url: crashedUrl,
          title: "Crashed Page",
          claim_session: "thread-1",
        }),
      );
      // Relative page path -> ignored.
      yield* fs.writeFileString(
        path.join(listingsDir, "relative-key.json"),
        JSON.stringify({
          page: "relative/page",
          server_id: "srv-live",
          url: liveUrl,
          title: "Relative Page",
          claim_session: "thread-1",
        }),
      );
      // Unclaimed listing -> ignored.
      yield* fs.writeFileString(
        path.join(listingsDir, "unclaimed.json"),
        JSON.stringify({
          page: livePageDir,
          server_id: "srv-live",
          url: liveUrl,
          claim_session: null,
        }),
      );

      yield* Effect.gen(function* () {
        const discovery = yield* LeafPageDiscovery.LeafPageDiscovery;
        const queue = yield* discovery.subscribe.pipe(Stream.toQueue({ capacity: "unbounded" }));
        const first = yield* Queue.take(queue);
        expect(first).toEqual([
          {
            pageKey: "live-key",
            threadId: ThreadId.make("thread-1"),
            title: "Design Review",
            url: liveUrl,
            questionCount: 2,
            unreadCount: 1,
            firstQuestionTitle: "Pick storage engine",
          },
        ]);

        // Update the listing file; watcher picks up the change and emits the updated snapshot.
        yield* fs.writeFileString(
          path.join(listingsDir, "live-key.json"),
          JSON.stringify({
            page: livePageDir,
            server_id: "srv-live",
            url: liveUrl,
            title: "Design Review",
            claim_session: "thread-1",
            questions: [],
            threads: { unread: 0 },
          }),
        );
        const second = yield* Queue.take(queue);
        expect(second[0]?.questionCount).toBe(0);
        expect(second[0]?.firstQuestionTitle).toBeNull();
      }).pipe(Effect.provide(makeDiscoveryLayer(stateHome, reachable)));
    }).pipe(Effect.provide(NodeServices.layer)),
);
