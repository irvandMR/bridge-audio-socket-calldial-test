// src/bridge/callSession.ts
import { AudioSocketSession } from '../audiosocket/audiosocket.type';
import { AudioSocketServer } from '../audiosocket/audiosocketServer';
import { AiClient } from '../ai/aiClient';
import { AmiClient } from '../ami/amiClient';
import {
  AiMessageType,
  AmdDecision,
  CallMetadata,
  CallStatusEvent,
  RawVmMessage,
  VmStartMessage,
} from '../ai/ai.type';
import { AudioResampler } from '../utils/audioResampler';
import { Logger } from '../logger/logger';

const AI_CONNECT_TIMEOUT_MS = 10000;

export class CallSession {
  public readonly uuid: string;
  public readonly taskId: number;
  public meta: CallMetadata;

  private aiClient: AiClient;
  private isDestroyed = false;
  private hasSpoken = false;
  private hasSentHuman = false;
  private totalInboundBytes = 0;
  private totalOutboundBytes = 0;
  private outboundRemainder = Buffer.alloc(0);
  private lastStreamLogTime = 0;
  private connectTimer: NodeJS.Timeout | null = null;
  private log: Logger;

  constructor(
    private session: AudioSocketSession,
    aiWsUrl: string,
    private ami: AmiClient,
    private server: AudioSocketServer,
    meta: CallMetadata,
    private onEnd: (uuid: string) => void
  ) {
    this.uuid = session.id.toLowerCase();
    this.taskId = session.taskId;
    this.meta = { ...meta };
    this.log = new Logger(`Call #${this.taskId}`);

    const wsUrl = this.buildAiWsUrl(aiWsUrl, this.meta.channel);
    this.aiClient = new AiClient(wsUrl, {
      onOpen: (url, ms) => {
        this.log.info(`⚡ Terhubung ke AI (${ms}ms) -> ${url}`);
        this.clearConnectTimer();
        this.sendCallStatus(CallStatusEvent.UP);
      },
      onStart: (data: VmStartMessage) => {
        this.log.info(`🤖 AI Ready (sr=${data.sr || 8000}Hz)`);
      },
      onAudio: (chunk) => this.handleAiAudio(chunk),
      onMessage: (msg, rawText) => {
        this.log.info(`📩 Respon AI: ${rawText}`);
        this.handleBotCommand(msg);
      },
      onDecision: (decision, raw) => this.handleAmdDecision(decision, raw),
      onError: (err) => this.fallbackToAgent(`Socket AI error: ${err.message}`),
      onClose: (code, reason) => {
        this.log.info(`🔌 WebSocket AI closed (code: ${code}, reason: ${reason || 'normal'})`);
        this.destroy(`WebSocket AI closed (${code})`);
      },
    });

    this.log.info(`🌐 Membuka WebSocket ke AI: ${wsUrl}`);
    this.aiClient.connect();

    this.connectTimer = setTimeout(() => {
      if (!this.hasSpoken) {
        this.fallbackToAgent(`Timeout ${AI_CONNECT_TIMEOUT_MS / 1000}s koneksi ke AI`);
      }
    }, AI_CONNECT_TIMEOUT_MS);
  }

  public updateMeta(partial: Partial<CallMetadata>): void {
    Object.assign(this.meta, partial);
  }

  /**
   * Audio 8kHz dari Asterisk -> resample ke 16kHz untuk AI
   */
  public pushAudio(chunk: Buffer): void {
    if (this.isDestroyed) return;

    if (this.totalInboundBytes === 0) {
      this.log.info(`🎙️ Audio pertama dari Asterisk (${chunk.length} bytes @ 8kHz -> 16kHz)`);
    }

    this.totalInboundBytes += chunk.length;
    this.aiClient.sendAudio(AudioResampler.resample8kTo16k(chunk));

    const now = Date.now();
    if (now - this.lastStreamLogTime >= 3000) {
      this.lastStreamLogTime = now;
      const inSec = (this.totalInboundBytes / 16000).toFixed(1);
      const outSec = (this.totalOutboundBytes / 48000).toFixed(1);
      this.log.info(`📊 Audio Stream -> Nasabah ke AI: ${this.totalInboundBytes}B (~${inSec}s) | AI ke Nasabah: ${this.totalOutboundBytes}B (~${outSec}s)`);
    }
  }

  public sendCallStatus(status: CallStatusEvent, cause?: string, reason?: string): void {
    const payload: Record<string, any> = {
      event: AiMessageType.CALL_STATUS,
      status,
      task_id: String(this.taskId),
      channel: this.meta.channel || '',
      caller_id: this.meta.callerId || '',
      phone: this.meta.phone || '',
      robot_code: this.meta.robotCode || '',
      meta_data: this.meta.metaData || {},
    };

    if (status === CallStatusEvent.HANGUP) {
      payload.cause = cause || '16';
      payload.reason = reason || 'Normal Clearing';
    }

    this.log.info(`📤 Mengirim call_status [${status}] ke AI: ${JSON.stringify(payload)}`);
    this.aiClient.sendJson(payload);
  }

