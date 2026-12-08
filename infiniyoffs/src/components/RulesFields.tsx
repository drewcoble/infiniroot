import {
  Badge,
  Group,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
} from "@mantine/core";
import { GlassSegmented } from "@shared/glass/GlassSegmented";
import { bracketRoundCount } from "@playoffRules/bracketMath";
import { roundName } from "@playoffRules/evaluate";
import type { PresetConfig } from "@playoffRules/format";
import {
  grandFinalFieldSizes,
  infiniCupLayouts,
  infiniCupShape,
  maxWildcards,
  rumbleBracketWeeks,
  type InfiniCupLayout,
} from "@playoffRules/presets";
import {
  fieldOptions,
  fieldValue,
  groupPlayCounts,
  knockoutOptions,
  LAST_WEEK,
  layoutsFor,
  withField,
  withGroupPlay,
  withLayout,
} from "../lib/rulesConfig";

// The rules form's inputs, shared by the Settings cards (RulesEditor.tsx)
// and the setup flow's steps.

type StandardConfig = Extract<PresetConfig, { kind: "standard" }>;
type InfiniCupConfig = Extract<PresetConfig, { kind: "infiniCup" }>;
type DoubleElimConfig = Extract<PresetConfig, { kind: "doubleElim" }>;

const TIER_NAMES = ["S", "A", "B", "C", "D", "E"];

// The week the playoffs start - the regular season's last week plus one.
export function StartWeekInput({
  config,
  onChange,
}: {
  config: PresetConfig;
  onChange: (config: PresetConfig) => void;
}) {
  return (
    <NumberInput
      label="Playoffs start"
      prefix="Week "
      value={config.regularSeasonEndWeek + 1}
      min={2}
      max={LAST_WEEK}
      allowDecimal={false}
      onChange={(next) =>
        typeof next === "number" && onChange({ ...config, regularSeasonEndWeek: next - 1 })
      }
    />
  );
}

export function StandardTeams({
  config,
  onChange,
  teamCount,
}: {
  config: StandardConfig;
  onChange: (patch: Partial<StandardConfig>) => void;
  teamCount: number;
}) {
  return (
    <>
      <Group grow align="flex-start">
        <NumberInput
          label="Playoff teams"
          value={config.playoffTeams}
          min={2}
          max={teamCount}
          allowDecimal={false}
          onChange={(next) =>
            typeof next === "number" &&
            onChange({ playoffTeams: next, wildcards: Math.min(config.wildcards, next - 1) })
          }
        />
        <NumberInput
          label="Wildcards on points"
          value={config.wildcards}
          min={0}
          max={config.playoffTeams - 1}
          allowDecimal={false}
          onChange={(next) => typeof next === "number" && onChange({ wildcards: next })}
        />
      </Group>
      <SeedingSelect value={config.seeding} onChange={(seeding) => onChange({ seeding })} />
      <Switch
        label="Reseed each round"
        checked={config.reseed}
        onChange={(event) => onChange({ reseed: event.currentTarget.checked })}
      />
      <Switch
        label="Toilet bowl for everyone else"
        checked={config.toiletBowl}
        onChange={(event) => onChange({ toiletBowl: event.currentTarget.checked })}
      />
    </>
  );
}

export function SeedBonusGrid({
  config,
  onChange,
}: {
  config: StandardConfig;
  onChange: (patch: Partial<StandardConfig>) => void;
}) {
  const rounds = bracketRoundCount(config.playoffTeams);
  const setBonus = (seed: number, round: number, value: number) => {
    const perRound = Array.from({ length: rounds }, (_, r) => config.seedBonus[seed]?.[r] ?? 0);
    perRound[round] = value;
    onChange({ seedBonus: { ...config.seedBonus, [seed]: perRound } });
  };

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: `auto repeat(${rounds}, minmax(0, 1fr))`,
        gap: 6,
        alignItems: "center",
      }}
    >
      <span />
      {Array.from({ length: rounds }, (_, r) => (
        <Text key={r} size="xs" c="dimmed" ta="center" truncate>
          {roundName(r + 1, rounds)}
        </Text>
      ))}
      {Array.from({ length: config.playoffTeams }, (_, i) => i + 1).map((seed) => (
        <SeedBonusRow
          key={seed}
          seed={seed}
          rounds={rounds}
          values={config.seedBonus[seed] ?? []}
          onChange={(round, value) => setBonus(seed, round, value)}
        />
      ))}
    </div>
  );
}

