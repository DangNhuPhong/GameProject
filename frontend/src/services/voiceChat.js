import { io } from "socket.io-client";
import { supabase } from "../lib/supabase";
import { SOCKET_URL } from "./config";

export class VoiceChat {
  constructor(roomCode, update) {
    this.update = update;
    this.peers = new Map();
    this.mutedUsers = new Set();
    this.volumes = new Map();
    this.micVersion = 0;
    this.status = "connecting";
    this.error = "";
    this.socket = io(`${SOCKET_URL.replace(/\/$/, "")}/voice`, {
      autoConnect: false,
      forceNew: true,
      auth: async (callback) => {
        try {
          const { data } = await supabase.auth.getSession();
          if (!this.closed) callback({ roomCode, token: data.session?.access_token });
        } catch {
          if (!this.closed) callback({ roomCode });
        }
      },
    });
    this.socket.on("voice-welcome", ({ peers, iceServers }) => {
      this.iceServers = iceServers;
      this.status = "joined";
      this.error = "";
      peers.forEach((member) => this.addPeer(member, true));
      this.publish();
    });
    this.socket.on("voice-peer-joined", (member) => this.addPeer(member, false));
    this.socket.on("voice-peer-left", (id) => {
      this.removePeer(id);
      this.publish();
    });
    this.socket.on("voice-signal", ({ from, description, candidate }) => {
      const peer = this.peers.get(from);
      if (peer) this.queue(peer, () => this.receiveSignal(peer, description, candidate));
    });
    this.socket.on("voice-rejected", (message) => { this.error = message; });
    this.socket.on("connect_error", (error) => {
      this.status = this.socket.active ? "connecting" : "error";
      this.error = this.socket.active ? "Reconnecting to voice chat…" : error.message;
      this.publish();
    });
    this.socket.on("disconnect", () => {
      this.peers.forEach((_, id) => this.removePeer(id));
      this.disableMic();
      this.status = this.socket.active ? "connecting" : "error";
      if (!this.error) this.error = this.socket.active ? "Reconnecting to voice chat…" : "Voice chat disconnected.";
      this.publish();
    });
    this.meter = window.setInterval(() => {
      let changed = false;
      for (const peer of this.peers.values()) {
        const sources = peer.receiver?.getSynchronizationSources?.() || [];
        const speaking = !this.mutedUsers.has(peer.userId) && sources.some((source) =>
          performance.now() - source.timestamp < 400 && source.audioLevel > 0.015,
        );
        if (speaking !== peer.speaking) {
          peer.speaking = speaking;
          changed = true;
        }
      }
      if (changed) this.publish();
    }, 150);
  }

  start() {
    this.status = "connecting";
    this.error = "";
    this.socket.connect();
    this.publish();
  }

  reconnect() {
    this.socket.disconnect();
    this.start();
  }

  resumeAudio() {
    this.audioContext?.resume().catch(() => this.publish());
    this.peers.forEach((peer) => this.playAudio(peer));
  }

  playAudio(peer) {
    peer.audio?.play().then(() => {
      peer.soundBlocked = false;
      this.publish();
    }).catch((error) => {
      if (error.name === "NotAllowedError") peer.soundBlocked = true;
      this.publish();
    });
  }

  publish() {
    if (this.closed) return;
    this.update({
      status: this.status,
      error: this.error,
      micOn: Boolean(this.track),
      micPending: Boolean(this.micPending),
      soundPaused: Array.from(this.peers.values()).some(({ soundBlocked, gain }) =>
        soundBlocked || (gain && this.audioContext.state !== "running"),
      ),
      peers: Array.from(this.peers.values(), (peer) => ({
        id: peer.id,
        name: peer.name,
        muted: this.mutedUsers.has(peer.userId),
        volume: this.volumes.get(peer.userId) ?? 1,
        speaking: Boolean(peer.speaking),
        state: peer.failed ? "failed" : peer.pc.connectionState,
      })),
    });
  }

