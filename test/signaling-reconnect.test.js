import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const clientCode = readFileSync(new URL('../public/scripts/network.js', import.meta.url), 'utf8');

test('an explicitly provided private IPv4 address can back up an mDNS host candidate', () => {
    const withLanIPv4 = runInNewContext(`${clientCode}\nwithLanIPv4;`);
    const original = 'candidate:6 1 udp 2122260223 device.local 42310 typ host generation 0';
    assert.equal(withLanIPv4(original, '192.168.43.2'), 'candidate:L6 1 udp 2122260223 192.168.43.2 42310 typ host generation 0');
    assert.equal(withLanIPv4(original, '203.0.113.1'), null);
    assert.equal(withLanIPv4(original, '192.168.43.999'), null);
    assert.equal(withLanIPv4(original.replace('typ host', 'typ relay'), '192.168.43.2'), null);
});

test('disconnect before a peer is registered preserves other tabs', async () => {
    const tabCode = readFileSync(new URL('../public/scripts/browser-tabs-connector.js', import.meta.url), 'utf8');
    let stored = null;
    const BrowserTabsConnector = runInNewContext(`${tabCode}\nBrowserTabsConnector;`, {
        localStorage: {
            getItem: () => stored,
            setItem: (_key, value) => { stored = value; }
        }
    });

    assert.equal(await BrowserTabsConnector.removePeerIdFromLocalStorage('unregistered'), false);
    assert.equal(stored, null);

    stored = JSON.stringify(['other-tab', 'active-tab']);
    assert.equal(await BrowserTabsConnector.removePeerIdFromLocalStorage(null), false);
    assert.equal(await BrowserTabsConnector.removePeerIdFromLocalStorage('unregistered'), false);
    assert.deepEqual(JSON.parse(stored), ['other-tab', 'active-tab']);

    assert.equal(await BrowserTabsConnector.removePeerIdFromLocalStorage('active-tab'), 'active-tab');
    assert.deepEqual(JSON.parse(stored), ['other-tab']);
});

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

function createManager() {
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
    return { manager, messages, fire: (type, detail) => events.emit(type, { detail }) };
}

test('signaling reconnect replaces an unfinished answerer and keeps an open channel', async () => {
    const { manager, messages, fire } = createManager();
    const room = { roomType: 'public-id', roomId: 'abcde' };
    const peer = { id: 'other-device', rtcSupported: true };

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

test('joining a room restarts stalled LAN signaling over the shared room', async () => {
    const { manager, messages, fire } = createManager();
    const lan = { roomType: 'ip', roomId: 'lan' };
    const room = { roomType: 'public-id', roomId: 'abcde' };
    const peer = { id: 'other-device', rtcSupported: true };

    fire('peer-joined', { ...lan, peer });
    const waiting = manager.peers[peer.id];
    assert.equal(messages.length, 0);

    fire('peers', { ...room, peers: [peer] });
    await new Promise(resolve => setImmediate(resolve));
    const active = manager.peers[peer.id];
    assert.notEqual(active, waiting);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].roomType, room.roomType);
    assert.equal(messages[0].roomId, room.roomId);
    assert.equal(messages[0].sdp.type, 'offer');
    assert.equal(active._roomIds.ip, lan.roomId);

    let incoming = 0;
    active.onServerMessage = () => incoming++;
    fire('signal', { ...lan, sender: peer });
    fire('signal', { ...room, sender: peer });
    assert.equal(incoming, 1);

    active._channel.readyState = 'open';
    fire('peer-left', { ...room, peerId: peer.id, disconnect: false });
    assert.equal(manager.peers[peer.id], active);
    assert.equal(active._roomIds['public-id'], undefined);
});
