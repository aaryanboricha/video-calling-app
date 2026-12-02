const crypto = require("crypto");
const express = require("express");
const http = require("http");
const cors = require("cors");
const { Server } = require("socket.io");
require("dotenv").config();

const MAX_PARTICIPANTS = 4;

const app = express();
const server = http.createServer(app);

const allowedOrigins = [
    "http://localhost:5173",
    "https://video-calling-1thvo59fk-aaryan-3f6b.vercel.app"
];

app.use(cors({
    origin: allowedOrigins,
    methods: ["GET", "POST"]
}));
app.use(express.json());

const io = new Server(server, {
    cors: {
        origin: allowedOrigins,
        methods: ["GET", "POST"]
    }
});

// Tracks active meetings and participant metadata
const activeMeetings = new Map();

function generateRoomId() {
    const raw = crypto.randomBytes(5).toString("hex");
    return `${raw.slice(0, 3)}-${raw.slice(3, 7)}-${raw.slice(7, 10)}`;
}

function getUniqueRoomId() {
    let roomId = generateRoomId();
    while (activeMeetings.has(roomId)) {
        roomId = generateRoomId();
    }
    return roomId;
}

function sanitizeDisplayName(rawName, fallback) {
    if (typeof rawName !== "string") return fallback;
    const cleaned = rawName.trim().slice(0, 32);
    return cleaned || fallback;
}

function normalizeRoomId(rawRoomId) {
    if (typeof rawRoomId !== "string") return "";
    return rawRoomId.trim().toLowerCase();
}

function defaultMediaState() {
    return {
        isAudioMuted: false,
        isVideoOff: false,
        isScreenSharing: false
    };
}

function getExistingPeers(meeting, excludeSocketId) {
    const peers = [];
    for (const [id, info] of meeting.participants.entries()) {
        if (id !== excludeSocketId) {
            peers.push({
                socketId: id,
                displayName: info.displayName,
                mediaState: info.mediaState
            });
        }
    }
    return peers;
}

function removeParticipantFromRoom(socket, roomId, reason = "ended") {
    socket.leave(roomId);

    const meeting = activeMeetings.get(roomId);
    let remainingCount = 0;

    if (meeting) {
        meeting.participants.delete(socket.id);
        remainingCount = meeting.participants.size;
    }

    const room = io.sockets.adapter.rooms.get(roomId);
    const adapterCount = room ? room.size : 0;
    const totalRemaining = Math.max(remainingCount, adapterCount);

    socket.to(roomId).emit("user-left", {
        socketId: socket.id,
        reason,
        remainingCount: totalRemaining
    });

    if (totalRemaining === 0) {
        activeMeetings.delete(roomId);
        console.log(`Closed empty room ${roomId}`);
    }
}

function removeSocketFromOtherRooms(socket, targetRoomId = null) {
    for (const roomId of socket.rooms) {
        if (roomId !== socket.id && roomId !== targetRoomId) {
            removeParticipantFromRoom(socket, roomId, "ended");
        }
    }
}

app.get("/", (req, res) => {
    res.send("AI Video Calling Server is running!");
});

