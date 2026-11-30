import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import PairDropWsServer from '../server/ws-server.js';

test('rooms forward bounded WebRTC signaling without accepting file relay messages', () => {
    const sender = {
        id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        publicRoomId: 'abcde',
        rtcSupported: true,
        signalWindowEnd: 0,
        signalBytes: 0
    };
    const recipient = { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' };
    const server = Object.create(PairDropWsServer.prototype);
    const forwarded = [];
    server._rooms = { abcde: { [sender.id]: sender, [recipient.id]: recipient } };
    server._send = (peer, message) => forwarded.push({ peer, message });

    const destination = { to: recipient.id, roomType: 'public-id', roomId: 'abcde' };
    const send = message => server._onMessage(sender, JSON.stringify({ ...destination, ...message }));
    send({ type: 'ws-chunk', chunk: 'file content' });
    send({ type: 'request', header: [] });
    send({ type: 'text', text: 'file content' });
    send({ type: 'pair-device-initiate' });
    send({ type: 'public-room-chat-send', text: 'room message' });
    send({ type: 'signal', ice: { candidate: 'candidate:1 1 udp 1 192.0.2.5 5000 typ relay' } });
    send({ type: 'signal', roomId: 'wrong', sdp: { type: 'offer', sdp: 'v=0' } });
    assert.deepEqual(forwarded, []);

    send({ type: 'signal', sdp: { type: 'offer', sdp: 'v=0' }, unrelated: 'discarded' });
    assert.deepEqual(forwarded, [{
        peer: recipient,
        message: { type: 'signal', roomType: 'public-id', roomId: 'abcde', sender: { id: sender.id, rtcSupported: true }, sdp: { type: 'offer', sdp: 'v=0' } }
    }]);

    sender.signalBytes = 64 * 1024;
    send({ type: 'signal', sdp: { type: 'answer', sdp: 'v=0' } });
    assert.equal(forwarded.length, 1);
});

async function connect(server, identity = {}) {
    const { port } = server.address();
    const url = new URL(`ws://127.0.0.1:${port}/server?webrtc_supported=true`);
    if (identity.peerId) {
        url.searchParams.set('peer_id', identity.peerId);
        url.searchParams.set('peer_id_hash', identity.peerIdHash);
    }
    const socket = new WebSocket(url);
    const messages = [];
    socket.on('message', bytes => {
        const message = JSON.parse(bytes);
        if (message.type === 'ping') {
            socket.send(JSON.stringify({ type: 'pong' }));
        } else {
            messages.push(message);
        }
    });
    await once(socket, 'open');

    return {
        send: message => socket.send(JSON.stringify(message)),
        async next(type) {
            const expires = Date.now() + 3000;
            while (Date.now() < expires) {
                const index = messages.findIndex(message => message.type === type);
                if (index >= 0) return messages.splice(index, 1)[0];
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            assert.fail(`Did not receive ${type}`);
        },
        async close() {
            const closed = once(socket, 'close');
            socket.close();
            await closed;
        }
    };
}

test('a solo public room survives reconnect with its original capacity and expiry', async t => {
    const server = createServer();
    const signaling = new PairDropWsServer(server, {});
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
        for (const socket of signaling._wss.clients) socket.terminate();
        await Promise.all([
            new Promise(resolve => signaling._wss.close(resolve)),
            new Promise(resolve => server.close(resolve))
        ]);
    });

    const creator = await connect(server);
    const identity = await creator.next('display-name');
    creator.send({ type: 'create-public-room', maxMembers: 2 });
    const { roomId } = await creator.next('public-room-created');
    await creator.next('peers');
    const { expiresAt } = signaling._publicRooms.get(roomId);
    await creator.close();

    const reconnected = await connect(server, identity);
    reconnected.send({ type: 'join-public-room', publicRoomId: roomId });
    const restored = await reconnected.next('peers');
    assert.equal(restored.roomId, roomId);
    assert.equal(restored.maxMembers, 2);
    assert.equal(restored.self.id, identity.peerId);
    assert.deepEqual(restored.peers, []);
    assert.equal(signaling._publicRooms.get(roomId).expiresAt, expiresAt);

    const guest = await connect(server);
    guest.send({ type: 'join-public-room', publicRoomId: roomId });
    assert.equal((await guest.next('peers')).peers.length, 1);
    const overflow = await connect(server);
    overflow.send({ type: 'join-public-room', publicRoomId: roomId });
    await overflow.next('public-room-full');

    guest.send({ type: 'leave-public-room' });
    await guest.next('public-room-left');
    reconnected.send({ type: 'leave-public-room' });
    await reconnected.next('public-room-left');
    overflow.send({ type: 'join-public-room', publicRoomId: roomId });
    await overflow.next('public-room-id-invalid');
});
