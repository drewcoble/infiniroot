import type { AuctionSettings } from "@shared-core/useAuctionSettings";

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

// "10 PM ET", "10:30 PM ET" - closeHour/closeMinute are Eastern wall-clock
// time (settings.ts's AUCTION_TIME_ZONE), so no conversion here.
export function formatCloseClock(hour: number, minute: number): string {
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  const suffix = hour >= 12 ? "PM" : "AM";
  const mins = minute === 0 ? "" : `:${String(minute).padStart(2, "0")}`;
  return `${hour12}${mins} ${suffix} ET`;
}

export interface HowItWorksStep {
  title: string;
  detail: string;
}

type HowItWorksSettings = Pick<
  AuctionSettings,
  | "closeWeekday"
  | "closeHour"
  | "closeMinute"
  | "minIncrement"
  | "startingBid"
  | "antiSnipeMinutes"
  | "dropDelayDays"
>;

// The short how-it-works a manager sees after joining from an invite link
// (story 109), and again from the Dashboard's "How InfiniFaab works" link.
// Every number comes from the league's own settings. Keep this in step with
// the bidding rules doc (linked on story 118) whenever a rule changes.
export function howItWorksSteps(
  settings: HowItWorksSettings,
  provider: string | null,
): HowItWorksStep[] {
  const inc = `$${settings.minIncrement}`;
  const clock = formatCloseClock(settings.closeHour, settings.closeMinute);
  const weekday = WEEKDAYS[settings.closeWeekday] ?? "the close day";
  const days = settings.dropDelayDays === 1 ? "1 day" : `${settings.dropDelayDays} days`;
  const snipe = settings.antiSnipeMinutes;
  const site = provider ?? "your league's site";

  const lockRule =
    settings.startingBid === 0
      ? "Bids start at $0, and a $0 bid can be canceled. Once a bid is over $0 it's locked: you can raise it but not lower or cancel it."
      : `Bids start at $${settings.startingBid}. Once placed, a bid is locked: you can raise it but not lower or cancel it.`;

  const closeRule =
    snipe > 0
      ? ` If a team that isn't winning bids in the last ${snipe} minutes, the close moves to ${snipe} minutes after that bid. The winner raising their own max never moves it.`
      : "";

  return [
    {
      title: "Bid your max",
      detail:
        "Enter the most you'd pay. InfiniFaab bids for you, only as much as it takes to keep you in the lead.",
    },
    {
      title: "The price is what the winner pays",
      detail: `It's ${inc} over the next-highest max, never more than the winner's own max. Everyone sees who's winning and the price. Your max and your drop list stay private, even from the commissioner.`,
    },
    {
      title: "Bids only go up",
      detail: `${lockRule} A new bid must be at least ${inc} over the price.`,
    },
    {
      title: "When runs close",
      detail: `The weekly run closes ${weekday} at ${clock}. A player dropped during the week goes into a run that closes ${days} later at ${clock}.${closeRule}`,
    },
    {
      title: "Ties",
      detail:
        "Same max? The first bid wins. If you match the winner, you can raise, or apply your waiver spot to take the lead.",
    },
    {
      title: "Full roster? Set a drop list",
      detail: "List who you'd drop, in order. Each win needs its own drop.",
    },
    {
      title: `No waiver claims on ${provider ?? "your league's site"}`,
      detail: `Free agents are still free to add on ${site}. Players on waivers go through InfiniFaab only, so don't put in claims there. Your commissioner adds the winners for you.`,
    },
  ];
}
