import { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useMatch } from "react-router-dom";

import { supabase } from "./lib/supabase";

import Play from "./pages/Play";
import Login from "./pages/Login";
import Register from "./pages/Register";
import PlayerNameSetup from "./pages/PlayerNameSetup";
import CreateRoom from "./pages/CreateRoom";
import JoinRoom from "./pages/JoinRoom";
import Recipes from "./pages/Recipes";
import LandingPage from "./pages/LandingPage";
import NotFound from "./pages/NotFound";

import useFullscreenHotkey from "./useFullscreenHotkey";
import FullscreenButton from "./pages/Fullscreenhint";

import "./App.css";

const Game = lazy(() => import("./pages/Game"));
const Lobby = lazy(() => import("./pages/Lobby"));
const WorldMap = lazy(() => import("./pages/WorldMap"));
const VoiceChatProvider = lazy(() => import("./components/VoiceChatProvider"));

function OnlineVoiceChat({ userId, children }) {
  const lobby = useMatch("/lobby/:roomCode");
  const game = useMatch("/game/:roomCode");
  const world = useMatch("/world-online/:roomCode");
  const roomCode = (lobby || game || world)?.params.roomCode?.toUpperCase();
  if (!userId || !roomCode) return children;

  return (
    <Suspense fallback={<div className="loading-screen">Loading...</div>}>
      <VoiceChatProvider key={`${userId}:${roomCode}`} roomCode={roomCode} showSettings={!game}>
        {children}
      </VoiceChatProvider>
    </Suspense>
  );
}

function ProtectedRoute({ session, children }) {
  if (!session) {
    return <Navigate to="/login" replace />;
  }

  return children;
}

function AppContent() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  useFullscreenHotkey("f");

  useEffect(() => {
    const loadSession = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      setSession(session);
      setLoading(false);
    };

    loadSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  if (loading) {
    return <div className="loading-screen">Loading...</div>;
  }

  const user = session?.user;
  if (user?.app_metadata?.provider === "google" && !user.app_metadata.ingame_name_set) {
    return <PlayerNameSetup key={user.id} onSessionUpdated={setSession} />;
  }

  return (
    <OnlineVoiceChat userId={user?.id}>
      <Suspense fallback={<div className="loading-screen">Loading...</div>}>
        <Routes>
          <Route
            path="/login"
            element={session ? <Navigate to="/" replace /> : <Login />}
          />

          <Route
            path="/register"
            element={session ? <Navigate to="/" replace /> : <Register />}
          />

          <Route path="/" element={<LandingPage />} />

          <Route
            path="/createroom"
            element={
              <ProtectedRoute session={session}>
                <CreateRoom />
              </ProtectedRoute>
            }
          />

          {/* Màn chọn chế độ: không cần đăng nhập (Single / Local chạy offline) */}
          <Route path="/play" element={<Play />} />
          <Route path="/tutorial" element={<Game mode="tutorial" />} />

          {/* Chế độ offline: không cần đăng nhập, không cần server */}
          <Route
            path="/single"
            element={<Navigate to="/world/single" replace />}
          />
          <Route path="/world/:mode" element={<WorldMap />} />
          <Route path="/story/:mode/:mapId" element={<Game mode="single" />} />
          <Route
            path="/local"
            element={<Navigate to="/world/coop-local" replace />}
          />
          <Route
            path="/story-local/:mapId"
            element={<Game mode="coop-local" />}
          />
          <Route
            path="/world-online/:roomCode"
            element={
              <ProtectedRoute session={session}>
                <WorldMap online />
              </ProtectedRoute>
            }
          />

          <Route
            path="/joinroom"
            element={
              <ProtectedRoute session={session}>
                <JoinRoom />
              </ProtectedRoute>
            }
          />

          <Route
            path="/lobby/:roomCode"
            element={
              <ProtectedRoute session={session}>
                <Lobby />
              </ProtectedRoute>
            }
          />

          <Route
            path="/game/:roomCode"
            element={
              <ProtectedRoute session={session}>
                <Game mode="coop-online" />
              </ProtectedRoute>
            }
          />

          <Route
            path="/recipes"
            element={
              <ProtectedRoute session={session}>
                <Recipes />
              </ProtectedRoute>
            }
          />

          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>

      <FullscreenButton />
    </OnlineVoiceChat>
  );
}

export default function App() {
  return <BrowserRouter><AppContent /></BrowserRouter>;
}
