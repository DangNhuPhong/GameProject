import { supabase } from "../lib/supabase";
import { API_URL } from "./config";

async function shopRequest(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (["PGRST202", "42P01"].includes(error.code)) {
      throw new Error(name.includes("topup")
        ? "Top-up is not set up yet. Run backend/sql/coin_topup.sql in Supabase SQL Editor."
        : "Shop is not set up yet. Run backend/sql/character_shop.sql in Supabase SQL Editor.");
    }
    throw new Error(error.message || "Unable to load the shop. Please try again.");
  }
  return data;
}

export const getShop = () => shopRequest("get_character_shop");
export const buyCharacter = (id) =>
  shopRequest("buy_shop_character", { p_character_id: id });

export const getCoinTopups = () => shopRequest("get_coin_topup_info");
async function payosOrder(path, options) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Please sign in.");
  const response = await fetch(`${API_URL}/api/payments/payos/orders${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.message || "Could not contact the payment server.");
    error.status = response.status;
    throw error;
  }
  return data;
}

export const createPayosOrder = (packageId) =>
  payosOrder("", { method: "POST", body: JSON.stringify({ packageId }) });
export const getPayosOrder = (orderCode, check = false) =>
  payosOrder(`/${encodeURIComponent(orderCode)}${check ? "?check=1" : ""}`);
