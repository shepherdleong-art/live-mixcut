/** A review has one transport. Only the preview and position-dependent controls
 * subscribe to its clock; editing commands read its position when invoked. */
export function createReviewPlayhead() {
  let seconds = 0;
  const listeners = new Set<() => void>();
  return {
    read: () => seconds,
    seek(next: number) {
      if (next === seconds) return;
      seconds = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type ReviewPlayhead = ReturnType<typeof createReviewPlayhead>;
