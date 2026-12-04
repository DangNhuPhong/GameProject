import express from "express";
import { supabase } from "../config/supabase.js";
import { createPayosPayment, getPayosPayment, payosConfig, verifyPayosWebhook } from "../services/payosPayments.js";

const router = express.Router();
const fields = "order_code, coins, amount_vnd, payment_link_id, checkout_url, expires_at, paid_at";

function publicOrder(order, returnUrl, providerStatus) {
  let status = "pending";
  if (order.paid_at) status = "paid";
  else if (providerStatus === "CANCELLED") status = "cancelled";
  else if (providerStatus === "EXPIRED" || Date.parse(order.expires_at) <= Date.now()) status = "expired";
  return {
    orderCode: order.order_code, coins: order.coins, amount: order.amount_vnd,
    status, returnUrl, checkoutUrl: status === "pending" ? order.checkout_url : null,
  };
}

async function settle(order, linkId) {
  const { data, error } = await supabase.rpc("settle_payos_coin_order", {
    p_order_code: order.order_code, p_amount: order.amount_vnd, p_payment_link_id: linkId,
  });
  if (error || !data) throw error || new Error("payOS order could not be settled");
}

async function confirmPaid(config, order, linkId) {
  const payment = await getPayosPayment(config, order.order_code);
  if (payment.orderCode !== order.order_code || payment.amount !== order.amount_vnd
      || payment.id !== linkId) throw new Error("payOS order does not match");
  if (payment.status !== "PAID" || payment.amountRemaining !== 0
      || !Number.isSafeInteger(payment.amountPaid) || payment.amountPaid < order.amount_vnd) return payment.status;
  await settle(order, linkId);
  order.paid_at = new Date().toISOString();
  return payment.status;
}

router.post("/webhook", async (req, res) => {
  const config = payosConfig();
  if (!config) return res.sendStatus(503);
  if (!verifyPayosWebhook(config, req.body)) return res.sendStatus(401);
  const event = req.body.data;
  if (event.code !== "00" || event.currency !== "VND"
      || !Number.isSafeInteger(event.orderCode) || typeof event.paymentLinkId !== "string") return res.sendStatus(204);

  try {
    const { data: order, error } = await supabase.from("payos_coin_orders")
      .select(fields).eq("order_code", event.orderCode).maybeSingle();
    if (error) throw error;
    // payOS also sends a signed sample when registering the endpoint.
    if (!order || order.paid_at || (order.payment_link_id && order.payment_link_id !== event.paymentLinkId)) {
      return res.sendStatus(204);
    }
    await confirmPaid(config, order, event.paymentLinkId);
    return res.sendStatus(204);
  } catch (error) {
    console.error("payOS webhook:", event.orderCode, error.message);
    return res.sendStatus(503);
  }
});

router.use(async (req, res, next) => {
  res.set("Cache-Control", "no-store");
  const config = payosConfig();
  if (!config) return res.status(503).json({ message: "payOS payments are currently unavailable." });
  const token = /^Bearer (\S+)$/i.exec(req.headers.authorization || "")?.[1];
  if (!token) return res.status(401).json({ message: "Please sign in." });
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) return res.status(401).json({ message: "Please sign in again." });
  res.locals.payment = { config, user };
  next();
});

router.post("/orders", async (req, res) => {
  const { config, user } = res.locals.payment;
  const packageId = req.body?.packageId;
  if (typeof packageId !== "string" || !packageId || packageId.length > 50) {
    return res.status(400).json({ message: "Select a coin package." });
  }
  try {
    const { data: pack, error: packError } = await supabase.from("coin_packages")
      .select("id, coins, amount_vnd").eq("id", packageId).maybeSingle();
    if (packError) throw packError;
    if (!pack) return res.status(404).json({ message: "Coin package not found." });
    const { data: order, error } = await supabase.from("payos_coin_orders").insert({
      user_id: user.id, package_id: pack.id, coins: pack.coins, amount_vnd: pack.amount_vnd,
      expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    }).select(fields).single();
    if (error) throw error;
    const link = await createPayosPayment(config, order);
    const { data: saved, error: saveError } = await supabase.from("payos_coin_orders")
      .update(link).eq("order_code", order.order_code).select(fields).single();
    if (saveError) throw saveError;
    return res.status(201).json(publicOrder(saved, config.returnUrl));
  } catch (error) {
    console.error("payOS checkout:", error.message);
    return res.status(502).json({ message: "Could not create a payment QR. Please try again." });
  }
});

router.get("/orders/:code", async (req, res) => {
  const { config, user } = res.locals.payment;
  const orderCode = Number(req.params.code);
  if (!/^\d+$/.test(req.params.code) || !Number.isSafeInteger(orderCode)) return res.sendStatus(400);
  const { data: order, error } = await supabase.from("payos_coin_orders")
    .select(fields).eq("order_code", orderCode).eq("user_id", user.id).maybeSingle();
  if (error) return res.status(503).json({ message: "Could not check payment status." });
  if (!order) return res.status(404).json({ message: "Payment order not found." });

  try {
    let providerStatus;
    const expired = Date.parse(order.expires_at) <= Date.now();
    if (!order.paid_at && order.payment_link_id && (req.query.check === "1" || expired)) {
      providerStatus = await confirmPaid(config, order, order.payment_link_id);
    }
    return res.json(publicOrder(order, config.returnUrl, providerStatus));
  } catch (error) {
    console.error("payOS status:", orderCode, error.message);
    return res.status(503).json({ message: "Could not check payment status. Retrying…" });
  }
});

export default router;
