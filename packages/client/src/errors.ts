/** One invalid custom field value, as the API reports it: `path` looks like `links[2].url`. */
export interface FieldIssue {
  path: string;
  message: string;
}

/**
 * Thrown for every failed request. `status` is the HTTP status, or 0 when no response arrived
 * (network failure, timeout, aborted request). `code` is the API's `error` value
 * (`not_found`, `unauthorized`, `invalid_request` ...) or `network_error` / `invalid_response`.
 */
export class NodePressError extends Error {
  override readonly name = 'NodePressError';
  readonly status: number;
  readonly code: string;
  /** Per-field problems of a rejected write (`meta` validation). */
  readonly issues: readonly FieldIssue[];
  /** The decoded JSON error body, when there was one. */
  readonly body: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { issues?: readonly FieldIssue[]; body?: unknown; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.status = status;
    this.code = code;
    this.issues = options.issues ?? [];
    this.body = options.body;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }

  /** 401 or 403: missing or insufficient credentials, or anonymous reads are switched off. */
  get isAuthError(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

export function isNodePressError(value: unknown): value is NodePressError {
  return value instanceof NodePressError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Builds the error for a non-2xx response from its (possibly missing or non-JSON) body. */
export function errorFromResponse(status: number, body: unknown): NodePressError {
  if (!isRecord(body)) {
    return new NodePressError(status, `http_${status}`, `Request failed with status ${status}`, {
      body,
    });
  }
  const code = typeof body.error === 'string' ? body.error : `http_${status}`;
  const message =
    typeof body.message === 'string'
      ? body.message
      : `Request failed with status ${status} (${code})`;
  const issues = Array.isArray(body.issues)
    ? body.issues.flatMap((issue): FieldIssue[] =>
        isRecord(issue) && typeof issue.message === 'string'
          ? [{ path: typeof issue.path === 'string' ? issue.path : '', message: issue.message }]
          : [],
      )
    : [];
  return new NodePressError(status, code, message, { issues, body });
}
