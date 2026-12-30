/** An expected failure. `code` is a protocol error code or one of the app's own, and src/ui/messages.ts has the text for each. */
export class AppError extends Error {
  readonly code: string;
  constructor(code: string, options?: ErrorOptions) {
    super(code, options);
    this.code = code;
  }
}

/** What an IPC call returns, because Electron does not pass error properties to the renderer. */
export type Result<T> = { ok: true; value: T } | { ok: false; code: string };
