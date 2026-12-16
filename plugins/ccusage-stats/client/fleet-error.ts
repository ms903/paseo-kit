export type FleetErrorKey =
  | "peerErrorAuthentication"
  | "peerErrorSecureConnection"
  | "peerErrorProtocol"
  | "peerErrorCancelled"
  | "peerErrorRequestFailed"
  | "peerErrorCapacity"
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
  "connect_timeout",
  "connection_timeout",
  "liveness_timeout",
  "handshake_timeout",
  "rpc_timeout",
  "timeout",
]);

const PLUGIN_UNREADY_CODES = new Set([
  "plugin_not_found",
  "plugin_not_running",
  "plugin_not_ready",
  "plugin_not_installed",
  "plugin_not_enabled",
  "plugin_not_registered",
  "plugin_stopped",
  "plugin_method_not_found",
  "method_not_registered",
  "method_not_running",
  "plugin_method_not_running",
  "method_unavailable",
  "unknown_method",
  "rpc_method_not_found",
  "plugin_not_loaded",
  "plugin_disabled",
  "plugin_unavailable",
  "unknown_plugin",
  "method_not_found",
  "rpc_not_found",
]);

const CONNECTION_LOST_CODES = new Set([
  "daemon_connection_lost",
  "client_closed",
  "daemon_client_closed",
  "daemon_session_closed",
  "transport_not_connected",
  "connection_interrupted",
  "socket_closed",
  "disposed",
  "session_closed",
  "transport_closed",
  "transport_error",
  "connect_failed",
  "connection_lost",
  "connection_closed",
  "connection_reset",
  "econnaborted",
  "ehostdown",
  "enetdown",
  "econnreset",
  "econnrefused",
  "ehostunreach",
  "enetunreach",
  "epipe",
  "enotfound",
  "eai_again",
  "err_socket_closed",
  "err_stream_destroyed",
]);

const HOST_UNAVAILABLE_CODES = new Set([
  "unavailable",
  "host_unavailable",
  "host_offline",
  "daemon_unavailable",
]);

// Some SDK paths (notably close() while the RPC is queued) reject with plain Error.
const CONNECTION_MESSAGES = [
  /\b(?:daemon client closed|transport not connected|unexpected server response)\b/i,
  /^(?:(?:daemon|acp|rpc|plugin|host) )?(?:client|session|paseo api) (?:is |was |has been )?(?:closed|closing|disposed|disconnected)\b/i,
  /^(?:(?:daemon|host|acp|acp provider|websocket) )?(?:connection|transport|socket|websocket) (?:is |was |has been )?(?:closed|closing|lost|changed|reset|interrupted|aborted|dropped|disconnected)\b/i,
  /^(?:(?:daemon|host|websocket) )?(?:connection|transport|socket|websocket) (?:is )?(?:not (?:connected|open|available)|refused|failed|error|unavailable|send failed)\b/i,
  /^(?:(?:host |websocket )?handshake failed|host route failed|encrypted channel not ready|stale connection attempt|reconnecting)\b/i,
  /^failed to (?:connect|send hello message|allocate the SSH tunnel port)\b/i,
  /^(?:subscription (?:released|release failed|request failed)|heartbeat superseded|plugin catalog requires a connected host)\b/i,
  /^(?:acp process exited|acp session retired|paseo (?:closed|aborted) the acp connector)\b/i,
  /^(?:socket hang ?up|network error|failed to fetch)\b/i,
];

const PROTOCOL_MESSAGES = [
  /^(?:response validation failed|incompatible protocol version|invalid (?:host routing frame|frame transport|session inbound message))\b/i,
  /^(?:invalid (?:upgrade|sec-websocket-(?:accept|extensions)) header|maximum redirects exceeded)\b/i,
  /^server (?:sent (?:an? |no )(?:invalid )?(?:subprotocol|sec-websocket-extensions)|indicated an extension)\b/i,
  /^(?:plugin subscription .+ sent an invalid event|host omitted subscription|the host omitted its subscription)\b/i,
  /^(?:update the (?:managing daemon|destination daemon)|this daemon requires browser_host registration)\b/i,
];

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

// Reports carry strings and action callers join errors with newlines. JSON keeps each
// host and its entire error on one line, even when either contains colons or newlines.
const HOST_ERROR_PREFIX = "@fleet-host/1 ";

export function fleetHostError(hostLabel: string | undefined, error: unknown): string {
  const detail = extractFleetError(error);
  if (!detail.trim()) return "";
  if (!hostLabel || detail.startsWith(HOST_ERROR_PREFIX)) return detail;
  return HOST_ERROR_PREFIX + JSON.stringify({ hostLabel, detail });
}

export function fleetHostErrors(
  inputs: readonly { hostLabel: string; error?: unknown }[],
  attributeHosts = true,
): string[] {
  return inputs.flatMap(({ hostLabel, error }) => {
    const entry = fleetHostError(attributeHosts ? hostLabel : undefined, error);
    return entry ? [entry] : [];
  });
}

type FleetErrorEntry = { hostLabel?: string; detail: string };

export function fleetErrorEntries(error: unknown): FleetErrorEntry[] {
  const raw = extractFleetError(error);
  if (!raw.startsWith(HOST_ERROR_PREFIX)) return raw.trim() ? [{ detail: raw }] : [];
  return raw.split(/\r?\n/).map(line => {
    if (line.startsWith(HOST_ERROR_PREFIX)) {
      try {
        const value = JSON.parse(line.slice(HOST_ERROR_PREFIX.length));
        if (typeof value?.hostLabel === "string" && typeof value.detail === "string") {
          return { hostLabel: value.hostLabel, detail: value.detail };
        }
      } catch {
        // A malformed record has no trustworthy attribution.
      }
    }
    return { detail: line };
  });
}

