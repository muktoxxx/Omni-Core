/**
 * Text selection is off in the app UI. Long-pressing a card on Android
 * otherwise starts WebView text selection, whose handles/magnifier render
 * as giant blobs covering the screen on some OEM builds. Selection stays
 * available where it is actually needed: form fields, editable areas,
 * code blocks, and elements explicitly marked `.selectable` (note bodies).
 * CSS in styles.css is the first line; this guard is the second, for
 * WebViews that start a selection despite `user-select: none`.
 */
export const SELECTABLE_SELECTOR =
  "input, textarea, select, [contenteditable]:not([contenteditable='false']), pre, code, .selectable";

/** True when a selection/context-menu starting at `target` may proceed. */
export function isSelectableTarget(target: unknown): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null;
  return !!el && typeof el.closest === "function" && !!el.closest(SELECTABLE_SELECTOR);
}

/** Block selectstart/contextmenu outside selectable areas. Returns an uninstaller. */
export function installSelectionGuard(doc: Document = document): () => void {
  const block = (e: Event) => {
    if (!isSelectableTarget(e.target)) e.preventDefault();
  };
  doc.addEventListener("selectstart", block);
  doc.addEventListener("contextmenu", block);
  return () => {
    doc.removeEventListener("selectstart", block);
    doc.removeEventListener("contextmenu", block);
  };
}
