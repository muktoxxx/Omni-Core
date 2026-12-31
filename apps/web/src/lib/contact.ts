import { saveBlob } from "./api";
import type { ProjectPerson } from "./types";

/** Contact copy/share helpers. The text/vCard builders are pure (unit-testable);
 *  copy/share wrap the browser APIs with fallbacks. */

export interface ContactLike {
  name: string;
  role?: string | null;
  phone?: string | null;
  /** Project / company the person belongs to, when known. */
  org?: string | null;
}

export const contactOf = (p: ProjectPerson, org?: string | null): ContactLike =>
  ({ name: p.name, role: p.role, phone: p.phone, org: org ?? null });

/** Plain-text contact card, e.g. for WhatsApp / SMS / email paste. */
export function contactText(c: ContactLike): string {
  const lines = [c.name.trim()];
  const sub = [c.role?.trim(), c.org?.trim()].filter(Boolean).join(" · ");
  if (sub) lines.push(sub);
  if (c.phone?.trim()) lines.push(c.phone.trim());
  return lines.join("\n");
}

const vcfEscape = (v: string): string =>
  v.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");

/** vCard 3.0 — the format Android/iOS contacts import without complaint. */
export function vcfText(c: ContactLike): string {
  const lines = ["BEGIN:VCARD", "VERSION:3.0", `FN:${vcfEscape(c.name.trim())}`];
  if (c.org?.trim()) lines.push(`ORG:${vcfEscape(c.org.trim())}`);
  if (c.role?.trim()) lines.push(`TITLE:${vcfEscape(c.role.trim())}`);
  if (c.phone?.trim()) lines.push(`TEL;TYPE=CELL:${vcfEscape(c.phone.trim())}`);
  lines.push("END:VCARD");
  return lines.join("\r\n") + "\r\n";
}

export const vcfFilename = (c: ContactLike): string =>
  `${c.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "contact"}.vcf`;

/** Clipboard with a textarea fallback for older WebViews. True when copied. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fall through to the legacy path */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export type ShareResult = "shared" | "copied" | "cancelled" | "failed";

/** navigator.share when available, clipboard otherwise. A user-cancelled
 *  share sheet is reported as cancelled, never silently copied instead. */
export async function shareText(text: string, title?: string): Promise<ShareResult> {
  const nav = navigator as Navigator & { share?: (d: { title?: string; text: string }) => Promise<void> };
  if (nav.share) {
    try {
      await nav.share({ title, text });
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
      // Any other share failure falls back to copying.
    }
  }
  return (await copyText(text)) ? "copied" : "failed";
}

/** Share the .vcf as a file when the platform allows, else download it
 *  (through saveBlob, so the Android app lands it in Downloads). */
export async function shareVcf(c: ContactLike): Promise<"shared" | "downloaded" | "cancelled"> {
  const filename = vcfFilename(c);
  const blob = new Blob([vcfText(c)], { type: "text/vcard" });
  const file = new File([blob], filename, { type: "text/vcard" });
  const nav = navigator as Navigator & {
    canShare?: (d: { files: File[] }) => boolean;
    share?: (d: { files: File[]; title: string }) => Promise<void>;
  };
  if (nav.canShare?.({ files: [file] }) && nav.share) {
    try {
      await nav.share({ files: [file], title: c.name });
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "cancelled";
    }
  }
  await saveBlob(blob, filename);
  return "downloaded";
}
