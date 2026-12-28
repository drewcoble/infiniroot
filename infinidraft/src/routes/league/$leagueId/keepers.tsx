import { useEffect } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Center, Loader, Stack, Text } from "@mantine/core";
import { api } from "@infinidata/api";
import type { Id } from "@infinidata/dataModel";
import { KeepersTab } from "../../../pages/Settings/KeepersTab";
import { LockedNotice } from "../../../components/LockedNotice";
import { useDraftPhase } from "../../../hooks/useDraftPhase";

export const Route = createFileRoute("/league/$leagueId/keepers")({
  component: KeepersRoute,
});

// The Keepers tab is hidden from the tab bar when a league has turned
// keepers off, but that only keeps someone from clicking into it - this
// catches direct navigation (a bookmarked/typed URL).
function KeepersRoute() {
  const { leagueId } = Route.useParams();
  const navigate = useNavigate();
  const settingsList = useQuery(api.leagues.listSeasons, {});
  const settings = settingsList?.find((league) => league._id === leagueId);
  const phase = useDraftPhase(
    leagueId === "new" ? undefined : (leagueId as Id<"seasons">),
  );
  // Absent means true - see schema.ts's useKeepers comment.
  const keepersEnabled = settings?.useKeepers !== false;

  useEffect(() => {
    if (
      leagueId !== "new" &&
      settingsList !== undefined &&
      !keepersEnabled
    ) {
      void navigate({
        to: "/league/$leagueId/options",
        params: { leagueId },
        replace: true,
      });
    }
  }, [leagueId, settingsList, keepersEnabled, navigate]);

  if (leagueId === "new") {
    return (
      <Text c="dimmed" size="sm">
        Select a league first.
      </Text>
    );
  }

  if (settingsList === undefined) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  if (!keepersEnabled) {
    return (
      <Center py="xl">
        <Loader />
      </Center>
    );
  }

  return (
    <Stack gap="md">
      {phase?.isStarted && (
        <LockedNotice>
          The draft has started. Each keeper you add or change has to fit
          its team's roster and budget.
        </LockedNotice>
      )}
      <KeepersTab seasonId={leagueId as Id<"seasons">} />
    </Stack>
  );
}
