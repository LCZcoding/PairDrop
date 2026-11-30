import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import PairDropWsServer from '../server/ws-server.js';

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
    const signaling = new PairDropWsServer(server, { rtcConfig: {}, wsFallback: false });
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
