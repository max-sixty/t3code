import type { ThreadLeafPage } from "@t3tools/contracts/preview";
import { part, plural, T, useGT, Var } from "gt-react";
import { LeafIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { cn, isMacPlatform } from "../../lib/utils";

/** Shared tooltip list of live Leaf pages held by a thread (used by sidebar badge & chat header). */
export function LeafPagesTooltipList(props: {
  readonly pages: ReadonlyArray<ThreadLeafPage>;
  readonly canOpen: boolean;
  readonly onOpenPage: (page: ThreadLeafPage, event: MouseEvent<HTMLElement>) => void;
  readonly showExternalHint?: boolean;
}) {
  const gt = useGT();
  const externalClickLabel = isMacPlatform(navigator.platform) ? "⌘-click" : "Ctrl-click";

  return (
    <div className="flex flex-col gap-1">
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {props.pages.map((page) => (
          <li key={page.pageKey}>
            <button
              type="button"
              disabled={!props.canOpen}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => props.onOpenPage(page, event)}
              onAuxClick={(event) => props.onOpenPage(page, event)}
              className="flex w-full cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-accent/70 disabled:cursor-default disabled:opacity-60"
            >
              <LeafIcon
                aria-hidden
                className={cn(
                  "mt-0.5 size-3.5 shrink-0",
                  page.questionCount > 0 ? "text-warning-foreground" : "text-success-foreground",
                )}
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-xs font-medium text-foreground">{page.title}</span>
                {page.questionCount > 0 ? (
                  <span className="truncate text-2xs text-warning-foreground">
                    {page.firstQuestionTitle ? (
                      <T>
                        <Var>{page.questionCount}</Var> ·{" "}
                        <bdi>
                          <Var>{page.firstQuestionTitle}</Var>
                        </bdi>
                      </T>
                    ) : (
                      gt`${plural(
                        { count: page.questionCount },
                        {
                          one: part`${{ count: page.questionCount }} open question`,
                          other: part`${{ count: page.questionCount }} open questions`,
                        },
                      )}`
                    )}
                  </span>
                ) : page.unreadCount > 0 ? (
                  <span className="truncate text-2xs text-muted-foreground">
                    {gt`${plural(
                      { count: page.unreadCount },
                      {
                        one: part`${{ count: page.unreadCount }} unread`,
                        other: part`${{ count: page.unreadCount }} unread`,
                      },
                    )}`}
                  </span>
                ) : (
                  <span className="truncate text-2xs text-muted-foreground">
                    <T>Open in browser panel</T>
                  </span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {props.showExternalHint ? (
        <div className="px-1.5 pt-0.5 text-2xs text-muted-foreground">
          <T>
            Open in the browser panel. <Var>{externalClickLabel}</Var> for your browser.
          </T>
        </div>
      ) : null}
    </div>
  );
}
