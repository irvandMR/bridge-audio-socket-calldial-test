// src/ai/aiClient.ts
import WebSocket, { RawData } from 'ws';
import {
  AiClientCallback,
  AiMessageType,
  AmdDecision,
  AmdLabel,
  RawVmMessage,
  VmStartMessage,
} from './ai.type';

export class AiClient {
  private ws: WebSocket | null = null;
  private earlyAudio: Buffer[] = [];
  private earlyJson: string[] = [];

  constructor(
    private url: string,
    private callbacks: AiClientCallback = {}
  ) {}

  public connect(): void {
    if (this.ws) return;

    const startTime = Date.now();
    this.ws = new WebSocket(this.url, {
      perMessageDeflate: false,
      handshakeTimeout: 5000,
      rejectUnauthorized: false,
    });

    this.ws.on('upgrade', (res) => res.socket.setNoDelay(true));

    this.ws.on('open', () => {
      this.callbacks.onOpen?.(this.url, Date.now() - startTime);

      for (const json of this.earlyJson) this.ws?.send(json);
      this.earlyJson = [];

      for (const chunk of this.earlyAudio) this.ws?.send(chunk, { binary: true });
      this.earlyAudio = [];
    });

    this.ws.on('message', (data: RawData, isBinary: boolean) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as any);
      const isJson = buf.length > 0 && (buf[0] === 0x7b || buf[0] === 0x5b);

      if (isBinary || (!isJson && buf.length > 0)) {
        this.callbacks.onAudio?.(buf);
        return;
      }

      this.handleJsonMessage(buf.toString('utf-8'));
    });

    this.ws.on('error', (err: Error) => this.callbacks.onError?.(err));

    this.ws.on('close', (code: number, reason: Buffer) => {
      this.earlyAudio = [];
      this.earlyJson = [];
      this.callbacks.onClose?.(code, reason.toString('utf-8'));
    });
  }

  public sendAudio(chunk: Buffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(chunk, { binary: true }, (err) => {
        if (err) this.callbacks.onError?.(err);
      });
    } else if (this.ws?.readyState === WebSocket.CONNECTING) {
      this.earlyAudio.push(chunk);
    }
  }

  public sendJson(payload: Record<string, any>): void {
    const json = JSON.stringify(payload);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(json);
    } else {
      this.earlyJson.push(json);
    }
  }

  public close(): void {
    if (!this.ws) return;
    try { this.ws.close(); } catch { /* ignore */ }
    this.ws = null;
    this.earlyAudio = [];
    this.earlyJson = [];
  }

  private handleJsonMessage(rawText: string): void {
    let msg: RawVmMessage;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }

    this.callbacks.onMessage?.(msg, rawText);

    const type = String(msg.type || '').toLowerCase();
    if (type === AiMessageType.VM_START) {
      this.callbacks.onStart?.(msg as VmStartMessage);
      return;
    }

    const status = String(msg.status || '').toUpperCase();
    const label = String(msg.label || '').toUpperCase();

    let decision: AmdDecision | null = null;
    if (status === AmdDecision.HUMAN || label === AmdLabel.LIVE_HUMAN || label === AmdDecision.HUMAN) {
      decision = AmdDecision.HUMAN;
    } else if (msg.no_audio === true || status === AmdDecision.NOTHING || label === AmdDecision.NOTHING) {
      decision = AmdDecision.NOTHING;
    } else if (status === AmdDecision.MACHINE || label === AmdLabel.VOICEMAIL || label === AmdDecision.MACHINE) {
      decision = AmdDecision.MACHINE;
    }

    if (decision) {
      this.callbacks.onDecision?.(decision, msg);
    }
  }
}
