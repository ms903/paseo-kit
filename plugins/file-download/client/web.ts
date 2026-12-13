// The only module that touches browser globals. Every export checks Platform.OS and does nothing
// elsewhere; the desktop app is a browser too and loads the same routes under paseo://app.
import { Platform } from "react-native";

interface DomElement {
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  appendChild(child: DomElement): void;
  remove(): void;
  click(): void;
}

interface EditableTarget {
  tagName?: string;
  isContentEditable?: boolean;
  closest?(selector: string): unknown;
}

declare const document:
  | {
      createElement(tag: string): DomElement;
      body: DomElement;
      activeElement?: EditableTarget | null;
    }
  | undefined;

interface SaveWritable {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

declare const window:
  | {
      showSaveFilePicker?(options: { suggestedName: string }): Promise<{ createWritable(): Promise<SaveWritable> }>;
    }
  | undefined;

declare const navigator: { platform?: string; userAgent?: string; userAgentData?: { platform?: string } } | undefined;

// React Native types Blob with string parts only; browsers also take binary ones.
const WebBlob = Blob as unknown as new (parts: readonly Uint8Array[], options: { type: string }) => Blob;

export const isWeb = Platform.OS === "web";

const isMac =
  isWeb && /mac/i.test(navigator?.userAgentData?.platform ?? navigator?.platform ?? navigator?.userAgent ?? "");

/** The save shortcut as this platform writes it. */
export const SAVE_SHORTCUT = isMac ? "⌘S" : "Ctrl+S";

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Hands the bytes to the browser's download flow under the given file name. */
export function saveFile(parts: readonly Uint8Array[], name: string): void {
  if (!isWeb || typeof document === "undefined") return;
  const url = URL.createObjectURL(new WebBlob(parts, { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", name);
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The download has its own reference by now; give slow browsers a moment anyway.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const COMMAND_CENTER_SELECTOR = '[data-testid="command-center-panel"], [data-testid="command-center-input"]';
const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], .cm-editor, .monaco-editor, .xterm';

/** True while focus is inside Paseo's Command Center overlay (which runs selected actions synchronously). */
export function isCommandCenterFocused(): boolean {
  if (!isWeb || typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!active) return false;
  return Boolean(active.closest?.(COMMAND_CENTER_SELECTOR));
}

/** True while focus is inside an editable input, code editor, or terminal so Mod+S is not intercepted. */
export function isEditableElementFocused(): boolean {
  if (!isWeb || typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!active) return false;
  if (active.isContentEditable) return true;
  if (/^(input|textarea|select)$/i.test(active.tagName ?? "")) return true;
  return Boolean(active.closest?.(EDITABLE_SELECTOR));
}

export interface SaveSink extends SaveWritable {
  validateSize(size: number): void;
}

/** Request the picker before RPC yields the user gesture; otherwise use a bounded Blob sink. */
export async function openSaveSink(name: string): Promise<SaveSink> {
  if (!isWeb) throw new Error("Downloads require a browser or desktop app");
  if (typeof window !== "undefined" && window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: name });
      const writable = await handle.createWritable();
      return { write: (bytes) => writable.write(bytes), close: () => writable.close(), abort: () => writable.abort(), validateSize() {} };
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") throw error;
      // Fall back to the browser's default download flow when the picker cannot be used.
    }
  }
  const limit = 64 * 1024 * 1024;
  let received = 0;
  const parts: Uint8Array[] = [];
  const validateSize = (size: number) => {
    if (size > limit) throw new Error("Streaming file saving is unavailable for this download.");
  };
  return {
    validateSize,
    async write(bytes) {
      validateSize(received + bytes.length);
      received += bytes.length;
      parts.push(bytes);
    },
    async close() {
      saveFile(parts, name);
      parts.length = 0;
    },
    async abort() {
      parts.length = 0;
    },
  };
}
