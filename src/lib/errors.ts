/** An expected failure. The message is safe to show to the user; the reason is safe to log. */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly reason: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}
