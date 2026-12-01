// src/ai/ai.type.ts

export enum AmdDecision {
  HUMAN = 'HUMAN',
  MACHINE = 'MACHINE',
  NOTHING = 'NOTHING',
}

export enum AmdLabel {
  LIVE_HUMAN = 'LIVE_HUMAN',
  VOICEMAIL = 'VOICEMAIL',
}

export enum AiMessageType {
  VM_START = 'vm_start',
  BOT_DONE = 'bot_done',
  CALL_STATUS = 'call_status',
}

export enum CallStatusEvent {
  RINGING = 'ringing',
  UP = 'up',
  HANGUP = 'hangup',
}

export interface VmStartMessage {
  type: AiMessageType.VM_START | 'vm_start';
  sr?: number;
}

export interface RawVmMessage {
  type?: string;
  status?: string;
  label?: string;
  action?: string;
  Action?: string;
  decision?: string;
  bot_status?: string;
  no_audio?: boolean;
  confidence?: number | string;
  p_live_human?: number | string;
  p_voicemail?: number | string;
  [key: string]: any;
}

export interface CallMetadata {
  taskId?: string;
  channel?: string;
  uniqueid?: string;
  callerId?: string;
  phone?: string;
  robotCode?: string;
  metaData?: Record<string, any>;
}

export interface AiClientCallback {
  onOpen?: (url: string, durationMs: number) => void;
  onStart?: (data: VmStartMessage) => void;
  onAudio?: (audioChunk: Buffer) => void;
  onDecision?: (decision: AmdDecision, raw: RawVmMessage) => void;
  onMessage?: (msg: RawVmMessage, rawText: string) => void;
  onError?: (error: Error) => void;
  onClose?: (code: number, reason: string) => void;
}
