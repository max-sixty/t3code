import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  leafPagesEqual,
  PREVIEW_URL_MAX_LENGTH,
  type ThreadLeafPage,
  truncatePreviewTitle,
} from "@t3tools/contracts/preview";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isLoopbackHost } from "@t3tools/shared/preview";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as RcRef from "effect/RcRef";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

const WATCH_DEBOUNCE = Duration.millis(120);
const ABSENT_POLL_INTERVAL = Duration.seconds(3);
const LIVENESS_POLL_INTERVAL = Duration.seconds(5);
const LIVENESS_PROBE_TIMEOUT = Duration.millis(500);
const LIVENESS_PROBE_CONCURRENCY = 8;
const SERVER_LOCK_FILE = "server.lock";
// Leaf's unauthorized JSON message on keyed pages when queried without `?t=` (never transmit `?t=` on liveness probes).
const LEAF_NO_KEY_MARKER = "open the link your agent gave you";

const RawLeafListingSchema = Schema.fromJsonString(
  Schema.Struct({
    page: Schema.String,
    server_id: Schema.String,
    url: Schema.String,
    title: Schema.optionalKey(Schema.String),
    claim_session: Schema.optionalKey(Schema.NullOr(Schema.String)),
    questions: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          title: Schema.optionalKey(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
    threads: Schema.optionalKey(
      Schema.Struct({
        unread: Schema.optionalKey(Schema.Number),
      }),
    ),
  }),
);
const decodeRawLeafListing = Schema.decodeUnknownOption(RawLeafListingSchema);

const parseHttpUrl = (raw: string): URL | null => {
  if (raw.length === 0 || raw.length > PREVIEW_URL_MAX_LENGTH) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
};

const nonNegativeInt = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;

export class LeafPageDiscovery extends Context.Service<
  LeafPageDiscovery,
  {
    readonly subscribe: Stream.Stream<ReadonlyArray<ThreadLeafPage>>;
  }
>()("t3/preview/LeafPageDiscovery") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const homeDir = yield* HostProcess.HomeDirectory;
  const networkInterfaces = yield* HostProcess.NetworkInterfaces;
  const httpClient = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);

  const isLocalInterfaceAddress = (hostname: string): boolean => {
    const bare =
      hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
    return Object.values(networkInterfaces())
      .flat()
      .some((entry) => entry?.address === bare);
  };

  const xdg = env.XDG_STATE_HOME?.trim();
  const stateBase =
    xdg !== undefined && xdg.length > 0 ? xdg : pathService.join(homeDir, ".local", "state");
  const listingsDir = pathService.join(stateBase, "leaf", "page-listings");

  // Clean Leaf exits truncate `server.lock`, while SIGKILL/crash leaves `server_id` behind.
  // Probe without `?t=` (never leak the machine host key to a reused local port), accept only
  // Leaf's own 401 key prompt or 200 OK, and fall back to `[::1]` for IPv6-only custom-host binds.
  const livenessProbeUrls = (parsed: URL): ReadonlyArray<string> => {
    const port = parsed.port || (parsed.protocol === "http:" ? "80" : "");
    if (isLoopbackHost(parsed.hostname) || isLocalInterfaceAddress(parsed.hostname)) {
      return [`${parsed.origin}${parsed.pathname}`];
    }
    if (parsed.protocol === "http:" && port.length > 0) {
      return [
        `http://127.0.0.1:${port}${parsed.pathname}`,
        `http://[::1]:${port}${parsed.pathname}`,
      ];
    }
    return [];
  };

  const probeLeafEndpoint = Effect.fnUntraced(function* (probeUrl: string) {
    return yield* httpClient
      .execute(
        HttpClientRequest.get(probeUrl).pipe(
          HttpClientRequest.setHeader("accept", "application/json"),
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.flatMap((response) => {
          if (response.status === 200) return Effect.succeed(true);
          if (response.status === 401) {
            return response.text.pipe(
              Effect.map((body) => body.includes(LEAF_NO_KEY_MARKER)),
              Effect.orElseSucceed(() => false),
            );
          }
          return Effect.succeed(false);
        }),
        Effect.scoped,
        Effect.timeoutOption(LIVENESS_PROBE_TIMEOUT),
        Effect.map((option) => option._tag === "Some" && option.value),
        Effect.orElseSucceed(() => false),
      );
  });

  const isReachable = Effect.fnUntraced(function* (parsed: URL): Effect.fn.Return<boolean> {
    const candidates = livenessProbeUrls(parsed);
    if (candidates.length === 0) return true;
    for (const candidate of candidates) {
      if (yield* probeLeafEndpoint(candidate)) return true;
    }
    return false;
  });

  const inspectListingFile = Effect.fnUntraced(function* (
    name: string,
  ): Effect.fn.Return<ThreadLeafPage | null> {
    const pageKey = name.slice(0, -".json".length).trim();
    if (pageKey.length === 0 || pageKey.length > 128) return null;
    const raw = yield* fs
      .readFileString(pathService.join(listingsDir, name))
      .pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return null;
    const decoded = decodeRawLeafListing(raw);
    if (decoded._tag !== "Some") return null;
    const listing = decoded.value;
    const claimSession = listing.claim_session?.trim();
    const pageDir = listing.page.trim();
    const serverId = listing.server_id.trim();
    const url = listing.url.trim();
    const parsedUrl = parseHttpUrl(url);
    if (
      !claimSession ||
      !pageDir ||
      !pathService.isAbsolute(pageDir) ||
      !serverId ||
      parsedUrl === null
    ) {
      return null;
    }
    const lockContent = yield* fs
      .readFileString(pathService.join(pageDir, SERVER_LOCK_FILE))
      .pipe(Effect.orElseSucceed(() => null));
    if (lockContent === null || lockContent.trim() !== serverId) return null;
    if (!(yield* isReachable(parsedUrl))) return null;

    const questions = listing.questions ?? [];
    const rawFirstTitle = questions.find(
      (row) => typeof row.title === "string" && row.title.trim().length > 0,
    )?.title;
    const rawTitle = listing.title?.trim();
    return {
      pageKey,
      threadId: ThreadId.make(claimSession),
      title: truncatePreviewTitle(rawTitle && rawTitle.length > 0 ? rawTitle : "Leaf page"),
      url,
      questionCount: questions.length,
      unreadCount: nonNegativeInt(listing.threads?.unread),
      firstQuestionTitle: rawFirstTitle ? truncatePreviewTitle(rawFirstTitle.trim()) : null,
    };
  });

  const scan: Effect.Effect<ReadonlyArray<ThreadLeafPage>> = Effect.gen(function* () {
    const entries = yield* fs
      .readDirectory(listingsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    if (entries.length === 0) return [];

    const jsonFiles = entries.filter((name) => name.endsWith(".json"));
    const inspected = yield* Effect.forEach(jsonFiles, inspectListingFile, {
      concurrency: LIVENESS_PROBE_CONCURRENCY,
    });
    const pages = inspected.filter((page): page is ThreadLeafPage => page !== null);

    return pages.toSorted(
      (a, b) =>
        a.threadId.localeCompare(b.threadId) ||
        b.questionCount - a.questionCount ||
        a.title.localeCompare(b.title) ||
        a.pageKey.localeCompare(b.pageKey),
    );
  }).pipe(Effect.withSpan("LeafPageDiscovery.scan"));

  // One shared scoped watcher acquired on the first subscriber and released when the last leaves.
  const sharedRef = yield* RcRef.make({
    acquire: Effect.gen(function* () {
      const initial = yield* scan;
      const state = yield* SubscriptionRef.make<ReadonlyArray<ThreadLeafPage>>(initial);
      const dirtyQueue = yield* Queue.sliding<void>(1);

      const publishIfChanged = Effect.gen(function* () {
        const next = yield* scan;
        const previous = yield* SubscriptionRef.get(state);
        if (leafPagesEqual(previous, next)) return next;
        yield* SubscriptionRef.set(state, next);
        return next;
      });

      yield* Effect.forkScoped(
        Effect.gen(function* () {
          let fsWatchFiber: Fiber.Fiber<void, never> | null = null;
          let fsWatchCooldownUntil = 0;

          yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
              const fiber = fsWatchFiber;
              fsWatchFiber = null;
              if (fiber !== null) {
                yield* Fiber.interrupt(fiber);
              }
            }),
          );

          while (true) {
            const now = yield* Clock.currentTimeMillis;
            if (fsWatchFiber === null && now >= fsWatchCooldownUntil) {
              const exists = yield* fs.exists(listingsDir).pipe(Effect.orElseSucceed(() => false));
              if (exists) {
                let exited = false;
                const fiber = yield* fs.watch(listingsDir).pipe(
                  Stream.runForEach(() => Queue.offer(dirtyQueue, undefined).pipe(Effect.ignore)),
                  Effect.ensuring(
                    Clock.currentTimeMillis.pipe(
                      Effect.tap((exitedAt) =>
                        Effect.sync(() => {
                          exited = true;
                          fsWatchFiber = null;
                          fsWatchCooldownUntil = exitedAt + Duration.toMillis(ABSENT_POLL_INTERVAL);
                        }),
                      ),
                    ),
                  ),
                  Effect.ignore,
                  Effect.forkScoped,
                );
                if (!exited) {
                  fsWatchFiber = fiber;
                }
              }
            }

            const current = yield* publishIfChanged;
            const interval =
              fsWatchFiber === null
                ? ABSENT_POLL_INTERVAL
                : current.length > 0
                  ? LIVENESS_POLL_INTERVAL
                  : Duration.minutes(1);
            const triggered = yield* Queue.take(dirtyQueue).pipe(Effect.timeoutOption(interval));
            if (triggered._tag === "Some") {
              yield* Effect.sleep(WATCH_DEBOUNCE);
              yield* Queue.clear(dirtyQueue);
            }
          }
        }).pipe(Effect.scoped, Effect.ignore),
      );

      return state;
    }),
  });

  const subscribe: Stream.Stream<ReadonlyArray<ThreadLeafPage>> = Stream.unwrap(
    Effect.map(RcRef.get(sharedRef), (state) =>
      SubscriptionRef.changes(state).pipe(Stream.changesWith(leafPagesEqual)),
    ),
  );

  return LeafPageDiscovery.of({ subscribe });
});

export const layer = Layer.effect(LeafPageDiscovery, make);
