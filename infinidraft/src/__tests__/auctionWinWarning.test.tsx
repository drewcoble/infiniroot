// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { ConvexError } from "convex/values";
import {
  auctionWinWarningsFrom,
  useAuctionWinWarning,
} from "../pages/DraftRoom/components/AuctionWinWarning";

// Story 569: an auction win over the team's max bid, or onto a full
// roster, asks before it's recorded, and the host can record it anyway.

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;
window.scrollTo ??= (() => {}) as typeof window.scrollTo;

const WARNING =
  "Team 1's max bid is $131. It has $134 left, so $150 would put it $16 over its budget.";
const warningError = (warnings = [WARNING]) =>
  new ConvexError({ code: "auctionWinWarning", message: warnings.join(" "), warnings });

afterEach(cleanup);

// Presses a button that records a win through the hook, as DraftTopBar
// does, and keeps what it resolved to.
function renderHarness(record: (overrideWarnings: boolean) => Promise<unknown>) {
  const outcome: { result?: boolean; error?: unknown } = {};
  function Harness() {
    const { recordWin, modal } = useAuctionWinWarning();
    return (
      <>
        <button
          type="button"
          onClick={() => {
            recordWin(record).then(
              (result) => (outcome.result = result),
              (error) => (outcome.error = error),
            );
          }}
        >
          Assign for $150
        </button>
        {modal}
      </>
    );
  }
  render(
    <MantineProvider>
      <Harness />
    </MantineProvider>,
  );
  return outcome;
}

async function press(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("auctionWinWarningsFrom", () => {
  it("reads the server's warnings", () => {
    expect(auctionWinWarningsFrom(warningError())).toEqual([WARNING]);
  });

  it("ignores any other error", () => {
    expect(auctionWinWarningsFrom(new Error(WARNING))).toBeNull();
    expect(auctionWinWarningsFrom(new ConvexError({ code: "keeperRoundTaken", round: 3 }))).toBeNull();
    expect(auctionWinWarningsFrom(new ConvexError({ code: "auctionWinWarning", warnings: [] }))).toBeNull();
  });
});

describe("recording an auction win", () => {
  it("records a win with nothing wrong without asking", async () => {
    const record = vi.fn(async () => {});
    const outcome = renderHarness(record);
    await press("Assign for $150");
    expect(record.mock.calls).toEqual([[false]]);
    expect(outcome.result).toBe(true);
    expect(screen.queryByText("Record this win anyway?")).toBeNull();
  });

  it("shows the warning and records nothing on Go back", async () => {
    const record = vi.fn(async () => {
      throw warningError();
    });
    const outcome = renderHarness(record);
    await press("Assign for $150");
    expect(await screen.findByText("Record this win anyway?")).toBeTruthy();
    expect(screen.getByText(WARNING)).toBeTruthy();
    await press("Go back");
    expect(record.mock.calls).toEqual([[false]]);
    expect(outcome.result).toBe(false);
    expect(outcome.error).toBeUndefined();
  });

  it("records the win on Record anyway", async () => {
    const record = vi.fn(async (overrideWarnings: boolean) => {
      if (!overrideWarnings) throw warningError(["Team 1's roster is full, with 4 of 4 spots filled."]);
    });
    const outcome = renderHarness(record);
    await press("Assign for $150");
    expect(await screen.findByText("Team 1's roster is full, with 4 of 4 spots filled.")).toBeTruthy();
    await press("Record anyway");
    expect(record.mock.calls).toEqual([[false], [true]]);
    expect(outcome.result).toBe(true);
  });

  it("passes any other error on", async () => {
    const failure = new Error("This player isn't currently on the block.");
    const record = vi.fn(async () => {
      throw failure;
    });
    const outcome = renderHarness(record);
    await press("Assign for $150");
    expect(outcome.error).toBe(failure);
    expect(screen.queryByText("Record this win anyway?")).toBeNull();
  });
});
