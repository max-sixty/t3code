import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { part, plural, T, useGT, Var } from "gt-react";
import { LeafIcon } from "lucide-react";
import { memo } from "react";

import { cn, isMacPlatform } from "../../lib/utils";
import { useOpenLeafPage, useThreadLeafSummary } from "../../state/leafPages";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "./threadDetailsPanelStyles";

interface ThreadLeafPagesPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Live Leaf pages held by this thread. Hidden while none are active. */
export const ThreadLeafPagesPanel = memo(function ThreadLeafPagesPanel(
  props: ThreadLeafPagesPanelProps,
) {
  const gt = useGT();
  const summary = useThreadLeafSummary(props.environmentId, props.threadId);
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const { canOpen, openPage } = useOpenLeafPage(threadRef);

  if (summary === null) return null;

  const externalClickLabel = isMacPlatform(navigator.platform) ? "⌘-click" : "Ctrl-click";

  return (
    <ThreadDetailsSection
      headingId="thread-details-leaf-pages-heading"
      title={gt({ context: "thread details section: active Leaf pages" })`Leaf pages`}
    >
      <ul className="m-0 list-none p-0">
        {summary.pages.map((page) => {
          const countParts = [
            page.questionCount > 0
              ? gt`${plural(
                  { count: page.questionCount },
                  {
                    one: part`${{ count: page.questionCount }} question`,
                    other: part`${{ count: page.questionCount }} questions`,
                  },
                )}`
              : null,
            page.unreadCount > 0
              ? gt`${plural(
                  { count: page.unreadCount },
                  {
                    one: part`${{ count: page.unreadCount }} unread`,
                    other: part`${{ count: page.unreadCount }} unread`,
                  },
                )}`
              : null,
          ].filter(Boolean);
          return (
            <li key={page.pageKey} className="group relative flex items-center rounded-lg">
              <SharedTooltipTrigger
                side="left"
                label={
                  <T>
                    Open in the browser panel. <Var>{externalClickLabel}</Var> for your browser.
                  </T>
                }
                render={
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    part="row"
                    multiline
                    disabled={!canOpen}
                    onClick={(event) => void openPage(page, event)}
                    onAuxClick={(event) => void openPage(page, event)}
                  />
                }
              >
                <LeafIcon
                  aria-hidden
                  className={cn(
                    THREAD_DETAILS_PANEL_ICON_CLASS,
                    page.questionCount > 0 ? "text-warning-foreground" : "text-success-foreground",
                  )}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-sm font-medium leading-4 text-foreground/85">
                    {page.title}
                  </span>
                  <span className="truncate text-2xs font-normal leading-4 text-muted-foreground">
                    {countParts.length > 0 || page.firstQuestionTitle !== null ? (
                      <>
                        {countParts.join(" · ")}
                        {countParts.length > 0 && page.firstQuestionTitle !== null ? " · " : null}
                        {page.firstQuestionTitle !== null ? (
                          <bdi>{page.firstQuestionTitle}</bdi>
                        ) : null}
                      </>
                    ) : (
                      gt`Live Leaf page`
                    )}
                  </span>
                </span>
              </SharedTooltipTrigger>
            </li>
          );
        })}
      </ul>
    </ThreadDetailsSection>
  );
});
