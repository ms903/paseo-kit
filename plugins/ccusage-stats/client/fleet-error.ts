export type FleetErrorKey =
  | "peerErrorRequestTimeout"
  | "peerErrorConnectionLost"
  | "peerErrorHostReconnected"
  | "peerErrorHostUnavailable"
  | "peerErrorPluginUnready"
  | "peerErrorNoReadyHosts"
  | "peerErrorRevisionMismatch"
  | "peerErrorSessionReadCancelled"
  | "peerErrorRequestReadCancelled"
  | "peerErrorInvalidPageSize";

const TIMEOUT_CODES = new Set([
  "daemon_request_timeout",
  "etimedout",
  "esockettimedout",
  "und_err_connect_timeout",
  "und_err_headers_timeout",
  "request_timeout",
]);

const PLUGIN_UNREADY_CODES = new Set([
  "plugin_not_found",
  "plugin_not_running",
  "plugin_not_loaded",
  "plugin_disabled",
  "plugin_unavailable",
  "unknown_plugin",
  "method_not_found",
  "rpc_not_found",
]);

const CONNECTION_LOST_CODES = new Set([
  "daemon_connection_lost",
  "econnreset",
  "econnrefused",
  "ehostunreach",
  "enetunreach",
  "epipe",
  "enotfound",
  "eai_again",
  "err_socket_closed",
]);

const HOST_UNAVAILABLE_CODES = new Set([
  "unavailable",
  "host_unavailable",
  "daemon_unavailable",
]);

/**
 * Extracts an error message while preserving structured SDK `code` and `name` metadata
 * (such as `@getpaseo/client` `DaemonConnectionError` / `DaemonRpcError`) so downstream
 * UI formatting can reliably localize transport and RPC failures.
 */
export function extractFleetError(error: unknown): string {
  if (error == null) return "";
  if (typeof error === "string") return error;
  if (typeof error === "object") {
    const rec = error as {
      message?: unknown;
      userMessage?: unknown;
      code?: unknown;
      name?: unknown;
    };
    const base =
      typeof rec.userMessage === "string" && rec.userMessage.trim()
        ? rec.userMessage.trim()
        : error instanceof Error
          ? error.message
          : typeof rec.message === "string"
            ? rec.message
            : String(error);
    const code = typeof rec.code === "string" ? rec.code.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const parts = [base.trim()].filter(Boolean);
    if (code && !new RegExp(`(?:^|\\s)code=${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`).test(base)) {
      parts.push(`code=${code}`);
    }
    if (
      name &&
      name !== "Error" &&
      !new RegExp(`(?:^|\\s)errorName=${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`).test(base)
    ) {
      parts.push(`errorName=${name}`);
    }
    return parts.join(" ");
  }
  return String(error);
}

export function parseFleetErrorSegment(segment: string): {
  cleaned: string;
  code: string;
  errorName: string;
} {
  let code = "";
  let errorName = "";
  const tokenRegex = /(?:^|\s)(?:requestType=([\w.-]+)|code=([\w.-]+)|errorName=([\w.-]+))(?=\s|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(segment)) !== null) {
    if (match[2]) code = match[2].toLowerCase();
    if (match[3]) errorName = match[3].toLowerCase();
  }

  let cleaned = segment.trim();
  while (/^request\s+failed:\s*/i.test(cleaned)) {
    cleaned = cleaned.replace(/^request\s+failed:\s*/i, "").trim();
  }
  cleaned = cleaned
    .replace(/(?:^|\s+)(?:requestType=[\w.-]+|code=[\w.-]+|errorName=[\w.-]+)(?=\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  while (/^request\s+failed:\s*/i.test(cleaned)) {
    cleaned = cleaned.replace(/^request\s+failed:\s*/i, "").trim();
  }

  return { cleaned, code, errorName };
}

export function classifyFleetError(segment: string): FleetErrorKey | null {
  const { cleaned, code, errorName } = parseFleetErrorSegment(segment);
  const lower = cleaned.toLowerCase();

  if (lower === "no ready hosts") return "peerErrorNoReadyHosts";
  if (lower === "host reconnected") return "peerErrorHostReconnected";
  if (lower === "host unavailable") return "peerErrorHostUnavailable";
  if (lower === "usage report revision mismatch") return "peerErrorRevisionMismatch";
  if (lower === "session read cancelled") return "peerErrorSessionReadCancelled";
  if (lower === "request read cancelled") return "peerErrorRequestReadCancelled";
  if (lower === "invalid request page size") return "peerErrorInvalidPageSize";

  if (
    TIMEOUT_CODES.has(code) ||
    errorName === "pingtimeouterror" ||
    errorName === "timeouterror" ||
    lower === "daemon_request_timeout" ||
    /^timed?\s*out\b/i.test(cleaned) ||
    /^timeout\s+waiting\b/i.test(cleaned) ||
    /^no\s+response\s+to\b/i.test(cleaned) ||
    /^(?:ping|connection|liveness\s+check|request|rpc)\s+timed?\s*out\b/i.test(cleaned)
  ) {
    return "peerErrorRequestTimeout";
  }

  if (
    PLUGIN_UNREADY_CODES.has(code) ||
    /\bplugin\b.*\b(?:not\s+(?:running|found|loaded|installed|registered|enabled|active|ready)|disabled|stopped|unavailable)\b/i.test(cleaned) ||
    /\b(?:unknown|unregistered|missing)\s+plugin\b/i.test(cleaned) ||
    /^(?:no\s+handler|unknown\s+(?:rpc\s+)?method|method\s+not\s+(?:found|registered))\b/i.test(cleaned) ||
    /^update\s+the\s+host\s+to\s+use\s+plugin\b/i.test(cleaned)
  ) {
    return "peerErrorPluginUnready";
  }

  if (
    CONNECTION_LOST_CODES.has(code) ||
    errorName === "daemonconnectionerror" ||
    lower === "daemon_connection_lost" ||
    /^transport\s+(?:not\s+connected|closed|error|disconnected)\b/i.test(cleaned) ||
    /^connection\s+(?:lost|closed|changed|refused|reset|aborted|dropped|failed)\b/i.test(cleaned) ||
    /^websocket\s+(?:not\s+open|closed|error|disconnected|is\s+not\s+available)\b/i.test(cleaned) ||
    /^(?:socket\s+hang\s*up|network\s+error|failed\s+to\s+fetch|econnrefused|econnreset)\b/i.test(cleaned)
  ) {
    return "peerErrorConnectionLost";
  }

  if (HOST_UNAVAILABLE_CODES.has(code)) {
    return "peerErrorHostUnavailable";
  }

  return null;
}
