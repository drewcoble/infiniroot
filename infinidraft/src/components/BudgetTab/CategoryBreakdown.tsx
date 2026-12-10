import { Box, Group, Stack } from "@mantine/core";
import { pillStyle } from "@shared/glass/pills";
import glass from "@shared/glass/GlassMatchupCard.module.css";
import { CATEGORY_COLORS, CATEGORY_LABELS, CATEGORY_ORDER } from "../../constants/budget";

interface CategoryBreakdownProps {
  categoryTotals: Array<{ category: (typeof CATEGORY_ORDER)[number]; total: number }>;
  salaryCap: number;
}

export function CategoryBreakdown({
  categoryTotals,
  salaryCap,
}: CategoryBreakdownProps) {
  const allocated = categoryTotals.reduce((sum, { total }) => sum + total, 0);
  const remaining = Math.max(salaryCap - allocated, 0);
  return (
    <Stack gap={6}>
      <Box
        style={{
          display: "flex",
          height: 10,
          borderRadius: 999,
          background: "rgb(var(--glass-fg-rgb) / 0.12)",
          overflow: "hidden",
        }}
      >
        {categoryTotals.map(({ category, total }) =>
          total > 0 ? (
            <Box
              key={category}
              style={{
                width: `${(total / salaryCap) * 100}%`,
                backgroundColor: `var(--mantine-color-${CATEGORY_COLORS[category]}-6)`,
              }}
            />
          ) : null,
        )}
        {remaining > 0 && (
          // Cap still unallocated - same dark-4 the theme already uses for
          // each SlotRow's Progress bar track when that slot is empty (see
          // SlotRow.tsx), so "no dollars here" reads the same at both the
          // per-slot and total-spend level.
          <Box
            style={{
              width: `${(remaining / salaryCap) * 100}%`,
              backgroundColor: "transparent",
            }}
          />
        )}
      </Box>
      <Group gap={6}>
        {categoryTotals.map(({ category, total }) => (
          <span
            key={category}
            className={`${glass.pill} ${glass.nameBadge}`}
            style={pillStyle(CATEGORY_COLORS[category])}
          >
            {CATEGORY_LABELS[category]} ${total}
          </span>
        ))}
      </Group>
    </Stack>
  );
}
