import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Share } from 'react-native';

import { base64ToBytes, bytesToBase64, bytesToHex } from '@/ble/codec';
import {
  FrameReader,
  KIND_REQUEST,
  KIND_RESPONSE,
  LINK_VERSION,
  NODE_PHONE,
  NODE_WATCH,
  buildAppMessage,
  decodeFfiResult,
  decodePayload,
  encodeFrame,
  ffiArgs,
  innerFields,
  int32Le,
  intentLabel,
  jsonArgs,
  parseAppMessage,
  payloadToJson,
  requestBody,
  type AppMessage,
  type Frame,
} from '@/watch/protocol';

import SystemBluetooth from '../../modules/system-bluetooth';

// A development build made before the SPP functions were added still has the module, just without them.
const Spp = typeof SystemBluetooth?.sppConnectAsync === 'function' ? SystemBluetooth : null;
const NO_SPP = 'This build has no Classic Bluetooth serial support yet — rebuild the development build (Android only)';

export type LinkStatus = 'idle' | 'connecting' | 'handshaking' | 'connected' | 'disconnected';

export interface FeedEntry {
  id: number;
  at: number;
  /** in = watch -> phone, out = phone -> watch, local = something this app noted. */
  dir: 'in' | 'out' | 'local';
  kind: 'request' | 'response' | 'intent' | 'info' | 'error';
  title: string;
  detail?: unknown;
  hex?: string;
}

export interface IntentStat {
  key: string;
  from: string;
  intent: number | null;
  label: string;
  count: number;
  lastAt: number;
  lastData: unknown;
}

export interface WatchInfo {
  serial?: string;
  address?: string;
  color?: string;
  product?: string;
  brand?: string;
  firmware?: string;
  udbdVersion?: string;
  mtu?: string;
  battery?: { level: number; charging: boolean; at: number };
}

export interface ConnectOptions {
  /** Reuse the existing pairing (the watch is bonded to the phone). */
  secure: boolean;
  /** Fixed RFCOMM channel; null = look up the SPP service via SDP. */
  channel: number | null;
}

/** NoiseFit's acknowledgement for a msg_send_ubjson request from the watch. */
const MSG_ACK = new Uint8Array([0xcd]);
const REQUEST_TIMEOUT_MS = 6000;
const VISIBLE_FEED = 300;
const KEPT_FEED = 5000;
const FLUSH_MS = 250;
const KEEP_AWAKE_TAG = 'watch-link';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Talks to the watch over its Classic Bluetooth serial channel, acting as the phone side NoiseFit
 * normally plays: handshake, answering the watch's requests, and decoding every app message it sends.
 */
