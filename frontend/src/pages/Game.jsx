import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Navigate, useNavigate, useParams } from "react-router-dom";
import Phaser from "phaser";

import { supabase } from "../lib/supabase";

import { quitRound } from "../services/storyApi";
import { getMatch } from "../services/api";
import { createKitchenScene } from "../game/KitchenScene";
import { loadControlMode, saveControlMode } from "../game/gameControls";
import {
  readEffectsVolume,
  saveEffectsVolume,
  readMusicVolume,
  saveMusicVolume,
} from "../game/GameAudio";
import { socket } from "../services/socket";

import "./Game.css";
import { readCharacter, readStoryCharacters } from "../game/characters";
import useOwnedCharacters from "../hooks/useOwnedCharacters";
import { allowedCharacter, isLineupOwned } from "../game/characterAccess";
import { TUTORIAL_STEPS } from "../game/TutorialGuide";
import TutorialCard, { Keycap, MovementKeys } from "../components/TutorialCard";
import GraduationScreen from "../components/GraduationScreen";
import { VoiceChatSettings } from "../components/VoiceChatPanel";
import { readStoryProgress } from "../game/storyProgress";
import { applyCreditResult, getStoryMap, MAP_PASS_CREDITS, scoreContribution } from "../game/storyConfig";

import {
  useEscapeLockInFullscreen,
  toggleFullscreen,
  useIsFullscreen,
} from "../useFullscreenHotkey";

// Chế độ chơi:
//   "single"      : 1 người, offline
//   "coop-local"  : 2 người chung máy, offline
//   "coop-online" : qua server (mặc định, route /game/:roomCode)
const MODE_TITLES = {
  tutorial: "Kitchen tutorial",
  single: "Single player",
  "coop-local": "Local co-op",
  "coop-online": "Online co-op",
};

