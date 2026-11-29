import { defineSettings, type PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import * as ui from "@getpaseo/plugin/client/ui";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { z } from "zod";
import { arrangeCards, dropCard } from "./cardOrder.js";

// FORK(plugin-draggable-list): the official app's UI kit has no reorderable list.
const kit: Partial<Pick<typeof ui, "DraggableList" | "DraggableListHandle">> = ui;
type Handle = typeof ui.DraggableListHandle;

const CARD_LAYOUT = defineSettings({
  id: "limits-layout",
  scope: "device",
  version: 1,
  schema: z.object({ cardOrder: z.array(z.string()).default([]) }),
});

/** The grip fills the card's left padding, so revealing it moves nothing. */
const GRIP_SLOT = 16;

const NO_ORDER: readonly string[] = [];

function useCardOrder() {
  const settings = useSettings(CARD_LAYOUT);
  const order = settings.status === "ready" ? settings.values.cardOrder : NO_ORDER;
  const save = (next: string[]) => {
    if (settings.status === "ready" || settings.status === "invalid") {
      void settings.save({ cardOrder: next }, settings.revision);
    }
  };
  return { order, save };
}

interface CardsProps<Card extends { readonly key: string }> {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly cards: readonly Card[];
  readonly gap: number;
  /** Names the card for its drag handle. */
  readonly label: (card: Card) => string;
  /**
   * Draws the card with `handle` in its header, a row that reaches 16px into the card's left
   * padding; `handle` is null where cards cannot move.
   */
  readonly renderCard: (card: Card, handle: ReactNode) => ReactElement;
}

/** The cards in the order the user dragged them into on this device. */
export function ArrangedCards<Card extends { readonly key: string }>(props: CardsProps<Card>) {
  const { cards, gap, renderCard } = props;
  const { order, save } = useCardOrder();
  const arranged = useMemo(() => arrangeCards(cards, order), [cards, order]);
  const { DraggableList, DraggableListHandle } = kit;
  if (!DraggableList || !DraggableListHandle) {
    return (
      <View style={{ gap }}>
        {arranged.map((card) => (
          <View key={card.key}>{renderCard(card, null)}</View>
        ))}
      </View>
    );
  }
  return (
    <DraggableCards
      {...props}
      cards={arranged}
      List={DraggableList}
      Handle={DraggableListHandle}
      onDrop={(next, moved) =>
        save(dropCard(order, { moved, after: next.map((card) => card.key) }))
      }
    />
  );
}

function DraggableCards<Card extends { readonly key: string }>(
  props: CardsProps<Card> & {
    readonly List: typeof ui.DraggableList;
    readonly Handle: Handle;
    readonly onDrop: (next: Card[], moved: string) => void;
  },
) {
  const { theme, compact, cards, gap, label, renderCard, List, Handle, onDrop } = props;
  const renderItem = useCallback(
    ({ item, isActive }: { item: Card; isActive: boolean }) => (
      <View style={{ paddingBottom: gap }}>
        <MovableCard
          theme={theme}
          compact={compact}
          dragging={isActive}
          label={label(item)}
          Handle={Handle}
        >
          {(handle) => renderCard(item, handle)}
        </MovableCard>
      </View>
    ),
    [theme, compact, gap, label, renderCard, Handle],
  );
  return (
    // Each card carries the gap below it so a native drag moves it with its slot; the list takes
    // the last one back.
    <View style={{ marginBottom: -gap }}>
      <List
        data={cards}
        keyExtractor={(card) => card.key}
        renderItem={renderItem}
        onDragEnd={onDrop}
        testID="usage-limit-cards"
      />
    </View>
  );
}

/**
 * The card inside its hover target: the grip shows while the pointer is over the card or keyboard
 * focus is inside it, and always where there is no hover.
 */
function MovableCard(props: {
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly dragging: boolean;
  readonly label: string;
  readonly Handle: Handle;
  readonly children: (handle: ReactNode) => ReactElement;
}) {
  const { theme, compact, dragging, label, Handle, children } = props;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const visible = hovered || focused || dragging || compact || Platform.OS !== "web";
  return (
    <View
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      {children(
        <Handle
          accessibilityLabel={`Reorder ${label}`}
          testID="usage-limit-card-drag-handle"
          style={{
            position: "absolute",
            left: 0,
            width: GRIP_SLOT,
            top: 0,
            bottom: 0,
            alignItems: "center",
            justifyContent: "center",
            opacity: visible ? 1 : 0,
          }}
        >
          <Icon name="GripVertical" size={14} color={theme.colors.foregroundMuted} />
        </Handle>,
      )}
    </View>
  );
}
