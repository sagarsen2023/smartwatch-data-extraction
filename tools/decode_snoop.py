"""Decode a watch capture: btsnoop HCI log (or an Android bug report zip containing one).

Finds the RFCOMM channel carrying the watch's RPC protocol (fc-framed, CRC-16/MODBUS, see
src/watch/protocol.ts) and prints every request/response with JSON/UBJSON bodies decoded.

    python tools/decode_snoop.py bugreport-....zip
    python tools/decode_snoop.py btsnoop_hci.log --all      # also list non-RPC traffic
"""
import datetime
import io
import json
import struct
import sys
import zipfile

BTSNOOP_EPOCH = 0x00DCDDB30F2F8000  # µs from year 0 to 1970


def load(path):
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if n.endswith("btsnoop_hci.log")]
            if not names:
                sys.exit("no btsnoop_hci.log in the zip — enable 'Bluetooth HCI snoop log' and retake the bug report")
            print(f"# using {names[0]}")
            return z.read(names[0])
    return open(path, "rb").read()


def records(blob):
    f = io.BytesIO(blob)
    if f.read(16)[:8] != b"btsnoop\0":
        sys.exit("not a btsnoop file")
    while True:
        h = f.read(24)
        if len(h) < 24:
            return
        _, ilen, flags, _, t = struct.unpack(">IIIIq", h)
        yield t, flags, f.read(ilen)


def rfcomm_streams(blob):
    """Yields (time, dir, addr, dlci, payload) for RFCOMM UIH data. dir '->' = phone to remote."""
    conns, chans, pending, frag = {}, {}, {}, {}
    for t, flags, data in records(blob):
        d = "<-" if flags & 1 else "->"
        typ, p = data[0], data[1:]
        if typ == 4 and p[0] == 0x03 and p[2] == 0:
            conns[struct.unpack("<H", p[3:5])[0] & 0xFFF] = ":".join(f"{x:02x}" for x in reversed(p[5:11]))
            continue
        if typ != 2:
            continue
        hf, alen = struct.unpack("<HH", p[:4])
        handle, pb = hf & 0xFFF, (hf >> 12) & 3
        key = (handle, d)
        if pb in (0, 2):
            frag[key] = bytearray(p[4:4 + alen])
        elif key in frag:
            frag[key] += p[4:4 + alen]
        else:
            continue
        buf = frag[key]
        if len(buf) < 4 or len(buf) < 4 + struct.unpack("<H", buf[:2])[0]:
            continue
        del frag[key]
        ln, cid = struct.unpack("<HH", buf[:4])
        body = bytes(buf[4:4 + ln])
        if cid == 1:  # L2CAP signalling: remember which channels are RFCOMM (PSM 3)
            i = 0
            while i + 4 <= len(body):
                code, ident, clen = body[i], body[i + 1], struct.unpack("<H", body[i + 2:i + 4])[0]
                c = body[i + 4:i + 4 + clen]
                if code == 0x02:
                    psm, scid = struct.unpack("<HH", c[:4])
                    pending[(handle, ident)] = psm
                    chans[(handle, scid)] = psm
                elif code == 0x03:
                    dcid, scid, res = struct.unpack("<HHH", c[:6])
                    if res == 0 and (handle, ident) in pending:
                        chans[(handle, dcid)] = chans[(handle, scid)] = pending[(handle, ident)]
                i += 4 + clen
            continue
        if chans.get((handle, cid)) != 3 or len(body) < 4:
            continue
        addr, ctrl = body[0], body[1]
        if ctrl & 0xEF != 0xEF:
            continue  # only UIH carries data
        if body[2] & 1:
            plen, off = body[2] >> 1, 3
        else:
            plen, off = (body[2] >> 1) | (body[3] << 7), 4
        if ctrl & 0x10 and addr >> 2:
            off += 1  # credit byte
        payload = body[off:off + plen]
        if payload:
            yield t, d, conns.get(handle, "?"), addr >> 2, payload


def crc16_modbus(b):
    crc = 0xFFFF
    for x in b:
        crc ^= x
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


def frames(stream):
    buf = bytearray()
    for t, chunk in stream:
        buf += chunk
        while buf:
            if buf[0] != 0xFC:
                nxt = buf.find(0xFC)
                del buf[: nxt if nxt >= 0 else len(buf)]
                continue
            if len(buf) < 3:
                break
            n = (buf[1] << 8) | buf[2]
            if n < 13:
                del buf[0]
                continue
            if len(buf) < n:
                break
            f = bytes(buf[:n])
            if f[-1] == 0xCF and crc16_modbus(f[1:-3]) == int.from_bytes(f[-3:-1], "big"):
                yield t, f
                del buf[:n]
            else:
                del buf[0]


