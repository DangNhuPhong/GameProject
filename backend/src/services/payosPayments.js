import { createHmac, timingSafeEqual } from "node:crypto";

export function payosConfig() {
  const clientId = process.env.PAYOS_CLIENT_ID?.trim();
  const apiKey = process.env.PAYOS_API_KEY?.trim();
  const checksumKey = process.env.PAYOS_CHECKSUM_KEY?.trim();
  if (!clientId || !apiKey || !checksumKey) return null;
  const returnUrl = new URL(process.env.PAYOS_RETURN_URL || "https://overnauan.online/");
  return { clientId, apiKey, checksumKey, returnUrl: returnUrl.href };
}

function sortFields(data) {
  return Object.fromEntries(Object.keys(data).sort().map((key) => [key, data[key]]));
}

function sign(config, data) {
  const query = Object.entries(sortFields(data)).map(([key, value]) => {
    if (Array.isArray(value)) value = JSON.stringify(value.map(sortFields));
    if ([null, undefined, "null", "undefined"].includes(value)) value = "";
    return `${key}=${value}`;
  }).join("&");
  return createHmac("sha256", config.checksumKey).update(query).digest("hex");
}

export function verifyPayosWebhook(config, body) {
  if (!body?.data || typeof body.data !== "object" || Array.isArray(body.data)
      || typeof body.signature !== "string" || !/^[a-f\d]{64}$/i.test(body.signature)) return false;
  return timingSafeEqual(Buffer.from(body.signature, "hex"), Buffer.from(sign(config, body.data), "hex"));
}

async function request(config, path, body) {
  const response = await fetch(`https://api-merchant.payos.vn/v2/payment-requests${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-client-id": config.clientId, "x-api-key": config.apiKey, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  const result = await response.json();
  if (!response.ok || result.code !== "00" || !result.data) {
    throw new Error(`payOS request failed (${response.status}, ${result.code})`);
  }
  return result.data;
}

export async function createPayosPayment(config, order) {
  const fields = {
    amount: order.amount_vnd,
    cancelUrl: config.returnUrl,
    description: `ONA${order.order_code}`,
    orderCode: order.order_code,
    returnUrl: config.returnUrl,
  };
  const payment = await request(config, "", {
    ...fields,
    expiredAt: Math.floor(Date.parse(order.expires_at) / 1000),
    signature: sign(config, fields),
  });
  const checkout = new URL(payment.checkoutUrl);
  if (payment.orderCode !== order.order_code || payment.amount !== order.amount_vnd
      || payment.currency !== "VND" || typeof payment.paymentLinkId !== "string"
      || !payment.paymentLinkId || checkout.protocol !== "https:"
      || !["pay.payos.vn", "next.pay.payos.vn"].includes(checkout.host)) {
    throw new Error("Unexpected payOS checkout response");
  }
  return { checkout_url: checkout.href, payment_link_id: payment.paymentLinkId };
}

export const getPayosPayment = (config, orderCode) => request(config, `/${orderCode}`);
