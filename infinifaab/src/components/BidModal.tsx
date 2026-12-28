import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { GenericId as Id } from "convex/values";
import {
  Alert,
  Badge,
  Button,
  Center,
  Divider,
  Group,
  Loader,
  Modal,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { EditableNumberStepper } from "@shared/NumberStepper";
import { getErrorMessage } from "@shared/errors";
import {
  useBidSheet,
  usePreviewBidDrops,
  useSetBidDropList,
  type BidSheet,
  type BidSheetPlayer,
  type DropAddition,
} from "@shared-core/useBidSheet";
import { useCancelBid } from "@shared-core/useCancelBid";
import { useMatchAndApplyWaiver, usePlaceBid } from "@shared-core/usePlaceBid";
import { useAllInOption, useApplyWaiver, useTieStatus } from "@shared-core/useTieStatus";
import { DropListEditor, RosterPicker } from "./BidDropList";
import { playerName } from "./playerNames";
import { AllInChoice, ConfirmWaiver, TieChoices } from "./TieChoices";

export interface BidModalTarget {
  fpid: number;
  name: string;
  // The team to open on (a row on the Bids tab); the first team otherwise.
  teamId?: string;
  // Opens straight on the tie choices for this team's bid (a tie it's
  // losing, from the Bids tab).
  tieTeamId?: string;
}

interface BidModalProps {
  seasonId: Id<"seasons">;
  target: BidModalTarget | null;
  onClose: () => void;
  teams: Array<{ teamId: string; name: string }>;
  minIncrement: number;
  antiSnipeMinutes: number;
}

type Step =
  | "bid"
  | "addDrop"
  | "reconcile"
  | "reconcileAdd"
  | "review"
  | "result"
  | "tie"
  | "confirmWaiver"
  | "confirmAllIn";

// What the "fix your other bids" step lists: the winning bids this bid
// would leave without a drop when the step opened. The list stays put while
// players are added, so a fixed bid shows as Covered rather than vanishing.
interface ReconcileBid {
  fpid: number;
  playerName: string;
}

function formatClose(at: number): string {
  return (
    new Date(at).toLocaleString("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }) + " ET"
  );
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Stack gap={0}>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      <Text size="sm" fw={600}>
        {value}
      </Text>
    </Stack>
  );
}

// The bid sheet (stories 101, 118). Both the Players tab and the Bids tab
// open it. It takes a max and this bid's own ordered drop list, checks the
// lists live (previewBidDrops), adds players to your other bids in one
// "fix your other bids" step when this bid would leave one without a drop,
// and always ends on a review step before anything is placed. A bid that
// matches the leader's max moves on to the tie choices.
//
// Secrecy: for a team the caller only bids as (the commissioner), the sheet
// never shows that team's max, drop lists or other bids. A new bid still
// gets a list; a raise keeps the one it has.
//
// BidModal hosts it in a pop-up (phones and narrower desktop windows); on
// a wide desktop window the Players tab docks the same sheet beside the
// list instead (story 103's BidPanel), so the two never drift apart.
export function BidModal(props: BidModalProps) {
  const isMobile = useMediaQuery("(max-width: 48em)");
  return (
    <Modal
      opened={props.target !== null}
      onClose={props.onClose}
      title={props.target ? `Bid on ${props.target.name}` : ""}
      size="lg"
      fullScreen={isMobile === true}
    >
      <BidSheetBody {...props} />
    </Modal>
  );
}

export type BidSheetBodyProps = BidModalProps;

// The sheet itself, with no frame around it. Every draft (amount, drop
// list, step) resets when `target` changes.
export function BidSheetBody({
  seasonId,
  target,
  onClose,
  teams,
  minIncrement,
  antiSnipeMinutes,
}: BidSheetBodyProps) {
  const placeBid = usePlaceBid();
  const cancelBid = useCancelBid();
  const applyWaiver = useApplyWaiver();
  const matchAndApplyWaiver = useMatchAndApplyWaiver();
  const setBidDropList = useSetBidDropList();

  const [step, setStep] = useState<Step>("bid");
  const [bidTeamId, setBidTeamId] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | "">("");
  // This bid's list as edited. Null for a bid whose list stays private
  // (the commissioner raising another team's bid).
  const [list, setList] = useState<number[] | null>(null);
  const [listChanged, setListChanged] = useState(false);
  // Players being added to your other bids' lists, by player bid on.
  const [additions, setAdditions] = useState<Record<number, number[]>>({});
  const [reconcileBids, setReconcileBids] = useState<ReconcileBid[]>([]);
  const [reconcileTarget, setReconcileTarget] = useState<number | null>(null);
  // Which team + player the drafts above were filled in for.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [placed, setPlaced] = useState<{ leading: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (target) {
      setBidTeamId(target.tieTeamId ?? target.teamId ?? teams[0]?.teamId ?? null);
      setStep(target.tieTeamId ? "tie" : "bid");
      setLoadedKey(null);
      setPlaced(null);
      setNotice(null);
      setError(null);
    }
    // Only reset when the target itself changes (a new modal open) - not
    // on every `teams` reference change from a parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const bidKey = useMemo(
    () =>
      target && bidTeamId
        ? { seasonId, teamId: bidTeamId as Id<"seasonTeams">, fpid: target.fpid }
        : null,
    [seasonId, bidTeamId, target],
  );
  const draftKey = bidKey ? `${bidKey.teamId}:${bidKey.fpid}` : null;
  const sheet = useBidSheet(bidKey);

  // Fills the drafts from the sheet the first time it loads for this team
  // and player - including after "Bidding as" switches teams (bug 353: the
  // old team's amount, list and error no longer carry over).
  const fillFromSheet = (from: BidSheet) => {
    setAmount(from.minBid);
    setList(from.dropFpids ?? (from.hasBid ? null : []));
    setListChanged(false);
    setAdditions({});
    setReconcileBids([]);
  };
  useEffect(() => {
    if (sheet && draftKey && loadedKey !== draftKey) {
      fillFromSheet(sheet);
      setLoadedKey(draftKey);
    }
  }, [sheet, draftKey, loadedKey]);
  const ready = sheet !== undefined && sheet !== null && loadedKey === draftKey;

  // A new bid always sends its list; a raise only when the list changed.
  const sendList = ready && list !== null && (listChanged || !sheet.hasBid);
  const addDrops: DropAddition[] = Object.entries(additions)
    .filter(([, fpids]) => fpids.length > 0)
    .map(([fpid, fpids]) => ({ fpid: Number(fpid), fpids }));
  const drafting =
    step === "bid" ||
    step === "addDrop" ||
    step === "reconcile" ||
    step === "reconcileAdd" ||
    step === "review";
  const preview = usePreviewBidDrops(
    ready && drafting && bidKey && amount !== ""
      ? {
          ...bidKey,
          maxBid: amount,
          ...(sendList && list ? { dropFpids: list } : {}),
          ...(addDrops.length > 0 ? { addDrops } : {}),
        }
      : null,
  );

  const inTie = step === "tie" || step === "confirmWaiver";
  const tieStatus = useTieStatus(inTie ? bidKey : null);
  const allInOption = useAllInOption(inTie || step === "result" ? null : bidKey);
  // Match and apply waiver places the bid at the all-in price, not the
  // typed amount, so its own check runs at that price (the price sets the
  // bid's priority for drops), with the same list and additions it sends.
  // It stays live through the confirm step so Back doesn't reload it.
  const allInPreview = usePreviewBidDrops(
    ready && (drafting || step === "confirmAllIn") && bidKey && allInOption
      ? {
          ...bidKey,
          maxBid: allInOption.price,
          ...(sendList && list ? { dropFpids: list } : {}),
          ...(addDrops.length > 0 ? { addDrops } : {}),
        }
      : null,
  );

  const rosterById = useMemo(
    () => new Map<number, BidSheetPlayer>((sheet?.roster ?? []).map((p) => [p.fpid, p])),
    [sheet],
  );
  const shared = useMemo(
    () =>
      new Map(
        (preview?.shared ?? []).map((row) => [
          row.fpid,
          row.alsoOnBids.map((bid) => bid.playerName),
        ]),
      ),
    [preview],
  );

  const teamName = teams.find((t) => t.teamId === bidTeamId)?.name ?? "This team";
  const run = async (action: () => Promise<void>, fallback: string) => {
    setSubmitting(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(getErrorMessage(err, fallback));
    } finally {
      setSubmitting(false);
    }
  };

  const changeList = (next: number[]) => {
    setList(next);
    setListChanged(true);
    setNotice(null);
  };

  const otherBid = (fpid: number) => sheet?.otherBids?.find((bid) => bid.fpid === fpid);
  const otherList = (fpid: number) => [
    ...(otherBid(fpid)?.dropFpids ?? []),
    ...(additions[fpid] ?? []).filter((id) => !(otherBid(fpid)?.dropFpids ?? []).includes(id)),
  ];

  const goToReview = () => {
    setError(null);
    if (preview && !preview.ok && !preview.thisBidShort && preview.ownTeam) {
      // Keep the bids already in the step, add any new ones.
      const known = new Set(reconcileBids.map((bid) => bid.fpid));
      setReconcileBids([
        ...reconcileBids,
        ...preview.shortBids
          .filter((bid) => !known.has(bid.fpid))
          .map((bid) => ({ fpid: bid.fpid, playerName: bid.playerName })),
      ]);
      setStep("reconcile");
      return;
    }
    setStep("review");
  };

  const handlePlace = () =>
    run(async () => {
      if (!bidKey || amount === "") return;
      const result = await placeBid({
        ...bidKey,
        maxBid: amount,
        ...(sendList && list ? { dropFpids: list } : {}),
        ...(addDrops.length > 0 ? { addDrops } : {}),
      });
      setListChanged(false);
      setAdditions({});
      setReconcileBids([]);
      if (result.matchedLeader) {
        setStep("tie");
      } else {
        setPlaced({ leading: result.leading });
        setStep("result");
      }
    }, "Failed to place bid.");

  const handleSaveList = () =>
    run(async () => {
      if (!bidKey || !list) return;
      await setBidDropList({ ...bidKey, fpids: list });
      setListChanged(false);
      setNotice("Drop list saved.");
    }, "Failed to save the drop list.");

  const cancelable = ready && sheet.ownTeam && sheet.myMax === 0;
  const handleCancelBid = () =>
    run(async () => {
      if (!bidKey) return;
      await cancelBid(bidKey);
      onClose();
    }, "Failed to cancel bid.");

  const handleApplyWaiver = () =>
    run(async () => {
      if (!bidKey) return;
      await applyWaiver(bidKey);
      onClose();
    }, "Failed to apply your waiver.");

  const handleMatchAndApply = () =>
    run(async () => {
      if (!bidKey || !allInOption) return;
      const result = await matchAndApplyWaiver({
        ...bidKey,
        maxBid: allInOption.price,
        ...(sendList && list ? { dropFpids: list } : {}),
        ...(addDrops.length > 0 ? { addDrops } : {}),
      });
      setListChanged(false);
      setAdditions({});
      setReconcileBids([]);
      if (result.leading) {
        onClose();
      } else {
        // The leader's hidden max was higher: the bid stands, outbid.
        setPlaced({ leading: false });
        setStep("result");
      }
    }, "Failed to match and apply your waiver.");

  const raiseAgain = () => {
    if (sheet) fillFromSheet(sheet);
    setPlaced(null);
    setError(null);
    setStep("bid");
  };

  const errorAlert = error && (
    <Alert color="red" variant="light">
      {error}
    </Alert>
  );

  let body;
  if (!target) {
    body = null;
  } else if (sheet === null) {
    body = (
      <Stack gap="sm">
        <Text size="sm">Bidding on {target.name} isn&apos;t open right now.</Text>
        <Group justify="flex-end">
          <Button variant="subtle" onClick={onClose}>
            Close
          </Button>
        </Group>
      </Stack>
    );
  } else if (!ready && !inTie && step !== "confirmAllIn") {
    body = (
      <Center py="lg">
        <Loader size="sm" />
      </Center>
    );
  } else if (step === "confirmAllIn") {
    body = allInOption ? (
      <ConfirmWaiver
        confirmation={{
          price: allInOption.price,
          myWaiverPosition: allInOption.myWaiverPosition,
          rivalTeamName: allInOption.leaderTeamName,
          rivalWaiverPosition: allInOption.leaderWaiverPosition,
          rivalCanAnswerWithWaiver: allInOption.leaderCanAnswerWithWaiver,
          matchBid: true,
        }}
        antiSnipeMinutes={antiSnipeMinutes}
        busy={submitting}
        onConfirm={() => void handleMatchAndApply()}
        onBack={() => setStep("bid")}
      />
    ) : (
      <Stack gap="sm">
        <Text size="sm">Match and apply waiver isn't available on this player anymore.</Text>
        <Group justify="flex-end">
          <Button variant="subtle" onClick={() => setStep("bid")}>
            Back
          </Button>
        </Group>
      </Stack>
    );
  } else if (inTie) {
    if (tieStatus === undefined) {
      body = null;
    } else if (tieStatus === null || tieStatus.leading) {
      // Someone raised, canceled or applied a waiver since - the tie moved.
      body = (
        <Stack gap="sm">
          <Text size="sm">
            {tieStatus?.leading
              ? "You're leading this player now."
              : "Your bid isn't tied with the leader anymore."}
          </Text>
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>
              Close
            </Button>
          </Group>
        </Stack>
      );
    } else if (step === "tie") {
      body = (
        <TieChoices
          status={tieStatus}
          minIncrement={minIncrement}
          busy={submitting}
          onCancelBid={cancelable ? () => void handleCancelBid() : undefined}
          onIncrease={() => {
            if (sheet) fillFromSheet(sheet);
            setAmount(tieStatus.price + minIncrement);
            setStep("bid");
          }}
          onApplyWaiver={() => setStep("confirmWaiver")}
          onClose={onClose}
        />
      );
    } else {
      body = (
        <ConfirmWaiver
          confirmation={{ ...tieStatus, matchBid: false }}
          antiSnipeMinutes={antiSnipeMinutes}
          busy={submitting}
          onConfirm={() => void handleApplyWaiver()}
          onBack={() => setStep("tie")}
        />
      );
    }
  } else if (sheet && step === "addDrop" && list) {
    body = (
      <RosterPicker
        title={`Add a player to the ${target.name} drop list`}
        roster={sheet.roster}
        onList={new Set(list)}
        onPick={(fpid) => {
          changeList([...list, fpid]);
          setStep("bid");
        }}
        onBack={() => setStep("bid")}
      />
    );
  } else if (sheet && step === "reconcileAdd" && reconcileTarget !== null) {
    const bidName =
      reconcileBids.find((bid) => bid.fpid === reconcileTarget)?.playerName ?? "that";
    body = (
      <RosterPicker
        title={`Add a player to your ${bidName} bid`}
        roster={sheet.roster}
        onList={new Set(otherList(reconcileTarget))}
        onPick={(fpid) => {
          setAdditions({
            ...additions,
            [reconcileTarget]: [...(additions[reconcileTarget] ?? []), fpid],
          });
          setStep("reconcile");
        }}
        onBack={() => setStep("reconcile")}
      />
    );
  } else if (sheet && step === "reconcile") {
    body = (
      <ReconcileStep
        bids={reconcileBids}
        sheet={sheet}
        rosterById={rosterById}
        additions={additions}
        stillShort={new Set((preview?.shortBids ?? []).map((bid) => bid.fpid))}
        checking={preview === undefined}
        ok={preview?.ok === true}
        onAdd={(fpid) => {
          setReconcileTarget(fpid);
          setStep("reconcileAdd");
        }}
        onRemove={(fpid, drop) =>
          setAdditions({
            ...additions,
            [fpid]: (additions[fpid] ?? []).filter((id) => id !== drop),
          })
        }
        onBack={() => setStep("bid")}
        onContinue={() => setStep("review")}
      />
    );
  } else if (sheet && step === "review" && amount !== "") {
    body = (
      <ReviewStep
        playerLabel={target.name}
        teamLabel={teams.length > 1 ? teamName : null}
        sheet={sheet}
        amount={amount}
        list={list}
        rosterById={rosterById}
        noDropNeeded={preview?.needed === 0}
        additions={addDrops.map((row) => ({
          bidName:
            reconcileBids.find((bid) => bid.fpid === row.fpid)?.playerName ??
            otherBid(row.fpid)?.playerName ??
            `Player #${row.fpid}`,
          names: row.fpids.map((fpid) => playerName(rosterById, fpid)),
        }))}
        antiSnipeMinutes={antiSnipeMinutes}
        busy={submitting}
        canPlace={preview?.ok === true}
        onBack={() => setStep(reconcileBids.length > 0 ? "reconcile" : "bid")}
        onPlace={() => void handlePlace()}
      />
    );
  } else if (sheet && step === "result") {
    const leading = placed?.leading ?? sheet.leading;
    const who = sheet.ownTeam ? "You're" : `${teamName} is`;
    body = (
      <Stack gap="sm">
        <div>
          <Text fz={20} fw={700}>
            {leading ? `${who} winning` : "Your bid is in, but you're not winning"}
          </Text>
          <Text size="sm" c="dimmed" mt={4}>
            {leading
              ? `${sheet.ownTeam ? "You lead" : `${teamName} leads`} the bidding on ${target.name} at $${sheet.currentPrice ?? 0}.`
              : `${sheet.leadingTeamName ?? "Another team"} is still winning. The new price is $${sheet.currentPrice ?? 0}.`}
          </Text>
        </div>
        <Group justify="flex-end">
          {!leading && (
            <Button variant="subtle" onClick={raiseAgain}>
              Raise max
            </Button>
          )}
          <Button onClick={onClose}>Done</Button>
        </Group>
      </Stack>
    );
  } else if (sheet && amount !== undefined) {
    body = (
      <BidStep
        sheet={sheet}
        playerLabel={target.name}
        teamName={teamName}
        amount={amount}
        list={list}
        listChanged={listChanged}
        rosterById={rosterById}
        shared={shared}
        preview={preview}
        busy={submitting}
        notice={notice}
        cancelable={cancelable}
        allIn={
          allInOption && allInPreview?.ok
            ? { price: allInOption.price, myWaiverPosition: allInOption.myWaiverPosition }
            : null
        }
        teamSelect={
          teams.length > 1 ? (
            <Select
              label="Bidding as"
              data={teams.map((t) => ({ value: t.teamId, label: t.name }))}
              value={bidTeamId}
              onChange={(value) => {
                setBidTeamId(value);
                setError(null);
                setNotice(null);
              }}
              allowDeselect={false}
              // Both this dropdown and the Modal itself portal to
              // document.body, so they stack by z-index, not DOM nesting -
              // bump this one above the Modal's own z-index (200) so it
              // renders on top.
              comboboxProps={{ zIndex: 1000 }}
            />
          ) : null
        }
        onAmount={(value) => {
          setAmount(value);
          setError(null);
        }}
        onList={changeList}
        onAddDrop={() => setStep("addDrop")}
        onSaveList={() => void handleSaveList()}
        onCancelBid={() => void handleCancelBid()}
        onAllIn={() => setStep("confirmAllIn")}
        onClose={onClose}
        onReview={goToReview}
      />
    );
  }

  return (
    <Stack gap="sm">
      {body}
      {errorAlert}
    </Stack>
  );
}

