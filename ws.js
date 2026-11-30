'use strict';
/*
 * Serveur WebSocket minimal (RFC 6455), sans dépendance.
 * Suffisant pour ce jeu : messages texte JSON, ping/pong, fermeture propre, fragments.
 */
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 64 * 1024;

function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(len, 6);
  }
  return Buffer.concat([head, payload]);
}

class WSConn extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.fragOp = 0;
    this.frags = [];
    this.fragLen = 0;
    this.alive = true;
    this.closed = false;
    socket.on('data', (d) => this._onData(d));
    socket.on('close', () => this._finish());
    socket.on('error', () => this._finish());
    socket.setTimeout(0);
  }

  _finish() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  send(text) {
    if (this.closed || !this.socket.writable) return false;
    if (this.socket.writableLength > 4 * 1024 * 1024) return false; // client trop lent
    this.socket.write(frame(0x1, Buffer.from(text, 'utf8')));
    return true;
  }

  ping() {
    if (!this.closed && this.socket.writable) this.socket.write(frame(0x9, Buffer.alloc(0)));
  }

  close(code = 1000) {
    if (this.closed) return;
    try {
      const p = Buffer.alloc(2);
      p.writeUInt16BE(code, 0);
      this.socket.write(frame(0x8, p));
    } catch (_) { /* ignore */ }
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this._finish();
  }

  terminate() {
    this.socket.destroy();
    this._finish();
  }

  _onData(chunk) {
    this.alive = true;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        if (b.readUInt32BE(2) !== 0) return this.close(1009);
        len = b.readUInt32BE(6);
        off = 10;
      }
      if (!masked) return this.close(1002);
      if (len > MAX_MESSAGE) return this.close(1009);
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4);
      off += 4;
      const payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) payload[i] = b[off + i] ^ mask[i & 3];
      this.buf = b.subarray(off + len);
      this._frame(fin, op, payload);
      if (this.closed) return;
    }
  }

  _frame(fin, op, payload) {
    switch (op) {
      case 0x8: // close
        this.close(1000);
        return;
      case 0x9: // ping
        if (this.socket.writable) this.socket.write(frame(0xa, payload));
        return;
      case 0xa: // pong
        return;
      case 0x0: // continuation
      case 0x1: // text
      case 0x2: // binary
        if (op !== 0x0) {
          this.fragOp = op;
          this.frags = [];
          this.fragLen = 0;
        } else if (!this.fragOp) {
          return this.close(1002);
        }
        this.frags.push(payload);
        this.fragLen += payload.length;
        if (this.fragLen > MAX_MESSAGE) return this.close(1009);
        if (fin) {
          const msg = Buffer.concat(this.frags);
          const isText = this.fragOp === 0x1;
          this.fragOp = 0;
          this.frags = [];
          this.fragLen = 0;
          if (isText) this.emit('message', msg.toString('utf8'));
        }
        return;
      default:
        this.close(1002);
    }
  }
}

/** À appeler depuis server.on('upgrade'). */
function upgrade(req, socket, onConnection) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.destroy();
    return;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  socket.setNoDelay(true);
  onConnection(new WSConn(socket), req);
}

/** Ping périodique : coupe les connexions mortes et garde les proxys éveillés. */
function keepAlive(getConns, intervalMs = 25000) {
  const t = setInterval(() => {
    for (const c of getConns()) {
      if (!c.alive) { c.terminate(); continue; }
      c.alive = false;
      c.ping();
    }
  }, intervalMs);
  t.unref();
  return t;
}

module.exports = { upgrade, keepAlive, WSConn };
