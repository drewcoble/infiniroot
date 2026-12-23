import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Alert, Group, Stack, Text, Title } from "@mantine/core";
import { ChevronRight, Lock, TriangleAlert } from "lucide-react";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { GlassSkeletonList } from "../../components/cards/GlassSkeletonList";
import { leagueKindOf, type SetupStepId } from "../Setup/steps";
import {
  DRAFT_TYPE_LABEL,
  KIND_LABEL,
  SCORING_LABEL,
  useSetupSummaries,
} from "../Setup/summaries";
import { useSetupLeague, type SetupLeague } from "../Setup/useSetupLeague";
import classes from "./Options.module.css";

// Story 473 part 2 (design D16): every setup choice stays editable here
// after setup. Each row opens that one setup step, which saves and comes
// back. Rows the server won't change right now show as locked; everything
// the setup flow doesn't cover lives under All league settings.
export function OptionsPage({ seasonId }: { seasonId: Id<"seasons"> }) {
  const league = useSetupLeague(seasonId);
  if (league === undefined) return <GlassSkeletonList />;
  if (league === null) {
    return <Text c="dimmed">This league isn't one of yours.</Text>;
  }
  return <OptionsList league={league} />;
}

interface Row {
  label: string;
  value: string;
  // A setup step, or one of the league's own pages.
  step?: SetupStepId;
  page?: "settings" | "keepers" | "budget" | "reportCard";
  locked?: string;
}

function OptionsList({ league }: { league: SetupLeague }) {
  const season = league.season;
  const seasonId = season._id;
  const summaries = useSetupSummaries(league);
  const picks = useQuery(api.infinidraft.draft.picks.listDraftPicks, { seasonId });
  const isAuction = (season.draftType ?? "auction") === "auction";
  const kind = leagueKindOf(season);
  const isKeeper = kind === "keeper";
  const keeperCount = (picks ?? []).filter((pick) => pick.isKeeper).length;
  const hasRealPick = (picks ?? []).some((pick) => !pick.isKeeper);
  // The server locks most setup choices once the draft starts (warnings in
  // their place come with story 491), so those rows show as locked rather
  // than opening a step whose Save would be refused.
  const started = league.isStarted;
  const startedLock = started ? { locked: "Locked once the draft starts" } : {};
  // Draft type also locks once any pick is in, keepers included.
  const draftTypeLock = started
    ? startedLock
    : keeperCount > 0
      ? { locked: "Locked once keepers are set" }
      : {};
  // A snake/linear order can be fixed after the start until the first real
  // pick; an auction's nomination order stays editable.
  const orderLock =
    !isAuction && hasRealPick ? { locked: "Locked after the first pick" } : {};

  const groups: Array<{ title: string; rows: Row[] }> = [
    {
      title: "League",
      rows: [
        { label: "League type", value: KIND_LABEL[kind], step: "type", ...startedLock },
        { label: "Teams", value: String(season.teamCount), step: "teams", ...startedLock },
        {
          label: "Scoring",
          value: SCORING_LABEL[season.scoring],
          step: "scoring",
          ...startedLock,
        },
      ],
    },
    {
      title: "Draft",
      rows: [
        {
          label: "Draft type",
          value: DRAFT_TYPE_LABEL[season.draftType ?? "auction"],
          step: "draftType",
          ...draftTypeLock,
        },
        {
          label: isAuction ? "Nomination order" : "Draft order",
          value: summaries.order,
          step: "order",
          ...orderLock,
        },
        league.isStarted
          ? { label: "Start time", value: "Started", locked: "The draft has started" }
          : { label: "Start time", value: summaries.start ?? "", step: "start" },
      ],
    },
    {
      title: isAuction ? "Roster and budget" : "Roster",
      rows: [
        { label: "Roster spots", value: summaries.roster ?? "", step: "roster", ...startedLock },
        ...(isAuction
          ? [
              {
                label: "Budget",
                value: `$${season.salaryCap}`,
                step: "budget" as const,
                ...startedLock,
              },
              { label: "Budget plan", value: "Plan by position", page: "budget" as const },
            ]
          : []),
      ],
    },
    ...(isKeeper || isAuction
      ? [
          {
            title: isKeeper && isAuction ? "Keepers and strategy" : isKeeper ? "Keepers" : "Strategy",
            rows: [
              ...(isKeeper
                ? [
                    {
                      label: "Keeper rules",
                      value: "",
                      step: "keeperRules" as const,
                      ...startedLock,
                    },
                    {
                      label: "Keepers",
                      value: `${keeperCount} set`,
                      step: "pickKeepers" as const,
                      ...startedLock,
                    },
                    ...(started
                      ? []
                      : [{ label: "Add a keeper by name", value: "", page: "keepers" as const }]),
                  ]
                : []),
              ...(isAuction
                ? [{ label: "Strategy", value: summaries.strategy ?? "", step: "strategy" as const }]
                : []),
            ],
          },
        ]
      : []),
    {
      title: "More",
      rows: [
        {
          label: "All league settings",
          value: "Teams, clock, sharing, sync",
          page: "settings",
        },
        ...(season.draftStatus === "complete"
          ? [{ label: "Report Card", value: "", page: "reportCard" as const }]
          : []),
      ],
    },
  ];

  if (picks === undefined) return <GlassSkeletonList />;

  return (
    <Stack gap="lg">
      <Stack gap={2}>
        <Title order={2}>Options</Title>
        <Text size="sm" c="dimmed">
          {season.name}
        </Text>
      </Stack>
      {league.isStarted && (
        <Alert color="yellow" variant="light" icon={<TriangleAlert size={18} />}>
          {`The draft has started, so most of these are locked. ${[
            ...(orderLock.locked ? [] : [isAuction ? "The nomination order" : "The draft order"]),
            ...(isAuction ? ["your strategy"] : []),
            "the league settings page",
          ]
            .join(", ")
            .replace(/, ([^,]*)$/, " and $1")
            .replace(/^t/, "T")} can still change.`}
        </Alert>
      )}
      {groups.map((group) => (
        <Stack key={group.title} gap={8}>
          <span className={glass.sectionLabel} style={{ marginLeft: 4 }}>
            {group.title}
          </span>
          <div className={glass.card} style={{ padding: 0, gap: 0 }}>
            {group.rows.map((row) => (
              <OptionRow key={row.label} leagueId={seasonId} row={row} />
            ))}
          </div>
        </Stack>
      ))}
    </Stack>
  );
}