  addPeer(member, offerer) {
    if (this.peers.has(member.id)) return;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer = { ...member, pc, offerer, candidates: [], queue: Promise.resolve() };
    this.peers.set(member.id, peer);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.send(peer, { candidate: candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") peer.restarted = false;
      if (pc.connectionState === "failed" && offerer && !peer.restarted) {
        peer.restarted = true;
        this.queue(peer, () => this.offer(peer, { iceRestart: true }));
      }
      this.publish();
    };
    pc.ontrack = ({ track, receiver }) => {
      this.disconnectAudio(peer);
      peer.receiver = receiver;
      peer.audio = new Audio();
      peer.audio.srcObject = new MediaStream([track]);
      this.prepareVolume(peer);
      this.applyVolume(peer);
      this.playAudio(peer);
    };
    if (offerer) {
      peer.transceiver = pc.addTransceiver("audio", { direction: "sendrecv" });
      this.queue(peer, async () => {
        await peer.transceiver.sender.replaceTrack(this.track || null);
        await this.offer(peer);
      });
    }
    this.publish();
  }

  queue(peer, action) {
    peer.queue = peer.queue.then(() => {
      if (this.peers.get(peer.id) === peer) return action();
    }).catch(() => {
      peer.failed = true;
      this.publish();
    });
  }

  send(peer, data) {
    if (this.socket.connected && this.peers.get(peer.id) === peer) {
      this.socket.emit("voice-signal", { to: peer.id, ...data });
    }
  }

  async offer(peer, options) {
    await peer.pc.setLocalDescription(await peer.pc.createOffer(options));
    this.send(peer, { description: peer.pc.localDescription.toJSON() });
  }

  async receiveSignal(peer, description, candidate) {
    const { pc } = peer;
    if (description) {
      if ((description.type === "offer") === peer.offerer) return;
      await pc.setRemoteDescription(description);
      if (description.type === "offer") {
        peer.transceiver = pc.getTransceivers().find(({ receiver }) => receiver.track.kind === "audio");
        if (!peer.transceiver) return;
        peer.transceiver.direction = "sendrecv";
        await peer.transceiver.sender.replaceTrack(this.track || null);
        await pc.setLocalDescription(await pc.createAnswer());
        this.send(peer, { description: pc.localDescription.toJSON() });
      }
      const pending = peer.candidates.splice(0);
      for (const entry of pending) await pc.addIceCandidate(entry);
    } else if (candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(candidate);
      else if (peer.candidates.length < 100) peer.candidates.push(candidate);
    }
  }

  toggleMic() {
    return this.setMicEnabled(!this.track && !this.micPending);
  }

  async setMicEnabled(enabled) {
    if (!enabled) {
      if (!this.track && !this.micPending) return;
      this.disableMic();
      this.publish();
      return;
    }
    if (this.track || this.micPending || this.status !== "joined") return;
    this.error = "";
    if (!navigator.mediaDevices?.getUserMedia) {
      this.error = "Microphone access requires HTTPS or localhost.";
      this.publish();
      return;
    }
    const request = ++this.micVersion;
    this.micPending = true;
    this.publish();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const [track] = stream.getAudioTracks();
      if (this.closed || request !== this.micVersion) {
        stream.getTracks().forEach((entry) => entry.stop());
        return;
      }
      this.track = track;
      track.onended = () => {
        if (this.track !== track) return;
        this.disableMic();
        this.error = "Microphone disconnected.";
        this.publish();
      };
      this.updateSenders();
    } catch (error) {
      if (request === this.micVersion) {
        this.error = error.name === "NotAllowedError"
          ? "Allow microphone access in your browser to speak."
          : "No usable microphone was found.";
      }
    } finally {
      if (request === this.micVersion) {
        this.micPending = false;
        this.publish();
      }
    }
  }

  updateSenders() {
    this.peers.forEach((peer) => this.queue(peer, () =>
      peer.transceiver?.sender.replaceTrack(this.track || null),
    ));
  }

  disableMic() {
    this.micVersion++;
    this.micPending = false;
    this.track?.stop();
    this.track = null;
    this.updateSenders();
  }

  toggleMute(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    const muted = !this.mutedUsers.has(peer.userId);
    if (muted) this.mutedUsers.add(peer.userId);
    else this.mutedUsers.delete(peer.userId);
    this.applyVolume(peer);
    if (muted) peer.speaking = false;
    this.publish();
  }

  setVolume(id, volume) {
    const peer = this.peers.get(id);
    if (!peer || !Number.isFinite(volume)) return;
    this.volumes.set(peer.userId, Math.max(0, Math.min(1, volume)));
    this.applyVolume(peer);
    this.publish();
  }

  prepareVolume(peer) {
    // Safari on iOS can ignore writes to the media element's volume.
    peer.audio.volume = 0.5;
    if (peer.audio.volume === 0.5) return;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    if (!this.audioContext) {
      this.audioContext = new Context();
      this.audioContext.onstatechange = () => this.publish();
    }
    peer.source = this.audioContext.createMediaStreamSource(peer.audio.srcObject);
    peer.gain = this.audioContext.createGain();
    peer.source.connect(peer.gain).connect(this.audioContext.destination);
  }

  applyVolume(peer) {
    if (!peer.audio) return;
    const volume = this.volumes.get(peer.userId) ?? 1;
    const muted = this.mutedUsers.has(peer.userId);
    if (peer.gain) {
      peer.audio.muted = true;
      peer.gain.gain.value = muted ? 0 : volume;
      return;
    }
    peer.audio.volume = volume;
    peer.audio.muted = muted || volume === 0;
  }

  disconnectAudio(peer) {
    if (!peer.audio) return;
    peer.audio.pause();
    peer.audio.srcObject = null;
    peer.audio = null;
    peer.source?.disconnect();
    peer.gain?.disconnect();
    peer.source = null;
    peer.gain = null;
  }

  removePeer(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    peer.pc.ontrack = null;
    peer.pc.onicecandidate = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.close();
    this.disconnectAudio(peer);
  }

  close() {
    this.closed = true;
    window.clearInterval(this.meter);
    this.socket.removeAllListeners();
    this.socket.disconnect();
    this.peers.forEach((_, id) => this.removePeer(id));
    this.disableMic();
    if (this.audioContext) {
      this.audioContext.onstatechange = null;
      this.audioContext.close().catch(() => {});
    }
  }
}