function SeedBonusRow({
  seed,
  rounds,
  values,
  onChange,
}: {
  seed: number;
  rounds: number;
  values: number[];
  onChange: (round: number, value: number) => void;
}) {
  return (
    <>
      <Text size="sm" fw={600} className="num">
        #{seed}
      </Text>
      {Array.from({ length: rounds }, (_, r) => (
        <NumberInput
          key={r}
          size="xs"
          hideControls
          value={values[r] ?? 0}
          aria-label={`Seed ${seed} bonus, round ${r + 1}`}
          onChange={(next) => onChange(r, typeof next === "number" ? next : 0)}
        />
      ))}
    </>
  );
}

export function SeedingSelect({
  value,
  onChange,
}: {
  value: "record" | "points";
  onChange: (value: "record" | "points") => void;
}) {
  return (
    <Select
      label="Seeding"
      value={value}
      allowDeselect={false}
      data={[
        { value: "record", label: "Record" },
        { value: "points", label: "Points only" },
      ]}
      onChange={(next) => next && onChange(next as "record" | "points")}
    />
  );
}

export function TierBonus({
  config,
  onChange,
}: {
  config: InfiniCupConfig;
  onChange: (config: InfiniCupConfig) => void;
}) {
  const tiers = TIER_NAMES.slice(0, infiniCupShape(config).groupSize);
  return (
    <SimpleGrid cols={Math.min(tiers.length, 4)} spacing="xs">
      {tiers.map((tier, i) => (
        <NumberInput
          key={tier}
          label={tier}
          hideControls
          value={config.tierBonus[i] ?? 0}
          onChange={(next) => {
            const tierBonus = tiers.map((_, t) => config.tierBonus[t] ?? 0);
            tierBonus[i] = typeof next === "number" ? next : 0;
            onChange({ ...config, tierBonus });
          }}
        />
      ))}
    </SimpleGrid>
  );
}

const layoutKey = (layout: InfiniCupLayout) => `${layout.groupCount}x${layout.groupSize}`;

// The InfiniCup's groups and knockout: a layout this league's size can
// play, how groups of four form, and who goes through.
export function InfiniCupGroups({
  config,
  onChange,
  teamCount,
  pickedOnType = false,
}: {
  config: InfiniCupConfig;
  onChange: (config: InfiniCupConfig) => void;
  teamCount: number;
  // Setup: the layout was already picked on the type card.
  pickedOnType?: boolean;
}) {
  const shape = infiniCupShape(config);
  const layouts = infiniCupLayouts(teamCount);
  const maxWc = maxWildcards(shape.groupCount, shape.groupSize, shape.advancePerGroup);
  const set = (patch: Partial<InfiniCupConfig>) => {
    const next = { ...config, ...patch };
    const nextShape = infiniCupShape(next);
    const cap = maxWildcards(nextShape.groupCount, nextShape.groupSize, nextShape.advancePerGroup);
    onChange({ ...next, wildcards: Math.min(nextShape.wildcards, cap) });
  };
  const layoutLabel = ({ groupCount, groupSize }: InfiniCupLayout) => {
    const out = teamCount - groupCount * groupSize;
    return `${groupCount} groups of ${groupSize}` + (out > 0 ? ` · ${out} teams out` : "");
  };

  return (
    <>
      {!pickedOnType && (
        <Select
          label="Groups"
          value={layoutKey(shape)}
          allowDeselect={false}
          data={layouts.map((l) => ({ value: layoutKey(l), label: layoutLabel(l) }))}
          onChange={(value) => {
            const layout = layouts.find((l) => layoutKey(l) === value);
            if (!layout) return;
            set({ groupCount: layout.groupCount, groupSize: layout.groupSize });
          }}
        />
      )}
      {/* Rules saved with the matchup draft can turn it off; it isn't
          offered otherwise. */}
      {shape.groupDraft && (
        <Switch
          label="Top seeds draft their groups"
          checked={shape.groupDraft}
          onChange={(event) => set({ groupDraft: event.currentTarget.checked })}
        />
      )}
      <Group grow align="flex-start">
        <Select
          label="Advance"
          value={String(shape.advancePerGroup)}
          allowDeselect={false}
          data={[
            { value: "1", label: "Group winners" },
            { value: "2", label: "Top 2 per group" },
          ]}
          onChange={(value) => value && set({ advancePerGroup: Number(value) })}
        />
        <NumberInput
          label="Wildcards on points"
          value={shape.wildcards}
          min={0}
          max={maxWc}
          allowDecimal={false}
          onChange={(next) => typeof next === "number" && set({ wildcards: next })}
        />
      </Group>
    </>
  );
}

