import PropTypes from "prop-types";
import { useNavigate } from "react-router";
import { BlockStack, Box, Button, Icon, InlineStack, Text } from "@shopify/polaris";
import { LockIcon } from "@shopify/polaris-icons";

/**
 * Wraps a section with a blurred lock overlay when `isLocked` is true
 * (e.g. for features not available on the Free plan).
 */
export function PlanLockOverlay({
  isLocked,
  title = "Not available on Free plan",
  description = "This feature is not available on the Free plan. Upgrade to unlock full access.",
  ctaLabel = "Upgrade Plan",
  ctaUrl = "/app/billing",
  children,
}) {
  const navigate = useNavigate();

  if (!isLocked) {
    return children;
  }

  const isExternal = /^(?:[a-z][a-z\d+.-]*:|\/\/)/.test(ctaUrl || "");

  return (
    <Box position="relative" overflowX="hidden" overflowY="hidden" borderRadius="300">
      <Box
        aria-hidden="true"
        style={{
          filter: "blur(8px)",
          opacity: 0.35,
          pointerEvents: "none",
          userSelect: "none",
        }}
      >
        {children}
      </Box>

      <Box
        padding="400"
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          zIndex: 2,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "rgba(255, 255, 255, 0.55)",
          backdropFilter: "blur(4px)",
        }}
      >
        <Box
          role="region"
          aria-label={title}
          background="bg-surface"
          borderColor="border"
          borderWidth="025"
          borderRadius="300"
          padding="400"
          shadow="300"
          maxWidth="360px"
        >
          <BlockStack gap="200" inlineAlign="center">
            <InlineStack gap="150" blockAlign="center" align="center">
              <Icon source={LockIcon} tone="subdued" />
              <Text as="h3" variant="headingSm" alignment="center">
                {title}
              </Text>
            </InlineStack>
            <Text as="p" variant="bodySm" tone="subdued" alignment="center">
              {description}
            </Text>
            <Button
              variant="primary"
              size="slim"
              url={isExternal ? ctaUrl : undefined}
              onClick={isExternal ? undefined : () => navigate(ctaUrl)}
            >
              {ctaLabel}
            </Button>
          </BlockStack>
        </Box>
      </Box>
    </Box>
  );
}

PlanLockOverlay.propTypes = {
  isLocked: PropTypes.bool.isRequired,
  title: PropTypes.string,
  description: PropTypes.string,
  ctaLabel: PropTypes.string,
  ctaUrl: PropTypes.string,
  children: PropTypes.node.isRequired,
};
