/* eslint-disable react/prop-types */
import {
  Badge,
  BlockStack,
  Box,
  Divider,
  InlineGrid,
  InlineStack,
  Text,
  useBreakpoints,
} from "@shopify/polaris";

function formatCurrency(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}

function statusTone(status) {
  if (status === "healthy") return "success";
  if (status === "warning") return "warning";
  return "critical";
}

export function TimingSnapshotCards({ snapshots, formatSavedDateTime }) {
  const { mdDown } = useBreakpoints();
  if (!mdDown) return null;

  return (
    <BlockStack gap="300">
        {snapshots.map((row, index) => (
          <Box
            key={`${row.savedAt || "snapshot"}-${index}`}
            padding="300"
            borderWidth="025"
            borderColor="border"
            borderRadius="200"
            background="bg-surface"
          >
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                <Text as="span" variant="bodyMd" fontWeight="semibold">
                  {formatSavedDateTime(row.savedAt)}
                </Text>
                <Badge tone={statusTone(row.status)}>
                  {String(row.status || "healthy").toUpperCase()}
                </Badge>
              </InlineStack>
              <Divider />
              <InlineGrid columns={2} gap="300">
                <BlockStack gap="050">
                  <Text as="span" variant="bodySm" tone="subdued">Selling Price</Text>
                  <Text as="span" variant="bodyMd">{formatCurrency(row.salePrice)}</Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text as="span" variant="bodySm" tone="subdued">Total Costs</Text>
                  <Text as="span" variant="bodyMd">{formatCurrency(row.totalDeductions)}</Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text as="span" variant="bodySm" tone="subdued">Net Profit</Text>
                  <Text as="span" variant="bodyMd" fontWeight="semibold">
                    {formatCurrency(Math.max(0, Number(row.netProfit || 0)))}
                  </Text>
                </BlockStack>
                <BlockStack gap="050">
                  <Text as="span" variant="bodySm" tone="subdued">Net Margin</Text>
                  <Text as="span" variant="bodyMd">
                    {Math.max(0, Number(row.netMarginPercent || 0)).toFixed(1)}%
                  </Text>
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          </Box>
        ))}
      </BlockStack>
  );
}

export function TimingSessionCards({ sessions, formatSavedDateTime, formatDuration }) {
  const { mdDown } = useBreakpoints();
  if (!mdDown || sessions.length === 0) return null;

  return (
    <BlockStack gap="300">
        <Text variant="headingXs" as="h5">
          Completed Start → End Timing Sessions ({sessions.length})
        </Text>
        {sessions.map((session, index) => (
          <Box
            key={`session-${session.endTime || "unknown"}-${index}`}
            padding="300"
            borderWidth="025"
            borderColor="border"
            borderRadius="200"
            background="bg-surface"
          >
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center" gap="200" wrap>
                <Text as="span" variant="bodyMd" fontWeight="semibold">
                  Timing Session
                </Text>
                <Badge tone="info">{`Duration: ${formatDuration(session.durationMs)}`}</Badge>
              </InlineStack>
              <Divider />
              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                <BlockStack gap="050">
                  <Text as="span" variant="bodySm" tone="subdued">Start Time</Text>
                  <Text as="span" variant="bodyMd">{formatSavedDateTime(session.startTime)}</Text>
                  <Text as="span" variant="bodySm">
                    {formatCurrency(session.startProfit)} ({Number(session.startMargin || 0).toFixed(1)}%)
                  </Text>
                  {session.startTotalProfit !== null && session.startTotalProfit !== undefined && (
                    <Text as="span" variant="bodySm">
                      Total profit: {formatCurrency(session.startTotalProfit)} · Stock: {Number(session.startStockOnHand || 0).toLocaleString()} units
                    </Text>
                  )}
                </BlockStack>
                <BlockStack gap="050">
                  <Text as="span" variant="bodySm" tone="subdued">End Time</Text>
                  <Text as="span" variant="bodyMd">{formatSavedDateTime(session.endTime)}</Text>
                  <Text as="span" variant="bodySm">
                    {formatCurrency(session.endProfit)} ({Number(session.endMargin || 0).toFixed(1)}%)
                  </Text>
                  {session.endTotalProfit !== null && session.endTotalProfit !== undefined && (
                    <Text as="span" variant="bodySm">
                      Total profit: {formatCurrency(session.endTotalProfit)} · Stock: {Number(session.endStockOnHand || 0).toLocaleString()} units
                    </Text>
                  )}
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          </Box>
        ))}
      </BlockStack>
  );
}