export function BracketWeeksInput({
  config,
  onChange,
}: {
  config: DoubleElimConfig;
  onChange: (patch: Partial<DoubleElimConfig>) => void;
}) {
  return (
    <NumberInput
      label="Bracket weeks"
      description="Before the Rumble"
      value={config.bracketWeeks}
      min={1}
      max={6}
      allowDecimal={false}
      onChange={(next) => typeof next === "number" && onChange({ bracketWeeks: next })}
    />
  );
}

export function DoubleElimTeams({
  config,
  onChange,
  teamCount,
  pickedOnType = false,
}: {
  config: DoubleElimConfig;
  onChange: (patch: Partial<DoubleElimConfig>) => void;
  teamCount: number;
  // Setup: a grand final's field was already picked on the type card.
  pickedOnType?: boolean;
}) {
  return (
    <Group grow align="flex-start">
      {config.ending !== "grandFinal" ? (
        <NumberInput
          label="Playoff teams"
          value={config.playoffTeams}
          min={3}
          max={teamCount}
          allowDecimal={false}
          onChange={(next) =>
            typeof next === "number" &&
            onChange({ playoffTeams: next, bracketWeeks: rumbleBracketWeeks(next) })
          }
        />
      ) : (
        !pickedOnType && (
          <Select
            label="Playoff teams"
            value={String(config.playoffTeams)}
            allowDeselect={false}
            data={grandFinalFieldSizes(teamCount).map((size) => String(size))}
            onChange={(next) => next && onChange({ playoffTeams: Number(next) })}
          />
        )
      )}
      <SeedingSelect value={config.seeding} onChange={(seeding) => onChange({ seeding })} />
    </Group>
  );
}

const DOUBLE_ELIM_STYLES = [
  {
    ending: "grandFinal",
    label: "Grand final",
    about: "Winners and losers brackets; the two champions meet in the final.",
  },
  {
    ending: "rumble",
    label: "InfiniRumble",
    about: "Weekly brackets, then everyone left plays one week. Top score wins.",
  },
] as const;

// How a double elimination ends - each style a selectable glass card - with
// the winners bracket's reseeding and the grand final's head start for its
// champion. Picking the grand final snaps the field to a size its bracket
// takes.
export function DoubleElimStyle({
  config,
  onChange,
  teamCount,
  optionClassName,
  selectedClassName,
}: {
  config: DoubleElimConfig;
  onChange: (patch: Partial<DoubleElimConfig>) => void;
  teamCount: number;
  optionClassName: string;
  selectedClassName: string | undefined;
}) {
  const ending = config.ending ?? "rumble";
  const pick = (next: "rumble" | "grandFinal") => {
    if (next === ending) return;
    if (next === "rumble") {
      return onChange({ ending: next, bracketWeeks: rumbleBracketWeeks(config.playoffTeams) });
    }
    const sizes = grandFinalFieldSizes(teamCount);
    const fits = sizes.includes(config.playoffTeams);
    const nearest = [...sizes].reverse().find((size) => size <= config.playoffTeams) ?? sizes[0];
    onChange({
      ending: next,
      finalBonus: config.finalBonus ?? 0,
      ...(fits || nearest === undefined ? {} : { playoffTeams: nearest }),
    });
  };
  return (
    <Stack gap="sm" role="radiogroup" aria-label="Double elimination style">
      {DOUBLE_ELIM_STYLES.map((style) => {
        const selected = style.ending === ending;
        return (
          <div
            key={style.ending}
            role="radio"
            aria-checked={selected}
            tabIndex={0}
            className={`${optionClassName} ${selected ? (selectedClassName ?? "") : ""}`}
            onClick={() => pick(style.ending)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                pick(style.ending);
              }
            }}
          >
            <Stack gap={6} px={4}>
              <Group justify="space-between" wrap="nowrap">
                <Text fw={600}>{style.label}</Text>
                {selected && (
                  <Badge size="xs" variant="light" style={{ flexShrink: 0 }}>
                    Selected
                  </Badge>
                )}
              </Group>
              <Text size="sm" c="dimmed">
                {style.about}
              </Text>
              {selected && (
                // Taps here set the options, not the card.
                <Stack gap="xs" onClick={(event) => event.stopPropagation()}>
                  <Switch
                    label="Reseed winners bracket each round"
                    checked={config.reseed ?? false}
                    onChange={(event) =>
                      onChange({ reseed: event.currentTarget.checked || undefined })
                    }
                  />
                  {style.ending === "grandFinal" && (
                    <Switch
                      label="Winners bracket champ gets a bonus in the final"
                      checked={(config.finalBonus ?? 0) > 0}
                      onChange={(event) =>
                        onChange({ finalBonus: event.currentTarget.checked ? 10 : 0 })
                      }
                    />
                  )}
                  {style.ending === "grandFinal" && (config.finalBonus ?? 0) > 0 && (
                    <NumberInput
                      label="Bonus points"
                      value={config.finalBonus ?? 0}
                      min={1}
                      allowDecimal={false}
                      onChange={(next) =>
                        onChange({ finalBonus: typeof next === "number" ? next : 0 })
                      }
                    />
                  )}
                </Stack>
              )}
            </Stack>
          </div>
        );
      })}
    </Stack>
  );
}