export function parseFleetErrorSegment(segment: string) {
  let code = "";
  let errorName = "";
  // Error.toString() and the RPC wrapper may add one or more known prefixes.
  const cleaned = segment
    .replace(/(?:^|\s+)(requestType|code|errorName)=([^\s]*)/gi, (_, key: string, value: string) => {
      if (key.toLowerCase() === "code") code = value.toLowerCase();
      if (key.toLowerCase() === "errorname") errorName = value.toLowerCase();
      return " ";
    })
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:(?:Request failed|Error|Daemon\w+Error|PingTimeoutError|TimeoutError|AbortError):\s*)+/i, prefix => {
      const name = prefix.match(/Daemon\w+Error|PingTimeoutError|TimeoutError|AbortError/i);
      if (name && !errorName) errorName = name[0].toLowerCase();
      return "";
    });
  return { cleaned, code, errorName };
}

export function classifyFleetError(segment: string | ReturnType<typeof parseFleetErrorSegment>): FleetErrorKey | null {
  const { cleaned, code, errorName } = typeof segment === "string" ? parseFleetErrorSegment(segment) : segment;
  const lower = cleaned.toLowerCase();
  // Node also embeds socket codes in messages such as "read ECONNRESET".
  const socketCode = lower.match(/^(?:(?:read|write|connect|getaddrinfo) )?(e\w+)\b/)?.[1];
  const matchesCode = (codes: Set<string>) =>
    codes.has(code) || codes.has(lower) || (!!socketCode && codes.has(socketCode));

  if (lower === "no ready hosts") return "peerErrorNoReadyHosts";
  if (lower === "host reconnected") return "peerErrorHostReconnected";
  if (lower === "host unavailable" || matchesCode(HOST_UNAVAILABLE_CODES) ||
      /^(?:host(?: .+)?|the managing daemon) is offline\b/i.test(cleaned)) return "peerErrorHostUnavailable";
  if (lower === "usage report revision mismatch") return "peerErrorRevisionMismatch";
  if (lower === "session read cancelled") return "peerErrorSessionReadCancelled";
  if (lower === "request read cancelled") return "peerErrorRequestReadCancelled";
  if (lower === "invalid request page size") return "peerErrorInvalidPageSize";

  if (
    matchesCode(TIMEOUT_CODES) ||
    errorName === "pingtimeouterror" || errorName === "timeouterror" ||
    /^(?:timed? out|timeout waiting|no response to)\b/i.test(cleaned) ||
    /^(?:ping|connection|liveness check|latency measurement|request|rpc|(?:opening |websocket )?handshake|websocket|transport|socket) (?:has )?timed? ?out\b/i.test(cleaned) ||
    /^acp (?:provider|session|connector|agent)\b.* did not (?:initialize|close|terminate|accept cancel|publish initial commands)\b/i.test(cleaned)
  ) return "peerErrorRequestTimeout";

  if (
    matchesCode(PLUGIN_UNREADY_CODES) ||
    /\b(?:plugin|method|handler)\b.*\b(?:not (?:running|found|loaded|installed|registered|enabled|active|ready|available)|disabled|stopped|unavailable)\b/i.test(cleaned) ||
    /^(?:(?:unknown|unregistered|missing|invalid|no) (?:plugin )?(?:rpc )?(?:plugin|method|handler)|update the host to use plugin|useRpc must run inside|plugin translations have stopped)\b/i.test(cleaned)
  ) return "peerErrorPluginUnready";

  if (code === "authentication_failed" || errorName === "daemonauthenticationerror" ||
      /^(?:password required|incorrect password|ssh authentication or host verification failed)\b/i.test(cleaned)) {
    return "peerErrorAuthentication";
  }
  if (/^(?:(?:endpoint security|e2ee) handshake failed|daemon requires protected endpoint security|relay credentials require E2EE|daemonPublicKeyB64 is required)\b/i.test(cleaned)) {
    return "peerErrorSecureConnection";
  }
  if (code === "invalid_response" || code === "unsupported_capability" || errorName === "daemonprotocolerror" ||
      PROTOCOL_MESSAGES.some(pattern => pattern.test(cleaned))) {
    return "peerErrorProtocol";
  }
  if (code === "resource_limit" || /^(?:message is too large to send|(?:connected host|host socket) buffer limit reached)\b/i.test(cleaned)) {
    return "peerErrorCapacity";
  }
  if (errorName === "aborterror" || /^(?:(?:the|this) operation was aborted|request (?:aborted|cancelled|canceled)|paseo canceled the request)\b/i.test(cleaned)) {
    return "peerErrorCancelled";
  }

  if (
    matchesCode(CONNECTION_LOST_CODES) ||
    errorName === "daemonconnectionerror" || errorName === "daemonhellorejectederror" ||
    CONNECTION_MESSAGES.some(pattern => pattern.test(cleaned))
  ) return "peerErrorConnectionLost";

  if (!cleaned || errorName === "daemonrpcerror" || /(?:requestType|code|errorName)=/i.test(cleaned) ||
      /\b(?:request failed|daemon\w*error|daemon_\w+|plugin\.rpc\.)/i.test(cleaned)) {
    return "peerErrorRequestFailed";
  }
  return null;
}
