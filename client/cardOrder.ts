// Sync with packages/app/src/usage/preferences.ts (arrangeUsageReports, arrangeUsageCards):
// Limits cards reorder the way Paseo's own Usage cards do.

/** Cards the user arranged first, in their order, then the rest in their default order. */
export function arrangeCards<Card extends { readonly key: string }>(
  cards: readonly Card[],
  order: readonly string[],
): Card[] {
  const ranked = order.flatMap((key) => cards.filter((card) => card.key === key));
  return [...ranked, ...cards.filter((card) => !order.includes(card.key))];
}

/**
 * The saved order after a drop. Only the moved card changes place: just before its new successor
 * among the shown cards, or just after its new predecessor when it lands last. Shown cards not yet
 * arranged join at the end; arranged cards that are not shown keep their places.
 */
export function dropCard(
  order: readonly string[],
  { moved, after }: { readonly moved: string; readonly after: readonly string[] },
): string[] {
  const arranged = new Set([...order, moved]);
  const rest = [
    ...order.filter((key) => key !== moved),
    ...after.filter((key) => !arranged.has(key)),
  ];
  const index = after.indexOf(moved);
  const successor = after[index + 1];
  const at =
    successor === undefined ? rest.indexOf(after[index - 1] ?? "") + 1 : rest.indexOf(successor);
  rest.splice(at, 0, moved);
  return rest;
}