// The picked type's field: its playoff teams, or for the InfiniCup the
// teams in group play, how they split into groups, and how many reach the
// knockout.
export function FieldToggle({
  config,
  teamCount,
  onChange,
}: {
  config: PresetConfig;
  teamCount: number;
  onChange: (config: PresetConfig) => void;
}) {
  return (
    // Taps here pick a field, not the card.
    <Stack gap={8} onClick={(event) => event.stopPropagation()}>
      {config.kind === "infiniCup" ? (
        <InfiniCupToggles config={config} teamCount={teamCount} onChange={onChange} />
      ) : (
        <Toggle
          label="Playoff teams"
          value={fieldValue(config)}
          options={fieldOptions(config, teamCount)}
          onChange={(value) => onChange(withField(config, value))}
        />
      )}
    </Stack>
  );
}

function InfiniCupToggles({
  config,
  teamCount,
  onChange,
}: {
  config: InfiniCupConfig;
  teamCount: number;
  onChange: (config: InfiniCupConfig) => void;
}) {
  const shape = infiniCupShape(config);
  const qualifiers = shape.groupCount * shape.groupSize;
  const layouts = layoutsFor(qualifiers, teamCount);
  const knockoutTeams = shape.groupCount * shape.advancePerGroup + shape.wildcards;
  const evens = knockoutOptions(shape.groupCount, shape.groupSize);
  // An odd size saved before only evens were offered still shows as picked.
  const knockout = evens.some((o) => o.teams === knockoutTeams)
    ? evens
    : [...evens, { teams: knockoutTeams, ...shape }].sort((a, b) => a.teams - b.teams);
  const out = teamCount - qualifiers;
  const how =
    (shape.advancePerGroup === 1 ? "Group winners" : "Top 2 per group") +
    (shape.wildcards ? ` + ${shape.wildcards} wildcard${shape.wildcards > 1 ? "s" : ""}` : "");

  return (
    <>
      <Toggle
        label="Teams in group play"
        note={out > 0 ? `${out} out` : undefined}
        value={String(qualifiers)}
        options={groupPlayCounts(teamCount).map((n) => ({ value: String(n), label: String(n) }))}
        onChange={(value) => onChange(withGroupPlay(config, Number(value), teamCount))}
      />
      <Toggle
        label="Groups"
        note={`${shape.groupCount} groups of ${shape.groupSize}`}
        value={`${shape.groupCount}x${shape.groupSize}`}
        options={layouts.map((l) => ({
          value: `${l.groupCount}x${l.groupSize}`,
          label: `${l.groupCount}×${l.groupSize}`,
        }))}
        onChange={(value) => {
          const [groupCount, groupSize] = value.split("x").map(Number) as [number, number];
          onChange(withLayout(config, groupCount, groupSize));
        }}
      />
      <Toggle
        label="Teams in knockout"
        note={how}
        value={String(knockoutTeams)}
        options={knockout.map((o) => ({ value: String(o.teams), label: String(o.teams) }))}
        onChange={(value) => {
          const pick = knockout.find((o) => o.teams === Number(value));
          if (pick) {
            const { advancePerGroup, wildcards } = pick;
            onChange({ ...config, advancePerGroup, wildcards });
          }
        }}
      />
    </>
  );
}

// A labeled segmented toggle, with a dimmed note on the label's right - or
// just the note when there's only one option.
function Toggle({
  label,
  note,
  value,
  options,
  onChange,
}: {
  label: string;
  note?: string | undefined;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Stack gap={4}>
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text size="xs" c="dimmed">
          {label}
        </Text>
        {note && (
          <Text size="xs" c="dimmed" truncate>
            {note}
          </Text>
        )}
      </Group>
      {options.length > 1 && (
        <GlassSegmented
          compact
          label={label}
          value={value}
          options={options}
          onChange={onChange}
        />
      )}
    </Stack>
  );
}
