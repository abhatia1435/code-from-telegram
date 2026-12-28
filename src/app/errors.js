export class InputError extends Error {}

export class CapacityError extends InputError {
  constructor(safeToRetry = false) {
    super(safeToRetry
      ? 'Codex rejected this request because its account quota is exhausted. No work started.'
      : 'Codex reached its account quota during this task. Changes may be partial. Check your files before continuing.')
    this.safeToRetry = safeToRetry
  }
}
