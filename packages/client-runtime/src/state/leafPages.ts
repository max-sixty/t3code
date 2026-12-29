import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  leafPagesEqual,
  type PreviewSessionSnapshot,
  type ThreadLeafPage,
  type ThreadLeafPageList,
} from "@t3tools/contracts/preview";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import { samePreviewPageUrl } from "@t3tools/shared/preview";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import { msg, type Msg, part, plural } from "gt-i18n";

export interface ThreadLeafSummary {
  readonly pages: ReadonlyArray<ThreadLeafPage>;
  readonly pageCount: number;
  readonly questionCount: number;
  readonly unreadCount: number;
  readonly primaryPage: ThreadLeafPage;
}

/**
 * Finds an existing live (non-idle, non-failed, non-closing) preview tab already displaying one of
 * `urls` (ignoring fragment and loopback host aliases).
 */
export function findExistingLeafTab(
  sessions: ReadonlyArray<PreviewSessionSnapshot>,
  urls: string | ReadonlyArray<string>,
  closingTabIds?: ReadonlySet<string>,
): PreviewSessionSnapshot | undefined {
  const candidates = typeof urls === "string" ? [urls] : urls;
  if (candidates.length === 0) return undefined;
  return sessions.findLast((session) => {
    if (session.automationOwner !== undefined) return false;
    if (closingTabIds?.has(session.tabId)) return false;
    if (session.navStatus._tag === "Idle" || session.navStatus._tag === "LoadFailed") return false;
    const sessionUrl = session.navStatus.url;
    return candidates.some((candidate) => samePreviewPageUrl(sessionUrl, candidate));
  });
}

/** Groups live Leaf pages by thread ID, reusing unchanged per-thread summary references across updates. */
export function groupLeafPagesByThread(
  pages: ReadonlyArray<ThreadLeafPage>,
  previous?: ReadonlyMap<ThreadId, ThreadLeafSummary>,
): ReadonlyMap<ThreadId, ThreadLeafSummary> {
  if (pages.length === 0) {
    return previous !== undefined && previous.size === 0 ? previous : new Map();
  }
  const grouped = new Map<ThreadId, Array<ThreadLeafPage>>();
  for (const page of pages) {
    const bucket = grouped.get(page.threadId);
    if (bucket) bucket.push(page);
    else grouped.set(page.threadId, [page]);
  }
  const next = new Map<ThreadId, ThreadLeafSummary>();
  let allSame = previous !== undefined && previous.size === grouped.size;
  for (const [threadId, threadPages] of grouped) {
    const prior = previous?.get(threadId);
    if (prior !== undefined && leafPagesEqual(prior.pages, threadPages)) {
      next.set(threadId, prior);
      continue;
    }
    allSame = false;
    let questionCount = 0;
    let unreadCount = 0;
    for (const page of threadPages) {
      questionCount += page.questionCount;
      unreadCount += page.unreadCount;
    }
    next.set(threadId, {
      pages: threadPages,
      pageCount: threadPages.length,
      questionCount,
      unreadCount,
      primaryPage: threadPages[0]!,
    });
  }
  return allSame && previous !== undefined ? previous : next;
}

/** Accessible summary label shared by thread-row badges across web, mobile, and mobile-nitro. */
export function leafSummaryAccessibilityMessage(summary: ThreadLeafSummary): string | Msg {
  return summary.questionCount > 0
    ? msg`${plural(
        { count: summary.questionCount },
        {
          one: part`${{ count: summary.questionCount }} open Leaf question`,
          other: part`${{ count: summary.questionCount }} open Leaf questions`,
        },
      )}`
    : msg`${plural(
        { count: summary.pageCount },
        {
          "=1": part`Open Leaf page: ${{ title: summary.primaryPage.title }}`,
          other: part`${{ count: summary.pageCount }} Leaf pages`,
        },
      )}`;
}

/** Picker option label for a Leaf page when a thread holds more than one. */
export function leafPageChoiceMessage(page: ThreadLeafPage): string | Msg {
  return page.questionCount > 0
    ? msg`${{ title: page.title }} (${plural(
        { count: page.questionCount },
        {
          one: part`${{ count: page.questionCount }} question`,
          other: part`${{ count: page.questionCount }} questions`,
        },
      )})`
    : page.title;
}

const MIN_LEAF_PROMOTE_MESSAGE_CHARS = 300;
const LEAF_EXCERPT_MAX_CHARS = 72;
const FENCED_CODE_BLOCK_RE = /```[\s\S]*?(?:```|$)/gu;

