import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const clientCode = readFileSync(new URL('../public/scripts/network.js', import.meta.url), 'utf8');

class TestRTCPeerConnection {
    createDataChannel() {
        return { readyState: 'connecting' };
    }

    async createOffer() {
        return { type: 'offer', sdp: 'test' };
    }

    async setLocalDescription(description) {
        this.localDescription = description;
    }
}

test('signaling reconnect replaces an unfinished answerer and keeps an open channel', async () => {
    const events = new EventEmitter();
    const PeersManager = runInNewContext(`${clientCode}\nPeersManager;`, {
        Events: {
            on: (type, handler) => events.on(type, handler),
            fire: (type, detail) => events.emit(type, { detail })
        },
        BrowserTabsConnector: { peerIsSameBrowser: () => false },
        RTCPeerConnection: TestRTCPeerConnection,
        window: { isRtcSupported: true },
        clearTimeout,
        setTimeout,
        console
    });
    const messages = [];
    const manager = new PeersManager({ send: message => messages.push(message) });
    const room = { roomType: 'public-id', roomId: 'abcde' };
    const peer = { id: 'other-device', rtcSupported: true };
    const fire = (type, detail) => events.emit(type, { detail });

    fire('ws-config', { wsFallback: false, rtcConfig: {} });
    fire('peer-joined', { ...room, peer });
    const waiting = manager.peers[peer.id];
    assert.ok(waiting);
    assert.equal(messages.length, 0);

    fire('ws-connected');
    fire('peers', { ...room, peers: [peer] });
    await new Promise(resolve => setImmediate(resolve));
    assert.notEqual(manager.peers[peer.id], waiting);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].sdp.type, 'offer');
    assert.equal(messages[0].to, peer.id);

    const active = manager.peers[peer.id];
    active._channel.readyState = 'open';
    fire('ws-connected');
    assert.equal(manager.peers[peer.id], active);
});
