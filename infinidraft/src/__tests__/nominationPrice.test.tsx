// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import type { Doc, Id } from "@infinidata/dataModel";
import { NominationPanel } from "../pages/DraftRoom/components/NominationPanel";
import { MobileNomination } from "../pages/DraftRoom/components/MobileNomination";
import { typedPrice } from "../pages/DraftRoom/components/nominationPrice";

// Story 562: in an auction, a price typed for the nominated player was lost
// when Assign, "I won" or "Log winner" was pressed right after typing it -
// the pick went in at the old saved bid ($80 for Daniel Jones saved as $1).

// jsdom has no matchMedia or ResizeObserver; Mantine uses both.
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

const self = { _id: "team_self", name: "My Team", isSelf: true } as unknown as Doc<"seasonTeams">;
const rival = { _id: "team_rival", name: "Rival", isSelf: false } as unknown as Doc<"seasonTeams">;
const nomination = (overrides: Partial<Doc<"draftNominations">> = {}) =>
  ({
    _id: "nom_1",
    draftId: "draft_1",
    fpid: 101,
    position: "QB",
    currentBid: 1,
    createdAt: 0,
    ...overrides,
  }) as unknown as Doc<"draftNominations">;

const shared = {
  teams: [self, rival],
  nominationOrderEnabled: false,
  turnTeamId: undefined,
  onSetTurnTeam: () => {},
  nominatedPlayer: { name: "Daniel Jones", team: "IND" },
  nominatedValue: undefined,
  nominatedStandardValue: undefined,
  planMatch: undefined,
  onBumpBid: () => {},
  search: "",
  onSearchChange: () => {},
  searchResults: [],
  activePositions: [],
  draftValueByFpid: new Map(),
  onNominate: () => {},
  onAddCustomPlayer: () => {},
  onSelectPlayer: () => {},
};

function renderPanel(props: Partial<Parameters<typeof NominationPanel>[0]> = {}) {
  const handlers = {
    onSetBid: vi.fn(),
    onLogWin: vi.fn(),
    onLogWinner: vi.fn(),
    onBumpBid: vi.fn(),
  };
  const view = render(
    <MantineProvider>
      <NominationPanel
        {...shared}
        {...handlers}
        nextPickNumber={1}
        totalPicks={100}
        activeNomination={nomination()}
        winnerTeamId={null}
        onWinnerTeamIdChange={() => {}}
        onPass={() => {}}
        actionError={null}
        {...props}
      />
    </MantineProvider>,
  );
  return { ...handlers, view };
}

function renderPhone(props: Partial<Parameters<typeof MobileNomination>[0]> = {}) {
  const handlers = { onSetBid: vi.fn(), onAssignWinner: vi.fn(), onBumpBid: vi.fn() };
  const view = render(
    <MantineProvider>
      <MobileNomination
        {...shared}
        {...handlers}
        selfTeamId={self._id as Id<"seasonTeams">}
        selfHasOpenSpot
        activeNomination={nomination()}
        activeTag={undefined}
        activeValueGap={undefined}
        activeConsistency={undefined}
        onCycleTag={() => {}}
        onUndo={() => {}}
        actionError={null}
        {...props}
      />
    </MantineProvider>,
  );
  return { ...handlers, view };
}

