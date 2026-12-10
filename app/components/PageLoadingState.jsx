/* eslint-disable react/prop-types */
import { Card, Box, BlockStack, Spinner, Text } from "@shopify/polaris";

export default function PageLoadingState({
  title = "Loading...",
  description = "Please wait while we retrieve the latest store data.",
}) {
  return (
    <Card padding="600">
      <Box padding="800">
        <BlockStack align="center" inlineAlign="center" gap="400">
          <Spinner size="large" tone="info" />
          <BlockStack align="center" inlineAlign="center" gap="100">
            <Text variant="headingMd" as="p" alignment="center">
              {title}
            </Text>
            {description && (
              <Text variant="bodySm" tone="subdued" as="p" alignment="center">
                {description}
              </Text>
            )}
          </BlockStack>
        </BlockStack>
      </Box>
    </Card>
  );
}
