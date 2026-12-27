/**
 * Stack of owner-tagged values (the frame's Back action and main button).
 * A sheet opened over a screen registers its own value on top; when it
 * closes, the screen underneath must get its value back — with a single
 * slot the sheet's cleanup cleared the screen's Back for good.
 */
export interface OwnerEntry<T> {
  owner: symbol;
  value: T;
}

/**
 * Set (or clear, with null) one owner's value. A new owner goes on top;
 * re-setting an owner already in the stack updates its value in place,
 * keeping its position — a screen re-registering under an open sheet
 * must not jump above the sheet.
 */
export function setOwner<T>(stack: OwnerEntry<T>[], owner: symbol, value: T | null): OwnerEntry<T>[] {
  if (value === null) return stack.filter((e) => e.owner !== owner);
  return stack.some((e) => e.owner === owner)
    ? stack.map((e) => (e.owner === owner ? { owner, value } : e))
    : [...stack, { owner, value }];
}

/** The value currently in force: the top of the stack, or null when empty. */
export function topOwner<T>(stack: OwnerEntry<T>[]): T | null {
  return stack.length ? stack[stack.length - 1]!.value : null;
}
