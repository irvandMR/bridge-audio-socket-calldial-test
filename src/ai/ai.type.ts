// src/ai/ai.type.ts

export enum AmdDecision {
  HUMAN = 'HUMAN',
  MACHINE = 'MACHINE',
  NOTHING = 'NOTHING',
}

export enum AmdStatus {
  HUMAN = 'HUMAN',
  MACHINE = 'MACHINE',
  NOTHING = 'NOTHING',
}

export enum AmdLabel {
  LIVE_HUMAN = 'LIVE_HUMAN',
  HUMAN = 'HUMAN',
  VOICEMAIL = 'VOICEMAIL',
  MACHINE = 'MACHINE',
  NOTHING = 'NOTHING',
}

export enum AiMessageType {
  VM_START = 'vm_start',
  RAW_VM = 'raw_vm',
  BOT_DONE = 'bot_done',
  CALL_STATUS = 'call_status',
}

export enum OutboundResponseMode {
  AGENT = 'agent',
  AI = 'ai',
}

export type OutboundResponse = 'agent' | 'ai' | OutboundResponseMode;

export enum CallStatusEvent {
  RINGING = 'ringing',
  UP = 'up',
  HANGUP = 'hangup',
}

export interface VmStartMessage {
  type: 'vm_start' | AiMessageType.VM_START;
  sr?: number;
}

export interface RawVmMessage {
  type?: string;
  status?: string | AmdStatus;     // 'HUMAN' | 'MACHINE' | 'NOTHING'
  label?: string | AmdLabel;      // 'LIVE_HUMAN' | 'VOICEMAIL' | 'HUMAN' | 'NOTHING'
  no_audio?: boolean;  // true -> silence / no audio
  confidence?: number | string;
  p_live_human?: number | string;
  p_voicemail?: number | string;
  [key: string]: any;
}

export type AiServerMessage = VmStartMessage | RawVmMessage;

export interface AiClientCallback {
  onOpen?: (url: string, durationMs: number) => void;
  onStart?: (data: VmStartMessage) => void;
  onAudio?: (audioChunk: Buffer) => void; // Binary PCM audio dari AI untuk diteruskan ke nasabah
  onDecision?: (decision: AmdDecision, raw: RawVmMessage) => void;
  onMessage?: (rawText: string) => void;
  onError?: (error: Error) => void;
  onClose?: (code: number, reason: string) => void;
}
