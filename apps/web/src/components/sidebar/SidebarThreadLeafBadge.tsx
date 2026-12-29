import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { leafSummaryAccessibilityMessage } from "@t3tools/client-runtime/state/leaf-pages";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { LeafIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useOpenLeafPage, useThreadLeafSummary } from "../../state/leafPages";
import { LeafPagesTooltipList } from "../chat/LeafPagesTooltipList";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function SidebarThreadLeafBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly isRouteThread: boolean;
  readonly onThreadActivate: (ref: ScopedThreadRef) => void;
}) {
  const m = useMessages();
  const summary = useThreadLeafSummary(props.environmentId, props.threadId);
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const { canOpen, openPage } = useOpenLeafPage(threadRef, {
    onBeforeOpen: () => {
      if (!props.isRouteThread) props.onThreadActivate(threadRef);
    },
  });

  if (summary === null) return null;

  const hasQuestions = summary.questionCount > 0;
  const ariaLabel = m(leafSummaryAccessibilityMessage(summary));

  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={ariaLabel}
          data-testid={`sidebar-leaf-badge-${props.threadId}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => void openPage(summary.primaryPage, event)}
          onAuxClick={(event) => void openPage(summary.primaryPage, event)}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-sm px-0.5 text-xs tabular-nums transition-colors hover:bg-accent/70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            hasQuestions ? "font-medium text-warning-foreground" : "text-success-foreground",
          )}
        />
      }
      side="right"
      align="start"
      sideOffset={0}
      holdPositionOnExit
      variant="glass"
      className="w-72 max-w-[calc(100vw-2rem)] text-left whitespace-normal"
      label={
        <LeafPagesTooltipList
          pages={summary.pages}
          canOpen={canOpen}
          onOpenPage={(page, event) => void openPage(page, event)}
        />
      }
    >
      <LeafIcon aria-hidden className="size-3 shrink-0" />
      {hasQuestions ? <span>{summary.questionCount}</span> : null}
    </SharedTooltipTrigger>
  );
}