io.on("connection", (socket) => {
    console.log("User connected:", socket.id);

    socket.on("create-room", (arg1, arg2) => {
        const callback = typeof arg1 === "function" ? arg1 : arg2;
        const options = typeof arg1 === "object" && arg1 !== null ? arg1 : {};

        removeSocketFromOtherRooms(socket);

        const roomId = getUniqueRoomId();
        const displayName = sanitizeDisplayName(options.displayName, "Participant 1");

        const meeting = {
            createdAt: Date.now(),
            participants: new Map([
                [
                    socket.id,
                    {
                        displayName,
                        mediaState: defaultMediaState()
                    }
                ]
            ])
        };

        activeMeetings.set(roomId, meeting);
        socket.join(roomId);

        const payload = {
            roomId,
            selfId: socket.id,
            selfName: displayName,
            participants: 0,
            peers: [],
            maxParticipants: MAX_PARTICIPANTS,
            isCreator: true
        };

        socket.emit("room-joined", payload);
        if (typeof callback === "function") {
            callback({ ok: true, ...payload });
        }

        console.log(`${socket.id} (${displayName}) created and joined room ${roomId}`);
    });

    socket.on("validate-room", (rawRoomId, callback) => {
        if (typeof callback !== "function") return;

        const roomId = normalizeRoomId(rawRoomId);
        if (!roomId) {
            callback({ ok: false, error: "Invalid Room ID" });
            return;
        }

        if (!activeMeetings.has(roomId)) {
            callback({ ok: false, error: "Invalid Room ID" });
            return;
        }

        const room = io.sockets.adapter.rooms.get(roomId);
        const participants = room ? room.size : 0;

        if (room && room.has(socket.id)) {
            callback({ ok: false, error: "You are already in this meeting." });
            return;
        }

        if (participants >= MAX_PARTICIPANTS) {
            callback({ ok: false, error: "Meeting is full" });
            return;
        }

        callback({ ok: true });
    });

    socket.on("join-room", (arg1, arg2) => {
        const ack = typeof arg2 === "function" ? arg2 : null;
        const rawRoomId =
            typeof arg1 === "object" && arg1 !== null ? arg1.roomId : arg1;
        const rawDisplayName =
            typeof arg1 === "object" && arg1 !== null ? arg1.displayName : "";

        const roomId = normalizeRoomId(rawRoomId);

        if (!roomId) {
            const error = "Invalid Room ID";
            socket.emit("room-error", error);
            if (ack) ack({ ok: false, error });
            return;
        }

        const meeting = activeMeetings.get(roomId);
        if (!meeting) {
            socket.emit("room-not-found");
            if (ack) {
                ack({
                    ok: false,
                    error: "Invalid Room ID"
                });
            }
            console.log(`Rejected ${socket.id}: room ${roomId} does not exist`);
            return;
        }

        const room = io.sockets.adapter.rooms.get(roomId);
        if (room && room.has(socket.id)) {
            const existingPeers = getExistingPeers(meeting, socket.id);
            const selfInfo = meeting.participants.get(socket.id);
            if (ack) {
                ack({
                    ok: true,
                    roomId,
                    selfId: socket.id,
                    selfName: selfInfo?.displayName || "You",
                    participants: existingPeers.length,
                    peers: existingPeers,
                    maxParticipants: MAX_PARTICIPANTS,
                    isCreator: false
                });
            }
            return;
        }

        const currentCount = room ? room.size : 0;
        if (currentCount >= MAX_PARTICIPANTS) {
            socket.emit("room-full");
            if (ack) ack({ ok: false, error: "Meeting is full" });
            console.log(`Room ${roomId} is full (${currentCount}/${MAX_PARTICIPANTS}). Rejected ${socket.id}`);
            return;
        }

        removeSocketFromOtherRooms(socket, roomId);

        const displayName = sanitizeDisplayName(
            rawDisplayName,
            `Participant ${currentCount + 1}`
        );
        const mediaState = defaultMediaState();

        meeting.participants.set(socket.id, { displayName, mediaState });
        socket.join(roomId);

        const existingPeers = getExistingPeers(meeting, socket.id);
        const payload = {
            roomId,
            selfId: socket.id,
            selfName: displayName,
            participants: existingPeers.length,
            peers: existingPeers,
            maxParticipants: MAX_PARTICIPANTS,
            isCreator: false
        };

        socket.emit("room-joined", payload);
        if (ack) ack({ ok: true, ...payload });

        socket.to(roomId).emit("user-joined", {
            socketId: socket.id,
            displayName,
            mediaState
        });

        console.log(
            `${socket.id} (${displayName}) joined room ${roomId} (participants: ${currentCount + 1}/${MAX_PARTICIPANTS})`
        );
    });

    socket.on("offer", ({ roomId, to, offer }) => {
        if (!roomId || !offer || !socket.rooms.has(roomId)) return;

        if (to) {
            const room = io.sockets.adapter.rooms.get(roomId);
            if (!room || !room.has(to)) return;
            io.to(to).emit("offer", { from: socket.id, offer });
        } else {
            socket.to(roomId).emit("offer", { from: socket.id, offer });
        }
    });

    socket.on("answer", ({ roomId, to, answer }) => {
        if (!roomId || !answer || !socket.rooms.has(roomId)) return;

        if (to) {
            const room = io.sockets.adapter.rooms.get(roomId);
            if (!room || !room.has(to)) return;
            io.to(to).emit("answer", { from: socket.id, answer });
        } else {
            socket.to(roomId).emit("answer", { from: socket.id, answer });
        }
    });

    socket.on("ice-candidate", ({ roomId, to, candidate }) => {
        if (!roomId || !candidate || !socket.rooms.has(roomId)) return;

        if (to) {
            const room = io.sockets.adapter.rooms.get(roomId);
            if (!room || !room.has(to)) return;
            io.to(to).emit("ice-candidate", { from: socket.id, candidate });
        } else {
            socket.to(roomId).emit("ice-candidate", { from: socket.id, candidate });
        }
    });

    socket.on("media-state", ({ roomId, isAudioMuted, isVideoOff, isScreenSharing }) => {
        if (!roomId || !socket.rooms.has(roomId)) return;

        const nextState = {
            isAudioMuted: Boolean(isAudioMuted),
            isVideoOff: Boolean(isVideoOff),
            isScreenSharing: Boolean(isScreenSharing)
        };

        const meeting = activeMeetings.get(roomId);
        const participant = meeting?.participants.get(socket.id);
        if (participant) {
            participant.mediaState = nextState;
        }

        socket.to(roomId).emit("participant-media-state", {
            socketId: socket.id,
            ...nextState
        });
    });

    socket.on("leave-room", (roomId) => {
        if (!roomId || !socket.rooms.has(roomId)) return;
        console.log(`${socket.id} left room ${roomId}`);
        removeParticipantFromRoom(socket, roomId, "ended");
    });

    socket.on("disconnecting", () => {
        for (const roomId of socket.rooms) {
            if (roomId !== socket.id) {
                console.log(`${socket.id} disconnecting from room ${roomId}`);
                removeParticipantFromRoom(socket, roomId, "disconnected");
            }
        }
    });

    socket.on("disconnect", () => {
        console.log("User disconnected:", socket.id);
    });
});

const PORT = process.env.PORT || 5001;

server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