export function useWatchLink() {
  const [status, setStatus] = useState<LinkStatus>('idle');
  const [address, setAddress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [paused, setPausedState] = useState(false);
  const [intents, setIntents] = useState<Record<string, IntentStat>>({});
  const [info, setInfo] = useState<WatchInfo>({});
  const [counters, setCounters] = useState({ framesIn: 0, framesOut: 0, bytesIn: 0, droppedBytes: 0 });

  const reader = useRef(new FrameReader());
  const seq = useRef(0);
  const rid = useRef(0);
  const taskId = useRef(1);
  const entryId = useRef(0);
  const pending = useRef(new Map<number, { method: string; resolve: (f: Frame) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>());
  const partial = useRef(new Map<string, Uint8Array>());
  const buffered = useRef<FeedEntry[]>([]);
  const kept = useRef<FeedEntry[]>([]);
  const pausedRef = useRef(false);
  const addressRef = useRef<string | null>(null);

  const log = useCallback((entry: Omit<FeedEntry, 'id' | 'at'>) => {
    const full = { ...entry, id: ++entryId.current, at: Date.now() };
    buffered.current.push(full);
    kept.current.push(full);
    if (kept.current.length > KEPT_FEED) kept.current.splice(0, kept.current.length - KEPT_FEED);
  }, []);

  // Frames can arrive in bursts; apply feed updates on a timer instead of re-rendering per frame.
  useEffect(() => {
    const timer = setInterval(() => {
      if (pausedRef.current || buffered.current.length === 0) return;
      const batch = buffered.current.reverse();
      buffered.current = [];
      setFeed((prev) => batch.concat(prev).slice(0, VISIBLE_FEED));
    }, FLUSH_MS);
    return () => clearInterval(timer);
  }, []);

  const setPaused = useCallback((value: boolean) => {
    pausedRef.current = value;
    setPausedState(value);
  }, []);

  const writeFrame = useCallback(async (frame: Uint8Array) => {
    if (!Spp) throw new Error(NO_SPP);
    await Spp.sppWriteAsync(bytesToBase64(frame));
    setCounters((c) => ({ ...c, framesOut: c.framesOut + 1 }));
  }, []);

  const request = useCallback(
    (method: string, args: Uint8Array, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Frame> => {
      do {
        rid.current = (rid.current + 1) & 0xff;
      } while (pending.current.has(rid.current));
      const id = rid.current;
      const frame = encodeFrame({ seq: seq.current++, src: NODE_PHONE, dst: NODE_WATCH, rid: id, kind: KIND_REQUEST, body: requestBody(method, args) });
      log({ dir: 'out', kind: 'request', title: `${method} #${id}`, detail: payloadToJson(decodePayload(args)), hex: bytesToHex(frame) });
      return new Promise<Frame>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.current.delete(id);
          reject(new Error(`${method}: no response within ${timeoutMs / 1000} s`));
        }, timeoutMs);
        pending.current.set(id, { method, resolve, reject, timer });
        writeFrame(frame).catch((e) => {
          clearTimeout(timer);
          pending.current.delete(id);
          reject(e instanceof Error ? e : new Error(String(e)));
        });
      });
    },
    [log, writeFrame],
  );

  const respond = useCallback(
    (req: Frame, body: Uint8Array) => {
      const frame = encodeFrame({ seq: seq.current++, src: NODE_PHONE, dst: NODE_WATCH, rid: req.rid, kind: KIND_RESPONSE, body });
      writeFrame(frame).catch((e) => log({ dir: 'local', kind: 'error', title: `Reply to ${req.method} failed: ${errorText(e)}` }));
    },
    [log, writeFrame],
  );

  const failPending = useCallback((reason: string) => {
    for (const p of pending.current.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    pending.current.clear();
  }, []);

  const onAppMessage = useCallback(
    (m: AppMessage, frame: Frame) => {
      // Long messages arrive in chunks; `index` counts the bytes delivered so far out of `total`.
      const key = `${m.from}>${m.app}`;
      const acc = partial.current.get(key);
      let msg = m;
      if (acc || m.index < m.total) {
        const joined = new Uint8Array((acc?.length ?? 0) + m.msgBytes.length);
        if (acc) joined.set(acc);
        joined.set(m.msgBytes, acc?.length ?? 0);
        if (m.index < m.total) {
          partial.current.set(key, joined);
          log({ dir: 'in', kind: 'info', title: `${m.from}: chunk ${m.index}/${m.total} bytes`, hex: bytesToHex(frame.raw) });
          return;
        }
        partial.current.delete(key);
        msg = { ...m, ...innerFields(joined), msgBytes: joined };
      }

      const label = intentLabel(msg.intent);
      log({
        dir: 'in',
        kind: 'intent',
        title: `${msg.from} → ${msg.to} · ${msg.intent ?? '—'} ${label}`,
        detail: msg.intent !== null ? { intent: msg.intent, data: msg.data, taskId: msg.taskId } : msg.other,
        hex: bytesToHex(frame.raw),
      });
      const statKey = `${msg.from}|${msg.intent}`;
      setIntents((prev) => ({
        ...prev,
        [statKey]: {
          key: statKey,
          from: msg.from,
          intent: msg.intent,
          label,
          count: (prev[statKey]?.count ?? 0) + 1,
          lastAt: Date.now(),
          lastData: msg.intent !== null ? msg.data : msg.other,
        },
      }));
      const data = msg.data as { battery?: unknown; chargeState?: unknown } | undefined;
      if (msg.intent === 20300 && typeof data?.battery === 'number') {
        const level = data.battery;
        setInfo((i) => ({ ...i, battery: { level, charging: data.chargeState === 1, at: Date.now() } }));
      }
    },
    [log],
  );

  const onFrame = useCallback(
    (f: Frame) => {
      setCounters((c) => ({ ...c, framesIn: c.framesIn + 1 }));
      const hex = bytesToHex(f.raw);
      if (f.kind === KIND_RESPONSE) {
        const p = pending.current.get(f.rid);
        log({ dir: 'in', kind: 'response', title: `↳ ${p?.method ?? 'unmatched response'} #${f.rid}`, detail: payloadToJson(decodePayload(f.payload)), hex });
        if (p) {
          clearTimeout(p.timer);
          pending.current.delete(f.rid);
          p.resolve(f);
        }
        return;
      }
      if (f.kind !== KIND_REQUEST) {
        log({ dir: 'in', kind: 'info', title: `Frame with unknown kind 0x${f.kind.toString(16)}`, hex });
        return;
      }
      const method = f.method ?? '?';
      if (method === 'msg_send_ubjson') {
        respond(f, MSG_ACK);
        const decoded = decodePayload(f.payload);
        const m = decoded.format === 'ubjson' ? parseAppMessage(decoded.value) : null;
        if (m) onAppMessage(m, f);
        else log({ dir: 'in', kind: 'request', title: `${method} (unparsed)`, detail: payloadToJson(decoded), hex });
        return;
      }
      if (method.startsWith('udbd_')) {
        // The watch asks the phone to proxy its network sockets (DNS + UDP to link.rt-thread.org).
        // Not needed for its data, so refuse: empty name lookup, -1 for socket calls.
        respond(f, method === 'udbd_gethostbyname' ? new Uint8Array(0) : int32Le(-1));
        log({ dir: 'in', kind: 'request', title: `${method} (network proxy — refused)`, detail: payloadToJson(decodePayload(f.payload)), hex });
        return;
      }
      // Unknown request: acknowledge the way NoiseFit acks messages, and keep it in the feed for discovery.
      respond(f, MSG_ACK);
      log({ dir: 'in', kind: 'request', title: `${method} (unhandled — acked)`, detail: payloadToJson(decodePayload(f.payload)), hex });
    },
    [log, onAppMessage, respond],
  );

  useEffect(() => {
    if (!Spp) return;
    const dataSub = Spp.addListener('onSppData', ({ data }) => {
      const bytes = base64ToBytes(data);
      const frames = reader.current.push(bytes);
      setCounters((c) => ({ ...c, bytesIn: c.bytesIn + bytes.length, droppedBytes: reader.current.droppedBytes }));
      frames.forEach(onFrame);
    });
    const stateSub = Spp.addListener('onSppState', (e) => {
      if (e.state !== 'disconnected') return;
      failPending('link closed');
      setStatus('disconnected');
      if (e.reason !== 'closed by app') {
        // Seen in practice: NoiseFit's background service reconnects every ~20 s and kicks this link off.
        setError(
          `Link closed: ${e.reason}. If this repeats every ~20 s, NoiseFit is still running in the background and grabbing the watch — force-stop it.`,
        );
      }
      log({ dir: 'local', kind: 'info', title: `Disconnected (${e.reason})` });
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    });
    return () => {
      dataSub.remove();
      stateSub.remove();
    };
  }, [failPending, log, onFrame]);

  const sendIntent = useCallback(
    (app: string, intent: number, data: unknown = {}) =>
      request('msg_recv_ubjson', buildAppMessage(app, { intent, data, taskId: taskId.current++ })),
    [request],
  );

  const callMethod = useCallback((method: string, args: Uint8Array) => request(method, args), [request]);

  const refreshDeviceInfo = useCallback(async () => {
    const env = await request('svc_env_get', jsonArgs({ keys: ['device_product', 'device_brand', 'device_color', 'device_sn', 'device_addr'] }));
    const e = payloadToJson(decodePayload(env.payload)) as Record<string, string> | null;
    if (e && typeof e === 'object') {
      setInfo((i) => ({
        ...i,
        product: e.device_product?.trim() || i.product,
        brand: e.device_brand?.trim() || i.brand,
        color: e.device_color ?? i.color,
        serial: e.device_sn ?? i.serial,
        address: e.device_addr ?? i.address,
      }));
    }
    const sys = await request('svc_systemstorage_get', jsonArgs({ keys: ['systemVersion'] }));
    const s = payloadToJson(decodePayload(sys.payload)) as { systemVersion?: string } | null;
    if (s?.systemVersion) setInfo((i) => ({ ...i, firmware: s.systemVersion }));
  }, [request]);

  const requestBattery = useCallback(() => sendIntent('launcher', 20300, {}), [sendIntent]);

  /** The same opening sequence NoiseFit sends after connecting. */
  const handshake = useCallback(async () => {
    setStatus('handshaking');
    const step = async <T>(label: string, run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (e) {
        log({ dir: 'local', kind: 'error', title: `${label}: ${errorText(e)}` });
        return null;
      }
    };
    await step('link up', () => request('ffi', ffiArgs('_link_up')));
    await step('link up v2', () => request('_link_up2', jsonArgs({ version: LINK_VERSION })));
    for (const [key, field] of [
      ['udbd.ver', 'udbdVersion'],
      ['udbd.mtu', 'mtu'],
    ] as const) {
      const r = await step(key, () => request('ffi', ffiArgs('_dev_info', [key, { out: 32 }])));
      const out = r ? decodeFfiResult(r.payload)?.out : undefined;
      if (out) setInfo((i) => ({ ...i, [field]: out }));
    }
    await step('device info', refreshDeviceInfo);
    await step('battery', requestBattery);
    setStatus((s) => (s === 'handshaking' ? 'connected' : s));
  }, [log, refreshDeviceInfo, request, requestBattery]);

  const connect = useCallback(
    async (target: string, options: ConnectOptions) => {
      if (!Spp) {
        setError(NO_SPP);
        return;
      }
      const mac = target.trim().toUpperCase().replace(/-/g, ':');
      setError(null);
      setStatus('connecting');
      failPending('reconnecting');
      reader.current.reset();
      partial.current.clear();
      log({ dir: 'local', kind: 'info', title: `Connecting to ${mac} (${options.channel !== null ? `RFCOMM channel ${options.channel}` : 'SPP via SDP'}, ${options.secure ? 'secure' : 'insecure'})` });
      try {
        const conn = await Spp.sppConnectAsync(mac, null, options.channel, options.secure);
        addressRef.current = conn.address;
        setAddress(conn.address);
        log({ dir: 'local', kind: 'info', title: `Serial link open to ${conn.name ?? conn.address}` });
        activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
      } catch (e) {
        setStatus('disconnected');
        setError(
          `${errorText(e)}. If NoiseFit is running it holds the watch's data channel — force-stop it and try again.`,
        );
        log({ dir: 'local', kind: 'error', title: `Connect failed: ${errorText(e)}` });
        return;
      }
      await handshake();
    },
    [failPending, handshake, log],
  );

  const disconnect = useCallback(() => {
    Spp?.sppDisconnect();
  }, []);

  const clearFeed = useCallback(() => {
    buffered.current = [];
    kept.current = [];
    setFeed([]);
    setIntents({});
  }, []);

  const exportSession = useCallback(async () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      address: addressRef.current,
      info,
      intents: Object.values(intents),
      feed: kept.current,
    };
    await Share.share({ title: 'Watch link session', message: JSON.stringify(payload, null, 2) });
  }, [info, intents]);

  return {
    available: Spp !== null,
    status,
    address,
    error,
    feed,
    paused,
    intents,
    info,
    counters,
    connect,
    disconnect,
    handshake,
    refreshDeviceInfo,
    requestBattery,
    sendIntent,
    callMethod,
    setPaused,
    clearFeed,
    exportSession,
  };
}

export type UseWatchLink = ReturnType<typeof useWatchLink>;
