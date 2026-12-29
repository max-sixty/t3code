import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT } from "gt-react";
import { LeafIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useOpenLeafPage, useThreadLeafSummary } from "../../state/leafPages";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { LeafPagesTooltipList } from "./LeafPagesTooltipList";

/** Compact Leaf page indicator in the thread header opening the page in T3's browser panel. */
export function ThreadLeafIndicator({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const summary = useThreadLeafSummary(threadRef.environmentId, threadRef.threadId);
  const { canOpen, openPage } = useOpenLeafPage(threadRef);

  if (summary === null) return null;

  const hasQuestions = summary.questionCount > 0;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant={hasQuestions ? "ghost-warning" : "ghost"}
          aria-disabled={!canOpen || undefined}
          data-testid={`chat-header-leaf-${threadRef.threadId}`}
          onClick={(event) => void openPage(summary.primaryPage, event)}
          onAuxClick={(event) => void openPage(summary.primaryPage, event)}
          className="max-w-44 shrink-0"
        />
      }
      side="bottom"
      variant="glass"
      className="w-72 max-w-[calc(100vw-2rem)] text-left whitespace-normal"
      label={
        <LeafPagesTooltipList
          pages={summary.pages}
          canOpen={canOpen}
          onOpenPage={(page, event) => void openPage(page, event)}
          showExternalHint
        />
      }
    >
      <LeafIcon
        aria-hidden
        className={cn("size-3.5 shrink-0", !hasQuestions && "text-success-foreground")}
      />
      <span className="truncate">
        {summary.pageCount === 1
          ? summary.primaryPage.title
          : gt`${plural(
              { count: summary.pageCount },
              {
                one: part`${{ count: summary.pageCount }} Leaf page`,
                other: part`${{ count: summary.pageCount }} Leaf pages`,
              },
            )}`}
      </span>
      {hasQuestions ? (
        <span className="inline-flex shrink-0 items-center rounded-full bg-warning/15 px-1.5 py-0.25 text-2xs font-medium tabular-nums">
          {summary.questionCount}
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}
