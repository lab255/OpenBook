export class AbleOidcError extends Error {
  constructor(
    readonly status: 400 | 401 | 429 | 502,
    message: string,
  ) {
    super(message);
    this.name = 'AbleOidcError';
  }
}

/** The sign-in isn't waiting here any more: it was used, given up or too slow. */
export class AbleStateError extends AbleOidcError {
  constructor() {
    super(400, 'able callback state is invalid or expired');
  }
}
