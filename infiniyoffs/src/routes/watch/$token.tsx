import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Alert, Center, Loader } from "@mantine/core";
import { useMutation } from "convex/react";
import { api } from "@infinidata/api";
import { getErrorMessage } from "@shared/errors";

export const Route = createFileRoute("/watch/$token")({
  component: WatchPage,
});

// The public link (convex/infiniyoffs/members.ts's watchLeague). __root.tsx
// signs a visitor with no account in anonymously first, so by now there's
// a session to watch with.
function WatchPage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const watchLeague = useMutation(api.infiniyoffs.members.watchLeague);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { seasonId } = await watchLeague({ token });
        if (!cancelled) {
          await navigate({ to: "/league/$leagueId", params: { leagueId: seasonId }, replace: true });
        }
      } catch (err) {
        if (!cancelled) setError(getErrorMessage(err, "Couldn't open this link."));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Only re-run if the token itself changes - watchLeague/navigate are
    // stable Convex/router-provided callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (error) {
    return (
      <Center py="xl">
        <Alert color="red" title="Couldn't open this league" maw={420}>
          {error}
        </Alert>
      </Center>
    );
  }

  return (
    <Center py="xl">
      <Loader />
    </Center>
  );
}
