import { useEffect, useEffectEvent, useRef, useState } from "react";
import { VoiceChat } from "../services/voiceChat";
import { VoiceChatContext } from "./voiceChatContext";
import { VoiceChatToolbar } from "./VoiceChatPanel";

const modeStorageKey = "kitchen-mic-mode";
const initialState = { status: "connecting", error: "", peers: [] };

function loadMicMode() {
  try {
    if (localStorage.getItem(modeStorageKey) === "toggle") return "toggle";
  } catch {
    // The default also works with storage disabled.
  }
  return "hold";
}

export default function VoiceChatProvider({ roomCode, showSettings, children }) {
  const [state, setState] = useState(initialState);
  const [mode, setMode] = useState(loadMicMode);
  const controller = useRef(null);
  const holdSource = useRef(null);

  useEffect(() => {
    if (!window.RTCPeerConnection) {
      const unsupported = window.setTimeout(() => setState({
        ...initialState, status: "unavailable", error: "Voice chat is unavailable in this browser.",
      }), 0);
      return () => window.clearTimeout(unsupported);
    }
    const room = new VoiceChat(roomCode, setState);
    controller.current = room;
    room.start();
    return () => {
      controller.current = null;
      holdSource.current = null;
      room.close();
    };
  }, [roomCode]);

  function startHold(source) {
    if (mode !== "hold" || holdSource.current || controller.current?.status !== "joined") return;
    holdSource.current = source;
    void controller.current.setMicEnabled(true);
  }

  function stopHold(source) {
    if (!holdSource.current || (source && holdSource.current !== source)) return;
    holdSource.current = null;
    void controller.current?.setMicEnabled(false);
  }

  function changeMode(nextMode) {
    if (mode === nextMode) return;
    stopHold();
    void controller.current?.setMicEnabled(false);
    setMode(nextMode);
    try {
      localStorage.setItem(modeStorageKey, nextMode);
    } catch {
      // The current session can still switch modes.
    }
  }

  const onKeyDown = useEffectEvent((event) => {
    if (event.code === "KeyV" && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey &&
        !(event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]"))) {
      startHold("hotkey");
    }
  });
  const onKeyUp = useEffectEvent((event) => {
    if (event.code === "KeyV") stopHold("hotkey");
  });
  const releaseOnBlur = useEffectEvent(() => stopHold());
  const releaseOnHide = useEffectEvent(() => {
    if (document.hidden) stopHold();
  });
  const allowPlayback = useEffectEvent(() => {
    if (state.soundPaused) controller.current?.resumeAudio();
  });

  useEffect(() => {
    const keyDown = (event) => {
      allowPlayback();
      onKeyDown(event);
    };
    const keyUp = (event) => onKeyUp(event);
    const blur = () => releaseOnBlur();
    const hide = () => releaseOnHide();
    const click = () => allowPlayback();
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("blur", blur);
    window.addEventListener("click", click, true);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("click", click, true);
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);

  return (
    <VoiceChatContext.Provider value={{
      state, mode, changeMode, startHold, stopHold,
      toggleMic: () => controller.current?.toggleMic(),
      toggleMute: (id) => controller.current?.toggleMute(id),
      setVolume: (id, value) => controller.current?.setVolume(id, value),
      resumeAudio: () => controller.current?.resumeAudio(),
      reconnect: () => { stopHold(); controller.current?.reconnect(); },
    }}>
      {children}
      <VoiceChatToolbar showSettings={showSettings} />
    </VoiceChatContext.Provider>
  );
}
