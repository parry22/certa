import { describe, expect, it } from "vitest";
import { confirmedReview } from "./review";
import type { ReconciliationRun } from "./types";

const ID = "0b9c6f3e-2a4d-4c1e-9f7a-1d2e3f4a5b6c";
const run = (id: string): ReconciliationRun => ({
  id,
  startedAt: "2026-12-04T00:00:00.000Z",
  finishedAt: "2026-12-04T00:00:01.000Z",
  checked: { locks: 1, pairs: 1, venues: 0 },
  mismatches: [],
  riskEventId: null,
  reviewedBy: null,
  reviewReason: null,
  reviewedAt: null,
});

describe("confirmedReview", () => {
  it("confirms a run that is no longer waiting for review", () => {
    expect(confirmedReview(ID, [])).toBe(ID);
    expect(confirmedReview(ID, [run("11111111-1111-4111-8111-111111111111")])).toBe(ID);
  });

  it("does not confirm a run that is still unreviewed (a crafted link)", () => {
    expect(confirmedReview(ID, [run(ID)])).toBeNull();
    expect(confirmedReview(ID.toUpperCase(), [run(ID)])).toBeNull();
  });

  it("does not confirm anything that is not a run id, or when the list did not load", () => {
    expect(confirmedReview("Run 7 is fine", [])).toBeNull();
    expect(confirmedReview(undefined, [])).toBeNull();
    expect(confirmedReview([ID], [])).toBeNull();
    expect(confirmedReview(ID, null)).toBeNull();
  });
});
