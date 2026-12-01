/** Reuses one made value while its key is unchanged and `ttlMs` has not passed; 0 never reuses. */
export function holdFor<K, V>(ttlMs: number, clock: () => number = () => performance.now()) {
  let held: { readonly key: K; readonly value: V; readonly until: number } | undefined;
  return (key: K, make: () => V): V => {
    const at = clock();
    if (held === undefined || held.key !== key || at >= held.until) {
      held = { key, value: make(), until: at + ttlMs };
    }
    return held.value;
  };
}