function Game({ mode = "coop-online" }) {
  const { roomCode, mapId: routeMapId } = useParams();
  const tutorial = mode === "tutorial";
  const offline = mode !== "coop-online";

  const navigate = useNavigate();

  const gameRef = useRef(null);
  const phaserRef = useRef(null);
  const access = useOwnedCharacters(offline);
  const [storedSelections] = useState(() => tutorial ? { p1: readCharacter() } : offline ? readStoryCharacters(mode) : null);
  const characterSelections = useMemo(() => {
    if (access.loading) return null;
    if (tutorial) return { p1: allowedCharacter(storedSelections?.p1, access.ids) };
    return isLineupOwned(storedSelections, access.ids, mode) ? storedSelections : null;
  }, [access.loading, access.ids, tutorial, storedSelections, mode]);
  const [tutorialStep, setTutorialStep] = useState({ ...TUTORIAL_STEPS[0], index: 0, total: TUTORIAL_STEPS.length, done: false, promptOpen: true });
  const [tutorialAttempt, setTutorialAttempt] = useState(0);
  const restartTutorial = () => {
    setTutorialStep({ ...TUTORIAL_STEPS[0], index: 0, total: TUTORIAL_STEPS.length, done: false, promptOpen: true });
    setMenuOpen(false);
    setTutorialAttempt((attempt) => attempt + 1);
  };

  // Chỉ khóa ESC trong trang game; nhớ gọi trước mọi return sớm
  useEscapeLockInFullscreen();
  const isFs = useIsFullscreen();

  const [user, setUser] = useState(null);
  const [match, setMatch] = useState(null);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState(null);
  const [initialProgress] = useState(() => {
    if (!offline || tutorial) return {};
    return readStoryProgress(mode);
  });
  const finishedProgress = useMemo(() => {
    if (!result || tutorial || (!offline && match?.game_mode !== "STORY")) return null;
    return applyCreditResult(offline ? initialProgress : { creditBests: match?.story_credits }, result);
  }, [result, tutorial, offline, match, initialProgress]);
  const [showGraduation, setShowGraduation] = useState(false);
  useEffect(() => {
    if (offline && finishedProgress) {
      sessionStorage.setItem(`kitchen-story:${mode}`, JSON.stringify(finishedProgress));
    }
  }, [offline, mode, finishedProgress]);
  const finishGraduation = useCallback(() => {
    navigate(offline ? `/world/${mode}` : `/world-online/${roomCode}`, { replace: true });
  }, [navigate, offline, mode, roomCode]);
  const [clock, setClock] = useState(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  // ----- Menu -----
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuView, setMenuView] = useState("main"); // "main" | "settings" | "tutorial"
  const [controlMode, setControlMode] = useState(loadControlMode);
  const [effectsVolume, setEffectsVolume] = useState(readEffectsVolume);
  const [musicVolume, setMusicVolume] = useState(readMusicVolume);

  // Scene đọc trạng thái menu qua ref (không bị kẹt giá trị cũ)
  const menuOpenRef = useRef(false);
  const menuStateRef = useRef({ open: false, view: "main" });
  const modeRef = useRef(controlMode);

  useEffect(() => {
    menuOpenRef.current = menuOpen || (tutorial && (tutorialStep.done || tutorialStep.promptOpen));
    menuStateRef.current = { open: menuOpen, view: menuView };
  }, [menuOpen, menuView, tutorial, tutorialStep.done, tutorialStep.promptOpen]);

  useEffect(() => {
    modeRef.current = controlMode;
  }, [controlMode]);

  const ui = useMemo(
    () => ({
      getMode: () => modeRef.current,
      isMenuOpen: () => menuOpenRef.current,
      getMenuState: () => menuStateRef.current,
      toggleMenu: () => {
        setMenuView("main");
        setMenuOpen((open) => !open);
      },
    }),
    [setMenuOpen, setMenuView],
  );

  const [quitting, setQuitting] = useState(false);
  const [quitError, setQuitError] = useState("");
  const returnToSelection = () =>
    navigate(
      tutorial ? "/play" : offline
        ? `/world/${mode}`
        : match?.game_mode === "STORY"
          ? `/world-online/${roomCode}`
          : `/lobby/${roomCode}`,
      { state: { replayCloudIntro: true } },
    );
  const handleQuit = async () => {
    if (quitting) return;
    setQuitting(true);
    setQuitError("");
    try {
      if (!offline) await quitRound(roomCode);
      returnToSelection();
    } catch (e) {
      setQuitError(e.message);
      setQuitting(false);
    }
  };

  useEffect(() => {
    if (offline || !match || showGraduation) return;
    let active = true;
    const timer = setInterval(async () => {
      try {
        const { data } = await getMatch(roomCode);
        if (
          active &&
          (data.status === "WAITING" || data.round_status === "IDLE")
        ) {
          navigate(
            data.status !== "WAITING" && data.game_mode === "STORY"
              ? `/world-online/${roomCode}`
              : `/lobby/${roomCode}`,
            { replace: true, state: { replayCloudIntro: true } },
          );
        }
      } catch {
        /* Retry on next refresh. */
      }
    }, 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [offline, match, roomCode, navigate, showGraduation]);

  const closeMenu = () => setMenuOpen(false);

  const changeMode = (mode) => {
    setControlMode(mode);
    saveControlMode(mode);
  };

  // =====================================
  // LOAD GAME DATA
  // =====================================

  useEffect(() => {
    let mounted = true;

    const loadGame = async () => {
      // Single / Co-op cùng máy: chạy hoàn toàn offline, không cần đăng nhập
      if (offline) {
        setUser({ id: "local" });
        setMatch({ offline: true });
        setLoading(false);
        return;
      }

      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
          navigate("/login");
          return;
        }

        const matchResult = await getMatch(roomCode);

        if (!mounted) return;

        setUser(user);
        setMatch(matchResult.data);
        setLoading(false);
      } catch (error) {
        console.error("Game loading error:", error);

        if (mounted) setLoading(false);
      }
    };

    loadGame();

    return () => {
      mounted = false;
    };
  }, [navigate, roomCode, offline]);

  // =====================================
  // PHASER GAME
  // =====================================

  useEffect(() => {
    if (loading || (offline && !characterSelections)) return;
    if (!user) return;
    if (!match) return;
    if (!gameRef.current) return;

    let game;

    const KitchenScene = createKitchenScene({
      user,
      roomCode,
      mapId: tutorial ? "kitchen" : offline ? routeMapId : match.current_map || "classroom",
      durationMs: tutorial ? null : offline ? (getStoryMap(routeMapId)?.durationMs ?? 180000) : null,
      onTutorialStep: setTutorialStep,
      onRoundFinished: setResult,
      onClockSync: setClock,
      mode,
      characterSelections: offline ? characterSelections : {
        p1: match.players?.find((player) => player.user_id === user.id)?.character_id || "pepper",
      },
      ui,
    });

    const getSize = () => {
      const dpr = window.devicePixelRatio || 1;

      const bounds = gameRef.current.getBoundingClientRect();
      return {
        dpr,
        w: Math.max(1, Math.round(bounds.width * dpr)),
        h: Math.max(1, Math.round(bounds.height * dpr)),
      };
    };

    const { dpr, w, h } = getSize();

    const config = {
      type: Phaser.AUTO,
      parent: gameRef.current,
      backgroundColor: "#12302e",

      pixelArt: true,
      roundPixels: true,
      antialias: false,

      scale: {
        mode: Phaser.Scale.NONE,
        width: w,
        height: h,
        zoom: 1 / dpr,
      },

      scene: KitchenScene,
    };

    game = new Phaser.Game(config);
    phaserRef.current = game;
    window.__game = game;

    const resizeGame = () => {
      if (!game || !gameRef.current) return;

      const size = getSize();

      game.scale.setZoom(1 / size.dpr);
      game.scale.resize(size.w, size.h);
    };

    // Fullscreen can finish layout after its event; measure on the next frame.
    let resizeFrame;
    const onResize = () => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(resizeGame);
    };
    const resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(gameRef.current);
    window.addEventListener("resize", onResize);
    document.addEventListener("fullscreenchange", onResize);
    document.addEventListener("webkitfullscreenchange", onResize);

    return () => {
      cancelAnimationFrame(resizeFrame);
      resizeObserver.disconnect();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("fullscreenchange", onResize);
      document.removeEventListener("webkitfullscreenchange", onResize);

      // Online: gỡ listener + ngắt socket. Offline: scene tự dừng LocalTransport.
      if (!offline) {
        [
          "game-state",
          "character-roster",
          "item-created",
          "item-picked",
          "item-dropped",
          "plate-created",
          "plate-picked",
          "plate-dropped",
          "station-updated",
          "player-position",
          "player-joined",
          "player-left",
          "orders-updated",
          "orders-list",
          "item-removed",
          "order-completed",
          "order-expired",
          "map-finished",
          "interaction-error",
          "disconnect",
        ].forEach((ev) => socket.off(ev));
      }

      document
        .querySelectorAll("[data-orders-panel]")
        .forEach((n) => n.remove());

      if (!offline) socket.disconnect();

      if (game) game.destroy(true);
      phaserRef.current = null;
    };
  }, [loading, user, match, roomCode, ui, mode, offline, routeMapId, characterSelections, tutorial, tutorialAttempt]);

  // =====================================
  // LOADING
  // =====================================

  if (loading || (offline && access.loading)) {
    return <div className="game-loading">Loading game...</div>;
  }

  if (offline && !characterSelections) return <Navigate to={`/world/${mode}`} replace />;

  // =====================================
  // GAME UI
  // =====================================

  return (
    <div className="game-page">
      <div ref={gameRef} className="phaser-container" />
      {tutorial && !menuOpen && !tutorialStep.done && tutorialStep.promptOpen && (
        <div className="gm-overlay gm-tutorial-overlay">
          <TutorialCard
            step={tutorialStep}
            onContinue={() => phaserRef.current?.scene.getScene("KitchenScene")?.tutorialGuide?.continue()}
            onRestart={restartTutorial}
            onExit={() => navigate("/play")}
          />
        </div>
      )}
      {tutorial && tutorialStep.done && (
        <div className="gm-overlay" style={{ zIndex: 9999 }}>
          <TutorialCard step={tutorialStep} onRestart={restartTutorial} onExit={() => navigate("/play")} />
        </div>
      )}
      {Number.isFinite(clock) && !result && (
        <div
          className={`gm-round-clock${clock - now <= 30000 ? " gm-round-clock-urgent" : ""}`}
          role="timer"
          aria-label="Map time remaining"
        >
          <span className="gm-round-clock-label">Time left</span>
          <span>
            {String(
              Math.floor(Math.max(0, Math.ceil((clock - now) / 1000)) / 60),
            ).padStart(2, "0")}
            :
            {String(Math.max(0, Math.ceil((clock - now) / 1000)) % 60).padStart(
              2,
              "0",
            )}
          </span>
        </div>
      )}

      {/* Nút menu */}
      <button
        type="button"
        className="gm-menu-btn gm-glass"
        aria-label="Menu"
        onClick={(e) => {
          e.currentTarget.blur(); // tránh phím Enter (người chơi 2) bấm lại nút này
          ui.toggleMenu();
        }}
      >
        ☰
      </button>

      {/* Menu / Settings */}
      {menuOpen && (
        <div
          className="gm-overlay"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) closeMenu();
          }}
        >
          <div className="gm-panel gm-glass">
            {menuView === "main" ? (
              <>
                <div className="gm-title">Menu</div>
                <div className="gm-note">{MODE_TITLES[mode]}</div>

                <button className="gm-btn" onClick={closeMenu}>
                  Resume
                </button>
                {tutorial && (
                  <button className="gm-btn" onClick={restartTutorial}>
                    Restart tutorial
                  </button>
                )}

                <button
                  className="gm-btn"
                  onClick={() => setMenuView("tutorial")}
                >
                  Tutorial
                </button>

                <button
                  className="gm-btn"
                  onClick={() => setMenuView("settings")}
                >
                  Settings
                </button>

                <button className="gm-btn" onClick={toggleFullscreen}>
                  {isFs ? "Exit fullscreen" : "Fullscreen"}
                </button>

                <button
                  className="gm-btn gm-danger"
                  onClick={handleQuit}
                  disabled={quitting}
                >
                  {quitting ? "Leaving..." : "Quit game"}
                </button>
                {quitError && (
                  <p role="alert" className="gm-note">
                    {quitError}
                  </p>
                )}
              </>
            ) : menuView === "tutorial" ? (
              <>
                <div className="gm-title">Tutorial</div>
                <div className="gm-controls" aria-label="Controls">
                  <div>
                    <MovementKeys />
                    <span>Move up / left / down / right</span>
                  </div>
                  <div>
                    <Keycap label="E" />
                    <span>Interact / pick up</span>
                  </div>
                  <div>
                    <Keycap label="Q" />
                    <span>Drop item</span>
                  </div>
                  {mode === "coop-local" ? (
                    <div>
                      <MovementKeys arrows />
                      <span>Player 2 · Enter: interact · Shift: drop</span>
                    </div>
                  ) : (
                    <div>
                      <Keycap label="Z" />
                      <span>Near / Far zoom · or mouse wheel</span>
                    </div>
                  )}
                  <div>
                    <Keycap label="F" />
                    <span>Toggle fullscreen</span>
                  </div>
                  <div>
                    <Keycap label="Esc" />
                    <span>Open / close menu</span>
                  </div>
                </div>
                {controlMode === "joystick" && mode !== "coop-local" && (
                  <p className="gm-note">
                    Drag the joystick to move. Use the E and Q buttons to
                    interact and drop items.
                  </p>
                )}
                <button className="gm-btn" onClick={() => setMenuView("main")}>
                  Back
                </button>
              </>
            ) : (
              <>
                <div className="gm-title">Settings</div>
                <label className="gm-label" htmlFor="music-volume">
                  Background music · {Math.round(musicVolume * 100)}%
                </label>
                <input
                  id="music-volume"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={musicVolume}
                  style={{ width: "100%", accentColor: "#ffd166" }}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    setMusicVolume(value);
                    saveMusicVolume(value);
                  }}
                />
                <label className="gm-label" htmlFor="effects-volume">
                  Sound effects · {Math.round(effectsVolume * 100)}%
                </label>
                <input
                  id="effects-volume"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={effectsVolume}
                  style={{ width: "100%", accentColor: "#ffd166" }}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    setEffectsVolume(value);
                    saveEffectsVolume(value);
                  }}
                />
                <div className="gm-label">Controls</div>

                {/* Co-op cùng máy chỉ dùng bàn phím */}
                {mode !== "coop-local" && (
                  <div className="gm-seg">
                    {[
                      ["keyboard", "Keyboard"],
                      ["joystick", "Joystick"],
                    ].map(([value, text]) => (
                      <button
                        key={value}
                        className={`gm-seg-btn${controlMode === value ? " gm-on" : ""}`}
                        onClick={() => changeMode(value)}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                )}

                {!offline && <VoiceChatSettings />}
                <button className="gm-btn" onClick={() => setMenuView("main")}>
                  Back
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {showGraduation && <GraduationScreen onFinish={finishGraduation} />}
      {result && !showGraduation && (
        <div className="gm-overlay" style={{ zIndex: 9999 }}>
          <div className="gm-panel gm-glass">
            <h2>Map Finished</h2>
            <p>Map: {result.mapId}</p>
            <h1>Credits: {scoreContribution(result.score)} / 30</h1>
            <p>{scoreContribution(result.score) >= MAP_PASS_CREDITS ? "Passed" : "Retake required"} — pass with {MAP_PASS_CREDITS} credits</p>
            <p>Round balance: {result.score} credits</p>
            <p>Expired order deductions: {result.expiredPenalties} credits</p>
            <p>Only your best result per map counts. Retake to improve it.</p>
            <button
              className="gm-btn"
              onClick={() => {
                if (finishedProgress?.graduated) {
                  setMenuOpen(false);
                  setShowGraduation(true);
                  return;
                }
                if (offline) {
                  const key = `kitchen-story:${mode}`;
                  const progress = JSON.parse(
                    sessionStorage.getItem(key) || '{"total":0,"completed":[]}',
                  );
                  sessionStorage.setItem(key, JSON.stringify(applyCreditResult(progress, result)));
                  navigate(`/world/${mode}`);
                } else {
                  navigate(
                    match.game_mode === "STORY"
                      ? `/world-online/${roomCode}`
                      : `/lobby/${roomCode}`,
                  );
                }
              }}
            >
              Continue
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default Game;
