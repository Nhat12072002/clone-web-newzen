/** A mistake in how the command was called. The CLI prints it without a stack trace and exits with code 2. */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

/** A failed call to the NewZenSite API. `code` is one of UNAUTHORIZED, FORBIDDEN, NOT_FOUND, NETWORK, BAD_RESPONSE, HTTP, API. */
export class ApiError extends Error {
  constructor(message, { status = null, url = null, body = null, code = 'API' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.url = url;
    this.body = body;
    this.code = code;
  }
}
