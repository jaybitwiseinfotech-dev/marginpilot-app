import { useState } from "react";
import { redirect, Form, useActionData, useLoaderData } from "react-router";
import {
  AppProvider,
  Page,
  Layout,
  Card,
  BlockStack,
  InlineGrid,
  Text,
  TextField,
  Button,
  Box,
} from "@shopify/polaris";
import enTranslations from "@shopify/polaris/locales/en.json";
import { login } from "../../shopify.server";
import { loginErrorMessage } from "./error.server";

export const loader = async ({ request }) => {
  const url = new URL(request.url);

  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  return { showForm: Boolean(login) };
};

export const action = async ({ request }) => {
  const errors = loginErrorMessage(await login(request));

  return { errors };
};

export default function App() {
  const { showForm } = useLoaderData();
  const actionData = useActionData();
  const errors = actionData?.errors;
  const [shop, setShop] = useState("");

  return (
    <AppProvider i18n={enTranslations}>
      <Page narrowWidth>
        <Box paddingBlockStart="800" paddingBlockEnd="800">
          <Layout>
            <Layout.Section>
              <Card>
                <BlockStack gap="500">
                  <BlockStack gap="200">
                    <Text as="h1" variant="headingXl">
                      MarginPilot AI
                    </Text>
                    <Text as="p" variant="bodyLg" tone="subdued">
                      True net profit intelligence, hidden cost auditing, and smart pricing for your Shopify store.
                    </Text>
                  </BlockStack>

                  {showForm && (
                    <Form method="post">
                      <BlockStack gap="300">
                        <TextField
                          label="Shop domain"
                          name="shop"
                          value={shop}
                          onChange={setShop}
                          placeholder="my-shop-domain.myshopify.com"
                          helpText="e.g: my-shop-domain.myshopify.com"
                          error={errors?.shop}
                          autoComplete="off"
                        />
                        <Button submit variant="primary">
                          Log in
                        </Button>
                      </BlockStack>
                    </Form>
                  )}

                  <InlineGrid columns={{ xs: 1, md: 3 }} gap="400">
                    <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                      <BlockStack gap="100">
                        <Text as="h2" variant="headingSm">
                          6-Item Cost Waterfall
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          Track COGS, shipping, packaging, payment fees, ad CAC, and returns per SKU.
                        </Text>
                      </BlockStack>
                    </Box>
                    <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                      <BlockStack gap="100">
                        <Text as="h2" variant="headingSm">
                          Smart Pricing Advisor
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          Recommend optimal selling prices backed by target margins and competitor data.
                        </Text>
                      </BlockStack>
                    </Box>
                    <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                      <BlockStack gap="100">
                        <Text as="h2" variant="headingSm">
                          AI Profit Forecasting
                        </Text>
                        <Text as="p" variant="bodySm" tone="subdued">
                          Simulate discount campaigns and forecast net cash profit before launching.
                        </Text>
                      </BlockStack>
                    </Box>
                  </InlineGrid>
                </BlockStack>
              </Card>
            </Layout.Section>
          </Layout>
        </Box>
      </Page>
    </AppProvider>
  );
}
