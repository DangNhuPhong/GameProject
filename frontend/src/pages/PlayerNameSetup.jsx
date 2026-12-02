import { useState } from "react";
import { supabase } from "../lib/supabase";
import "./Play.css";
import "./Room.css";
import "./Login.css";

export default function PlayerNameSetup({ onSessionUpdated }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function saveName(event) {
    event.preventDefault();
    const username = name.trim();
    const length = Array.from(username).length;
    if (length < 2 || length > 20 || /\p{Cc}/u.test(username)) {
      setError("Enter a name with 2–20 characters.");
      return;
    }

    setError("");
    setPending(true);

    try {
      const { error: saveError } = await supabase.rpc("set_google_ingame_name", {
        p_username: username,
      });
      if (saveError) {
        setError(saveError.code === "23505"
          ? "That name is already taken. Try another one."
          : "Could not save your name. Please try again.");
        return;
      }

      const { data, error: refreshError } = await supabase.auth.refreshSession();
      if (refreshError || !data.session?.user?.app_metadata?.ingame_name_set) {
        setError("Your name was saved. Try again to continue.");
        return;
      }
      onSessionUpdated(data.session);
    } catch {
      setError("Could not finish name setup. Please try again.");
    } finally {
      setPending(false);
    }
  }

  async function signOut() {
    setError("");
    setPending(true);
    try {
      const { error: signOutError } = await supabase.auth.signOut({ scope: "local" });
      if (signOutError) throw signOutError;
      onSessionUpdated(null);
    } catch {
      setError("Could not sign out. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="pl-root room-page auth-page">
      <div className="pl-card pl-glass room-card auth-card">
        <h1>Choose your in-game name</h1>
        <p>Other players will see this name in the game.</p>

        <form onSubmit={saveName}>
          <input
            type="text"
            aria-label="In-game name"
            placeholder="In-game name (2–20 characters)"
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={pending}
            required
          />
          {error && <p className="room-error" role="alert">{error}</p>}
          <button className="pl-btn" type="submit" disabled={pending}>
            Continue
          </button>
          <button className="pl-btn pl-btn-back" type="button" onClick={signOut} disabled={pending}>
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}
