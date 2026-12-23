import { useEffect, useState } from "react";
import { useAction, useQuery } from "convex/react";
import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Center,
  Group,
  Loader,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { api } from "@infinidata/api";
import { AppHeader } from "../../components/AppHeader";
import { PageContainer } from "@shared/PageContainer";
import { getErrorMessage } from "@shared/errors";

function formatDate(epochMs: number): string {
  return new Date(epochMs).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

// Not linked from anywhere: InfiniDraft is free (sc-496). Kept so a past
// subscriber (or a comped account) can still reach the Stripe portal, and
// so a Stripe Checkout return still lands somewhere. No new checkout starts
// here.
export function BillingPage() {
  const subscription = useQuery(api.infinidraft.billing.queries.getMySubscription);
  const openBillingPortal = useAction(api.infinidraft.billing.actions.openBillingPortal);
  const reconcileCheckoutSession = useAction(
    api.infinidraft.billing.actions.reconcileCheckoutSession,
  );
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isReconciling, setIsReconciling] = useState(false);

  // Right after a successful Stripe Checkout, reconcile immediately instead
  // of waiting on the webhook - same "read window.location.search once,
  // clear it, react" pattern SeasonSettingsTab.tsx uses for the Yahoo OAuth
  // redirect.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const checkout = params.get("checkout");
    const sessionId = params.get("session_id");
    if (checkout === "success" && sessionId) {
      setIsReconciling(true);
      void reconcileCheckoutSession({ sessionId })
        .catch(() => {
          // The webhook will still catch this shortly - not fatal if the
          // client-side reconcile fails (e.g. a slow Stripe read).
        })
        .finally(() => setIsReconciling(false));
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [reconcileCheckoutSession]);

  const handleManage = async () => {
    setError(null);
    setIsRedirecting(true);
    try {
      const { url } = await openBillingPortal({ returnPath: "/billing" });
      window.location.href = url;
    } catch (err) {
      setError(getErrorMessage(err, "Failed to open billing portal."));
      setIsRedirecting(false);
    }
  };

  if (subscription === undefined || isReconciling) {
    return (
      <PageContainer>
        <Stack gap="lg">
          <AppHeader />
          <Center>
            <Loader />
          </Center>
        </Stack>
      </PageContainer>
    );
  }

  const isActive =
    subscription?.comped ||
    subscription?.status === "active" ||
    subscription?.status === "past_due";

  return (
    <PageContainer>
      <Stack gap="lg">
        <AppHeader />
        <Stack gap="lg" maw={480} mx="auto">
          <Group gap="xs">
            <ActionIcon
              component={Link}
              to="/"
              variant="subtle"
              color="gray"
              aria-label="Back to dashboard"
            >
              <ArrowLeft size={18} />
            </ActionIcon>
            <Title order={2}>Billing</Title>
          </Group>

          {isActive ? (
            <Card padding="lg">
              <Stack gap="sm">
                <Group justify="space-between">
                  <Title order={4}>Pro plan</Title>
                  <Badge color="green">Active</Badge>
                </Group>
                {subscription?.comped && (
                  <Text size="sm" c="dimmed">
                    You have complimentary Pro access.
                  </Text>
                )}
                {subscription?.status === "past_due" && (
                  <Text size="sm" c="orange">
                    Your last payment failed - Stripe is retrying automatically.
                    Update your card to avoid losing access.
                  </Text>
                )}
                {subscription?.currentPeriodEnd && (
                  <Text size="sm" c="dimmed">
                    {subscription.cancelAtPeriodEnd ? "Cancels" : "Renews"} on{" "}
                    {formatDate(subscription.currentPeriodEnd)}.
                  </Text>
                )}
                {subscription?.hasStripeCustomer ? (
                  <Button
                    onClick={() => void handleManage()}
                    loading={isRedirecting}
                    variant="light"
                  >
                    Manage subscription
                  </Button>
                ) : (
                  <Text size="sm" c="dimmed">
                    Contact support to make changes to your complimentary
                    access.
                  </Text>
                )}
              </Stack>
            </Card>
          ) : (
            <Card padding="lg">
              <Text size="sm">
                Everything in InfiniDraft is free. There's nothing to
                subscribe to.
              </Text>
            </Card>
          )}

          {error && (
            <Text size="sm" c="red">
              {error}
            </Text>
          )}
        </Stack>
      </Stack>
    </PageContainer>
  );
}