interface BidStepProps {
  sheet: BidSheet;
  playerLabel: string;
  teamName: string;
  amount: number | "";
  list: number[] | null;
  listChanged: boolean;
  rosterById: Map<number, BidSheetPlayer>;
  shared: Map<number, string[]>;
  preview: ReturnType<typeof usePreviewBidDrops>;
  busy: boolean;
  notice: string | null;
  cancelable: boolean;
  allIn: { price: number; myWaiverPosition: number } | null;
  teamSelect: ReactNode;
  onAmount: (value: number | "") => void;
  onList: (list: number[]) => void;
  onAddDrop: () => void;
  onSaveList: () => void;
  onCancelBid: () => void;
  onAllIn: () => void;
  onClose: () => void;
  onReview: () => void;
}

function BidStep({
  sheet,
  playerLabel,
  teamName,
  amount,
  list,
  listChanged,
  rosterById,
  shared,
  preview,
  busy,
  notice,
  cancelable,
  allIn,
  teamSelect,
  onAmount,
  onList,
  onAddDrop,
  onSaveList,
  onCancelBid,
  onAllIn,
  onClose,
  onReview,
}: BidStepProps) {
  const own = sheet.ownTeam;
  const closes = formatClose(sheet.closesAt);
  const power = own ? sheet.faabRemaining - (sheet.committed ?? 0) : null;
  const overPower = power !== null && amount !== "" && amount > power;
  const belowMin = amount !== "" && amount < sheet.minBid;
  const needsDrop = preview?.thisBidShort === true;
  const otherShort = preview !== undefined && preview !== null && !preview.ok && !needsDrop;
  const canReview =
    amount !== "" && !belowMin && !overPower && preview !== undefined && preview !== null &&
    !needsDrop && (preview.ok || preview.ownTeam);

  let priceLine = "No bids yet";
  if (sheet.currentPrice !== null) {
    const leader = sheet.leading
      ? own
        ? "you're winning"
        : `${teamName} is winning`
      : sheet.leadingTeamName;
    priceLine = leader ? `$${sheet.currentPrice} · ${leader}` : `$${sheet.currentPrice}`;
  }
  let maxLine = "None yet";
  if (!own && sheet.hasBid) maxLine = "Private to this team";
  else if (sheet.myMax === 0) maxLine = "$0 · can be canceled";
  else if (sheet.myMax !== null) maxLine = `$${sheet.myMax} · locked in, raise only`;

  // How many different drops the lists need (own team only - another
  // team's count would give away its other bids).
  let countLine: string | null = null;
  if (preview && preview.needed !== null && preview.have !== null) {
    const winning = sheet.winningBids ?? 0;
    if (preview.needed === 0) {
      countLine =
        sheet.openSpots > 0
          ? `You have ${plural(sheet.openSpots, "empty roster spot", "empty roster spots")} for this bid, so it doesn't need a drop. Players you list here are used only if those spots fill.`
          : "This bid doesn't need a drop.";
    } else {
      const spots =
        sheet.openSpots > 0
          ? ` Your ${plural(sheet.openSpots, "empty roster spot is", "empty roster spots are")} used first.`
          : "";
      countLine =
        winning === 0
          ? `Your roster is full, so this bid needs a player on its drop list.${spots}`
          : `You're winning ${plural(winning, "other bid", "other bids")}, so with this one you need ${plural(preview.needed, "different player", "different players")} across your drop lists. They hold ${preview.have}.${spots}`;
    }
  }

  return (
    <Stack gap="sm">
      {teamSelect}
      {own && sheet.shortDrop && (
        <Alert color="red" variant="light" title="This bid is invalid">
          Its drop list doesn&apos;t have enough players for the bids you&apos;re winning. If it
          isn&apos;t fixed before bidding closes {closes}, the move will fail and {playerLabel} will
          go into the next bid cycle. Your ${sheet.myMax ?? 0} max stays held until bidding
          closes. Add a player below to fix it.
        </Alert>
      )}
      <SimpleGrid cols={2} spacing="xs" verticalSpacing="xs">
        <Fact label="Current price" value={priceLine} />
        <Fact label="Minimum bid" value={`$${sheet.minBid}`} />
        <Fact label="Your max" value={maxLine} />
        <Fact label="Bidding closes" value={closes} />
        {own && power !== null && (
          <>
            <Fact label="FAAB remaining" value={`$${sheet.faabRemaining}`} />
            <Fact label="Bidding power" value={`$${power}`} />
          </>
        )}
      </SimpleGrid>

      <Stack gap={4}>
        <Text size="sm" fw={500}>
          {sheet.hasBid ? "Raise your max to" : "Your max bid"}
        </Text>
        <Group gap="xs" wrap="wrap">
          <EditableNumberStepper
            value={amount === "" ? undefined : amount}
            onChange={(value) => onAmount(value ?? "")}
            min={0}
            step={1}
            prefix="$"
            width={110}
            size="md"
            label="max bid"
          />
          {[1, 5, 10].map((by) => (
            <Button
              key={by}
              size="xs"
              variant="default"
              onClick={() => onAmount((amount === "" ? sheet.minBid : amount) + by)}
            >
              +${by}
            </Button>
          ))}
        </Group>
        {belowMin && (
          <Text size="xs" c="red">
            The minimum bid is ${sheet.minBid}.
          </Text>
        )}
        {overPower && power !== null && (
          <Alert color="yellow" variant="light">
            <Group justify="space-between" gap="xs">
              <Text size="sm">
                Over your bidding power. You have ${sheet.faabRemaining} left and $
                {sheet.committed ?? 0} held by the bids you&apos;re winning, so this max can be up to $
                {power}.
              </Text>
              {power >= sheet.minBid && (
                <Button size="xs" variant="light" onClick={() => onAmount(power)}>
                  Set max to ${power}
                </Button>
              )}
            </Group>
          </Alert>
        )}
        <Text size="xs" c="dimmed">
          Kept private. Only the price needed to beat the next-highest bidder is ever shown.
        </Text>
        <Text size="xs" c="dimmed">
          Match the leader&apos;s max and you won&apos;t be winning: they bid first. You can then
          raise or apply your waiver spot.
        </Text>
      </Stack>

      {allIn && (
        <AllInChoice
          price={allIn.price}
          myWaiverPosition={allIn.myWaiverPosition}
          disabled={busy}
          onClick={onAllIn}
        />
      )}

      <Divider />
      <Stack gap={6}>
        <Group justify="space-between">
          <Text size="sm" fw={600}>
            Drop list for this bid
          </Text>
          {list !== null && (
            <Button size="xs" variant="light" onClick={onAddDrop} disabled={busy}>
              Add a player
            </Button>
          )}
        </Group>
        {list === null ? (
          <Text size="sm" c="dimmed">
            This bid&apos;s drop list is private to {teamName}&apos;s managers. Raising the bid
            keeps the list as it is.
          </Text>
        ) : (
          <>
            {sheet.openSpots > 0 && (
              <Paper withBorder radius="md" px="sm" py={6}>
                <Group gap="xs" wrap="nowrap">
                  <Text size="sm" fw={600} style={{ flex: 1 }}>
                    Nobody ({plural(sheet.openSpots, "empty slot", "empty slots")})
                  </Text>
                  <Badge variant="light" color="gray">
                    Used first
                  </Badge>
                </Group>
              </Paper>
            )}
            {list.length === 0 && sheet.openSpots === 0 && (
              <Text size="sm" c="dimmed">
                No players listed yet. If this bid wins, the first player on the list who&apos;s
                still free gets dropped.
              </Text>
            )}
            <DropListEditor
              list={list}
              rosterById={rosterById}
              shared={shared}
              disabled={busy}
              onChange={onList}
            />
          </>
        )}
        {countLine && (
          <Text size="xs" c="dimmed">
            {countLine}
          </Text>
        )}
        {needsDrop && (
          <Text size="sm" c="red">
            {list === null
              ? `This bid needs another player on its drop list, and only ${teamName}'s managers can change it.`
              : "Add a player to this bid's drop list to make room for it."}
          </Text>
        )}
        {otherShort && preview?.ownTeam && (
          <Text size="sm" c="yellow">
            This bid takes a player your winning{" "}
            {preview.shortBids.length === 1 ? "bid" : "bids"} on{" "}
            {preview.shortBids.map((bid) => bid.playerName).join(" and ")}{" "}
            {preview.shortBids.length === 1 ? "needs" : "need"}. You&apos;ll add a player to{" "}
            {preview.shortBids.length === 1 ? "that bid" : "those bids"} at the next step.
          </Text>
        )}
        {otherShort && preview && !preview.ownTeam && (
          <Text size="sm" c="red">
            This bid would leave one of {teamName}&apos;s winning bids without a drop. Only its
            managers can add players to that bid&apos;s drop list.
          </Text>
        )}
        {notice && (
          <Text size="sm" c="green">
            {notice}
          </Text>
        )}
      </Stack>

      <Group justify="flex-end">
        {cancelable && (
          <Button variant="subtle" color="red" mr="auto" onClick={onCancelBid} disabled={busy}>
            Cancel bid
          </Button>
        )}
        <Button variant="subtle" onClick={onClose} disabled={busy}>
          Close
        </Button>
        {own && sheet.hasBid && listChanged && (
          <Button variant="light" onClick={onSaveList} loading={busy}>
            Save drop list
          </Button>
        )}
        <Button onClick={onReview} disabled={!canReview || busy}>
          {needsDrop ? "Add a drop to bid" : "Review bid"}
        </Button>
      </Group>
    </Stack>
  );
}

