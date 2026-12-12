// Speech Service: Standard Streaming Speech-to-Text (STT) & Native Text-to-Speech (TTS) Engine with SHA-256 Verification & Watchdog Liveness Guard

import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { computeSha256Sync, verifySha256 } from './cryptoUtils';
import { blobToBase64, isAiProxyConfigured, postToAiProxy } from './aiProxyClient';

interface NativeSpeechPluginInterface {
  isAvailable(): Promise<{ available: boolean }>;
  startListening(options?: { lang?: string }): Promise<{ started: boolean }>;
  stopListening(): Promise<void>;
  addListener(
    eventName: 'partialResult' | 'finalResult' | 'status' | 'speechError',
    listenerFunc: (data: any) => void
  ): Promise<PluginListenerHandle>;
}

const NativeSpeech = registerPlugin<NativeSpeechPluginInterface>('NativeSpeech');

export interface SpeechRecognitionResultPayload {
  partialTranscript: string;
  finalTranscript: string;
  isFinal: boolean;
  sha256Hash?: string;
}

export type PartialResultCallback = (partialText: string) => void;
export type FinalResultCallback = (finalText: string, sha256Hash: string) => void;
export type ErrorCallback = (error: string) => void;
export type StatusCallback = (status: 'listening' | 'processing' | 'paused' | 'stopped') => void;

export interface SpeechRecognitionEngine {
  startListening(onPartial: PartialResultCallback, onFinal: FinalResultCallback, onError?: ErrorCallback, onStatus?: StatusCallback): boolean;
  stopListening(): void;
  pauseListening(): void;
  resumeListening(): void;
  speak(text: string, volume?: number, onEnd?: () => void): Promise<string>;
  repeatLastText(volume?: number, fallbackText?: string): void;
  getTranscriptHash(text: string): string;
  verifyTranscriptIntegrity(text: string, hash: string): boolean;
}

interface IWindowSpeech extends Window {
  SpeechRecognition?: any;
  webkitSpeechRecognition?: any;
}

class SpeechService implements SpeechRecognitionEngine {
  private recognition: any = null;
  private status: 'listening' | 'processing' | 'paused' | 'stopped' = 'stopped';
  private onPartialCb: PartialResultCallback | null = null;
  private onFinalCb: FinalResultCallback | null = null;
  private onErrorCb: ErrorCallback | null = null;
  private onStatusCb: StatusCallback | null = null;
  private lastFinalText = '';
  private lastSpokenHash = '';

  // Watchdog Liveness & Auto-Heal Loop
  private heartbeatTimer: any = null;
  private silenceTimer: any = null;
  private isCurrentlyActive = false;
  private consecutiveNetworkErrors = 0;

  // Cloud STT (MediaRecorder + Sarvam saaras:v4 -> Groq whisper-large-v3-turbo fallback)
  private cloudMediaStream: MediaStream | null = null;
  private cloudRecorder: MediaRecorder | null = null;
  private cloudSegmentTimer: ReturnType<typeof setTimeout> | null = null;
  private useCloudSttMode = false;
  private useNativeSpeechMode = false;
  private nativeListeners: PluginListenerHandle[] = [];
  private lastCloudError: string | null = null;

  constructor() {
    this.recreateRecognition();
  }

  public isNativeSpeechSupported(): boolean {
    return typeof window !== 'undefined' && Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  }

  public isWebSpeechSupported(): boolean {
    if (typeof window === 'undefined') return false;
    const win = window as IWindowSpeech;
    return !!(win.SpeechRecognition || win.webkitSpeechRecognition);
  }

