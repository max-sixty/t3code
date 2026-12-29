import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewSessionSnapshot, ThreadLeafPage } from "@t3tools/contracts/preview";
import { describe, expect, it } from "vite-plus/test";

import { findExistingLeafTab, groupLeafPagesByThread } from "./leafPages.ts";

const makePage = (
  overrides: Partial<ThreadLeafPage> & { readonly pageKey: string },
): ThreadLeafPage => ({
  threadId: ThreadId.make("thread-1"),
  title: "Architecture Plan",
  url: "http://127.0.0.1:41234/?t=abc",
  questionCount: 0,
  unreadCount: 0,
  firstQuestionTitle: null,
  ...overrides,
});

describe("groupLeafPagesByThread", () => {
  it("groups pages by thread, sums counts, and preserves unchanged thread references", () => {
    const a1 = makePage({
      pageKey: "a1",
      questionCount: 2,
      unreadCount: 1,
      firstQuestionTitle: "Pick DB",
    });
    const a2 = makePage({ pageKey: "a2", questionCount: 1, unreadCount: 0 });
    const b1 = makePage({ pageKey: "b1", threadId: ThreadId.make("thread-2"), questionCount: 0 });

    const first = groupLeafPagesByThread([a1, a2, b1]);
    expect(first.get(ThreadId.make("thread-1"))).toEqual({
      pages: [a1, a2],
      pageCount: 2,
      questionCount: 3,
      unreadCount: 1,
      primaryPage: a1,
    });
    expect(first.get(ThreadId.make("thread-2"))?.pageCount).toBe(1);

    // Updating thread-2 preserves thread-1's exact object reference.
    const b1Updated = makePage({
      pageKey: "b1",
      threadId: ThreadId.make("thread-2"),
      questionCount: 1,
    });
    const second = groupLeafPagesByThread([a1, a2, b1Updated], first);
    expect(second.get(ThreadId.make("thread-1"))).toBe(first.get(ThreadId.make("thread-1")));
    expect(second.get(ThreadId.make("thread-2"))?.questionCount).toBe(1);

    // Identical input returns the previous map reference.
    const third = groupLeafPagesByThread([a1, a2, b1Updated], second);
    expect(third).toBe(second);
  });
});

describe("findExistingLeafTab", () => {
  const tab = (
    tabId: string,
    navStatus: PreviewSessionSnapshot["navStatus"],
    automationOwner?: string,
  ): PreviewSessionSnapshot => ({
    tabId,
    threadId: ThreadId.make("thread-1"),
    runtime: "server",
    navStatus,
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...(automationOwner === undefined ? {} : { automationOwner }),
  });

  it("matches ignoring fragment and loopback alias while skipping automation, closing, and failed tabs", () => {
    const failed = tab("t-failed", {
      _tag: "LoadFailed",
      url: "http://127.0.0.1:41234/?t=abc",
      title: "",
      code: -102,
      description: "ERR_CONNECTION_REFUSED",
    });
    const automated = tab(
      "t-auto",
      { _tag: "Success", url: "http://127.0.0.1:41234/?t=abc", title: "Plan" },
      "agent-1",
    );
    const live = tab("t-live", {
      _tag: "Success",
      url: "http://localhost:41234/?t=abc#section-1",
      title: "Plan",
    });
    const closing = tab("t-closing", {
      _tag: "Success",
      url: "http://127.0.0.1:41234/?t=abc",
      title: "Plan",
    });

    expect(
      findExistingLeafTab(
        [failed, automated, live, closing],
        "http://127.0.0.1:41234/?t=abc#other",
        new Set(["t-closing"]),
      )?.tabId,
    ).toBe("t-live");
    expect(
      findExistingLeafTab([failed, automated], "http://127.0.0.1:41234/?t=abc"),
    ).toBeUndefined();
  });
});
