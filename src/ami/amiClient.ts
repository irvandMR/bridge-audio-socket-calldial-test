// src/ami/amiClient.ts
import net from 'node:net';
import {
  AmiActionParams,
  AmiClientCallbacks,
  AmiConfig,
  AmiEvent,
  AmiResponse,
} from './ami.type';

export class AmiClient {
  private socket: net.Socket | null = null;
  private buffer = '';
  private isAuthenticated = false;
  private shouldReconnect = true;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private actionResolvers = new Map<string, (res: AmiResponse) => void>();

  constructor(
    private config: AmiConfig,
    private callbacks: AmiClientCallbacks = {}
  ) {}

  public connect(): void {
    if (this.socket) return;
    this.shouldReconnect = true;

    this.socket = net.createConnection({
      host: this.config.host,
      port: this.config.port,
    });
    this.socket.setEncoding('utf-8');

    this.socket.on('connect', () => {
      this.callbacks.onConnect?.();
      this.sendAction('Login', {
        Username: this.config.user,
        Secret: this.config.secret,
        Events: 'on',
      });
    });

    this.socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.processBuffer();
    });

    this.socket.on('error', (err) => this.callbacks.onError?.(err));

    this.socket.on('close', (hadError) => {
      this.isAuthenticated = false;
      this.socket = null;
      this.callbacks.onClose?.(hadError);
      if (this.shouldReconnect) {
        this.reconnectTimer = setTimeout(() => this.connect(), 3000);
      }
    });
  }

  public sendAction(action: string, params: AmiActionParams = {}): void {
    if (!this.socket || this.socket.destroyed) return;

    let msg = `Action: ${action}\r\n`;
    for (const [key, value] of Object.entries(params)) {
      msg += `${key}: ${value}\r\n`;
    }
    this.socket.write(`${msg}\r\n`);
  }

  public sendUserEvent(taskId: number, result: string, cause: string = '', channel?: string): void {
    const params: AmiActionParams = {
      UserEvent: 'AMDResult',
      taskid: taskId,
      result,
      cause,
    };
    if (channel) params.Channel = channel;
    this.sendAction('UserEvent', params);
  }

  public hangup(channel: string, cause: number = 16): void {
    this.sendAction('Hangup', { Channel: channel, Cause: cause });
  }

  public getVar(variable: string, channel?: string): Promise<string> {
    return new Promise((resolve) => {
      const actionId = `var_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const params: AmiActionParams = { ActionID: actionId, Variable: variable };
      if (channel) params.Channel = channel;

      const timer = setTimeout(() => {
        this.actionResolvers.delete(actionId);
        resolve('');
      }, 1000);

      this.actionResolvers.set(actionId, (res) => {
        clearTimeout(timer);
        this.actionResolvers.delete(actionId);
        const val = res.value || '';
        resolve(val === '(null)' ? '' : val);
      });

      this.sendAction('Getvar', params);
    });
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.destroy();
    this.socket = null;
    this.isAuthenticated = false;
  }

  private processBuffer(): void {
    if (this.buffer.startsWith('Asterisk Call Manager/')) {
      const idx = this.buffer.indexOf('\r\n');
      if (idx === -1) return;
      this.buffer = this.buffer.substring(idx + 2);
    }

    let idx: number;
    while ((idx = this.buffer.indexOf('\r\n\r\n')) !== -1) {
      const packet = this.buffer.substring(0, idx).trim();
      this.buffer = this.buffer.substring(idx + 4);
      if (packet) this.handlePacket(packet);
    }
  }

  private handlePacket(rawPacket: string): void {
    const data: Record<string, string> = {};
    for (const line of rawPacket.split('\r\n')) {
      const sep = line.indexOf(':');
      if (sep !== -1) {
        data[line.substring(0, sep).trim().toLowerCase()] = line.substring(sep + 1).trim();
      }
    }

    if (data.response) {
      const res = data as unknown as AmiResponse;
      if (res.actionid) this.actionResolvers.get(res.actionid)?.(res);

      if (!this.isAuthenticated && res.response.toLowerCase() === 'success') {
        this.isAuthenticated = true;
        console.log('✅ [AMI] Terhubung & Terautentikasi ke Asterisk PBX!');
        this.callbacks.onAuthenticated?.();
      }
    } else if (data.event) {
      this.callbacks.onEvent?.(data as unknown as AmiEvent);
    }
  }
}
