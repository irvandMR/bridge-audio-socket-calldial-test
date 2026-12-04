// src/bridge/bridgeService.ts
import { CONFIG } from '../config/config';
import { AmiClient } from '../ami/amiClient';
import { AmiEvent } from '../ami/ami.type';
import { CallMetadata, CallStatusEvent } from '../ai/ai.type';
import { AudioSocketServer } from '../audiosocket/audiosocketServer';
import { AudioSocketSession } from '../audiosocket/audiosocket.type';
import { CallSession } from './callSession';
import { Logger } from '../logger/logger';

export class BridgeService {
  private ami: AmiClient;
  private server: AudioSocketServer;
  private sessions = new Map<string, CallSession>();
  private channels = new Map<string, CallMetadata>();
  private taskToChannel = new Map<string, string>();
  private log = new Logger('Bridge');

  constructor() {
    this.ami = new AmiClient(CONFIG.ami, {
      onEvent: (event) => this.handleAmiEvent(event),
    });

    this.server = new AudioSocketServer(CONFIG.audioSocket, {
      onSessionStart: (session) => this.handleSessionStart(session),
      onAudioData: (session, chunk) => {
        this.sessions.get(session.id.toLowerCase())?.pushAudio(chunk);
      },
      onSessionEnd: (session, reason) => {
        const call = this.sessions.get(session.id.toLowerCase());
        if (!call) return;
        this.log.info(`🔌 AudioSocket closed untuk Task #${call.taskId} (${reason || 'normal'})`);
        if (reason?.includes('HANGUP')) {
          call.handleCustomerHangup();
        } else {
          call.destroy(`AudioSocket End (${reason || 'closed'})`);
        }
      },
    });
  }

  public async start(): Promise<void> {
    this.ami.connect();
    await this.server.start();
    this.log.info('🚀 Bridge Service is running & ready for calls!');
  }

  public async stop(): Promise<void> {
    this.log.info('Stopping Bridge Service...');
    for (const call of this.sessions.values()) call.destroy('Service Stopping');
    this.sessions.clear();
    this.ami.disconnect();
    await this.server.stop();
  }

  private handleSessionStart(session: AudioSocketSession): void {
    const taskIdStr = String(session.taskId);
    const channel = this.taskToChannel.get(taskIdStr);
    const meta: CallMetadata = channel ? { ...this.channels.get(channel), channel } : {};

    const call = new CallSession(
      session,
      CONFIG.ai.wsUrl,
      this.ami,
      this.server,
      meta,
      (id) => this.sessions.delete(id)
    );
    this.sessions.set(session.id.toLowerCase(), call);

    this.resolveMissingMetadata(call, session.taskId);
  }

  private async resolveMissingMetadata(call: CallSession, taskId: number): Promise<void> {
    const taskIdStr = String(taskId);
    let channel = call.meta.channel;
    let resolvedNewChannel = false;

    if (!channel && taskId > 0) {
      channel = await this.ami.getVar(`CHAN_${taskId}`);
      if (channel) {
        this.taskToChannel.set(taskIdStr, channel);
        resolvedNewChannel = true;
      }
    }

    if (channel) {
      const cached = this.channels.get(channel) || { channel };
      const [phone, robotCode, rawMeta] = await Promise.all([
        cached.phone ? Promise.resolve(cached.phone) : this.ami.getVar('PHONE_NUMBER', channel),
        cached.robotCode ? Promise.resolve(cached.robotCode) : this.ami.getVar('ROBOT_CODE', channel),
        cached.metaData ? Promise.resolve('') : this.ami.getVar('META_JSON', channel),
      ]);

      const metaData = cached.metaData || (rawMeta ? this.parseMetaJson(rawMeta) : undefined);
      const updated: CallMetadata = {
        ...cached,
        channel,
        phone: phone || cached.phone,
        robotCode: robotCode || cached.robotCode,
        metaData,
      };
      this.channels.set(channel, updated);
      call.updateMeta(updated);
    }

    if (resolvedNewChannel) {
      call.sendCallStatus(CallStatusEvent.UP);
    }

    const { callerId, phone, robotCode, metaData } = call.meta;
    this.log.info(
      `📞 Call Connected -> Task #${taskId} | Channel: ${channel || 'N/A'} | CallerID: ${callerId || 'N/A'} | Phone: ${phone || 'N/A'}${robotCode ? ` | RobotCode: ${robotCode}` : ''}${metaData ? ` | Meta: ${JSON.stringify(metaData)}` : ''}`
    );
  }

