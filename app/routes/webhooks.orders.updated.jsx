import { handleOrderWebhookRequest } from "../utils/orderWebhook.server";

export const action = async ({ request }) => {
  return handleOrderWebhookRequest(request);
};