interface ReconcileStepProps {
  bids: ReconcileBid[];
  sheet: BidSheet;
  rosterById: Map<number, BidSheetPlayer>;
  additions: Record<number, number[]>;
  stillShort: Set<number>;
  checking: boolean;
  ok: boolean;
  onAdd: (fpid: number) => void;
  onRemove: (fpid: number, drop: number) => void;
  onBack: () => void;
  onContinue: () => void;
}

// "Fix your other bids": each winning bid this bid would leave without a
// drop, with its list, and Add a player. Nothing is saved until the bid is
// placed - the additions go in the same placeBid call.
function ReconcileStep({
  bids,
  sheet,
  rosterById,
  additions,
  stillShort,
  checking,
  ok,
  onAdd,
  onRemove,
  onBack,
  onContinue,
}: ReconcileStepProps) {
  const fixed = bids.filter((bid) => !stillShort.has(bid.fpid)).length;
  return (
    <Stack gap="sm">
      <div>
        <Text fz={20} fw={700}>
          Fix your other bids
        </Text>
        <Text size="sm" c="dimmed" mt={4}>
          This bid takes players your winning bids below need. Add a player to each so every bid
          you&apos;re winning still has a drop. Nothing is saved until you place your bid.
        </Text>
      </div>
      <Text size="sm" fw={600}>
        {fixed} of {bids.length} fixed
      </Text>
      {bids.map((bid) => {
        const other = sheet.otherBids?.find((row) => row.fpid === bid.fpid);
        const saved = other?.dropFpids ?? [];
        const added = (additions[bid.fpid] ?? []).filter((fpid) => !saved.includes(fpid));
        const short = stillShort.has(bid.fpid);
        return (
          <Paper key={bid.fpid} withBorder radius="md" p="sm">
            <Group justify="space-between" gap="xs" wrap="nowrap">
              <Text fw={700} truncate>
                Your {bid.playerName} bid
              </Text>
              <Group gap={4} wrap="nowrap">
                {other?.shortDrop && (
                  <Badge color="red" variant="light">
                    Already invalid
                  </Badge>
                )}
                <Badge color={short ? "yellow" : "green"} variant="light">
                  {short ? "Needs a player" : "Covered"}
                </Badge>
              </Group>
            </Group>
            <Text size="xs" c="dimmed" mt={4}>
              {saved.length === 0
                ? "No players on its drop list."
                : `Drop list: ${saved.map((fpid, i) => `${i + 1}. ${playerName(rosterById, fpid)}`).join(", ")}`}
            </Text>
            {added.map((fpid) => (
              <Group key={fpid} gap="xs" mt={4} wrap="nowrap">
                <Text size="sm" style={{ flex: 1 }}>
                  Adding {playerName(rosterById, fpid)}
                </Text>
                <Button size="compact-xs" variant="subtle" onClick={() => onRemove(bid.fpid, fpid)}>
                  Remove
                </Button>
              </Group>
            ))}
            <Button size="xs" variant="light" mt="xs" onClick={() => onAdd(bid.fpid)}>
              Add a player
            </Button>
          </Paper>
        );
      })}
      <Group justify="flex-end">
        <Button variant="subtle" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onContinue} disabled={!ok || checking}>
          Continue
        </Button>
      </Group>
    </Stack>
  );
}