// Types into the price box. With leave, the box then loses focus, as it
// does in a browser when a button is pressed.
async function typePrice(label: string, value: string, leave: boolean) {
  const input = screen.getByLabelText(label);
  // NumberInput reports focus a tick later (react-number-format).
  await act(async () => {
    input.focus();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.change(input, { target: { value } });
  if (leave) fireEvent.blur(input);
}

afterEach(cleanup);

describe("typedPrice", () => {
  it("takes a whole dollar amount of $1 or more, nothing else", async () => {
    expect(typedPrice(80)).toBe(80);
    expect(typedPrice("80")).toBe(80);
    expect(typedPrice("")).toBeNull();
    expect(typedPrice(0)).toBeNull();
    expect(typedPrice("abc")).toBeNull();
    expect(typedPrice(12.5)).toBeNull();
    expect(typedPrice(1e17)).toBeNull();
  });
});

describe("desktop panel", () => {
  for (const leave of [true, false]) {
    it(`records the typed price for "I won" pressed right away${leave ? "" : " (box still focused)"}`, async () => {
      const { onLogWin } = renderPanel();
      await typePrice("Price", "40", leave);
      const button = screen.getByRole("button", { name: "I won @ $40" });
      fireEvent.click(button);
      expect(onLogWin).toHaveBeenCalledWith(40);
    });
  }

  it('records the typed price for "Log winner"', async () => {
    const { onLogWinner } = renderPanel({ winnerTeamId: rival._id });
    await typePrice("Price", "55", true);
    fireEvent.click(screen.getByRole("button", { name: "Log winner" }));
    expect(onLogWinner).toHaveBeenCalledWith(55);
  });

  it("saves the typed price when the box loses focus, before the pick", async () => {
    const { onSetBid } = renderPanel();
    await typePrice("Price", "40", true);
    expect(onSetBid).toHaveBeenCalledWith(40);
  });

  it("can't record an empty price", async () => {
    const { onLogWin, onLogWinner } = renderPanel({ winnerTeamId: rival._id });
    await typePrice("Price", "", false);
    const button = screen.getByRole("button", { name: "Enter a price" });
    expect(button).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Log winner" })).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(onLogWin).not.toHaveBeenCalled();
    expect(onLogWinner).not.toHaveBeenCalled();
  });

  it("starts a new player from their own bid, not the last typed price", async () => {
    const { view } = renderPanel();
    await typePrice("Price", "40", false);
    view.rerender(
      <MantineProvider>
        <NominationPanel
          {...shared}
          onSetBid={() => {}}
          onLogWin={() => {}}
          onLogWinner={() => {}}
          nextPickNumber={2}
          totalPicks={100}
          activeNomination={nomination({ _id: "nom_2" as Id<"draftNominations">, currentBid: 3 })}
          winnerTeamId={null}
          onWinnerTeamIdChange={() => {}}
          onPass={() => {}}
          actionError={null}
        />
      </MantineProvider>,
    );
    expect(screen.getByRole("button", { name: "I won @ $3" })).toBeTruthy();
    expect((screen.getByLabelText("Price") as HTMLInputElement).value).toBe("$3");
  });
  // As on an iPhone, where tapping + usually leaves the price box focused.
  // (Shown on the desktop panel: the same price box code, and jsdom can't
  // focus inside the phone's drawer.)
  it("works +/- from the typed price when the box keeps focus", async () => {
    const calls: string[] = [];
    const { onLogWin } = renderPanel({
      onSetBid: (amount) => calls.push(`set ${amount}`),
      onBumpBid: (delta) => calls.push(`bump ${delta}`),
    });
    await typePrice("Price", "50", false);
    fireEvent.click(screen.getByRole("button", { name: "Raise price" }));
    expect(calls).toEqual(["set 51"]);
    fireEvent.click(screen.getByRole("button", { name: "I won @ $51" }));
    expect(onLogWin).toHaveBeenCalledWith(51);
  });

});

describe("phone drawer", () => {
  for (const leave of [true, false]) {
    it(`records the typed price for Assign pressed right away${leave ? "" : " (box still focused)"}`, async () => {
      const { onAssignWinner } = renderPhone();
      await typePrice("Final price", "80", leave);
      fireEvent.click(screen.getByRole("button", { name: "Assign for $80" }));
      expect(onAssignWinner).toHaveBeenCalledWith(self._id, 80);
    });
  }

  it("can't assign an empty price", async () => {
    const { onAssignWinner } = renderPhone();
    await typePrice("Final price", "", false);
    const button = screen.getByRole("button", { name: "Enter a price" });
    expect(button).toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(onAssignWinner).not.toHaveBeenCalled();
  });

  it("saves the typed price before a +/- press changes it", async () => {
    const calls: string[] = [];
    renderPhone({
      onSetBid: (amount) => calls.push(`set ${amount}`),
      onBumpBid: (delta) => calls.push(`bump ${delta}`),
    });
    await typePrice("Final price", "50", true);
    fireEvent.click(screen.getAllByRole("button", { name: "Raise price" })[0]!);
    expect(calls).toEqual(["set 50", "bump 1"]);
  });

  it("bumps the saved bid when nothing is being typed", async () => {
    const calls: string[] = [];
    renderPhone({ onBumpBid: (delta) => calls.push(`bump ${delta}`) });
    fireEvent.click(screen.getAllByRole("button", { name: "Lower price" })[0]!);
    expect(calls).toEqual(["bump -1"]);
  });

  // Story 569: a win that couldn't be recorded says why on the phone too.
  it("shows the last action's error", () => {
    renderPhone({ actionError: "Team 1's roster is full, with 4 of 4 spots filled." });
    expect(screen.getByText("Team 1's roster is full, with 4 of 4 spots filled.")).toBeTruthy();
  });
});