def ubjson(b, i=0):
    def num(m, i):
        fmt = {0x55: ">B", 0x69: ">b", 0x49: ">h", 0x6C: ">i", 0x4C: ">q", 0x64: ">f", 0x44: ">d"}[m]
        return struct.unpack_from(fmt, b, i)[0], i + struct.calcsize(fmt)

    def strn(i):
        n, i = num(b[i], i + 1)
        return b[i:i + n].decode("utf-8", "replace"), i + n

    def val(m, i):
        if m in (0x7B, 0x5B):
            typ, cnt = None, None
            if b[i] == 0x24:
                typ, i = b[i + 1], i + 2
            if b[i] == 0x23:
                cnt, i = num(b[i + 1], i + 2)
            if m == 0x5B and typ == 0x55 and cnt is not None:
                return bytes(b[i:i + cnt]), i + cnt
            out = {} if m == 0x7B else []
            end = 0x7D if m == 0x7B else 0x5D
            k = 0
            while (cnt is None and b[i] != end) or (cnt is not None and k < cnt):
                if m == 0x7B:
                    key, i = strn(i)
                v, i = val(typ if typ is not None else b[i], i if typ is not None else i + 1)
                if m == 0x7B:
                    out[key] = v
                else:
                    out.append(v)
                k += 1
            return out, (i + 1 if cnt is None else i)
        if m == 0x53:
            return strn(i)
        if m in (0x54, 0x46, 0x5A):
            return {0x54: True, 0x46: False, 0x5A: None}[m], i
        return num(m, i)

    v, end = val(b[i], i + 1)
    if end != len(b):
        raise ValueError("trailing bytes")
    return v


def inner_message(msg):
    try:
        v = ubjson(msg) if msg[:1] == b"S" else msg.decode()
        return json.loads(v) if isinstance(v, str) else v
    except Exception:
        return msg.hex(" ")


def describe(body):
    if not body:
        return ""
    if body[:1] in (b"{", b"["):
        try:
            v = ubjson(body)
            content = isinstance(v, dict) and v.get("body", {}).get("content")
            if isinstance(content, dict) and isinstance(content.get("msg"), bytes):
                content = dict(content, msg=inner_message(content["msg"]))
                v = dict(v, body=dict(v["body"], content=content))
            return json.dumps(v, ensure_ascii=False, default=lambda x: x.hex(" "))
        except Exception:
            pass
    try:
        text = body.decode()
        if text.isprintable():
            return text
    except UnicodeDecodeError:
        pass
    return body.hex(" ")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    blob = load(sys.argv[1])
    show_all = "--all" in sys.argv
    by_channel = {}
    for t, d, addr, dlci, payload in rfcomm_streams(blob):
        by_channel.setdefault((addr, dlci), []).append((t, d, payload))
    for (addr, dlci), items in sorted(by_channel.items()):
        streams = {"->": [(t, p) for t, dd, p in items if dd == "->"], "<-": [(t, p) for t, dd, p in items if dd == "<-"]}
        decoded = [(t, "->", f) for t, f in frames(streams["->"])] + [(t, "<-", f) for t, f in frames(streams["<-"])]
        if not decoded:
            if show_all:
                print(f"\n## {addr} RFCOMM dlci {dlci}: {len(items)} packets, not RPC")
                for t, d, p in items[:40]:
                    print(f"  {d} {p[:80]!r}")
            continue
        print(f"\n## {addr} RFCOMM dlci {dlci}: {len(decoded)} RPC frames")
        for t, d, f in sorted(decoded):
            when = datetime.datetime.fromtimestamp((t - BTSNOOP_EPOCH) / 1e6, datetime.timezone.utc).strftime("%H:%M:%S.%f")[:-3]
            who = "PHONE>WATCH" if d == "->" else "WATCH>PHONE"
            body = f[10:-3]
            if f[9] == 0x10:
                nul = body.index(0)
                print(f"{when} {who} req#{f[8]:02x} {body[:nul].decode()} {describe(body[nul + 2:])}")
            else:
                print(f"{when} {who} rsp#{f[8]:02x} {describe(body)}")


if __name__ == "__main__":
    main()
