import { createHmac } from "node:crypto";

const MAX_VOICE_MEMBERS = 4;

function getIceServers(socketId) {
  const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
  const urls = (process.env.VOICE_TURN_URLS || "").split(",")
    .map((url) => url.trim()).filter((url) => /^turns?:/.test(url));
  const secret = process.env.VOICE_TURN_SECRET;
  if (urls.length && secret) {
    const expiresAt = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
    const username = `${expiresAt}:${socketId}`;
    const credential = createHmac("sha1", secret).update(username).digest("base64");
    iceServers.push({ urls, username, credential });
  }
  return iceServers;
}

export function registerVoiceChat(io, supabase) {
  const voice = io.of("/voice");

  voice.use(async (socket, next) => {
    try {
      const { token, roomCode } = socket.handshake.auth;
      if (typeof token !== "string" || !token || typeof roomCode !== "string") {
        return next(new Error("Sign in to join voice chat."));
      }
      const { data: { user }, error } = await supabase.auth.getUser(token);
      if (error || !user) return next(new Error("Sign in to join voice chat."));

      const { data: match, error: matchError } = await supabase.from("matches")
        .select("id, max_players").eq("room_code", roomCode.toUpperCase()).maybeSingle();
      if (matchError) throw matchError;
      if (!match) return next(new Error("Room not found."));

      const { data: member, error: memberError } = await supabase.from("match_players")
        .select("user_id, profiles(username)").eq("match_id", match.id)
        .eq("user_id", user.id).is("left_at", null).maybeSingle();
      if (memberError) throw memberError;
      if (!member) return next(new Error("Join the game room before joining voice chat."));

      socket.data.room = `voice:${match.id}`;
      socket.data.capacity = Math.min(match.max_players, MAX_VOICE_MEMBERS);
      socket.data.member = {
        id: socket.id,
        userId: user.id,
        name: member.profiles?.username || "Teammate",
      };
      next();
    } catch (error) {
      console.error("Voice room lookup failed:", error.message);
      next(new Error("Voice chat is temporarily unavailable."));
    }
  });

  voice.on("connection", (socket) => {
    const { room, member, capacity } = socket.data;
    const existing = Array.from(voice.adapter.rooms.get(room) || [], (id) =>
      voice.sockets.get(id).data.member,
    );
    if (existing.some(({ userId }) => userId === member.userId)) {
      socket.emit("voice-rejected", "Voice chat is already open in another tab.");
      socket.disconnect();
      return;
    }
    if (existing.length >= capacity) {
      socket.emit("voice-rejected", "Voice chat is full.");
      socket.disconnect();
      return;
    }

    socket.join(room);
    socket.emit("voice-welcome", { peers: existing, iceServers: getIceServers(socket.id) });
    socket.to(room).emit("voice-peer-joined", member);

    socket.on("voice-signal", (message) => {
      const { to, description, candidate } = message || {};
      if (typeof to !== "string" || to === socket.id) return;
      const peer = voice.sockets.get(to);
      if (!peer?.rooms.has(room)) return;

      if ((description?.type === "offer" || description?.type === "answer") &&
          typeof description.sdp === "string" && description.sdp.length <= 16_384) {
        peer.emit("voice-signal", { from: socket.id, description: {
          type: description.type, sdp: description.sdp,
        } });
      } else if (typeof candidate?.candidate === "string" && candidate.candidate.length <= 2048 &&
          (candidate.sdpMid == null || (typeof candidate.sdpMid === "string" && candidate.sdpMid.length <= 32)) &&
          (candidate.sdpMLineIndex == null || candidate.sdpMLineIndex === 0) &&
          (candidate.usernameFragment == null || (typeof candidate.usernameFragment === "string" && candidate.usernameFragment.length <= 256))) {
        const { sdpMid, sdpMLineIndex, usernameFragment } = candidate;
        peer.emit("voice-signal", { from: socket.id, candidate: {
          candidate: candidate.candidate, sdpMid, sdpMLineIndex, usernameFragment,
        } });
      }
    });

    socket.on("disconnecting", () => socket.to(room).emit("voice-peer-left", socket.id));
  });
}
