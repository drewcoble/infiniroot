import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Alert, Button, Center, Loader, Stack } from "@mantine/core";
import { useMutation } from "convex/react";
import { api } from "@infinidata/api";
import { getErrorMessage } from "@shared/errors";

export const Route = createFileRoute("/join/$token")({
  component: JoinPage,
});

// __root.tsx's own auth gate shows the sign-in panel for a signed-out
// visitor on ANY route, this one included - with the invite's league and
// team names above it (InvitePreview, story 109). So by the time this
// component renders, the visitor is signed in and all that's left is to
// redeem the invite and land them on the league. A first join opens the
// Dashboard with the how-it-works card (?welcome=1); a repeat visit just
// goes to the league.
function JoinPage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const redeemTeamInvite = useMutation(api.infinileague.auction.invites.redeemTeamInvite);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { seasonId, joined } = await redeemTeamInvite({ token });
        if (!cancelled) {
          await navigate({
            to: "/league/$leagueId",
            params: { leagueId: seasonId },
            search: joined ? { welcome: true } : {},
            replace: true,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setError(getErrorMessage(err, "This invite link is no longer valid."));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // Only re-run if the token itself changes - redeemTeamInvite/navigate
    // are stable Convex/router-provided callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (error) {
    return (
      <Center py="xl">
        <Stack gap="sm" align="center" maw={420}>
          <Alert color="red" title="Couldn't join this team" w="100%">
            {error}
          </Alert>
          <Button variant="subtle" onClick={() => void navigate({ to: "/" })}>
            Go to InfiniFaab
          </Button>
        </Stack>
      </Center>
    );
  }

  return (
    <Center py="xl">
      <Stack align="center" gap="sm">
        <Loader />
      </Stack>
    </Center>
  );
}
