// src/audiosocket/audiosocketServer.ts
import net from 'node:net';
import {
  AudioSocketCallbacks,
  AudioSocketConfig,
  AudioSocketMessageType,
  AudioSocketSession,
} from './audiosocket.type';

const FRAME_SIZE_8KHZ_20MS = 320;

export class AudioSocketServer {
  private server: net.Server | null = null;
  private sessions = new Map<string, AudioSocketSession>();

  constructor(
    private config: AudioSocketConfig,
    private callbacks: AudioSocketCallbacks = {}
  ) {}

  public start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = net.createServer((socket) => {
        socket.setNoDelay(true);
        this.handleConnection(socket);
      });

      this.server.on('error', (err) => {
        console.error('[AudioSocket] Server error:', err.message);
        reject(err);
      });

      this.server.listen(this.config.port, this.config.host, () => {
        console.log(`[AudioSocket] Server listening on ${this.config.host}:${this.config.port}`);
        resolve();
      });
    });
  }

  public sendAudio(session: AudioSocketSession, chunk: Buffer): void {
    if (session.socket.destroyed || !session.socket.writable) return;

    for (let offset = 0; offset < chunk.length; offset += FRAME_SIZE_8KHZ_20MS) {
      const sub = chunk.subarray(offset, offset + FRAME_SIZE_8KHZ_20MS);
      const frame = Buffer.allocUnsafe(3 + sub.length);
      frame.writeUInt8(AudioSocketMessageType.AUDIO, 0);
      frame.writeUInt16BE(sub.length, 1);
      sub.copy(frame, 3);
      session.socket.write(frame);
    }
  }

  public closeSocket(session: AudioSocketSession): void {
    if (session.socket.destroyed) return;
    session.socket.end();
    session.socket.destroy();
  }

  public stop(): Promise<void> {
    return new Promise((resolve) => {
      for (const session of this.sessions.values()) this.closeSocket(session);
      this.sessions.clear();
      if (this.server) {
        this.server.close(() => resolve());
      } else {
        resolve();
      }
    });
  }

  private handleConnection(socket: net.Socket): void {
    let buffer = Buffer.alloc(0);
    const session: AudioSocketSession = {
      id: `pending-${Date.now()}`,
      taskId: 0,
      socket,
      createdAt: new Date(),
    };

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length >= 3) {
        const type = buffer.readUInt8(0);
        const len = buffer.readUInt16BE(1);
        if (buffer.length < 3 + len) break;

        const payload = buffer.subarray(3, 3 + len);
        buffer = buffer.subarray(3 + len);
        this.processFrame(session, type, payload);
      }
    });

    socket.on('error', () => { /* ignore socket reset */ });

    socket.on('close', () => {
      this.sessions.delete(session.id);
      this.callbacks.onSessionEnd?.(session, 'Socket closed');
    });
  }

  private processFrame(session: AudioSocketSession, type: number, payload: Buffer): void {
    switch (type) {
      case AudioSocketMessageType.UUID:
        session.id = this.formatUuid(payload);
        if (payload.length >= 16) {
          session.taskId = parseInt(payload.subarray(10).toString('hex'), 16);
        }
        this.sessions.set(session.id, session);
        this.callbacks.onSessionStart?.(session);
        break;

      case AudioSocketMessageType.AUDIO:
        this.callbacks.onAudioData?.(session, payload);
        break;

      case AudioSocketMessageType.HANGUP:
        this.callbacks.onSessionEnd?.(session, 'Asterisk HANGUP');
        this.closeSocket(session);
        break;

      case AudioSocketMessageType.ERROR:
        this.callbacks.onSessionEnd?.(session, 'Asterisk ERROR');
        this.closeSocket(session);
        break;
    }
  }

  private formatUuid(buf: Buffer): string {
    const hex = buf.toString('hex');
    if (buf.length !== 16) return hex;
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }
}
