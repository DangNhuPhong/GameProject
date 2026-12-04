import { useContext, useId, useState } from "react";
import { VoiceChatContext } from "./voiceChatContext";
import "./VoiceChatPanel.css";

export function VoiceChatSettings() {
  const voice = useContext(VoiceChatContext);
  const modeId = useId();
  if (!voice) return null;

  const { state, mode, changeMode, toggleMic, toggleMute, setVolume, reconnect } = voice;
  const { status, error, micOn, micPending, peers } = state;
  return (
    <section className="voice-settings" aria-label="Microphone settings">
      <h3>Microphone</h3>
      <label htmlFor={modeId}>Microphone mode</label>
      <select id={modeId} value={mode} onChange={(event) => changeMode(event.target.value)}>
        <option value="hold">Push to talk</option>
        <option value="toggle">Toggle mic</option>
      </select>
      {mode === "hold" ? (
        <p>Hold V or the on-screen talk button to speak. Release to mute.</p>
      ) : (
        <button type="button" aria-pressed={Boolean(micOn)} disabled={status !== "joined"}
          onClick={toggleMic}>
          {micPending ? "Cancel microphone request" : micOn ? "Turn mic off" : "Turn mic on"}
        </button>
      )}

      <h3>Teammate audio</h3>
      <p role="status">
        {status === "joined" && (peers.length ? "Changes apply to your audio only." : "Waiting for teammates.")}
        {status === "connecting" && "Connecting to room voice…"}
      </p>
      {peers.length > 0 && (
        <ul className="voice-settings__players">
          {peers.map((peer) => (
            <li key={peer.id}>
              <div className="voice-settings__player">
                <strong>{peer.name}</strong>
                <button type="button" aria-pressed={peer.muted}
                  aria-label={`${peer.muted ? "Unmute" : "Mute"} ${peer.name} for me`}
                  onClick={() => toggleMute(peer.id)}>
                  {peer.muted ? "Unmute" : "Mute for me"}
                </button>
              </div>
              <label className="voice-settings__volume">
                <span>Volume · {Math.round(peer.volume * 100)}%</span>
                <input type="range" min="0" max="1" step="0.01" value={peer.volume}
                  aria-label={`${peer.name} volume`} onChange={(event) => setVolume(peer.id, Number(event.target.value))} />
              </label>
              {peer.speaking && <span className="voice-settings__speaking">Speaking</span>}
              {peer.state === "failed" && <span>Connection failed</span>}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="voice-settings__error" role="status">{error}</p>}
      {(status === "error" || peers.some(({ state }) => state === "failed")) && (
        <button type="button" onClick={reconnect}>Retry voice connection</button>
      )}
    </section>
  );
}

export function VoiceChatToolbar({ showSettings }) {
  const voice = useContext(VoiceChatContext);
  const [expanded, setExpanded] = useState(false);
  const settingsId = useId();
  if (!voice) return null;

  const { state, mode, startHold, stopHold, resumeAudio } = voice;
  const { micOn, micPending, status, soundPaused, peers } = state;
  const speakers = peers.filter(({ speaking }) => speaking).map(({ name }) => name);

  return (
    <aside className="voice-chat" aria-label="Room voice chat">
      {showSettings && expanded && (
        <div className="voice-chat__panel" id={settingsId}><VoiceChatSettings /></div>
      )}
      {speakers.length > 0 && <span className="voice-chat__indicator">Speaking · {speakers.join(", ")}</span>}
      {status === "joined" && state.error && (!showSettings || !expanded) && (
        <p className="voice-chat__indicator" role="status">{state.error}</p>
      )}
      {soundPaused && status === "joined" && (
        <button type="button" onClick={resumeAudio}>Enable voice audio</button>
      )}
      <div className="voice-chat__controls">
        {mode === "hold" && status === "joined" && (
          <button type="button" className="voice-chat__talk" aria-pressed={Boolean(micOn)}
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              startHold("pointer");
            }}
            onPointerUp={() => stopHold("pointer")}
            onPointerCancel={() => stopHold("pointer")}
            onLostPointerCapture={() => stopHold("pointer")}
            onKeyDown={(event) => {
              if (event.code !== "Space" && event.code !== "Enter") return;
              event.preventDefault();
              if (!event.repeat) startHold("button-key");
            }}
            onKeyUp={(event) => {
              if (event.code === "Space" || event.code === "Enter") stopHold("button-key");
            }}
            onBlur={() => stopHold("button-key")}>
            {micPending ? "Starting mic…" : micOn ? "Talking" : "Hold to talk · V"}
          </button>
        )}
        {mode === "toggle" && (micOn || micPending) && (
          <span className="voice-chat__indicator" role="status">{micOn ? "Mic on" : "Starting mic…"}</span>
        )}
        {showSettings && (
          <button type="button" aria-expanded={expanded} aria-controls={expanded ? settingsId : undefined}
            onClick={() => setExpanded(!expanded)}>{expanded ? "Close settings" : "Settings"}</button>
        )}
      </div>
    </aside>
  );
}
