/** Time source. Services take a Clock so tests can control time exactly. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** A manually advanced clock for deterministic tests and simulations. */
export class SimClock implements Clock {
  #ms: number;
  constructor(start: Date | string = "2026-01-01T00:00:00.000Z") {
    this.#ms = new Date(start).getTime();
  }
  now(): Date {
    return new Date(this.#ms);
  }
  advance(ms: number): void {
    if (ms < 0) throw new Error("SimClock cannot go backwards");
    this.#ms += ms;
  }
  advanceMinutes(m: number): void {
    this.advance(m * 60_000);
  }
}