interface ReviewStepProps {
  playerLabel: string;
  teamLabel: string | null;
  sheet: BidSheet;
  amount: number;
  list: number[] | null;
  rosterById: Map<number, BidSheetPlayer>;
  noDropNeeded: boolean;
  additions: Array<{ bidName: string; names: string[] }>;
  antiSnipeMinutes: number;
  busy: boolean;
  canPlace: boolean;
  onBack: () => void;
  onPlace: () => void;
}

// The last look before a bid goes in (no one-tap bids).
function ReviewStep({
  playerLabel,
  teamLabel,
  sheet,
  amount,
  list,
  rosterById,
  noDropNeeded,
  additions,
  antiSnipeMinutes,
  busy,
  canPlace,
  onBack,
  onPlace,
}: ReviewStepProps) {
  let dropLine: string;
  if (list === null) dropLine = "Kept as it is (private to the team's managers)";
  else if (list.length === 0) dropLine = noDropNeeded ? "None needed, there's room on the roster" : "None";
  else dropLine = list.map((fpid, i) => `${i + 1}. ${playerName(rosterById, fpid)}`).join(", ");
  const rows: Array<[string, string]> = [["Player", playerLabel]];
  if (teamLabel) rows.push(["Bidding as", teamLabel]);
  rows.push([sheet.hasBid ? "New max" : "Your max", `$${amount}`], ["Drop list", dropLine]);
  for (const row of additions) {
    rows.push([`Your ${row.bidName} bid`, `Adds ${row.names.join(", ")} to its drop list`]);
  }
  return (
    <Stack gap="sm">
      <Text fz={20} fw={700}>
        Review your bid
      </Text>
      <Paper withBorder radius="md" p="sm">
        <Stack gap={6}>
          {rows.map(([label, value]) => (
            <Group key={label} justify="space-between" gap="xs" wrap="nowrap" align="flex-start">
              <Text size="sm" c="dimmed">
                {label}
              </Text>
              <Text size="sm" fw={600} ta="right">
                {value}
              </Text>
            </Group>
          ))}
        </Stack>
      </Paper>
      <Text size="xs" c="dimmed">
        {amount === 0
          ? "A $0 bid can be canceled while bidding is open."
          : "Once placed, a bid over $0 can't be lowered or canceled. You can only raise it."}
      </Text>
      <Text size="xs" c="dimmed">
        Bidding closes {formatClose(sheet.closesAt)}. A new bid from another team in the last{" "}
        {antiSnipeMinutes} minutes moves the close to {antiSnipeMinutes} minutes out.
      </Text>
      {!canPlace && (
        <Text size="sm" c="red">
          Your drop lists changed since you started. Go back to check them.
        </Text>
      )}
      <Group justify="flex-end">
        <Button variant="subtle" onClick={onBack} disabled={busy}>
          Back
        </Button>
        <Button onClick={onPlace} loading={busy} disabled={!canPlace}>
          Place bid
        </Button>
      </Group>
    </Stack>
  );
}
