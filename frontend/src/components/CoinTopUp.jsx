import { useEffect, useRef, useState } from "react";
import { createPayosOrder, getCoinTopups, getPayosOrder, getShop } from "../services/shopApi";

const number = (value) => Number(value).toLocaleString("en-US");

function PayosCheckout({ checkoutUrl, returnUrl }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let checkout;
    const script = document.createElement("script");
    const open = () => {
      try {
        checkout = window.PayOSCheckout.usePayOS({
          RETURN_URL: returnUrl,
          ELEMENT_ID: "payos-checkout",
          CHECKOUT_URL: checkoutUrl,
          embedded: true,
        });
        checkout.open();
      } catch {
        setFailed(true);
      }
    };

    if (window.PayOSCheckout) {
      open();
    } else {
      script.src = "https://cdn.payos.vn/payos-checkout/v1/stable/payos-initialize.js";
      script.onload = open;
      script.onerror = () => setFailed(true);
      document.head.append(script);
    }

    return () => {
      script.onload = null;
      script.onerror = null;
      script.remove();
      checkout?.exit?.();
    };
  }, [checkoutUrl, returnUrl]);

  return <>
    <div id="payos-checkout" className={failed ? "" : "payos-checkout"} />
    <a href={checkoutUrl} target="_blank" rel="noopener noreferrer">Open payOS checkout</a>
  </>;
}

export default function CoinTopUp({ userId, onComplete, onBusyChange, busy }) {
  const storageKey = `kitchen-payos-order:${userId}`;
  const [orderCode, setOrderCode] = useState(() => {
    try { return sessionStorage.getItem(storageKey); } catch { return null; }
  });
  const [order, setOrder] = useState(null);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [reload, setReload] = useState(0);
  const inFlight = useRef(false);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => { onCompleteRef.current = onComplete; }, [onComplete]);

  useEffect(() => {
    let active = true;
    getCoinTopups().then((data) => {
      if (active) setInfo(data);
    }).catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [reload]);

  useEffect(() => {
    if (!orderCode) return;
    let active = true;
    let timer;
    let attempts = 0;
    const forget = () => {
      try { sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
      setOrder(null);
      setOrderCode(null);
    };
    const check = async () => {
      try {
        const current = await getPayosOrder(orderCode, ++attempts % 5 === 0);
        if (!active) return;
        setError("");
        if (current.status === "paid") {
          const [shop, topups] = await Promise.all([getShop(), getCoinTopups()]);
          if (!active) return;
          onCompleteRef.current(shop);
          setInfo(topups);
          setNotice(`Payment confirmed. +${number(current.coins)} coins.`);
          forget();
          return;
        }
        if (current.status !== "pending") {
          setNotice(current.status === "cancelled" ? "Payment cancelled." : "This QR has expired. Choose a package for a new QR.");
          forget();
          return;
        }
        setOrder(current);
      } catch (err) {
        if (!active) return;
        setError(err.message);
        if ([400, 401, 404].includes(err.status)) {
          forget();
          return;
        }
      }
      timer = window.setTimeout(check, 4000);
    };
    check();
    return () => { active = false; window.clearTimeout(timer); };
  }, [orderCode, storageKey]);

  async function selectPackage(packageId) {
    if (busy || orderCode || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    onBusyChange(true);
    setError("");
    setNotice("");
    try {
      const payment = await createPayosOrder(packageId);
      const code = String(payment.orderCode);
      try { sessionStorage.setItem(storageKey, code); } catch { /* Storage is optional. */ }
      setOrder(payment);
      setOrderCode(code);
    } catch (err) {
      setError(err.message);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
      onBusyChange(false);
    }
  }

  return (
    <section className="coin-topup" aria-labelledby="topup-title">
      <h3 id="topup-title">Top up coins</h3>
      {!info && !error && <p role="status">Loading coin packages…</p>}
      <div className="topup-packages" role="group" aria-label="Coin packages">
        {(info?.packages || []).map((pack) => (
          <button type="button" key={pack.id} disabled={busy || submitting || !!orderCode}
            onClick={() => selectPackage(pack.id)}>
            <strong>{number(pack.coins)} coins</strong>
            <span>{number(pack.amount_vnd)} VND</span>
          </button>
        ))}
      </div>
      {submitting && <p role="status">Creating payment QR…</p>}
      {orderCode && <p role="status">Waiting for payment confirmation…</p>}
      {order?.checkoutUrl && <div className="payos-payment">
        <strong>{number(order.amount)} VND · {number(order.coins)} coins</strong>
        <PayosCheckout key={order.checkoutUrl} checkoutUrl={order.checkoutUrl} returnUrl={order.returnUrl} />
      </div>}
      {error && <p className="shop-error" role="alert">{error}
        {!info && <button type="button" onClick={() => {
          setError("");
          setReload((value) => value + 1);
        }}>Retry</button>}
      </p>}
      <p className="shop-notice" role="status">{notice}</p>
      {info && <div className="topup-history">
        <h4>Recent top-ups</h4>
        {info.history.length === 0 ? <p>No top-ups yet.</p> : <ul>
          {info.history.map((entry) => <li key={entry.id}>
            <span>+{number(entry.coins)} coins <small>{entry.payment_mode === "PAYOS" ? "payOS" : "Demo"}</small></span>
            <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time>
          </li>)}
        </ul>}
      </div>}
    </section>
  );
}