  public isCloudSttSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof MediaRecorder !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia &&
      isAiProxyConfigured()
    );
  }

  public isSupported(): boolean {
    return this.isNativeSpeechSupported() || this.isWebSpeechSupported() || this.isCloudSttSupported();
  }

  // Watchdog loop checks every 1.5s while in 'listening' mode
  private startWatchdog(): void {
    this.stopWatchdog();
    this.heartbeatTimer = setInterval(() => {
      if (this.status === 'listening' && !this.isCurrentlyActive) {
        console.log('[SpeechWatchdog] Reviving inactive speech recognition on Android...');
        this.recreateAndStart();
      }
    }, 1500);
  }

  private stopWatchdog(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private recreateAndStart(): void {
    try {
      this.recreateRecognition();
      if (this.recognition) {
        this.recognition.start();
      }
    } catch (e: any) {
      if (e.name !== 'InvalidStateError') {
        console.warn('Speech recreateAndStart exception:', e);
      }
    }
  }

  private recreateRecognition(): void {
    if (!this.isWebSpeechSupported()) return;

    if (this.recognition) {
      try {
        this.recognition.onstart = null;
        this.recognition.onend = null;
        this.recognition.onerror = null;
        this.recognition.onresult = null;
        this.recognition.stop();
      } catch {}
    }

    const win = window as IWindowSpeech;
    const SpeechRecognitionClass = win.SpeechRecognition || win.webkitSpeechRecognition;
    this.recognition = new SpeechRecognitionClass();

    this.recognition.continuous = true;
    this.recognition.interimResults = true;
    try {
      this.recognition.lang = 'en-IN';
    } catch {
      this.recognition.lang = 'en-US';
    }

    this.recognition.onstart = () => {
      this.status = 'listening';
      this.isCurrentlyActive = true;
      this.consecutiveNetworkErrors = 0;
      if (this.onStatusCb) this.onStatusCb('listening');
    };

    this.recognition.onend = () => {
      this.isCurrentlyActive = false;
      if (this.status === 'listening') {
        setTimeout(() => {
          if (this.status === 'listening' && !this.isCurrentlyActive) {
            this.recreateAndStart();
          }
        }, 200);
      } else if (this.status !== 'paused') {
        this.status = 'stopped';
        if (this.onStatusCb) this.onStatusCb('stopped');
      }
    };

    this.recognition.onerror = (event: any) => {
      this.isCurrentlyActive = false;
      if (event.error === 'aborted' || event.error === 'no-speech') {
        if (this.status === 'listening') {
          setTimeout(() => {
            if (this.status === 'listening' && !this.isCurrentlyActive) {
              this.recreateAndStart();
            }
          }, 250);
        }
        return;
      }

      if (event.error === 'network') {
        this.consecutiveNetworkErrors += 1;
        if (this.consecutiveNetworkErrors >= 3 && this.onErrorCb) {
          this.onErrorCb('Speech recognition network error. Check internet connection.');
        }
        if (this.status === 'listening') {
          const backoffMs = Math.min(3000, 400 * this.consecutiveNetworkErrors);
          setTimeout(() => {
            if (this.status === 'listening' && !this.isCurrentlyActive) {
              this.recreateAndStart();
            }
          }, backoffMs);
        }
        return;
      }

      if (
        event.error === 'not-allowed' ||
        event.error === 'service-not-allowed' ||
        event.error === 'audio-capture'
      ) {
        this.status = 'stopped';
        this.stopWatchdog();
        if (this.onStatusCb) this.onStatusCb('stopped');
        if (this.onErrorCb) {
          this.onErrorCb(
            event.error === 'audio-capture'
              ? 'Microphone hardware busy or unavailable.'
              : 'Microphone permission denied. Tap Allow to enable speech recognition.'
          );
        }
        return;
      }

      console.warn('Speech recognition error:', event.error);
      if (this.onErrorCb) {
        this.onErrorCb(`Microphone status (${event.error})`);
      }
    };

    // PROVEN ACCURATE WEB SPEECH API STT PARSER WITH CLEAN PHRASE DEDUPLICATION
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }

    const deduplicateText = (str: string): string => {
      const words = str.trim().split(/\s+/);
      if (words.length <= 1) return str.trim();
      const result: string[] = [];
      for (let idx = 0; idx < words.length; idx++) {
        if (idx === 0 || words[idx].toLowerCase() !== words[idx - 1].toLowerCase()) {
          result.push(words[idx]);
        }
      }
      return result.join(' ');
    };

    this.recognition.onresult = (event: any) => {
      if (!event.results) return;

      let interimTranscript = '';
      let finalTranscript = '';

      const startIndex = typeof event.resultIndex === 'number' && event.resultIndex >= 0 ? event.resultIndex : 0;

      for (let i = startIndex; i < event.results.length; ++i) {
        const item = event.results[i];
        if (!item || !item[0]) continue;
        const textChunk = item[0].transcript;
        if (item.isFinal) {
          finalTranscript += textChunk + ' ';
        } else {
          interimTranscript += textChunk + ' ';
        }
      }

      if (interimTranscript.trim()) {
        const partialStr = deduplicateText(interimTranscript);
        if (this.onPartialCb && partialStr) {
          this.onPartialCb(partialStr);
        }

        // SILENCE COMMIT TIMER (1200ms of no new speech commits sentence cleanly)
        if (this.silenceTimer) clearTimeout(this.silenceTimer);
        this.silenceTimer = setTimeout(() => {
          if (this.onFinalCb && partialStr && this.status === 'listening') {
            const sha256Hash = computeSha256Sync(partialStr);
            this.lastFinalText = partialStr;
            this.onFinalCb(partialStr, sha256Hash);
          }
        }, 1200);
      }

      if (finalTranscript.trim()) {
        if (this.silenceTimer) {
          clearTimeout(this.silenceTimer);
          this.silenceTimer = null;
        }
        const cleanText = deduplicateText(finalTranscript);
        if (cleanText) {
          const sha256Hash = computeSha256Sync(cleanText);
          this.lastFinalText = cleanText;
          if (this.onFinalCb) this.onFinalCb(cleanText, sha256Hash);
        }
      }
    };
  }

  private async transcribeAudioBlob(blob: Blob): Promise<string | null> {
    if (blob.size < 1400) return '';
    this.lastCloudError = null;

    if (!isAiProxyConfigured()) {
      this.lastCloudError =
        'Cloud Speech backend is not configured (set VITE_API_BASE_URL). Use on-device Speech Recognition where supported.';
      return null;
    }

    const ext = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
    const audioBase64 = await blobToBase64(blob);
    const res = await postToAiProxy<{ text?: string }>(
      '/api/stt',
      {
        audioBase64,
        mimeType: blob.type || 'audio/webm',
        filename: `speech.${ext}`,
      },
      7500
    );

    if (!res.ok) {
      this.lastCloudError = res.error || 'Speech API proxy not responding. Check internet connection.';
      return null;
    }

    return res.data?.text?.trim() || '';
  }

  private async startCloudSttLoop(): Promise<void> {
    try {
      if (typeof MediaRecorder === 'undefined') {
        throw new Error('Audio recording is not supported on this device.');
      }

      // Brief delay so Android releases the mic from Safety soundClassifier on tab switch
      await new Promise((resolve) => setTimeout(resolve, 180));
      if (this.status !== 'listening') return;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });

      // If user left the tab or stopped listening while permission prompt was open, release mic immediately
      if (this.status !== 'listening') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      this.cloudMediaStream = stream;

      const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const supportedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));

      const recordNextSegment = () => {
        if (this.status !== 'listening' || !this.cloudMediaStream) return;

        const chunks: BlobPart[] = [];
        const recorder = supportedMime
          ? new MediaRecorder(this.cloudMediaStream, { mimeType: supportedMime })
          : new MediaRecorder(this.cloudMediaStream);
        this.cloudRecorder = recorder;

        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunks.push(e.data);
        };

        recorder.onstop = async () => {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          if (this.status === 'listening') {
            recordNextSegment();
          }

          if (blob.size >= 1800) {
            if (this.onPartialCb && this.status === 'listening') {
              this.onPartialCb('Processing speech...');
            }
            const transcript = await this.transcribeAudioBlob(blob);
            if (this.status !== 'listening') return;

            if (transcript && transcript.length > 0 && this.onFinalCb) {
              const sha256Hash = computeSha256Sync(transcript);
              this.lastFinalText = transcript;
              if (this.onErrorCb) this.onErrorCb('');
              this.onFinalCb(transcript, sha256Hash);
            } else if (transcript === null && this.lastCloudError) {
              if (this.onPartialCb) this.onPartialCb('');
              if (this.onErrorCb) this.onErrorCb(this.lastCloudError);
            } else {
              if (this.onPartialCb) this.onPartialCb('');
              if (this.onErrorCb) this.onErrorCb('');
            }
          }
        };

        recorder.start();
        this.cloudSegmentTimer = setTimeout(() => {
          if (recorder.state === 'recording') {
            recorder.stop();
          }
        }, 2000);
      };

      recordNextSegment();
    } catch (err: any) {
      this.status = 'stopped';
      if (this.onStatusCb) this.onStatusCb('stopped');
      if (this.onErrorCb) {
        this.onErrorCb(`Microphone error: ${err?.message || 'Permission denied'}`);
      }
    }
  }

  private stopCloudSttLoop(): void {
    if (this.cloudSegmentTimer) {
      clearTimeout(this.cloudSegmentTimer);
      this.cloudSegmentTimer = null;
    }
    if (this.cloudRecorder && this.cloudRecorder.state === 'recording') {
      try {
        this.cloudRecorder.stop();
      } catch {}
    }
    this.cloudRecorder = null;
    if (this.cloudMediaStream) {
      try {
        this.cloudMediaStream.getTracks().forEach((t) => t.stop());
      } catch {}
      this.cloudMediaStream = null;
    }
  }

  private async clearNativeListeners(): Promise<void> {
    const handles = this.nativeListeners;
    this.nativeListeners = [];
    for (const h of handles) {
      try {
        await h.remove();
      } catch {}
    }
  }

  private async startNativeSpeechLoop(): Promise<void> {
    await this.clearNativeListeners();
    if (this.status !== 'listening') return;

    // Brief delay so Android releases mic from Safety soundClassifier on tab switch
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (this.status !== 'listening') return;

    try {
      const hPartial = await NativeSpeech.addListener('partialResult', (data: { text?: string }) => {
        if (this.status === 'listening' && data?.text && this.onPartialCb) {
          this.onPartialCb(data.text);
        }
      });
      const hFinal = await NativeSpeech.addListener('finalResult', (data: { text?: string }) => {
        const cleanText = (data?.text || '').trim();
        if (this.status === 'listening' && cleanText && this.onFinalCb) {
          const sha256Hash = computeSha256Sync(cleanText);
          this.lastFinalText = cleanText;
          if (this.onErrorCb) this.onErrorCb('');
          this.onFinalCb(cleanText, sha256Hash);
        }
      });
      const hStatus = await NativeSpeech.addListener('status', (data: { status?: string }) => {
        if (data?.status === 'stopped' && this.status === 'listening') {
          this.status = 'stopped';
          this.isCurrentlyActive = false;
          if (this.onStatusCb) this.onStatusCb('stopped');
        } else if (data?.status === 'listening' && this.status === 'listening') {
          this.isCurrentlyActive = true;
          if (this.onStatusCb) this.onStatusCb('listening');
        }
      });
      const hError = await NativeSpeech.addListener('speechError', (data: { message?: string }) => {
        if (this.onErrorCb && data?.message) {
          this.onErrorCb(data.message);
        }
      });
      this.nativeListeners.push(hPartial, hFinal, hStatus, hError);

      await NativeSpeech.startListening({ lang: 'en-IN' });
      this.isCurrentlyActive = true;
    } catch (err: any) {
      await this.clearNativeListeners();
      if (this.status !== 'listening') return;

      if (this.isCloudSttSupported()) {
        this.useNativeSpeechMode = false;
        this.useCloudSttMode = true;
        this.startCloudSttLoop();
        return;
      }

      this.status = 'stopped';
      this.isCurrentlyActive = false;
      if (this.onStatusCb) this.onStatusCb('stopped');
      if (this.onErrorCb) {
        this.onErrorCb(err?.message || 'Unable to start Android speech recognition.');
      }
    }
  }

  private stopNativeSpeechLoop(): void {
    this.clearNativeListeners().catch(() => {});
    if (this.isNativeSpeechSupported()) {
      NativeSpeech.stopListening().catch(() => {});
    }
  }

  public startListening(
    onPartial: PartialResultCallback,
    onFinal: FinalResultCallback,
    onError?: ErrorCallback,
    onStatus?: StatusCallback
  ): boolean {
    this.onPartialCb = onPartial;
    this.onFinalCb = onFinal;
    this.onErrorCb = onError || null;
    this.onStatusCb = onStatus || null;

    if (!this.isSupported()) {
      this.status = 'stopped';
      if (this.onStatusCb) this.onStatusCb('stopped');
      if (this.onErrorCb) this.onErrorCb('Speech recognition is not supported in this browser.');
      return false;
    }

    this.status = 'listening';
    if (this.onStatusCb) this.onStatusCb('listening');

    // Priority: Web Speech API (desktop Chrome/Edge) -> Android Native SpeechRecognizer -> Cloud AI STT (when backend configured)
    if (this.isWebSpeechSupported()) {
      this.useNativeSpeechMode = false;
      this.useCloudSttMode = false;
      this.recreateAndStart();
      this.startWatchdog();
    } else if (this.isNativeSpeechSupported()) {
      this.useNativeSpeechMode = true;
      this.useCloudSttMode = false;
      this.startNativeSpeechLoop();
    } else {
      this.useNativeSpeechMode = false;
      this.useCloudSttMode = true;
      this.startCloudSttLoop();
    }
    return true;
  }

  public stopListening(): void {
    this.status = 'stopped';
    this.isCurrentlyActive = false;
    this.stopWatchdog();
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    this.stopNativeSpeechLoop();
    this.stopCloudSttLoop();

    if (this.recognition) {
      try {
        this.recognition.onstart = null;
        this.recognition.onend = null;
        this.recognition.onerror = null;
        this.recognition.stop();
      } catch (e) {
        console.warn('Error stopping recognition', e);
      }
    }
    if (this.onStatusCb) this.onStatusCb('stopped');
  }

  public pauseListening(): void {
    this.status = 'paused';
    this.isCurrentlyActive = false;
    this.stopWatchdog();
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    this.stopNativeSpeechLoop();
    this.stopCloudSttLoop();

    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {}
    }
    if (this.onStatusCb) this.onStatusCb('paused');
  }

  public resumeListening(): void {
    if (this.status === 'paused') {
      this.status = 'listening';
      if (this.onStatusCb) this.onStatusCb('listening');
      if (this.useNativeSpeechMode) {
        this.startNativeSpeechLoop();
      } else if (this.useCloudSttMode) {
        this.startCloudSttLoop();
      } else {
        this.recreateAndStart();
        this.startWatchdog();
      }
    }
  }

  // MAX VOLUME LOUD NATIVE ANDROID TEXT-TO-SPEECH (TTS) WITH SHA-256 VERIFICATION
  public async speak(text: string, volume = 1.0, onEnd?: () => void): Promise<string> {
    const cleanText = text.trim();
    if (!cleanText) {
      if (onEnd) onEnd();
      return '';
    }

    // Generate SHA-256 cryptographic payload hash for TTS utterance integrity & deduplication
    const ttsPayloadHash = computeSha256Sync(`${cleanText}:en-IN:${volume.toFixed(2)}`);
    this.lastSpokenHash = ttsPayloadHash;

    let isFinished = false;
    const finish = () => {
      if (isFinished) return;
      isFinished = true;
      if (onEnd) onEnd();
    };

    // 1. MAX VOLUME NATIVE CAPACITOR TTS ENGINE
    try {
      await TextToSpeech.speak({
        text: cleanText,
        lang: 'en-IN',
        rate: 1.0,
        pitch: 1.0,
        volume: Math.max(0.1, Math.min(1.0, volume)),
        category: 'alarm',
      });
      finish();
      return ttsPayloadHash;
    } catch (nativeErr) {
      console.warn('Native Capacitor TTS fallback to WebSpeech:', nativeErr);
    }

    // 2. FALLBACK TO BROWSER WEB SPEECH SYNTHESIS
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        window.speechSynthesis.cancel();

        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.volume = Math.max(0.1, Math.min(1.0, volume));
        utterance.rate = 0.95;
        utterance.pitch = 1.0;

        utterance.onend = finish;
        utterance.onerror = finish;

        const estimatedDurationMs = Math.max(1800, cleanText.length * 110);
        setTimeout(finish, estimatedDurationMs);

        window.speechSynthesis.speak(utterance);
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
      } catch (err) {
        console.error('Speech synthesis exception:', err);
        finish();
      }
    } else {
      finish();
    }

    return ttsPayloadHash;
  }

  public repeatLastText(volume = 1.0, fallbackText = 'Could you please repeat that?'): void {
    const textToSpeak = this.lastFinalText || fallbackText;
    this.speak(textToSpeak, volume);
  }

  public getLastSpokenText(): string {
    return this.lastFinalText;
  }

  public getLastSpokenHash(): string {
    return this.lastSpokenHash;
  }

  public getTranscriptHash(text: string): string {
    return computeSha256Sync(text.trim());
  }

  public verifyTranscriptIntegrity(text: string, hash: string): boolean {
    return verifySha256(text.trim(), hash);
  }
}

export const speechService = new SpeechService();
