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

const makeDiscoveryLayer = (
  stateHome: string,
  responder: (url: string) => Response | null,
  seenUrls?: Array<string>,
) => {
  const stubFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seenUrls?.push(url);
    const response = responder(url);
    if (response !== null) return response;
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
  "filters stale, crashed, port-reused, relative-path, and malformed listings without leaking ?t= tokens",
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

      const liveUrl = "http://127.0.0.1:41234/?t=secret-token";
      const crashedUrl = "http://127.0.0.1:41236/?t=dead";
      const reusedPortUrl = "http://127.0.0.1:41239/?t=should-not-leak";
      const customHostLiveUrl = "http://leaf.example.test:41237/abc/?t=custom-token";
      const customHostCrashedUrl = "http://leaf.example.test:41238/def/?t=dead";
      const ipv6OnlyCustomUrl = "http://leaf.example.test:41240/v6/?t=v6-token";

      const seenProbeUrls: Array<string> = [];
      const responder = (url: string): Response | null => {
        if (url === "http://127.0.0.1:41234/") {
          return new Response(
            JSON.stringify({ error: "open the link your agent gave you; it carries the key" }),
            { status: 401, headers: { "content-type": "application/json" } },
          );
        }
        if (url === "http://127.0.0.1:41237/abc/") {
          return new Response(null, { status: 200 });
        }
        // IPv6-only custom-host bind: 127.0.0.1 refuses, [::1] answers with Leaf 401.
        if (url === "http://[::1]:41240/v6/") {
          return new Response(
            JSON.stringify({ error: "open the link your agent gave you; it carries the key" }),
            { status: 401, headers: { "content-type": "application/json" } },
          );
        }
        // Unrelated HTTP server reusing a dead Leaf port returns 404 or non-Leaf 401.
        if (url === "http://127.0.0.1:41239/") {
          return new Response("Not Found", { status: 404 });
        }
        return null;
      };

      yield* fs.writeFileString(path.join(livePageDir, "server.lock"), "srv-live\n");
      yield* fs.writeFileString(path.join(stalePageDir, "server.lock"), "srv-other\n");
      yield* fs.writeFileString(path.join(crashedPageDir, "server.lock"), "srv-crashed\n");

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
      yield* fs.writeFileString(
        path.join(listingsDir, "reused-port-key.json"),
        JSON.stringify({
          page: crashedPageDir,
          server_id: "srv-crashed",
          url: reusedPortUrl,
          title: "Reused Port",
          claim_session: "thread-1",
        }),
      );
      yield* fs.writeFileString(
        path.join(listingsDir, "custom-crashed-key.json"),
        JSON.stringify({
          page: crashedPageDir,
          server_id: "srv-crashed",
          url: customHostCrashedUrl,
          title: "Custom Host Crashed",
          claim_session: "thread-1",
        }),
      );
      yield* fs.writeFileString(
        path.join(listingsDir, "custom-live-key.json"),
        JSON.stringify({
          page: livePageDir,
          server_id: "srv-live",
          url: customHostLiveUrl,
          title: "Custom Host Live",
          claim_session: "thread-2",
        }),
      );
      yield* fs.writeFileString(
        path.join(listingsDir, "ipv6-live-key.json"),
        JSON.stringify({
          page: livePageDir,
          server_id: "srv-live",
          url: ipv6OnlyCustomUrl,
          title: "IPv6 Live",
          claim_session: "thread-3",
        }),
      );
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
          {
            pageKey: "custom-live-key",
            threadId: ThreadId.make("thread-2"),
            title: "Custom Host Live",
            url: customHostLiveUrl,
            questionCount: 0,
            unreadCount: 0,
            firstQuestionTitle: null,
          },
          {
            pageKey: "ipv6-live-key",
            threadId: ThreadId.make("thread-3"),
            title: "IPv6 Live",
            url: ipv6OnlyCustomUrl,
            questionCount: 0,
            unreadCount: 0,
            firstQuestionTitle: null,
          },
        ]);
        // Secret `?t=` tokens must never be sent on liveness probes.
        expect(seenProbeUrls.some((url) => url.includes("?t="))).toBe(false);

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
      }).pipe(Effect.provide(makeDiscoveryLayer(stateHome, responder, seenProbeUrls)));
    }).pipe(Effect.provide(NodeServices.layer)),
);
