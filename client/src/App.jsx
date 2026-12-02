import { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import "./App.css";
import { BackgroundMenu } from "./components/BackgroundMenu";
import {
  IconAudioSpark,
  IconBackground,
  IconCheck,
  IconCopy,
  IconMic,
  IconMicOff,
  IconPhoneOff,
  IconScreenShare,
  IconUsers,
  IconVideo,
  IconVideoLogo,
  IconVideoOff
} from "./components/Icons";
import { VideoTile } from "./components/VideoTile";
import {
  createNoiseSuppressedAudioTrack,
  isNoiseCancellationSupported
} from "./media/noiseSuppression";
import {
  createVirtualBackgroundProcessor,
  isVirtualBackgroundSupported,
  loadImageFromFile
} from "./media/virtualBackground";

const SOCKET_SERVER_URL = "https://video-calling-app-zu1e.onrender.com";
const ACTION_TIMEOUT_MS = 5000;
const CALL_END_ANIMATION_MS = 1750;
const DEFAULT_MAX_PARTICIPANTS = 4;

const DEFAULT_MEDIA_STATE = {
  isAudioMuted: false,
  isVideoOff: false,
  isScreenSharing: false
};

function getInitialRoomInput() {
  const param = new URLSearchParams(window.location.search).get("room");
  return param ? param.trim().toLowerCase() : "";
}

function extractRoomId(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";

  try {
    if (trimmed.includes("://") || trimmed.includes("?room=")) {
      const normalized = trimmed.startsWith("http")
        ? trimmed
        : `${window.location.origin}/${trimmed.replace(/^\/+/, "")}`;
      const url = new URL(normalized);
      const fromParam = url.searchParams.get("room")?.trim();
      if (fromParam) return fromParam.toLowerCase();
    }
  } catch {
    // Fall back to raw string when not a URL
  }

  return trimmed.toLowerCase();
}

function getInitials(name, fallback = "U") {
  if (!name || typeof name !== "string") return fallback;
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return fallback;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function App() {
  const socketRef = useRef(null);
  const peersRef = useRef(new Map());
  const localStreamRef = useRef(null);
  const screenStreamRef = useRef(null);
  const noiseProcessorRef = useRef(null);
  const virtualBgProcessorRef = useRef(null);
  const customBgObjectUrlRef = useRef("");
  const customBgImageRef = useRef(null);

  const currentRoomIdRef = useRef("");
  const selfIdRef = useRef("");
  const mediaPromiseRef = useRef(null);
  const meetingSessionRef = useRef(0);
  const actionTimeoutRef = useRef(null);
  const endCallTimeoutRef = useRef(null);
  const isEndingRef = useRef(false);
  const audioCtxRef = useRef(null);
  const lastSoundSessionRef = useRef(0);
  const maxConcurrentPeersRef = useRef(1);
  const localMediaStateRef = useRef({ ...DEFAULT_MEDIA_STATE });
  const bgModeRef = useRef("none");
  const nameInputRef = useRef("");

  const [nameInput, setNameInput] = useState("");
  const [roomInput, setRoomInput] = useState(getInitialRoomInput);
  const [currentRoomId, setCurrentRoomId] = useState("");
  const [selfName, setSelfName] = useState("You");
  const [maxParticipants, setMaxParticipants] = useState(DEFAULT_MAX_PARTICIPANTS);
  const [status, setStatus] = useState("Connecting to signaling server...");
  const [errorMessage, setErrorMessage] = useState("");
  const [joined, setJoined] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [isEndingCall, setIsEndingCall] = useState(false);
  const [callEndedDetail, setCallEndedDetail] = useState("");
  const [copied, setCopied] = useState(false);

  const [hasLocalMedia, setHasLocalMedia] = useState(false);
  const [localDisplayStream, setLocalDisplayStream] = useState(null);
  const [remotePeers, setRemotePeers] = useState([]);

  const [isAudioMuted, setIsAudioMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [isNoiseCancelled, setIsNoiseCancelled] = useState(false);
  const [isNoiseLoading, setIsNoiseLoading] = useState(false);

  const [bgMenuOpen, setBgMenuOpen] = useState(false);
  const [bgMode, setBgMode] = useState("none");
  const [bgLoading, setBgLoading] = useState(false);
  const [customBgUrl, setCustomBgUrl] = useState("");

  const isBusy = pendingAction !== null;
  const participantCount = 1 + remotePeers.length;
  const inviteUrl = currentRoomId
    ? `${window.location.origin}/?room=${encodeURIComponent(currentRoomId)}`
    : "";

  useEffect(() => {
    nameInputRef.current = nameInput;
  }, [nameInput]);

  const clearActionTimeout = () => {
    if (actionTimeoutRef.current) {
      clearTimeout(actionTimeoutRef.current);
      actionTimeoutRef.current = null;
    }
  };

  const clearEndCallTimeout = () => {
    if (endCallTimeoutRef.current) {
      clearTimeout(endCallTimeoutRef.current);
      endCallTimeoutRef.current = null;
    }
  };

  const unlockAudio = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;

      if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => { });
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  };

  const playHangupSound = (sessionId) => {
    if (sessionId <= 0 || lastSoundSessionRef.current === sessionId) return;
    lastSoundSessionRef.current = sessionId;

    try {
      const ctx = unlockAudio();
      if (!ctx) return;

      const triggerTone = () => {
        if (ctx.state !== "running") return;

        const now = ctx.currentTime;
        const notes = [
          { freq: 480, start: 0.0, duration: 0.16, peak: 0.12 },
          { freq: 360, start: 0.21, duration: 0.34, peak: 0.11 }
        ];

        notes.forEach(({ freq, start, duration, peak }) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + start);

          gain.gain.setValueAtTime(0.0001, now + start);
          gain.gain.exponentialRampToValueAtTime(peak, now + start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);

          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + start);
          osc.stop(now + start + duration + 0.02);
        });
      };

      if (ctx.state === "suspended") {
        ctx.resume().then(triggerTone).catch(() => { });
      } else {
        triggerTone();
      }
    } catch (error) {
      console.warn("Unable to play hang-up sound:", error);
    }
  };

  const emitMediaState = (nextState) => {
    const merged = {
      ...localMediaStateRef.current,
      ...nextState
    };
    localMediaStateRef.current = merged;

    if (currentRoomIdRef.current && socketRef.current?.connected) {
      socketRef.current.emit("media-state", {
        roomId: currentRoomIdRef.current,
        ...merged
      });
    }
  };

  const stopScreenTracks = () => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      screenStreamRef.current = null;
    }
  };

  const stopNoiseProcessor = () => {
    if (noiseProcessorRef.current) {
      noiseProcessorRef.current.cleanup();
      noiseProcessorRef.current = null;
    }
    setIsNoiseCancelled(false);
    setIsNoiseLoading(false);
  };

  const stopVirtualBgProcessor = () => {
    if (virtualBgProcessorRef.current) {
      virtualBgProcessorRef.current.destroy();
      virtualBgProcessorRef.current = null;
    }
    bgModeRef.current = "none";
    setBgMode("none");
    setBgLoading(false);
    setBgMenuOpen(false);
  };

  const revokeCustomBg = () => {
    if (customBgObjectUrlRef.current) {
      URL.revokeObjectURL(customBgObjectUrlRef.current);
      customBgObjectUrlRef.current = "";
    }
    customBgImageRef.current = null;
    setCustomBgUrl("");
  };

  const getEffectiveAudioTrack = () => {
    const track =
      noiseProcessorRef.current?.track ||
      localStreamRef.current?.getAudioTracks()[0] ||
      null;
    if (track) {
      track.enabled = !localMediaStateRef.current.isAudioMuted;
    }
    return track;
  };

  const getEffectiveVideo = () => {
    if (screenStreamRef.current) {
      const screenTrack = screenStreamRef.current.getVideoTracks()[0] || null;
      return { track: screenTrack, stream: screenStreamRef.current };
    }
    if (virtualBgProcessorRef.current && bgModeRef.current !== "none") {
      return {
        track: virtualBgProcessorRef.current.track,
        stream: virtualBgProcessorRef.current.stream
      };
    }
    const cameraTrack = localStreamRef.current?.getVideoTracks()[0] || null;
    if (cameraTrack) {
      cameraTrack.enabled = !localMediaStateRef.current.isVideoOff;
    }
    return { track: cameraTrack, stream: localStreamRef.current };
  };

  const syncLocalPreviewStream = () => {
    if (screenStreamRef.current) {
      setLocalDisplayStream(screenStreamRef.current);
    } else if (virtualBgProcessorRef.current && bgModeRef.current !== "none") {
      setLocalDisplayStream(virtualBgProcessorRef.current.stream);
    } else {
      setLocalDisplayStream(localStreamRef.current || null);
    }
  };

  const replaceAudioOnAllPeers = async (track) => {
    const tasks = [];
    for (const entry of peersRef.current.values()) {
      if (entry.audioSender) {
        tasks.push(
          entry.audioSender.replaceTrack(track).catch((err) => {
            console.error("replaceTrack audio error:", err);
          })
        );
      }
    }
    await Promise.all(tasks);
  };

  const replaceVideoOnAllPeers = async (track) => {
    const tasks = [];
    for (const entry of peersRef.current.values()) {
      if (entry.videoSender) {
        tasks.push(
          entry.videoSender.replaceTrack(track).catch((err) => {
            console.error("replaceTrack video error:", err);
          })
        );
      }
    }
    await Promise.all(tasks);
  };

  const cleanupSinglePeer = (remoteSocketId) => {
    const entry = peersRef.current.get(remoteSocketId);
    if (entry) {
      entry.peer.onicecandidate = null;
      entry.peer.ontrack = null;
      entry.peer.onconnectionstatechange = null;
      entry.peer.oniceconnectionstatechange = null;
      entry.peer.onsignalingstatechange = null;
      entry.peer.onicecandidateerror = null;
      entry.peer.close();
      peersRef.current.delete(remoteSocketId);
    }

    setRemotePeers((prev) => prev.filter((p) => p.socketId !== remoteSocketId));
  };

  const cleanupAllPeers = () => {
    for (const socketId of Array.from(peersRef.current.keys())) {
      const entry = peersRef.current.get(socketId);
      if (entry) {
        entry.peer.onicecandidate = null;
        entry.peer.ontrack = null;
        entry.peer.onconnectionstatechange = null;
        entry.peer.oniceconnectionstatechange = null;
        entry.peer.onsignalingstatechange = null;
        entry.peer.onicecandidateerror = null;
        entry.peer.close();
      }
    }
    peersRef.current.clear();
    setRemotePeers([]);
  };

  const stopLocalMedia = () => {
    stopScreenTracks();
    stopVirtualBgProcessor();
    stopNoiseProcessor();
    revokeCustomBg();

    localStreamRef.current?.getTracks().forEach((track) => {
      track.stop();
    });
    localStreamRef.current = null;
    mediaPromiseRef.current = null;

    localMediaStateRef.current = { ...DEFAULT_MEDIA_STATE };
    setIsAudioMuted(false);
    setIsCameraOff(false);
    setIsScreenSharing(false);
    setHasLocalMedia(false);
    setLocalDisplayStream(null);
  };

  const resetToLobby = (nextError = "", nextStatus = "Ready to start") => {
    clearActionTimeout();
    clearEndCallTimeout();
    isEndingRef.current = false;
    meetingSessionRef.current += 1;
    maxConcurrentPeersRef.current = 1;
    cleanupAllPeers();
    stopLocalMedia();
    currentRoomIdRef.current = "";
    selfIdRef.current = "";
    setCurrentRoomId("");
    setJoined(false);
    setIsEndingCall(false);
    setCallEndedDetail("");
    setPendingAction(null);
    setCopied(false);
    setErrorMessage(nextError);
    setStatus(nextStatus);
  };

  const beginCallEnding = ({
    detailText,
    lobbyStatus,
    lobbyError = "",
    shouldEmitLeave = false
  }) => {
    if (isEndingRef.current || !currentRoomIdRef.current) return;

    isEndingRef.current = true;
    const activeSession = meetingSessionRef.current;
    const roomIdToLeave = currentRoomIdRef.current;

    clearActionTimeout();
    clearEndCallTimeout();

    if (shouldEmitLeave && socketRef.current?.connected) {
      socketRef.current.emit("leave-room", roomIdToLeave);
    }

    currentRoomIdRef.current = "";
    cleanupAllPeers();
    stopLocalMedia();

    setCallEndedDetail(detailText);
    setIsEndingCall(true);
    setStatus("Call ended");
    playHangupSound(activeSession);

    endCallTimeoutRef.current = setTimeout(() => {
      endCallTimeoutRef.current = null;
      resetToLobby(lobbyError, lobbyStatus);
      window.history.replaceState({}, "", window.location.pathname);
    }, CALL_END_ANIMATION_MS);
  };

  const stopScreenShare = async () => {
    if (!screenStreamRef.current) return;

    stopScreenTracks();
    virtualBgProcessorRef.current?.setPaused(localMediaStateRef.current.isVideoOff);

    const { track } = getEffectiveVideo();
    await replaceVideoOnAllPeers(track);
    syncLocalPreviewStream();

    setIsScreenSharing(false);
    emitMediaState({ isScreenSharing: false });
  };

  const startLocalMedia = (sessionId, readyStatus) => {
    if (mediaPromiseRef.current) {
      return mediaPromiseRef.current;
    }

    const promise = (async () => {
      try {
        setStatus("Starting camera and microphone...");

        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });

        if (meetingSessionRef.current !== sessionId) {
          stream.getTracks().forEach((track) => track.stop());
          return null;
        }

        localStreamRef.current = stream;
        setHasLocalMedia(true);
        syncLocalPreviewStream();

        const audioTrack = getEffectiveAudioTrack();
        const { track: videoTrack, stream: videoStream } = getEffectiveVideo();

        for (const entry of peersRef.current.values()) {
          const senders = entry.peer.getSenders();
          if (audioTrack && !entry.audioSender && !senders.some((s) => s.track?.kind === "audio")) {
            entry.audioSender = entry.peer.addTrack(audioTrack, stream);
          }
          if (videoTrack && videoStream && !entry.videoSender && !senders.some((s) => s.track?.kind === "video")) {
            entry.videoSender = entry.peer.addTrack(videoTrack, videoStream);
          }
        }

        if (peersRef.current.size === 0) {
          setStatus(readyStatus);
        }

        return stream;
      } catch (error) {
        if (meetingSessionRef.current === sessionId) {
          console.error("Camera/microphone error:", error);
          setErrorMessage("Camera/microphone access error: " + error.message);
          setStatus(readyStatus);
        }
        return null;
      } finally {
        if (mediaPromiseRef.current === promise) {
          mediaPromiseRef.current = null;
        }
      }
    })();

    mediaPromiseRef.current = promise;
    return promise;
  };

  const enterMeeting = ({
    roomId,
    selfId,
    selfName: assignedName,
    peers = [],
    maxParticipants: roomMax = DEFAULT_MAX_PARTICIPANTS
  }) => {
    clearActionTimeout();
    clearEndCallTimeout();
    isEndingRef.current = false;

    if (currentRoomIdRef.current === roomId && meetingSessionRef.current > 0) {
      setPendingAction(null);
      return;
    }

    meetingSessionRef.current += 1;
    const sessionId = meetingSessionRef.current;
    const resolvedName = assignedName || nameInputRef.current.trim() || "You";
    const readyStatus = peers.length === 0 ? "Waiting for participant" : "Connecting...";

    currentRoomIdRef.current = roomId;
    selfIdRef.current = selfId || socketRef.current?.id || "";
    maxConcurrentPeersRef.current = 1 + peers.length;

    setCurrentRoomId(roomId);
    setRoomInput(roomId);
    setSelfName(resolvedName);
    setMaxParticipants(roomMax);
    setIsEndingCall(false);
    setCallEndedDetail("");
    setJoined(true);
    setPendingAction(null);
    setErrorMessage("");
    setStatus(readyStatus);

    window.history.replaceState({}, "", `?room=${encodeURIComponent(roomId)}`);

    cleanupAllPeers();
    setRemotePeers(
      peers.map((p) => ({
        socketId: p.socketId,
        displayName: p.displayName || "Participant",
        stream: null,
        hasVideoStream: false,
        mediaState: p.mediaState || { ...DEFAULT_MEDIA_STATE }
      }))
    );

    startLocalMedia(sessionId, readyStatus);
  };

  const flushIceCandidatesForPeer = async (entry) => {
    if (!entry || !entry.peer.remoteDescription) return;

    while (entry.iceQueue.length > 0) {
      const candidate = entry.iceQueue.shift();
      try {
        await entry.peer.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (error) {
        console.error("Queued ICE candidate error:", error);
      }
    }
  };

  const updateAggregateConnectionStatus = () => {
    const entries = Array.from(peersRef.current.values());
    if (entries.length === 0) return;

    if (entries.some((e) => e.peer.connectionState === "connected")) {
      setStatus("Connected");
    } else if (entries.some((e) => e.peer.connectionState === "connecting")) {
      setStatus("Connecting...");
    } else if (entries.some((e) => e.peer.connectionState === "failed" || e.peer.connectionState === "disconnected")) {
      setStatus("Connection interrupted");
    }
  };

  const createPeerFor = (remoteSocketId, remoteDisplayName = "Participant", remoteMedia = null) => {
    const existing = peersRef.current.get(remoteSocketId);
    if (existing) return existing;

    const peer = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    });

    const entry = {
      peer,
      audioSender: null,
      videoSender: null,
      iceQueue: [],
      remoteStream: null
    };

    peer.onicecandidate = (event) => {
      if (event.candidate && currentRoomIdRef.current) {
        socketRef.current?.emit("ice-candidate", {
          roomId: currentRoomIdRef.current,
          to: remoteSocketId,
          candidate: event.candidate
        });
      }
    };

    peer.onicecandidateerror = (event) => {
      console.error(`ICE candidate error (${remoteSocketId}):`, event.errorCode, event.errorText);
    };

    peer.ontrack = (event) => {
      let remoteStream = event.streams?.[0];
      if (!remoteStream) {
        if (!entry.remoteStream) {
          entry.remoteStream = new MediaStream();
        }
        entry.remoteStream.addTrack(event.track);
        remoteStream = entry.remoteStream;
      } else {
        entry.remoteStream = remoteStream;
      }

      const hasVideo = remoteStream.getVideoTracks().length > 0 || event.track.kind === "video";

      setRemotePeers((prev) => {
        const exists = prev.some((p) => p.socketId === remoteSocketId);
        if (!exists) {
          return [
            ...prev,
            {
              socketId: remoteSocketId,
              displayName: remoteDisplayName,
              stream: remoteStream,
              hasVideoStream: hasVideo,
              mediaState: remoteMedia || { ...DEFAULT_MEDIA_STATE }
            }
          ];
        }
        return prev.map((p) =>
          p.socketId === remoteSocketId
            ? {
              ...p,
              stream: remoteStream,
              hasVideoStream: p.hasVideoStream || hasVideo
            }
            : p
        );
      });
    };

    peer.oniceconnectionstatechange = () => {
      if (peer.iceConnectionState === "failed") {
        setStatus("Connection failed");
      }
    };

    peer.onconnectionstatechange = () => {
      updateAggregateConnectionStatus();
    };

    const audioTrack = getEffectiveAudioTrack();
    const audioStream = noiseProcessorRef.current?.stream || localStreamRef.current;
    if (audioTrack && audioStream) {
      entry.audioSender = peer.addTrack(audioTrack, audioStream);
    }

    const { track: videoTrack, stream: videoStream } = getEffectiveVideo();
    if (videoTrack && videoStream) {
      entry.videoSender = peer.addTrack(videoTrack, videoStream);
    }

    peersRef.current.set(remoteSocketId, entry);
    return entry;
  };

  const createOfferFor = async (remoteSocketId, remoteDisplayName, remoteMedia) => {
    try {
      if (mediaPromiseRef.current) {
        await mediaPromiseRef.current;
      }

      const roomId = currentRoomIdRef.current;
      if (!roomId || isEndingRef.current) return;

      cleanupSinglePeer(remoteSocketId);

      setRemotePeers((prev) => {
        if (prev.some((p) => p.socketId === remoteSocketId)) return prev;
        return [
          ...prev,
          {
            socketId: remoteSocketId,
            displayName: remoteDisplayName || "Participant",
            stream: null,
            hasVideoStream: false,
            mediaState: remoteMedia || { ...DEFAULT_MEDIA_STATE }
          }
        ];
      });

      const entry = createPeerFor(remoteSocketId, remoteDisplayName, remoteMedia);
      const offer = await entry.peer.createOffer();
      await entry.peer.setLocalDescription(offer);

      socketRef.current?.emit("offer", {
        roomId,
        to: remoteSocketId,
        offer
      });
    } catch (error) {
      console.error("Create offer error:", error);
      setErrorMessage("Error connecting to participant: " + error.message);
    }
  };

  useEffect(() => {
    const socket = io(SOCKET_SERVER_URL);
    socketRef.current = socket;

    socket.on("connect", () => {
      if (!currentRoomIdRef.current && !isEndingRef.current) {
        setStatus("Ready to start");
        setErrorMessage((prev) =>
          prev.startsWith("Unable to reach signaling server") ? "" : prev
        );
      }
    });

    socket.on("connect_error", () => {
      clearActionTimeout();
      setPendingAction(null);
      if (!isEndingRef.current) {
        setStatus("Signaling offline");
        setErrorMessage("Unable to reach signaling server at " + SOCKET_SERVER_URL);
      }
    });

    socket.on("disconnect", () => {
      clearActionTimeout();
      setPendingAction(null);

      if (currentRoomIdRef.current && !isEndingRef.current) {
        beginCallEnding({
          detailText: "Connection to the meeting server was lost.",
          lobbyStatus: "Connection lost",
          lobbyError: "Your browser or server connection was lost. Please check your network and rejoin.",
          shouldEmitLeave: false
        });
      } else if (!currentRoomIdRef.current && !isEndingRef.current) {
        setStatus("Disconnected");
      }
    });

    socket.on("room-joined", (payload) => {
      enterMeeting(payload);
    });

    socket.on("room-not-found", () => {
      resetToLobby("Invalid Room ID", "Ready to start");
    });

    socket.on("room-full", () => {
      resetToLobby("Meeting is full", "Ready to start");
    });

    socket.on("room-error", (message) => {
      resetToLobby(message || "Unable to join meeting.", "Ready to start");
    });

    socket.on("user-joined", async ({ socketId, displayName, mediaState }) => {
      if (!socketId || isEndingRef.current) return;

      maxConcurrentPeersRef.current = Math.max(
        maxConcurrentPeersRef.current,
        peersRef.current.size + 2
      );
      setStatus("Connecting...");

      await createOfferFor(socketId, displayName, mediaState);
      emitMediaState(localMediaStateRef.current);
    });

    socket.on("offer", async ({ from, offer }) => {
      if (!from || !offer || isEndingRef.current) return;

      try {
        if (mediaPromiseRef.current) {
          await mediaPromiseRef.current;
        }

        const roomId = currentRoomIdRef.current;
        if (!roomId || isEndingRef.current) return;

        maxConcurrentPeersRef.current = Math.max(
          maxConcurrentPeersRef.current,
          peersRef.current.size + 2
        );

        const entry = createPeerFor(from);
        await entry.peer.setRemoteDescription(new RTCSessionDescription(offer));
        await flushIceCandidatesForPeer(entry);

        const answer = await entry.peer.createAnswer();
        await entry.peer.setLocalDescription(answer);

        socket.emit("answer", {
          roomId,
          to: from,
          answer
        });

        emitMediaState(localMediaStateRef.current);
      } catch (error) {
        console.error("Offer handling error:", error);
        setStatus("Error handling offer");
      }
    });

    socket.on("answer", async ({ from, answer }) => {
      if (!from || !answer) return;

      try {
        const entry = peersRef.current.get(from);
        if (entry && entry.peer.signalingState === "have-local-offer") {
          await entry.peer.setRemoteDescription(new RTCSessionDescription(answer));
          await flushIceCandidatesForPeer(entry);
        }
      } catch (error) {
        console.error("Answer handling error:", error);
        setStatus("Error handling answer");
      }
    });

    socket.on("ice-candidate", async ({ from, candidate }) => {
      if (!from || !candidate) return;

      const entry = peersRef.current.get(from);
      if (!entry || !entry.peer.remoteDescription) {
        if (entry) {
          entry.iceQueue.push(candidate);
        }
        return;
      }

      try {
        await entry.peer.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (error) {
        console.error("ICE candidate error:", error);
      }
    });

    socket.on("participant-media-state", ({ socketId, isAudioMuted: m, isVideoOff: v, isScreenSharing: s }) => {
      if (!socketId) return;
      setRemotePeers((prev) =>
        prev.map((p) =>
          p.socketId === socketId
            ? {
              ...p,
              mediaState: {
                isAudioMuted: Boolean(m),
                isVideoOff: Boolean(v),
                isScreenSharing: Boolean(s)
              }
            }
            : p
        )
      );
    });

    socket.on("user-left", (payload) => {
      const leftId = typeof payload === "object" && payload !== null ? payload.socketId : payload;
      const reason = typeof payload === "object" && payload !== null ? payload.reason : "ended";

      if (leftId) {
        cleanupSinglePeer(leftId);
      }

      const remainingRemote = peersRef.current.size;

      // Preserve two-person auto Call Ended animation/sound when the sole peer leaves
      if (remainingRemote === 0 && maxConcurrentPeersRef.current <= 2) {
        if (reason === "disconnected") {
          beginCallEnding({
            detailText: "Other participant disconnected unexpectedly.",
            lobbyStatus: "Other participant disconnected unexpectedly",
            shouldEmitLeave: true
          });
        } else {
          beginCallEnding({
            detailText: "The other participant ended the call.",
            lobbyStatus: "Other participant ended the call",
            shouldEmitLeave: true
          });
        }
      } else if (remainingRemote === 0) {
        maxConcurrentPeersRef.current = 1;
        setStatus("Participant left · Waiting");
      } else {
        setStatus("Connected");
      }
    });

    const handleOffline = () => {
      if (currentRoomIdRef.current && !isEndingRef.current) {
        beginCallEnding({
          detailText: "Your browser lost network connectivity.",
          lobbyStatus: "Connection lost",
          lobbyError: "Your browser went offline and the call was disconnected.",
          shouldEmitLeave: false
        });
      }
    };

    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("offline", handleOffline);
      clearActionTimeout();
      clearEndCallTimeout();
      meetingSessionRef.current += 1;
      cleanupAllPeers();
      stopLocalMedia();
      audioCtxRef.current?.close?.().catch(() => { });
      audioCtxRef.current = null;
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, []);

  const handleCreateMeeting = () => {
    if (joined || isBusy) return;
    unlockAudio();

    if (!socketRef.current?.connected) {
      setErrorMessage("Not connected to the signaling server. Ensure the backend is running on port 5001.");
      return;
    }

    setErrorMessage("");
    setPendingAction("create");
    setStatus("Creating meeting...");

    clearActionTimeout();
    actionTimeoutRef.current = setTimeout(() => {
      setPendingAction(null);
      setErrorMessage("Meeting creation timed out. Please make sure the backend server on port 5001 is restarted.");
      setStatus("Ready to start");
    }, ACTION_TIMEOUT_MS);

    socketRef.current.emit("create-room", { displayName: nameInput.trim() }, (response) => {
      clearActionTimeout();

      if (!response?.ok || !response.roomId) {
        setPendingAction(null);
        setErrorMessage(response?.error || "Failed to create meeting room.");
        setStatus("Ready to start");
        return;
      }

      enterMeeting(response);
    });
  };

  const handleJoinMeeting = (event) => {
    event?.preventDefault();
    if (joined || isBusy) return;
    unlockAudio();

    const targetRoomId = extractRoomId(roomInput);
    if (!targetRoomId) {
      setErrorMessage("Please enter a room ID or invitation link.");
      return;
    }

    if (!socketRef.current?.connected) {
      setErrorMessage("Not connected to the signaling server. Ensure the backend is running on port 5001.");
      return;
    }

    setErrorMessage("");
    setPendingAction("join");
    setStatus("Joining meeting...");

    clearActionTimeout();
    actionTimeoutRef.current = setTimeout(() => {
      setPendingAction(null);
      setErrorMessage("Joining meeting timed out. Please make sure the backend server on port 5001 is restarted.");
      setStatus("Ready to start");
    }, ACTION_TIMEOUT_MS);

    socketRef.current.emit(
      "join-room",
      { roomId: targetRoomId, displayName: nameInput.trim() },
      (response) => {
        clearActionTimeout();

        if (!response?.ok || !response.roomId) {
          setPendingAction(null);
          setErrorMessage(response?.error || "Unable to join meeting.");
          setStatus("Ready to start");
          return;
        }

        enterMeeting(response);
      }
    );
  };

  const handleToggleMute = () => {
    unlockAudio();
    const rawTracks = localStreamRef.current?.getAudioTracks() || [];
    if (rawTracks.length === 0) {
      setErrorMessage("No microphone track available. Check microphone permissions.");
      return;
    }

    const nextMuted = !isAudioMuted;
    rawTracks.forEach((track) => {
      track.enabled = !nextMuted;
    });
    if (noiseProcessorRef.current?.track) {
      noiseProcessorRef.current.track.enabled = !nextMuted;
    }

    setIsAudioMuted(nextMuted);
    emitMediaState({ isAudioMuted: nextMuted });
  };

  const handleToggleCamera = () => {
    unlockAudio();
    const videoTracks = localStreamRef.current?.getVideoTracks() || [];
    if (videoTracks.length === 0) {
      setErrorMessage("No camera track available. Check camera permissions.");
      return;
    }

    const nextCameraOff = !isCameraOff;
    videoTracks.forEach((track) => {
      track.enabled = !nextCameraOff;
    });

    if (virtualBgProcessorRef.current) {
      virtualBgProcessorRef.current.setPaused(nextCameraOff || isScreenSharing);
    }

    setIsCameraOff(nextCameraOff);
    emitMediaState({ isVideoOff: nextCameraOff });
  };

  const handleToggleNoiseCancellation = async () => {
    unlockAudio();
    if (isNoiseLoading) return;

    if (isNoiseCancelled) {
      stopNoiseProcessor();
      const rawTrack = getEffectiveAudioTrack();
      await replaceAudioOnAllPeers(rawTrack);
      return;
    }

    if (!localStreamRef.current || localStreamRef.current.getAudioTracks().length === 0) {
      setErrorMessage("Microphone must be active to enable AI Noise Cancellation.");
      return;
    }

    if (!isNoiseCancellationSupported()) {
      setErrorMessage("AudioWorklet AI Noise Cancellation is not supported in this browser; using standard noise suppression.");
      return;
    }

    setIsNoiseLoading(true);
    const activeSession = meetingSessionRef.current;

    try {
      const processor = await createNoiseSuppressedAudioTrack(localStreamRef.current);

      if (meetingSessionRef.current !== activeSession) {
        processor.cleanup();
        return;
      }

      processor.track.enabled = !localMediaStateRef.current.isAudioMuted;
      noiseProcessorRef.current = processor;
      await replaceAudioOnAllPeers(processor.track);
      setIsNoiseCancelled(true);
      setErrorMessage("");
    } catch (error) {
      console.error("AI Noise Cancellation error:", error);
      stopNoiseProcessor();
      const rawTrack = getEffectiveAudioTrack();
      await replaceAudioOnAllPeers(rawTrack);
      setErrorMessage("AI Noise Cancellation unavailable (" + error.message + "). Using standard microphone audio.");
    } finally {
      setIsNoiseLoading(false);
    }
  };

  const applyVirtualBackground = async (nextMode, imageObj = customBgImageRef.current) => {
    if (bgLoading) return;

    if (nextMode === "none") {
      stopVirtualBgProcessor();
      if (!screenStreamRef.current) {
        const { track } = getEffectiveVideo();
        await replaceVideoOnAllPeers(track);
        syncLocalPreviewStream();
      }
      return;
    }

    if (nextMode === "image" && !imageObj) {
      setErrorMessage("Please upload a background image first.");
      return;
    }

    if (!localStreamRef.current || localStreamRef.current.getVideoTracks().length === 0) {
      setErrorMessage("Camera must be active to apply a virtual background.");
      return;
    }

    if (!isVirtualBackgroundSupported()) {
      setErrorMessage("Virtual backgrounds are not supported in this browser.");
      return;
    }

    setBgLoading(true);
    const activeSession = meetingSessionRef.current;

    try {
      if (virtualBgProcessorRef.current) {
        virtualBgProcessorRef.current.setOptions({ mode: nextMode, image: imageObj });
        virtualBgProcessorRef.current.setPaused(localMediaStateRef.current.isVideoOff || isScreenSharing);
        bgModeRef.current = nextMode;
        setBgMode(nextMode);
        syncLocalPreviewStream();
        setErrorMessage("");
        return;
      }

      const processor = await createVirtualBackgroundProcessor(localStreamRef.current, {
        mode: nextMode,
        image: imageObj
      });

      if (meetingSessionRef.current !== activeSession) {
        processor.destroy();
        return;
      }

      processor.setPaused(localMediaStateRef.current.isVideoOff || isScreenSharing);
      virtualBgProcessorRef.current = processor;
      bgModeRef.current = nextMode;
      setBgMode(nextMode);

      if (!screenStreamRef.current) {
        await replaceVideoOnAllPeers(processor.track);
        syncLocalPreviewStream();
      }

      setErrorMessage("");
    } catch (error) {
      console.error("Virtual background error:", error);
      stopVirtualBgProcessor();
      if (!screenStreamRef.current) {
        const { track } = getEffectiveVideo();
        await replaceVideoOnAllPeers(track);
        syncLocalPreviewStream();
      }
      setErrorMessage("Virtual background error: " + error.message + ". Using raw camera.");
    } finally {
      setBgLoading(false);
    }
  };

  const handleUploadBackgroundImage = async (file) => {
    unlockAudio();
    try {
      const { image, objectUrl } = await loadImageFromFile(file);
      revokeCustomBg();
      customBgObjectUrlRef.current = objectUrl;
      customBgImageRef.current = image;
      setCustomBgUrl(objectUrl);
      await applyVirtualBackground("image", image);
    } catch (error) {
      setErrorMessage(error.message || "Failed to load background image.");
    }
  };

  const handleToggleScreenShare = async () => {
    unlockAudio();
    if (isScreenSharing) {
      await stopScreenShare();
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      setErrorMessage("Screen sharing is not supported in this browser.");
      return;
    }

    const sessionId = meetingSessionRef.current;

    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false
      });

      if (meetingSessionRef.current !== sessionId) {
        screenStream.getTracks().forEach((track) => track.stop());
        return;
      }

      const screenTrack = screenStream.getVideoTracks()[0];
      if (!screenTrack) {
        screenStream.getTracks().forEach((track) => track.stop());
        setErrorMessage("No screen video track was captured.");
        return;
      }

      screenTrack.onended = () => {
        stopScreenShare();
      };

      stopScreenTracks();
      screenStreamRef.current = screenStream;
      virtualBgProcessorRef.current?.setPaused(true);

      await replaceVideoOnAllPeers(screenTrack);
      syncLocalPreviewStream();

      setErrorMessage("");
      setIsScreenSharing(true);
      emitMediaState({ isScreenSharing: true });
    } catch (error) {
      if (error.name === "NotAllowedError" || error.name === "AbortError") {
        return;
      }
      console.error("Screen sharing error:", error);
      setErrorMessage("Screen sharing failed: " + error.message);
    }
  };

  const handleLeaveMeeting = () => {
    unlockAudio();
    beginCallEnding({
      detailText: "You ended the call.",
      lobbyStatus: "You ended the call",
      shouldEmitLeave: true
    });
  };

  const handleCopyInviteLink = async () => {
    if (!inviteUrl) return;

    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      console.error("Clipboard copy error:", error);
      setErrorMessage("Failed to copy link. Please copy it manually.");
    }
  };

  const statusTone =
    status === "Connected"
      ? "is-live"
      : status.includes("failed") || status.includes("offline") || status.includes("interrupted") || status.includes("lost")
        ? "is-error"
        : "is-waiting";

  const totalTiles = 1 + (remotePeers.length > 0 ? remotePeers.length : 1);
  const gridClass = `video-grid count-${Math.min(4, totalTiles)}`;

  return (
    <div className="app-shell">
      <header className="top-header">
        <div className="brand">
          <span className="brand-mark">
            <IconVideoLogo />
          </span>
          <span className="brand-name">AI Video Call</span>
        </div>

        {joined && (
          <div className="header-center">
            <div className="room-pill">
              <span>Meeting</span>
              <code>{currentRoomId}</code>
            </div>
            <button
              type="button"
              className={`copy-link-btn ${copied ? "is-copied" : ""}`}
              onClick={handleCopyInviteLink}
              title={inviteUrl}
            >
              {copied ? <IconCheck /> : <IconCopy />}
              <span>{copied ? "Copied Link" : "Copy Invitation Link"}</span>
            </button>
          </div>
        )}

        <div className="header-meta">
          <div className="status-pill">
            <span className={`status-dot ${statusTone}`} />
            <span>{status}</span>
          </div>

          {joined && (
            <div className="participants-pill" title="Participants in meeting">
              <IconUsers />
              <span>{participantCount} / {maxParticipants}</span>
            </div>
          )}
        </div>
      </header>

      {errorMessage && (
        <div role="alert" className="error-banner">
          <span>{errorMessage}</span>
          <button
            type="button"
            className="error-dismiss"
            onClick={() => setErrorMessage("")}
            aria-label="Dismiss error"
          >
            ✕
          </button>
        </div>
      )}

      {!joined ? (
        <main className="lobby-container">
          <div className="lobby-card">
            <div className="lobby-hero">
              <h1 className="lobby-title">Start a Video Call</h1>
              <p className="lobby-subtitle">
                Create a meeting room (up to {maxParticipants} participants) or join with an invitation link.
              </p>
            </div>

            <div className="lobby-section" style={{ marginBottom: "18px" }}>
              <label htmlFor="display-name-input" className="field-label">
                Your Name (optional)
              </label>
              <input
                id="display-name-input"
                type="text"
                className="text-input"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="e.g. Aaryan"
                disabled={isBusy}
              />
            </div>

            <section className="lobby-section">
              <button
                type="button"
                className="primary-btn"
                onClick={handleCreateMeeting}
                disabled={isBusy}
              >
                <IconVideo size={17} />
                <span>{pendingAction === "create" ? "Creating..." : "Create Meeting"}</span>
              </button>
            </section>

            <div className="lobby-divider">or join</div>

            <form onSubmit={handleJoinMeeting} className="lobby-section">
              <label htmlFor="room-id-input" className="field-label">
                Room ID or Invitation Link
              </label>
              <input
                id="room-id-input"
                type="text"
                className="text-input"
                value={roomInput}
                onChange={(e) => setRoomInput(e.target.value)}
                placeholder="e.g. a1b-2c3d-4e5"
                disabled={isBusy}
              />
              <button
                type="submit"
                className="secondary-btn"
                disabled={isBusy}
              >
                <span>{pendingAction === "join" ? "Joining..." : "Join Meeting"}</span>
              </button>
            </form>
          </div>
        </main>
      ) : (
        <main className={`stage-container ${isEndingCall ? "is-ending" : ""}`}>
          <div className={gridClass}>
            <VideoTile
              name={`${selfName} (You)`}
              initials={getInitials(selfName, "YOU")}
              stream={localDisplayStream}
              muted
              isAudioMuted={isAudioMuted}
              isVideoOff={isCameraOff}
              isScreenSharing={isScreenSharing}
              hasVideoStream={hasLocalMedia}
              placeholderTitle={hasLocalMedia ? "Camera is off" : "Camera unavailable"}
              placeholderSubtitle={
                hasLocalMedia
                  ? "Turn on your camera below whenever you're ready."
                  : "Grant camera permission in your browser to share video."
              }
              shareLabel="Sharing your screen"
            />

            {remotePeers.length === 0 ? (
              <VideoTile
                name="Waiting for Participant"
                initials="+"
                stream={null}
                hasVideoStream={false}
                showMediaIndicators={false}
                placeholderTitle="Waiting for participants"
                placeholderSubtitle="Share the invitation link from the top bar to invite up to 3 others."
              />
            ) : (
              remotePeers.map((remote) => (
                <VideoTile
                  key={remote.socketId}
                  name={remote.displayName}
                  initials={getInitials(remote.displayName, "P")}
                  stream={remote.stream}
                  isAudioMuted={remote.mediaState?.isAudioMuted}
                  isVideoOff={remote.mediaState?.isVideoOff}
                  isScreenSharing={remote.mediaState?.isScreenSharing}
                  hasVideoStream={remote.hasVideoStream}
                  placeholderTitle={
                    remote.mediaState?.isVideoOff ? "Camera is off" : "Connecting video..."
                  }
                  placeholderSubtitle={
                    remote.mediaState?.isVideoOff
                      ? `${remote.displayName} has turned off their camera.`
                      : "Establishing peer-to-peer WebRTC connection."
                  }
                  shareLabel="Sharing screen"
                />
              ))
            )}
          </div>

          <div className={`control-dock-wrapper ${isEndingCall ? "is-ending" : ""}`}>
            <div className="control-dock" role="toolbar" aria-label="Call controls">
              <div className="control-btn-wrap">
                <button
                  type="button"
                  className={`control-btn ${isAudioMuted ? "is-muted" : ""}`}
                  onClick={handleToggleMute}
                  title={isAudioMuted ? "Unmute microphone" : "Mute microphone"}
                  aria-label={isAudioMuted ? "Unmute microphone" : "Mute microphone"}
                  aria-pressed={isAudioMuted}
                >
                  {isAudioMuted ? <IconMicOff /> : <IconMic />}
                  <span className="control-btn-label">{isAudioMuted ? "Muted" : "Mute"}</span>
                </button>
                <span className="control-tooltip">
                  {isAudioMuted ? "Unmute microphone" : "Mute microphone"}
                </span>
              </div>

              <div className="control-btn-wrap">
                <button
                  type="button"
                  className={`control-btn ${isCameraOff ? "is-off" : ""}`}
                  onClick={handleToggleCamera}
                  title={isCameraOff ? "Turn camera on" : "Turn camera off"}
                  aria-label={isCameraOff ? "Turn camera on" : "Turn camera off"}
                  aria-pressed={isCameraOff}
                >
                  {isCameraOff ? <IconVideoOff /> : <IconVideo />}
                  <span className="control-btn-label">{isCameraOff ? "Start Video" : "Stop Video"}</span>
                </button>
                <span className="control-tooltip">
                  {isCameraOff ? "Turn camera on" : "Turn camera off"}
                </span>
              </div>

              <div className="control-btn-wrap">
                <button
                  type="button"
                  className={`control-btn ${isNoiseCancelled ? "is-active-accent" : ""}`}
                  onClick={handleToggleNoiseCancellation}
                  disabled={isNoiseLoading}
                  title={isNoiseCancelled ? "Disable AI noise cancellation" : "Enable AI noise cancellation"}
                  aria-label="AI Noise Cancellation"
                  aria-pressed={isNoiseCancelled}
                >
                  <IconAudioSpark />
                  <span className="control-btn-label">
                    {isNoiseLoading ? "Loading..." : isNoiseCancelled ? "Noise On" : "Noise"}
                  </span>
                </button>
                <span className="control-tooltip">
                  {isNoiseCancelled ? "Disable AI noise cancellation" : "Enable AI noise cancellation"}
                </span>
              </div>

              <div className="control-btn-wrap">
                <button
                  type="button"
                  className={`control-btn ${bgMode !== "none" ? "is-active-accent" : ""}`}
                  onClick={() => {
                    unlockAudio();
                    setBgMenuOpen((open) => !open);
                  }}
                  title="Virtual background and blur"
                  aria-label="Background effects"
                  aria-expanded={bgMenuOpen}
                >
                  <IconBackground />
                  <span className="control-btn-label">
                    {bgMode === "blur" ? "Blur" : bgMode === "image" ? "Backdrop" : "Background"}
                  </span>
                </button>
                <span className="control-tooltip">Virtual background &amp; blur</span>

                {bgMenuOpen && (
                  <BackgroundMenu
                    mode={bgMode}
                    customImageUrl={customBgUrl}
                    isLoading={bgLoading}
                    onSelectMode={(nextMode) => applyVirtualBackground(nextMode)}
                    onUploadFile={handleUploadBackgroundImage}
                    onClose={() => setBgMenuOpen(false)}
                  />
                )}
              </div>

              <div className="control-btn-wrap">
                <button
                  type="button"
                  className={`control-btn ${isScreenSharing ? "is-active-share" : ""}`}
                  onClick={handleToggleScreenShare}
                  title={isScreenSharing ? "Stop sharing screen" : "Share screen"}
                  aria-label={isScreenSharing ? "Stop sharing screen" : "Share screen"}
                  aria-pressed={isScreenSharing}
                >
                  <IconScreenShare />
                  <span className="control-btn-label">{isScreenSharing ? "Stop Share" : "Share"}</span>
                </button>
                <span className="control-tooltip">
                  {isScreenSharing ? "Stop sharing screen" : "Share screen, tab, or window"}
                </span>
              </div>

              <div className="control-divider" aria-hidden="true" />

              <div className="control-btn-wrap">
                <button
                  type="button"
                  className="control-btn is-end-call"
                  onClick={handleLeaveMeeting}
                  disabled={isEndingCall}
                  title="End call and leave meeting"
                  aria-label="End call and leave meeting"
                >
                  <IconPhoneOff />
                  <span className="control-btn-label">End</span>
                </button>
                <span className="control-tooltip">End call &amp; leave meeting</span>
              </div>
            </div>
          </div>

          {isEndingCall && (
            <div className="call-ended-overlay" role="status" aria-live="polite">
              <div className="call-ended-icon-wrap">
                <IconPhoneOff size={28} />
              </div>
              <h2 className="call-ended-title">Call Ended</h2>
              <p className="call-ended-subtitle">The meeting has been disconnected.</p>
              {callEndedDetail && (
                <p className="call-ended-detail">{callEndedDetail}</p>
              )}
            </div>
          )}
        </main>
      )}
    </div>
  );
}

export default App;
