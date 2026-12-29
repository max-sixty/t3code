import {
  leafPageChoiceMessage,
  leafSummaryAccessibilityMessage,
  type ThreadLeafSummary,
} from "@t3tools/client-runtime/state/leaf-pages";
import { msg } from "gt-i18n";
import { Text } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { chooseOption } from "../../ui/uikit.ts";

const BADGE_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 2,
  padding: 2,
} as const;

/** Opens the single held Leaf page directly, or prompts to pick when the thread holds several. */
export function openThreadLeafSummary(
  summary: ThreadLeafSummary,
  m: MessageResolver,
  openUrl: (url: string) => void,
): void {
  if (summary.pages.length === 1) {
    openUrl(summary.primaryPage.url);
    return;
  }
  void chooseOption(
    m(msg("Leaf pages")),
    summary.pages.map((page) => {
      const choice = leafPageChoiceMessage(page);
      return {
        title: typeof choice === "string" ? choice : m(choice),
        selected: false,
      };
    }),
  ).then((index) => {
    const page = summary.pages[index];
    if (page) openUrl(page.url);
  });
}

/** Compact Leaf page indicator shown on a thread row when the thread holds live Leaf page(s). */
export function ThreadLeafBadge(props: {
  readonly summary: ThreadLeafSummary;
  readonly onPress?: (() => void) | undefined;
  readonly color?: string | undefined;
  readonly opacity?: number | undefined;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { questionCount } = props.summary;
  const color = props.color ?? (questionCount > 0 ? theme.warningForeground : theme.done);
  const label = m(leafSummaryAccessibilityMessage(props.summary));
  return (
    <Pressable
      isUserInteractionEnabled={props.onPress !== undefined}
      onPress={() => props.onPress?.()}
      accessibilityTitle={label}
      layout={BADGE_LAYOUT}
    >
      <Icon name="leaf" size={11} color={color} opacity={props.opacity} />
      {questionCount > 0 ? (
        <Text
          fontSize={11}
          fontWeight="semibold"
          color={color}
          style={
            props.opacity === undefined || props.opacity === 1
              ? undefined
              : { opacity: props.opacity }
          }
        >
          {String(questionCount)}
        </Text>
      ) : null}
    </Pressable>
  );
}