  public handleCustomerHangup(): void {
    if (this.isDestroyed) return;
    this.log.info(`📴 Nasabah menutup telepon.`);
    this.destroy('Customer Hangup', false);
  }

  public destroy(reason: string = 'internal', hangupChannel: boolean = true): void {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    this.clearConnectTimer();

    this.log.info(`🛑 Sesi dihentikan [Penyebab: ${reason}]`);
    this.sendCallStatus(CallStatusEvent.HANGUP, '16', reason);

    this.server.closeSocket(this.session);
    if (hangupChannel && this.meta.channel) {
      this.ami.hangup(this.meta.channel, 16);
    }

    this.aiClient.close();
    this.onEnd(this.uuid);
  }

  private handleAiAudio(audioChunk: Buffer): void {
    if (this.isDestroyed) return;
    this.totalOutboundBytes += audioChunk.length;

    // Decimate 24kHz -> 8kHz (butuh kelipatan 6 bytes = 3 samples @ 16-bit)
    const full = Buffer.concat([this.outboundRemainder, audioChunk]);
    const usableBytes = full.length - (full.length % 6);

    if (usableBytes === 0) {
      this.outboundRemainder = full;
      return;
    }

    this.outboundRemainder = full.subarray(usableBytes);
    const chunk8k = AudioResampler.resample24kTo8k(full.subarray(0, usableBytes));

    if (!this.hasSpoken) {
      this.hasSpoken = true;
      this.log.info(`🔊 Suara AI pertama diterima (${audioChunk.length}B @ 24kHz -> ${chunk8k.length}B @ 8kHz)`);
    }

    this.server.sendAudio(this.session, chunk8k);
  }

  private handleAmdDecision(decision: AmdDecision, raw: RawVmMessage): void {
    if (this.isDestroyed) return;
    this.clearConnectTimer();

    const conf = raw.confidence || raw.p_live_human || raw.p_voicemail || '';
    const confStr = conf ? ` (conf: ${conf})` : '';

    if (decision === AmdDecision.HUMAN) {
      if (!this.hasSentHuman) {
        this.hasSentHuman = true;
        this.log.info(`👤 [DETEKSI] = HUMAN${confStr}! Melanjutkan percakapan AI...`);
        // Tanpa Channel agar Asterisk tidak me-redirect channel audio
        this.ami.sendUserEvent(this.taskId, AmdDecision.HUMAN, `HUMAN_DETECTED${confStr}`);
      }
      return;
    }

    const cause = decision === AmdDecision.NOTHING ? 'NO_AUDIO_DETECTED' : `VOICEMAIL_DETECTED${confStr}`;
    this.log.info(`📼 [DETEKSI] = ${decision}${confStr} -> Menutup panggilan.`);
    this.ami.sendUserEvent(this.taskId, decision, cause);
    this.destroy(`AMD ${decision}`);
  }

  private handleBotCommand(msg: RawVmMessage): void {
    if (this.isDestroyed) return;

    const type = String(msg.type || '').toLowerCase();
    const action = String(msg.action || msg.Action || '').toLowerCase();
    const decision = String(msg.decision || '').toLowerCase();
    const status = String(msg.status || '').toLowerCase();
    const botStatus = String(msg.bot_status || '').toLowerCase();

    if (action === 'transfer_agent' || decision === 'agent') {
      this.log.info(`👥 [TRANSFER AGENT] Mengalihkan ke Agen Manusia...`);
      this.ami.sendUserEvent(this.taskId, 'AGENT', 'TRANSFER_REQUESTED', this.meta.channel);
      this.destroy('Transfer Agent Requested', false);
      return;
    }

    const isDone =
      action === 'hangup' ||
      action === 'terminate' ||
      status === 'completed' ||
      botStatus === 'task_completed' ||
      type === AiMessageType.BOT_DONE;

    if (isDone) {
      const trigger = action || botStatus || type;
      this.log.info(`🏁 [BOT DONE] Percakapan selesai (${trigger}) -> Menutup panggilan.`);
      this.ami.sendUserEvent(this.taskId, 'BOT_DONE', 'CONVERSATION_FINISHED');
      this.destroy(`Bot Finished (${trigger})`);
    }
  }

  private fallbackToAgent(reason: string): void {
    if (this.isDestroyed) return;
    this.log.error(`❌ [AI FAILURE] ${reason} -> Fallback ke Agen Manusia`);
    this.ami.sendUserEvent(this.taskId, 'AGENT', `AI_DISCONNECTED_FALLBACK: ${reason}`, this.meta.channel);
    this.destroy('Fallback to Agent', false);
  }

  private buildAiWsUrl(baseUrl: string, channel?: string): string {
    if (!channel || baseUrl.includes('channel=')) return baseUrl;
    const sep = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${sep}channel=${encodeURIComponent(channel)}`;
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }
}
