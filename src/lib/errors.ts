export class AuthzError extends Error {
  constructor(message = "You do not have permission to do this.") {
    super(message);
    this.name = "AuthzError";
  }
}

/** An expected, user-facing error. */
export class UserError extends Error {}

export class BillError extends UserError {
  constructor(message: string, readonly billId: string) { super(message); }
}
