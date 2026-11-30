import {WebSocketServer} from "ws";

import Peer from "./peer.js";
import {hasher, randomizer} from "./helper.js";

const MAX_PUBLIC_ROOM_MEMBERS = 8;
const PUBLIC_ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SIGNAL_BYTES_PER_WINDOW = 64 * 1024;
const SIGNAL_WINDOW_MS = 10 * 1000;

function isPublicRoomCapacityValid(maxMembers) {
    return Number.isInteger(maxMembers) && maxMembers >= 2 && maxMembers <= MAX_PUBLIC_ROOM_MEMBERS;
}

export default class PairDropWsServer {

    constructor(server, conf) {
        this._conf = conf

        this._rooms = {}; // { roomId: peers[] }
        this._publicRooms = new Map();

        this._connectedPeers = new Map();
        this._keepAliveTimers = {};

        this._wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });
        this._wss.on('connection', (socket, request) => this._onConnection(new Peer(socket, request, conf)));
    }

    _onConnection(peer) {
        // A page reload reuses the peer ID. Retire the old socket before registering the new one.
        const previous = this._connectedPeers.get(peer.id);
        if (previous) this._disconnect(previous);
        this._connectedPeers.set(peer.id, peer);

        peer.socket.on('message', (message, isBinary) => {
            if (!isBinary && this._connectedPeers.get(peer.id) === peer) this._onMessage(peer, message);
        });
        peer.socket.on('close', () => this._disconnect(peer));
        peer.socket.onerror = e => console.error(e);

        this._keepAlive(peer);

        this._send(peer, {
            type: 'ws-config',
            wsConfig: {
                rtcConfig: { iceServers: [] },
                wsFallback: false
            }
        });

        // send displayName
        this._send(peer, {
            type: 'display-name',
            displayName: peer.name.displayName,
            deviceName: peer.name.deviceName,
            peerId: peer.id,
            peerIdHash: hasher.hashCodeSalted(peer.id)
        });
    }

    _onMessage(sender, message) {
        // Try to parse message
        try {
            message = JSON.parse(message);
        } catch (e) {
            console.warn("WS: Received JSON is malformed");
            return;
        }

        if (!message || typeof message !== 'object') return;

        switch (message.type) {
            case 'disconnect':
                this._onDisconnect(sender);
                break;
            case 'pong':
                this._setKeepAliveTimerToNow(sender);
                break;
            case 'join-ip-room':
                this._joinIpRoom(sender);
                break;
            case 'create-public-room':
                this._onCreatePublicRoom(sender, message);
                break;
            case 'join-public-room':
                this._onJoinPublicRoom(sender, message);
                break;
            case 'leave-public-room':
                this._onLeavePublicRoom(sender);
                break;
            case 'signal':
                this._forwardSignal(sender, message);
                break;
        }
    }

    _forwardSignal(sender, message) {
        const { to, roomType, roomId, sdp, ice } = message;
        if (typeof to !== 'string' || !Peer.isValidUuid(to) || to === sender.id) return;
        if (roomType !== 'ip' && roomType !== 'public-id') return;
        if (roomType === 'public-id' && (!sender.publicRoomId || sender.publicRoomId !== roomId)) return;

        const roomKey = roomType === 'ip' ? sender.ip : roomId;
        const room = this._rooms[roomKey];
        if (room?.[sender.id] !== sender || !room[to]) return;

        const signal = {
            type: 'signal',
            roomType,
            roomId: roomKey,
            sender: { id: sender.id, rtcSupported: sender.rtcSupported }
        };
        if (sdp && !ice && ['offer', 'answer'].includes(sdp.type) &&
            typeof sdp.sdp === 'string' && sdp.sdp.length <= 12000) {
            signal.sdp = { type: sdp.type, sdp: sdp.sdp };
        } else if (ice && !sdp && typeof ice.candidate === 'string' &&
            ice.candidate.length <= 1024 && /\btyp host\b/.test(ice.candidate)) {
            signal.ice = {
                candidate: ice.candidate,
                sdpMid: typeof ice.sdpMid === 'string' ? ice.sdpMid.slice(0, 32) : null,
                sdpMLineIndex: Number.isInteger(ice.sdpMLineIndex) ? ice.sdpMLineIndex : null,
                usernameFragment: typeof ice.usernameFragment === 'string' ? ice.usernameFragment.slice(0, 256) : null
            };
        } else {
            return;
        }

        const now = Date.now();
        if (now >= sender.signalWindowEnd) {
            sender.signalWindowEnd = now + SIGNAL_WINDOW_MS;
            sender.signalBytes = 0;
        }
        const bytes = Buffer.byteLength(JSON.stringify(signal));
        if (sender.signalBytes + bytes > MAX_SIGNAL_BYTES_PER_WINDOW) return;
        sender.signalBytes += bytes;
        this._send(room[to], signal);
    }

    _onDisconnect(sender) {
        this._disconnect(sender);
    }

    _disconnect(sender) {
        if (this._connectedPeers.get(sender.id) !== sender) return;
        this._connectedPeers.delete(sender.id);

        this._cancelKeepAlive(sender);
        delete this._keepAliveTimers[sender.id];

        this._leaveIpRoom(sender, true);
        this._leavePublicRoom(sender, { disconnect: true, keepRoom: true });

        sender.socket.terminate();
    }

    _onCreatePublicRoom(sender, message) {
        if (sender.rateLimitReached()) {
            this._send(sender, { type: 'join-key-rate-limit' });
            return;
        }

        const { maxMembers = MAX_PUBLIC_ROOM_MEMBERS } = message;
        if (!isPublicRoomCapacityValid(maxMembers)) {
            this._send(sender, { type: 'public-room-capacity-invalid' });
            return;
        }

        let publicRoomId;
        do {
            publicRoomId = randomizer.getRandomString(5, true).toLowerCase();
        } while (this._rooms[publicRoomId] || this._publicRooms.has(publicRoomId));

        const roomSettings = { maxMembers, expiresAt: Date.now() + PUBLIC_ROOM_TTL_MS };
        roomSettings.expiryTimer = setTimeout(() => this._expirePublicRoom(publicRoomId, roomSettings), PUBLIC_ROOM_TTL_MS).unref();
        this._publicRooms.set(publicRoomId, roomSettings);

        this._send(sender, {
            type: 'public-room-created',
            roomId: publicRoomId,
            maxMembers: maxMembers
        });

        this._joinPublicRoom(sender, publicRoomId);
    }

    _onJoinPublicRoom(sender, message) {
        if (sender.rateLimitReached()) {
            this._send(sender, { type: 'join-key-rate-limit' });
            return;
        }

        const { publicRoomId } = message;
        const roomSettings = this._publicRooms.get(publicRoomId);
        if (!roomSettings || Date.now() >= roomSettings.expiresAt) {
            this._send(sender, { type: 'public-room-id-invalid', publicRoomId: publicRoomId });
            return;
        }

        const room = this._rooms[publicRoomId];
        if (room && !room[sender.id] && Object.keys(room).length >= roomSettings.maxMembers) {
            this._send(sender, { type: 'public-room-full' });
            return;
        }

        this._joinPublicRoom(sender, publicRoomId);
    }

    _expirePublicRoom(roomId, roomSettings) {
        if (this._publicRooms.get(roomId) !== roomSettings) return;

        const members = Object.values(this._rooms[roomId] ?? {});
        this._publicRooms.delete(roomId);
        delete this._rooms[roomId];

        for (const member of members) {
            member.publicRoomId = null;
            this._send(member, { type: 'public-room-expired', roomId });
        }
    }

    _onLeavePublicRoom(sender) {
        this._leavePublicRoom(sender, { disconnect: true });
        this._send(sender, { type: 'public-room-left' });
    }

    _joinIpRoom(peer) {
        this._joinRoom(peer, 'ip', peer.ip);
    }

    _joinPublicRoom(peer, publicRoomId) {
        // prevent joining of 2 public rooms simultaneously
        if (peer.publicRoomId !== publicRoomId) this._leavePublicRoom(peer);

        this._joinRoom(peer, 'public-id', publicRoomId);

        peer.publicRoomId = publicRoomId;
    }

    _joinRoom(peer, roomType, roomId) {
        // roomType: 'ip' or 'public-id'
        if (this._rooms[roomId] && this._rooms[roomId][peer.id]) {
            // ensures that otherPeers never receive `peer-left` after `peer-joined` on reconnect.
            this._leaveRoom(peer, roomType, roomId);
        }

        // if room doesn't exist, create it
        if (!this._rooms[roomId]) {
            this._rooms[roomId] = {};
        }

        this._notifyPeers(peer, roomType, roomId);

        // add peer to room
        this._rooms[roomId][peer.id] = peer;
    }


    _leaveIpRoom(peer, disconnect = false) {
        this._leaveRoom(peer, 'ip', peer.ip, disconnect);
    }

    _leavePublicRoom(peer, { disconnect = false, keepRoom = false } = {}) {
        const roomId = peer.publicRoomId;
        if (!roomId) return;

        if (this._rooms[roomId]?.[peer.id] === peer) {
            this._leaveRoom(peer, 'public-id', roomId, disconnect);
            // A refreshed browser must be able to rejoin until the original expiry.
            if (!keepRoom && !this._rooms[roomId]) {
                clearTimeout(this._publicRooms.get(roomId)?.expiryTimer);
                this._publicRooms.delete(roomId);
            }
        }

        peer.publicRoomId = null;
    }

    _leaveRoom(peer, roomType, roomId, disconnect = false) {
        if (!this._rooms[roomId] || !this._rooms[roomId][peer.id]) return;

        // remove peer from room
        delete this._rooms[roomId][peer.id];

        // delete room if empty and abort
        if (!Object.keys(this._rooms[roomId]).length) {
            delete this._rooms[roomId];
            return;
        }

        // notify all other peers that remain in room that peer left
        for (const otherPeerId in this._rooms[roomId]) {
            const otherPeer = this._rooms[roomId][otherPeerId];

            let msg = {
                type: 'peer-left',
                peerId: peer.id,
                roomType: roomType,
                roomId: roomId,
                disconnect: disconnect
            };

            this._send(otherPeer, msg);
        }
    }

    _notifyPeers(peer, roomType, roomId) {
        if (!this._rooms[roomId]) return;

        // notify all other peers that peer joined
        for (const otherPeerId in this._rooms[roomId]) {
            if (otherPeerId === peer.id) continue;
            const otherPeer = this._rooms[roomId][otherPeerId];

            let msg = {
                type: 'peer-joined',
                peer: peer.getInfo(),
                roomType: roomType,
                roomId: roomId
            };

            this._send(otherPeer, msg);
        }

        // notify peer about peers already in the room
        const otherPeers = [];
        for (const otherPeerId in this._rooms[roomId]) {
            if (otherPeerId === peer.id) continue;
            otherPeers.push(this._rooms[roomId][otherPeerId].getInfo());
        }

        let msg = {
            type: 'peers',
            peers: otherPeers,
            roomType: roomType,
            roomId: roomId
        };
        if (roomType === 'public-id') {
            msg.maxMembers = this._publicRooms.get(roomId).maxMembers;
            msg.self = peer.getInfo();
        }

        this._send(peer, msg);
    }

    _send(peer, message) {
        if (!peer) return;
        if (this._wss.readyState !== this._wss.OPEN) return;
        message = JSON.stringify(message);
        peer.socket.send(message);
    }

    _keepAlive(peer) {
        this._cancelKeepAlive(peer);
        let timeout = 1000;

        if (!this._keepAliveTimers[peer.id]) {
            this._keepAliveTimers[peer.id] = {
                timer: 0,
                lastBeat: Date.now()
            };
        }

        if (Date.now() - this._keepAliveTimers[peer.id].lastBeat > 5 * timeout) {
            // Disconnect peer if unresponsive for 10s
            this._disconnect(peer);
            return;
        }

        this._send(peer, { type: 'ping' });

        this._keepAliveTimers[peer.id].timer = setTimeout(() => this._keepAlive(peer), timeout);
    }

    _cancelKeepAlive(peer) {
        if (this._keepAliveTimers[peer.id]?.timer) {
            clearTimeout(this._keepAliveTimers[peer.id].timer);
        }
    }

    _setKeepAliveTimerToNow(peer) {
        if (this._keepAliveTimers[peer.id]?.lastBeat) {
            this._keepAliveTimers[peer.id].lastBeat = Date.now();
        }
    }
}

