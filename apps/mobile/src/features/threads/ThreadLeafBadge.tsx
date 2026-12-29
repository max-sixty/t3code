import {
  leafPageChoiceMessage,
  leafSummaryAccessibilityMessage,
  type ThreadLeafSummary,
} from "@t3tools/client-runtime/state/leaf-pages";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { part, plural, Select, T, useGT, useMessages, Var } from "gt-react-native";
import { Keyboard, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { useOpenLocalPreview } from "../browser/useOpenLocalPreview";

export function useOpenThreadLeafPages(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  summary: ThreadLeafSummary | null,
) {
  const gt = useGT();
  const m = useMessages();
  const openLocalPreview = useOpenLocalPreview();
  return () => {
    if (summary === null) return;
    Keyboard.dismiss();
    const source = { environmentId, threadId };
    if (summary.pages.length === 1) {
      openLocalPreview(source, summary.primaryPage.url);
      return;
    }
    void Dialog.choose(
      gt`Leaf pages`,
      summary.pages.map((page) => {
        const choice = leafPageChoiceMessage(page);
        return {
          text: typeof choice === "string" ? choice : m(choice),
          onPress: () => openLocalPreview(source, page.url),
        };
      }),
    );
  };
}

export interface ThreadLeafRowInfo {
  readonly summary: ThreadLeafSummary;
  readonly label: string;
  readonly open: () => void;
}

/** Row-level Leaf summary, accessible label, and open action packaged for thread list rows. */
export function useThreadLeafRowInfo(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  summary: ThreadLeafSummary | null,
): ThreadLeafRowInfo | null {
  const m = useMessages();
  const open = useOpenThreadLeafPages(environmentId, threadId, summary);
  if (summary === null) return null;
  return {
    summary,
    label: m(leafSummaryAccessibilityMessage(summary)),
    open,
  };
}

/** Compact Leaf page indicator shown on a thread row when the thread holds live Leaf page(s). */
export function ThreadLeafBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly summary: ThreadLeafSummary;
  readonly tintColorClassName: string;
  readonly textColorClassName: string;
  readonly disabled?: boolean;
}) {
  const m = useMessages();
  const openLeafPages = useOpenThreadLeafPages(props.environmentId, props.threadId, props.summary);
  const { questionCount } = props.summary;
  const label = m(leafSummaryAccessibilityMessage(props.summary));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={props.disabled}
      hitSlop={8}
      onPress={openLeafPages}
      onLongPress={() => undefined}
      style={({ pressed }) => ({ opacity: pressed && !props.disabled ? 0.6 : 1 })}
      className="flex-row items-center gap-0.5"
    >
      <SymbolView
        name="leaf"
        size={11}
        tintColorClassName={props.tintColorClassName}
        type="monochrome"
      />
      {questionCount > 0 ? (
        <AppText className={cn("font-t3-semibold text-2xs tabular-nums", props.textColorClassName)}>
          {questionCount}
        </AppText>
      ) : null}
    </Pressable>
  );
}

/** Floating preview pill for opening live Leaf pages held by the active thread. */
export function LeafPreviewButton(props: {
  readonly pageCount: number;
  readonly questionCount: number;
  readonly onPress: () => void;
  readonly compact?: boolean;
}) {
  const compact = props.compact ?? true;
  const gt = useGT();
  const badgeCount = props.questionCount > 0 ? props.questionCount : props.pageCount;
  const showCompactBadge = props.questionCount > 0 || props.pageCount > 1;
  const accessibilityLabel =
    props.questionCount > 0
      ? gt`${plural(
          { count: props.questionCount },
          {
            one: part`View Leaf page, ${{ count: props.questionCount }} open question`,
            other: part`View Leaf pages, ${{ count: props.questionCount }} open questions`,
          },
        )}`
      : gt`${plural(
          { count: props.pageCount },
          {
            "=1": "View Leaf page",
            other: part`View ${{ count: props.pageCount }} Leaf pages`,
          },
        )}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={gt`Opens interactive Leaf pages held by this thread`}
      onPress={props.onPress}
      className={
        compact
          ? "size-11 shrink-0 items-center justify-center rounded-full active:bg-subtle"
          : "h-11 shrink-0 flex-row items-center justify-center gap-2 rounded-full px-4 active:bg-subtle"
      }
    >
      <SymbolView
        name="leaf"
        size={20}
        tintColorClassName={
          props.questionCount > 0 ? "accent-warning-foreground" : "accent-adaptive-emerald-600-400"
        }
        type="monochrome"
      />
      {!compact ? (
        <AppText className="font-t3-medium text-xs text-foreground">
          {props.questionCount > 0 ? (
            <T>
              <Select
                value={props.questionCount === 1 ? "singular" : "other"}
                singular="1 Leaf question"
              >
                <Var>{props.questionCount}</Var> Leaf questions
              </Select>
            </T>
          ) : (
            <T>
              <Select value={props.pageCount === 1 ? "singular" : "other"} singular="Leaf page">
                <Var>{props.pageCount}</Var> Leaf pages
              </Select>
            </T>
          )}
        </AppText>
      ) : showCompactBadge ? (
        <View
          className={cn(
            "absolute right-1.5 top-1.5 min-w-4 items-center rounded-full px-1",
            props.questionCount > 0 ? "bg-warning-foreground" : "bg-adaptive-emerald-600-400",
          )}
        >
          <AppText className="text-2xs font-t3-bold text-primary-foreground">{badgeCount}</AppText>
        </View>
      ) : null}
    </Pressable>
  );
}
