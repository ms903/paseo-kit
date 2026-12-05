// The only module that touches browser globals. Every export checks Platform.OS and does nothing
// elsewhere; the desktop app is a browser too. The plugin typechecks without the DOM library, so
// this file declares just the parts of the browser it uses.
import { createElement, type ReactElement } from "react";
import { Platform } from "react-native";
import { sha256 } from "../shared/sha256";
import { snapToFrame } from "../shared/media";

export const isWeb = Platform.OS === "web";

interface Listenable {
  addEventListener(type: string, listener: (event: any) => void, options?: { once?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

interface TimeRangesLike {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

export interface VideoLike extends Listenable {
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly seeking: boolean;
  readonly readyState: number;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly buffered: TimeRangesLike;
  readonly isConnected: boolean;
  playbackRate: number;
  muted: boolean;
  volume: number;
  src: string;
  disableRemotePlayback?: boolean;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  requestVideoFrameCallback?(callback: (now: number, metadata: { mediaTime: number }) => void): number;
  cancelVideoFrameCallback?(handle: number): void;
}

interface SourceBufferLike extends Listenable {
  readonly updating: boolean;
  readonly buffered: TimeRangesLike;
  mode: string;
  timestampOffset: number;
  appendBuffer(data: Uint8Array): void;
  remove(start: number, end: number): void;
  abort(): void;
  changeType?(type: string): void;
}

interface MediaSourceLike extends Listenable {
  readonly readyState: "closed" | "open" | "ended";
  duration: number;
  addSourceBuffer(type: string): SourceBufferLike;
  endOfStream(): void;
}

interface MediaSourceClass {
  new (): MediaSourceLike;
  isTypeSupported(type: string): boolean;
}

interface WritableLike {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

interface DomElement extends Listenable {
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  appendChild(child: DomElement): void;
  remove(): void;
  click(): void;
  files?: ArrayLike<WebFile> | null;
  multiple?: boolean;
  type?: string;
  tagName?: string;
  isContentEditable?: boolean;
  closest?(selector: string): unknown;
  contains?(other: unknown): boolean;
}

/** A file picked or dropped in the browser. */
export interface WebFile {
  readonly name: string;
  readonly size: number;
  /** Milliseconds since the epoch; part of how an interrupted upload recognizes its file. */
  readonly lastModified?: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

declare const window: Listenable & {
  MediaSource?: MediaSourceClass;
  ManagedMediaSource?: MediaSourceClass;
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{ createWritable(): Promise<WritableLike> }>;
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(handle: number): void;
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
};
declare const document: Listenable & { createElement(tag: string): DomElement; body: DomElement; activeElement: DomElement | null };
declare const navigator: { platform?: string; userAgent?: string } | undefined;

/** Shortcut hints show ⌘ on macOS and Ctrl elsewhere. */
export const isMac = isWeb && /mac/i.test(navigator?.platform ?? navigator?.userAgent ?? "");

// React Native types Blob with string parts only; browsers also take binary ones.
const WebBlob = Blob as unknown as new (parts: readonly Uint8Array[], options: { type: string }) => Blob;

const H264_TYPE = 'video/mp4; codecs="avc1.640028, mp4a.40.2"';

function mediaSourceClass(): MediaSourceClass | null {
  if (!isWeb) return null;
  return window.ManagedMediaSource ?? window.MediaSource ?? null;
}

/** Playback in this client needs Media Source Extensions: browsers and the desktop app have them. */
export function supportsStreaming(): boolean {
  return mediaSourceClass() !== null;
}

/** Whether H.264 video and AAC audio can be appended, so the daemon may skip converting. */
export function supportsH264(): boolean {
  const source = mediaSourceClass();
  try {
    return source ? source.isTypeSupported(H264_TYPE) : false;
  } catch {
    return false;
  }
}

/** A bare `<video>` element; the player drives it through the element `onElement` receives. */
export function VideoSurface({ onElement, hidden }: { onElement: (element: VideoLike | null) => void; hidden?: boolean }): ReactElement | null {
  if (!isWeb) return null;
  return createElement("video", {
    ref: onElement,
    playsInline: true,
    preload: "auto",
    disablePictureInPicture: false,
    style: hidden
      ? { width: 1, height: 1, opacity: 0, position: "absolute", pointerEvents: "none" }
      : { width: "100%", height: "100%", objectFit: "contain", backgroundColor: "#000", display: "block" },
  });
}

export interface StreamSession {
  sessionId: string;
  start: number;
  mimeType: string;
  mode: "copy" | "bridge" | "transcode" | "audio";
  width: number | null;
  height: number | null;
  encoder: string | null;
}

export interface StreamSource {
  open(start: number): Promise<StreamSession>;
  read(sessionId: string): Promise<{ bytes: Uint8Array; done: boolean }>;
  close(sessionId: string): void;
}

export interface PlayerEvents {
  onSession?(session: StreamSession): void;
  onBuffered?(ranges: [number, number][]): void;
  onError?(message: string | null): void;
}

function rangesOf(buffered: TimeRangesLike | undefined): [number, number][] {
  if (!buffered) return [];
  const ranges: [number, number][] = [];
  for (let index = 0; index < buffered.length; index += 1) ranges.push([buffered.start(index), buffered.end(index)]);
  return ranges;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface StreamPlayer {
  destroy(): void;
  bufferedRanges(): [number, number][];
}

/**
 * Plays a daemon file through Media Source Extensions. It keeps `lookahead` seconds buffered past
 * the playhead, reading from one daemon session at a time; a seek outside the buffer closes that
 * session and opens one at the new time. Sessions report where their first sample sits, which
 * becomes the SourceBuffer timestampOffset, so data from different sessions lines up.
 *
 * Implemented as a closure factory rather than an ES class so the Paseo client compiler never
 * emits anonymous `class {` expressions rejected by Hermes on mobile.
 */
export function createStreamPlayer(
  video: VideoLike,
  source: StreamSource,
  duration: number,
  fps: number | null,
  lookahead: number,
  events: PlayerEvents,
  initialTime = 0,
): StreamPlayer {
  const MediaSourceType = mediaSourceClass();
  if (!MediaSourceType) throw new Error("This client cannot stream media");
  const mediaSource = new MediaSourceType();
  if (window.ManagedMediaSource) video.disableRemotePlayback = true;
  const objectUrl = URL.createObjectURL(mediaSource as unknown as Blob);

  let buffer: SourceBufferLike | null = null;
  let mimeType: string | null = null;
  let session: StreamSession | null = null;
  /** The time the current session was opened for; a copy session starts earlier, at a keyframe. */
  let sessionTarget = 0;
  let destroyed = false;
  let wakeUp: (() => void) | null = null;
  /** Set while a read is in flight; a seek or destroy calls it so the loop can move on without that read. */
  let interruptRead: (() => void) | null = null;
  const delivered = new WeakSet<StreamSession>();
  let stalledAt: number | null = null;
  let failures = 0;
  let waitingForSeek = false;
  /** Where playback should start; applied once the element knows the media. */
  let pendingInitialTime: number | null = initialTime > 0 ? initialTime : null;

  function bufferedRanges(): [number, number][] {
    return rangesOf(buffer?.buffered);
  }

  const wake = () => {
    const resolve = wakeUp;
    wakeUp = null;
    resolve?.();
  };

  const onMetadata = () => {
    if (pendingInitialTime === null) return;
    const target = pendingInitialTime;
    pendingInitialTime = null;
    video.currentTime = target;
  };

  const onSeeking = () => {
    stalledAt = null;
    waitingForSeek = false;
    failures = 0;
    events.onError?.(null);
    wake();
    interruptRead?.();
  };

  /**
   * The next piece of the session, or null when a seek moved somewhere the session will not
   * reach. A read waits on the host for data, up to a long poll; without this a seek would sit
   * behind the old session's read before opening a new one.
   */
  async function readOrSeek(activeSession: StreamSession): Promise<{ bytes: Uint8Array; done: boolean } | null> {
    const read = source.read(activeSession.sessionId);
    for (;;) {
      const interrupted = new Promise<null>((resolve) => {
        interruptRead = () => resolve(null);
      });
      const result = await Promise.race([read, interrupted]).finally(() => {
        interruptRead = null;
      });
      if (result) return result;
      if (destroyed) {
        read.catch(() => undefined);
        return null;
      }
      const from = plan();
      if (from !== null && !keeps(activeSession, from)) {
        read.catch(() => undefined);
        return null;
      }
    }
  }

  function sleep(ms: number | null): Promise<void> {
    return new Promise((resolve) => {
      const timer = ms === null ? null : setTimeout(() => wake(), ms);
      wakeUp = () => {
        if (timer) clearTimeout(timer);
        resolve();
      };
    });
  }

  /** Where the buffer should grow from next, or null when it is far enough ahead. */
  function plan(): number | null {
    const current = pendingInitialTime ?? video.currentTime;
    const end = duration > 0 ? duration : Number.POSITIVE_INFINITY;
    if (current >= end - 0.05) return null;
    const range = bufferedRanges().find(([start, stop]) => current >= start - 0.2 && current < stop - 0.05);
    const from = range ? range[1] : current;
    if (range && (range[1] >= end - 0.25 || range[1] - current >= lookahead)) return null;
    if (stalledAt !== null && Math.abs(from - stalledAt) < 0.1) return null;
    return from;
  }

  /** End of the buffered stretch the current session is extending. */
  function frontier(activeSession: StreamSession): number {
    const range = bufferedRanges().find(([start, stop]) => activeSession.start >= start - 0.3 && activeSession.start <= stop + 0.3);
    return range ? range[1] : activeSession.start;
  }

  /**
   * Whether the running session will deliver `from` without reopening. It does when it is extending
   * the stretch that ends at `from`, and also while it is still catching up to the time it was
   * opened for: a stream copy starts at the keyframe before that time, which in footage with long
   * GOPs can be ten seconds or more earlier, so the first reads land before the playhead.
   */
  function keeps(activeSession: StreamSession, from: number): boolean {
    const edge = frontier(activeSession);
    if (Math.abs(edge - from) <= 0.35) return true;
    const catchingUp = from >= activeSession.start - 0.3 && edge <= from + 0.35;
    return catchingUp && (Math.abs(from - sessionTarget) <= 0.5 || from - edge <= 3);
  }

  function idle(): Promise<void> {
    const current = buffer;
    if (!current || !current.updating) return Promise.resolve();
    return new Promise((resolve) => current.addEventListener("updateend", () => resolve(), { once: true }));
  }

  async function update(action: (sourceBuffer: SourceBufferLike) => void): Promise<void> {
    const current = buffer!;
    await idle();
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        current.removeEventListener("updateend", done);
        current.removeEventListener("error", failed);
        resolve();
      };
      const failed = () => {
        current.removeEventListener("updateend", done);
        current.removeEventListener("error", failed);
        reject(new Error("The browser could not decode this media"));
      };
      current.addEventListener("updateend", done);
      current.addEventListener("error", failed);
      try {
        action(current);
      } catch (error) {
        current.removeEventListener("updateend", done);
        current.removeEventListener("error", failed);
        reject(error);
      }
    });
  }

  async function evict(): Promise<void> {
    const current = video.currentTime;
    if (current > 25) await update((sourceBuffer) => sourceBuffer.remove(0, current - 20));
    const far = current + lookahead + 20;
    const last = bufferedRanges().at(-1);
    if (last && last[1] > far) await update((sourceBuffer) => sourceBuffer.remove(far, Math.max(far + 1, last[1] + 1)));
  }

  async function append(bytes: Uint8Array): Promise<void> {
    try {
      await update((sourceBuffer) => sourceBuffer.appendBuffer(bytes));
    } catch (error) {
      if ((error as { name?: string }).name !== "QuotaExceededError") throw error;
      await evict();
      await update((sourceBuffer) => sourceBuffer.appendBuffer(bytes));
    }
  }

  async function openAt(from: number): Promise<StreamSession> {
    if (session) source.close(session.sessionId);
    session = null;
    const opened = performance.now();
    const nextSession = await source.open(snapToFrame(from, fps));
    trace(`open ${from.toFixed(4)} → ${nextSession.mode}${nextSession.encoder ? `/${nextSession.encoder}` : ""} start ${nextSession.start.toFixed(3)} in ${Math.round(performance.now() - opened)} ms`);
    if (destroyed) {
      source.close(nextSession.sessionId);
      return nextSession;
    }
    if (!buffer) {
      buffer = mediaSource.addSourceBuffer(nextSession.mimeType);
      buffer.mode = "segments";
    } else {
      await idle();
      // Drops the half box the previous session may have left, so the new init segment parses.
      if (mediaSource.readyState === "open") buffer.abort();
      if (nextSession.mimeType !== mimeType && buffer.changeType) buffer.changeType(nextSession.mimeType);
    }
    mimeType = nextSession.mimeType;
    buffer.timestampOffset = nextSession.start;
    session = nextSession;
    sessionTarget = from;
    events.onSession?.(nextSession);
    return nextSession;
  }

  function finishIfComplete(): void {
    const current = buffer;
    if (!current || current.updating || mediaSource.readyState !== "open" || duration <= 0) return;
    const playhead = video.currentTime;
    const range = bufferedRanges().find(([start, stop]) => playhead >= start - 0.2 && playhead <= stop + 0.05);
    if (range && range[1] >= duration - 0.3) {
      try {
        mediaSource.endOfStream();
      } catch {
        // A later append reopens the source; nothing to do.
      }
    }
  }

  async function run(): Promise<void> {
    while (!destroyed) {
      if (waitingForSeek) {
        await sleep(null);
        continue;
      }
      try {
        const from = plan();
        if (from === null) {
          finishIfComplete();
          await sleep(1000);
          continue;
        }
        let activeSession = session;
        if (!activeSession || !keeps(activeSession, from)) activeSession = await openAt(from);
        if (destroyed) break;
        const before = frontier(activeSession);
        const reading = performance.now();
        const piece = await readOrSeek(activeSession);
        if (!piece || destroyed || session !== activeSession) continue;
        const { bytes, done } = piece;
        if (bytes.length > 0) {
          await append(bytes);
          delivered.add(activeSession);
        }
        trace(`read ${bytes.length} B in ${Math.round(performance.now() - reading)} ms${done ? " (done)" : ""}, frontier ${frontier(activeSession).toFixed(2)}`);
        if (done) {
          session = null;
          // A session that ends after delivering media (a bridge stops at the next keyframe) is
          // followed by the next one; only one that ends with nothing at all marks a dead end.
          if (!delivered.has(activeSession) && frontier(activeSession) <= before + 0.05) stalledAt = from;
        }
        failures = 0;
        events.onBuffered?.(bufferedRanges());
      } catch (error) {
        if (destroyed) break;
        const message = errorMessage(error);
        session = null;
        if (/expired/i.test(message)) continue;
        failures += 1;
        if (failures >= 2) {
          events.onError?.(message);
          waitingForSeek = true;
        } else {
          await sleep(800);
        }
      }
    }
  }

  const onSourceOpen = () => {
    if (destroyed) return;
    if (duration > 0) {
      try {
        mediaSource.duration = duration;
      } catch {
        // Some browsers refuse while a buffer exists; the media's own duration applies then.
      }
    }
    void run();
  };

  mediaSource.addEventListener("sourceopen", onSourceOpen, { once: true });
  video.src = objectUrl;
  video.addEventListener("loadedmetadata", onMetadata);
  video.addEventListener("seeking", onSeeking);
  video.addEventListener("timeupdate", wake);
  video.addEventListener("play", wake);

  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      mediaSource.removeEventListener("sourceopen", onSourceOpen);
      video.removeEventListener("loadedmetadata", onMetadata);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("timeupdate", wake);
      video.removeEventListener("play", wake);
      if (session) source.close(session.sessionId);
      session = null;
      const stopRead = interruptRead;
      interruptRead = null;
      stopRead?.();
      wake();
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {
        // The element may already be gone.
      }
      URL.revokeObjectURL(objectUrl);
    },
    bufferedRanges,
  };
}

/** Stream timings in the console when `globalThis.__mediaStudioDebug` is set. */
function trace(message: string): void {
  if ((globalThis as { __mediaStudioDebug?: boolean }).__mediaStudioDebug) console.log(`media-studio stream: @${Math.round(performance.now())} ${message}`);
}

/** Full screen for the element behind a view; ignored where the browser refuses. */
export function toggleFullscreen(element: unknown): void {
  if (!isWeb || !element) return;
  const doc = document as unknown as { fullscreenElement: unknown; exitFullscreen?: () => Promise<void> };
  if (doc.fullscreenElement) {
    void doc.exitFullscreen?.().catch(() => undefined);
    return;
  }
  const target = element as { requestFullscreen?: () => Promise<void> };
  void target.requestFullscreen?.().catch(() => undefined);
}

/** Calls `callback` with the media time of every presented frame while the element plays. */
export function watchFrames(video: VideoLike, callback: (time: number) => void): () => void {
  if (!isWeb) return () => {};
  let active = true;
  let handle = 0;
  if (video.requestVideoFrameCallback) {
    const step = (_now: number, metadata: { mediaTime: number }) => {
      if (!active) return;
      callback(metadata.mediaTime);
      handle = video.requestVideoFrameCallback!(step);
    };
    handle = video.requestVideoFrameCallback(step);
    return () => {
      active = false;
      video.cancelVideoFrameCallback?.(handle);
    };
  }
  const tick = () => {
    if (!active) return;
    callback(video.currentTime);
    handle = window.requestAnimationFrame(tick);
  };
  handle = window.requestAnimationFrame(tick);
  return () => {
    active = false;
    window.cancelAnimationFrame(handle);
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Opens the browser's file picker. Resolves with nothing when the user closes it. */
export function pickFiles(): Promise<WebFile[]> {
  if (!isWeb) return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.style.display = "none";
    let settled = false;
    const done = (files: WebFile[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => done(Array.from(input.files ?? [])));
    input.addEventListener("cancel", () => done([]));
    document.body.appendChild(input);
    input.click();
  });
}

/**
 * Accepts files dragged onto `node`, the element behind a React Native view on the web. Returns
 * the cleanup, or a no-op when `node` is not an element.
 */
export function attachDropTarget(
  node: unknown,
  handlers: { onFiles(files: WebFile[]): void; onHover(active: boolean): void },
): () => void {
  if (!isWeb || !node || typeof (node as Listenable).addEventListener !== "function") return () => {};
  const element = node as Listenable & { contains?(other: unknown): boolean };
  let depth = 0;
  const hasFiles = (event: { dataTransfer?: { types?: ArrayLike<string> } }) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");
  const onEnter = (event: any) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth += 1;
    handlers.onHover(true);
  };
  const onOver = (event: any) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const onLeave = (event: any) => {
    if (!hasFiles(event)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) handlers.onHover(false);
  };
  const onDrop = (event: any) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth = 0;
    handlers.onHover(false);
    const files = Array.from((event.dataTransfer?.files ?? []) as ArrayLike<WebFile>);
    if (files.length > 0) handlers.onFiles(files);
  };
  element.addEventListener("dragenter", onEnter);
  element.addEventListener("dragover", onOver);
  element.addEventListener("dragleave", onLeave);
  element.addEventListener("drop", onDrop);
  return () => {
    element.removeEventListener("dragenter", onEnter);
    element.removeEventListener("dragover", onOver);
    element.removeEventListener("dragleave", onLeave);
    element.removeEventListener("drop", onDrop);
  };
}

/** Files up to this size download through the browser's own flow, straight to Downloads. */
const MEMORY_DOWNLOAD_BYTES = 32 * 1024 * 1024;
/** Largest file assembled in memory when the browser cannot write to disk as it goes. */
const MAX_MEMORY_DOWNLOAD_BYTES = 64 * 1024 * 1024;

export interface SaveSink {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface SaveCanceledError extends Error {
  readonly saveCanceled: true;
}

export function createSaveCanceledError(): SaveCanceledError {
  const error = new Error("Canceled") as SaveCanceledError;
  error.name = "SaveCanceledError";
  (error as { saveCanceled: true }).saveCanceled = true;
  return error;
}

export function isSaveCanceledError(error: unknown): error is SaveCanceledError {
  return error instanceof Error && (error as { saveCanceled?: unknown }).saveCanceled === true;
}

/**
 * Where a download goes. Large files are written to disk piece by piece through the save dialog
 * where the browser has one (Chrome, Edge, the desktop app); everything else is collected in
 * memory and handed to the browser's download flow. Call it straight from the press handler:
 * browsers only show the save dialog during a user gesture.
 */
export async function openSaveSink(name: string, size: number): Promise<SaveSink> {
  if (!isWeb) throw new Error("Downloads work in the desktop app and browsers");
  if (size > MEMORY_DOWNLOAD_BYTES && window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: name });
      const writable = await handle.createWritable();
      return {
        write: (bytes) => writable.write(bytes),
        close: () => writable.close(),
        abort: () => writable.abort().catch(() => undefined),
      };
    } catch (error) {
      if ((error as { name?: string }).name === "AbortError") throw createSaveCanceledError();
      // No dialog available here (an embedded or headless browser); collect in memory instead.
    }
  }
  if (size > MAX_MEMORY_DOWNLOAD_BYTES) {
    throw new Error("Streaming file saving is unavailable for this download.");
  }
  const parts: Uint8Array[] = [];
  return {
    async write(bytes) {
      parts.push(bytes);
    },
    async close() {
      const url = URL.createObjectURL(new WebBlob(parts, { type: "application/octet-stream" }));
      const link = document.createElement("a");
      link.setAttribute("href", url);
      link.setAttribute("download", name);
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      parts.length = 0;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    async abort() {
      parts.length = 0;
    },
  };
}