/** Returns true when an assistant reply is substantial enough to benefit from a Leaf page. */
export function shouldOfferPromoteMessageToLeaf(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length >= MIN_LEAF_PROMOTE_MESSAGE_CHARS) return true;
  // Strip fenced code blocks so shell/Python `# comment` lines do not look like headings.
  const withoutCodeFences = trimmed.replace(FENCED_CODE_BLOCK_RE, "");
  return /^#{1,3}\s/m.test(withoutCodeFences) || /^\|.+\|\s*$/m.test(withoutCodeFences);
}

/** User prompt sent when clicking "Open in Leaf" on a proposed plan card. */
export function buildPromotePlanToLeafPrompt(title?: string | null): string {
  const cleanTitle = title?.replace(/\s+/gu, " ").replace(/"/gu, "'").trim();
  return cleanTitle
    ? // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt
      `Open the proposed plan "${cleanTitle}" as an interactive Leaf page so I can review, comment, and decide on it.`
    : // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt
      "Open this proposed plan as an interactive Leaf page so I can review, comment, and decide on it.";
}

/** User prompt sent when clicking "Open in Leaf" on an assistant response. */
export function buildPromoteMessageToLeafPrompt(messageText?: string | null): string {
  const firstLine = (messageText ?? "")
    .replace(FENCED_CODE_BLOCK_RE, "")
    .split(/\r?\n/u)
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}|>+|\d+\.|[-*+])\s+/u, "")
        .replace(/[`*_~]/gu, "")
        .replace(/"/gu, "'")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .find((line) => line.length > 0 && !/^[|\s:-]+$/u.test(line));
  if (!firstLine) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt
    return "Open your previous response as an interactive Leaf page so I can review, comment, and iterate on it.";
  }
  const excerpt =
    [...firstLine].length > LEAF_EXCERPT_MAX_CHARS
      ? `${graphemePrefix(firstLine, LEAF_EXCERPT_MAX_CHARS - 1).trimEnd()}…`
      : firstLine;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt
  return `Open your response starting with "${excerpt}" as an interactive Leaf page so I can review, comment, and iterate on it.`;
}

const EMPTY_THREAD_LEAF_MAP: ReadonlyMap<ThreadId, ThreadLeafSummary> = new Map();

/**
 * Per-environment map of live held Leaf pages indexed by thread ID. Subscribes only to connected
 * environments that advertise `capabilities.leafPages`, clears stale data on settled failure, and
 * preserves referential equality per thread summary so unaffected rows do not re-render.
 */
export function createEnvironmentLeafPagesAtom<E = unknown>(deps: {
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly supportsLeafPages: (
    environmentId: EnvironmentId,
    read: <A>(atom: Atom.Atom<A>) => A,
  ) => boolean;
  readonly leafPages: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Atom.Atom<AsyncResult.AsyncResult<ThreadLeafPageList, E>>;
  readonly label?: string;
}) {
  return Atom.make((get): ReadonlyMap<EnvironmentId, ReadonlyMap<ThreadId, ThreadLeafSummary>> => {
    const connectedIds = get(deps.connectedEnvironmentIdsAtom);
    const previous = Option.getOrNull(
      get.self<ReadonlyMap<EnvironmentId, ReadonlyMap<ThreadId, ThreadLeafSummary>>>(),
    );
    const next = new Map<EnvironmentId, ReadonlyMap<ThreadId, ThreadLeafSummary>>();
    let allSame = previous !== null && previous.size === connectedIds.length;
    for (const environmentId of connectedIds) {
      const priorMap = previous?.get(environmentId);
      if (!deps.supportsLeafPages(environmentId, get)) {
        next.set(environmentId, EMPTY_THREAD_LEAF_MAP);
        if (priorMap !== EMPTY_THREAD_LEAF_MAP) allSame = false;
        continue;
      }
      const result = get(deps.leafPages({ environmentId, input: {} }));
      const envMap = AsyncResult.isSuccess(result)
        ? groupLeafPagesByThread(result.value.pages, priorMap)
        : AsyncResult.isInitial(result) || result.waiting
          ? (priorMap ?? EMPTY_THREAD_LEAF_MAP)
          : EMPTY_THREAD_LEAF_MAP;
      next.set(environmentId, envMap);
      if (priorMap !== envMap) allSame = false;
    }
    return allSame && previous !== null ? previous : next;
  }).pipe(Atom.withLabel(deps.label ?? "environment-leaf-pages"));
}
