import { Group, Stack, Text } from "@mantine/core";

export interface RecapSections {
  intro: string;
  sections: Array<{ title: string; points: string[] }>;
}

// The report card's league recap (story 519): a short opening line, then
// a few titled groups of bullet points, so it reads in a glance on a
// phone. A recap written before sections (or the templated fallback) is
// plain text, shown as one paragraph per blank-line break. The signed-in
// Draft tab and the shareable page both render this, so they match.
export function ReportRecap({
  recap,
  text,
}: {
  recap: RecapSections | null;
  text: string;
}) {
  if (!recap) {
    return (
      <Stack gap={8}>
        {text
          .split(/\n\s*\n/)
          .map((paragraph) => paragraph.trim())
          .filter(Boolean)
          .map((paragraph, index) => (
            <Text key={index} size="sm">
              {paragraph}
            </Text>
          ))}
      </Stack>
    );
  }
  return (
    <Stack gap="sm">
      <Text size="sm" fw={500}>
        {recap.intro}
      </Text>
      {recap.sections.map((section, index) => (
        <Stack key={index} gap={4}>
          <Text size="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: "0.04em" }}>
            {section.title}
          </Text>
          {/* Bullet rows of our own, not Mantine's List: its bullet sits
              inside the line, so a long point on a phone runs past the
              card's edge and wraps under the bullet. */}
          <Stack gap={4}>
            {section.points.map((point, pointIndex) => (
              <Group key={pointIndex} gap={8} wrap="nowrap" align="flex-start">
                <Text size="sm" c="dimmed" aria-hidden style={{ flexShrink: 0 }}>
                  •
                </Text>
                <Text size="sm" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  {point}
                </Text>
              </Group>
            ))}
          </Stack>
        </Stack>
      ))}
    </Stack>
  );
}