export interface KeyInfo {
  key: string;
  code: string;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  repeat: boolean;
}

function isEditable(target: DomElement | null): boolean {
  if (!target) return false;
  const tag = (target.tagName ?? "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable === true;
}

interface Rectangular {
  getClientRects?(): ArrayLike<unknown>;
  contains?(other: unknown): boolean;
}

/** Whether the element behind a view is laid out on screen; false inside a hidden tab. */
export function isShown(element: unknown): boolean {
  if (!isWeb || !element) return false;
  const rects = (element as Rectangular).getClientRects?.();
  return !!rects && rects.length > 0;
}

/** Nothing else has keyboard focus: the page itself, or something inside `root`, has it. */
export function focusIsFree(root: unknown): boolean {
  if (!isWeb) return false;
  const active = document.activeElement as unknown;
  if (!active || active === (document.body as unknown)) return true;
  return !!root && !!(root as Rectangular).contains?.(active);
}

/**
 * Keyboard shortcuts for the player that was used last. `handler` returns true when it used the
 * key. Keys typed into text fields, or with Cmd or Ctrl held, are left alone.
 */
export function listenForKeys(handler: (key: KeyInfo) => boolean): () => void {
  if (!isWeb) return () => {};
  const listener = (event: any) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey) return;
    if (isEditable(event.target as DomElement | null) || isEditable(document.activeElement)) return;
    if (handler(event as KeyInfo)) event.preventDefault();
  };
  window.addEventListener("keydown", listener);
  return () => window.removeEventListener("keydown", listener);
}

/** JSON from the browser's local storage, or null where there is none (native apps, private mode). */
export function readStored<T>(key: string): T | null {
  if (!isWeb) return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: unknown): void {
  if (!isWeb) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Full or unavailable storage: the memory is a convenience.
  }
}

/** Runs `callback` when the page is about to be hidden or unloaded. */
export function onPageHide(callback: () => void): () => void {
  if (!isWeb) return () => {};
  const listener = () => callback();
  window.addEventListener("pagehide", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("pagehide", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

/** Full-content fingerprint with bounded memory: SHA-256 over SHA-256 digests of 4 MiB pieces. */
export async function fileFingerprint(file: WebFile, stopped?: () => boolean): Promise<string> {
  const piece = 4 * 1024 * 1024;
  const digests = new Uint8Array(Math.max(1, Math.ceil(file.size / piece)) * 32);
  for (let offset = 0; offset < file.size; offset += piece) {
    if (stopped?.()) throw new Error("Canceled");
    const hash = sha256(new Uint8Array(await file.slice(offset, Math.min(file.size, offset + piece)).arrayBuffer()));
    digests.set(hash, Math.floor(offset / piece) * 32);
  }
  const result = sha256(digests);
  return `sha256-tree-v1:${[...result].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