  private handleAmiEvent(event: AmiEvent): void {
    const raw = event as Record<string, any>;
    const eventName = event.event?.toLowerCase() || '';
    const channel = event.channel;

    if (eventName === 'varset') {
      const varName = String(raw.variable || '').toUpperCase();
      const val = String(raw.value || '').trim();
      if (!val || val === '(null)') return;

      if (varName.startsWith('CHAN_')) {
        const tid = varName.split('_')[1];
        if (tid) this.taskToChannel.set(tid, val);
        return;
      }

      if (!channel) return;
      const meta = this.channels.get(channel) || { channel };
      switch (varName) {
        case 'TASK_ID':
          meta.taskId = val;
          this.taskToChannel.set(val, channel);
          break;
        case 'PHONE_NUMBER':
          meta.phone = val;
          break;
        case 'CALLER_ID':
          meta.callerId = val;
          break;
        case 'ROBOT_CODE':
          meta.robotCode = val;
          break;
        case 'META_JSON': {
          const parsed = this.parseMetaJson(val);
          if (parsed) meta.metaData = parsed;
          break;
        }
        default:
          return;
      }

      this.channels.set(channel, meta);
      this.findSession(channel, meta.taskId)?.updateMeta(meta);
      return;
    }

    if (!channel) return;

    if (['newchannel', 'newcallerid', 'newstate', 'dialbegin'].includes(eventName)) {
      const meta = this.channels.get(channel) || { channel };
      meta.callerId = raw.calleridnum || raw.connectedlinenum || meta.callerId;
      meta.phone = meta.phone || raw.exten || raw.dialstring;
      meta.uniqueid = raw.uniqueid || meta.uniqueid;
      this.channels.set(channel, meta);
      return;
    }

    const isHangup =
      eventName === 'hangup' ||
      eventName === 'softhanguprequest' ||
      (eventName === 'userevent' && String(raw.userevent || '').toLowerCase() === 'customerhangup');

    if (isHangup) {
      const meta = this.channels.get(channel);
      const taskId = meta?.taskId || String(raw.taskid || '');
      this.findSession(channel, taskId)?.handleCustomerHangup();

      if (taskId) {
        this.log.info(`📴 Customer Hangup -> Task #${taskId} (${channel})`);
        this.taskToChannel.delete(taskId);
      }
      this.channels.delete(channel);
    }
  }

  private parseMetaJson(rawValue: string): Record<string, any> | undefined {
    const decodeAndParse = (str: string): Record<string, any> | undefined => {
      try {
        const parsed = JSON.parse(str);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
      } catch {
        return undefined;
      }
    };

    const result =
      decodeAndParse(rawValue) ||
      decodeAndParse(Buffer.from(rawValue, 'base64url').toString('utf-8')) ||
      decodeAndParse(Buffer.from(rawValue, 'base64').toString('utf-8'));

    if (!result) {
      this.log.error(`⚠️ Gagal parse META_JSON: ${rawValue}`);
    }
    return result;
  }

  private findSession(channel?: string, taskId?: string): CallSession | undefined {
    for (const session of this.sessions.values()) {
      if ((channel && session.meta.channel === channel) || (taskId && String(session.taskId) === taskId)) {
        return session;
      }
    }
    return undefined;
  }
}
