/**
 * Every behaviour change still behind a flag, with the record that decides it and the
 * date by which it is either made the default or removed. At most two are live at
 * once; a flag past its `decideBy` with no decision is a release blocker
 * (tests/flags.test.ts enforces both).
 */
export interface ExperimentalFlag {
  /** The option path users set. */
  name: string;
  /** The architecture decision record that owns the change. */
  adr: string;
  /** The release that first shipped it. */
  since: string;
  /** ISO date: made the default, or removed, by then. */
  decideBy: string;
}

// Both dates moved from mid-December 2026. The timed comparison that decides them (#874)
// failed on a load error, since fixed (#896), and on speed (3-5% slower in the largest
// app), and has to be repeated first.
export const EXPERIMENTAL_FLAGS: readonly ExperimentalFlag[] = [
  {
    name: "experimental.ownershipModel",
    adr: "0004/0005",
    since: "0.15.0",
    decideBy: "2027-01-31",
  },
  {
    name: "experimental.nodeMocks",
    adr: "0007",
    since: "0.15.0",
    decideBy: "2027-01-31",
  },
];

/** The most flags live at once (ADR-0001). */
export const MAX_LIVE_FLAGS = 2;