function OptionRow({ leagueId, row }: { leagueId: string; row: Row }) {
  const body = (trailing: ReactNode) => (
    <Group className={`${classes.row}`} justify="space-between" wrap="nowrap" gap="sm">
      <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm">{row.label}</Text>
        {row.locked && (
          <Text size="xs" c="dimmed">
            {row.locked}
          </Text>
        )}
      </Stack>
      {row.value && (
        <Text size="sm" c="dimmed" ta="right" truncate>
          {row.value}
        </Text>
      )}
      {trailing}
    </Group>
  );

  if (row.locked || (!row.step && !row.page)) {
    return body(<Lock size={16} aria-label="Locked" color="var(--mantine-color-dimmed)" />);
  }
  const chevron = <ChevronRight size={16} color="var(--mantine-color-dimmed)" aria-hidden="true" />;
  if (row.step) {
    return (
      <Link
        to="/setup/$leagueId"
        params={{ leagueId }}
        search={{ step: row.step, from: "options" }}
        className={classes.link}
      >
        {body(chevron)}
      </Link>
    );
  }
  if (row.page === "keepers") {
    return (
      <Link to="/league/$leagueId/keepers" params={{ leagueId }} className={classes.link}>
        {body(chevron)}
      </Link>
    );
  }
  if (row.page === "reportCard") {
    return (
      <Link to="/reportCard/$leagueId" params={{ leagueId }} className={classes.link}>
        {body(chevron)}
      </Link>
    );
  }
  if (row.page === "budget") {
    return (
      <Link to="/league/$leagueId/budget" params={{ leagueId }} className={classes.link}>
        {body(chevron)}
      </Link>
    );
  }
  return (
    <Link to="/league/$leagueId/settings" params={{ leagueId }} className={classes.link}>
      {body(chevron)}
    </Link>
  );
}
