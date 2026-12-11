// Sound Classifier & Real-Time Keyword SOS Engine

import type { EnvironmentalAlert, SoundCategory, SoundPriority } from '../types';
import { hapticService } from './hapticService.ts';
import { blobToBase64, isAiProxyConfigured, postToAiProxy } from './aiProxyClient.ts';

type SoundAlertCallback = (alert: EnvironmentalAlert) => void;
type EmergencyKeywordCallback = (keyword: string) => void;

interface CategoryConfig {
  category: SoundCategory;
  displayName: string;
  description: string;
  priority: SoundPriority;
  severity: 'critical' | 'high' | 'medium' | 'info';
  iconName: string;
  hapticPattern: number[];
  confidenceThreshold: number;
}

export const VALIDATED_SOUND_CONFIGS: Record<SoundCategory, CategoryConfig> = {
  siren: {
    category: 'siren',
    displayName: '🚨 SIREN DETECTED',
    description: 'High-pitched emergency siren detected',
    priority: 'high',
    severity: 'critical',
    iconName: 'AlertOctagon',
    hapticPattern: [800, 150, 800, 150, 1000],
    confidenceThreshold: 0.70,
  },
  alarm: {
    category: 'alarm',
    displayName: '⚡ SECURITY ALARM DETECTED',
    description: 'Fire or high-pitched security alarm sounding',
    priority: 'high',
    severity: 'critical',
    iconName: 'ShieldAlert',
    hapticPattern: [800, 150, 800, 150, 1000],
    confidenceThreshold: 0.70,
  },
  horn: {
    category: 'horn',
    displayName: '🚗 CAR HORN DETECTED',
    description: 'Vehicle horn or low-frequency blast',
    priority: 'medium',
    severity: 'high',
    iconName: 'Car',
    hapticPattern: [600, 120, 600, 120, 600],
    confidenceThreshold: 0.70,
  },
  doorbell: {
    category: 'doorbell',
    displayName: '🔔 CALLING BELL / DOORBELL DETECTED',
    description: 'Calling bell or door chime ringing',
    priority: 'low',
    severity: 'medium',
    iconName: 'Bell',
    hapticPattern: [400, 100, 400],
    confidenceThreshold: 0.70,
  },
  knock: {
    category: 'knock',
    displayName: '🚪 DOOR KNOCK DETECTED',
    description: 'Knocking sound nearby',
    priority: 'low',
    severity: 'medium',
    iconName: 'DoorOpen',
    hapticPattern: [350, 80, 350],
    confidenceThreshold: 0.70,
  },
  general: {
    category: 'general',
    displayName: '🔊 IMPORTANT LOUD SOUND DETECTED',
    description: 'Environmental sound spike detected',
    priority: 'low',
    severity: 'info',
    iconName: 'Volume2',
    hapticPattern: [250, 80, 250],
    confidenceThreshold: 0.70,
  },
};

const EMERGENCY_KEYWORD_PATTERN =
  /\b(help|fire|emergency|police|danger|stop|get\s+back|call\s+112|call\s+(?:an\s+)?ambulance|save\s+me)\b/i;

export function matchEmergencyKeyword(transcript: string): string | null {
  const match = transcript.match(EMERGENCY_KEYWORD_PATTERN);
  return match ? match[1].toLowerCase().replace(/\s+/g, ' ') : null;
}

export type VocalEffortTier =
  | 'normal_conversation'
  | 'standard_shout'
  | 'emergency_scream'
  | 'peak_scream';

export function estimateApproxDbSpl(avgVol: number): number {
  const clamped = Math.min(255, Math.max(0, avgVol));
  return Math.min(130, Math.round(45 + (clamped / 140) * 85));
}

export function getVocalEffortTier(approxDb: number): VocalEffortTier {
  if (approxDb >= 120) return 'peak_scream';
  if (approxDb >= 100) return 'emergency_scream';
  if (approxDb >= 85) return 'standard_shout';
  return 'normal_conversation';
}

export function classifySpectrum(
  dataArray: Uint8Array,
  sampleRate = 48000,
  fftSize = 1024
): {
  category: SoundCategory | null;
  confidence: number;
  avgVol: number;
  speechBandAvg: number;
  approxDb: number;
  vocalTier: VocalEffortTier;
  customTitle?: string;
  customDescription?: string;
} {
  const bufferLength = dataArray.length;
  if (bufferLength === 0) {
    return {
      category: null,
      confidence: 0,
      avgVol: 0,
      speechBandAvg: 0,
      approxDb: 45,
      vocalTier: 'normal_conversation',
    };
  }

  const hzPerBin = sampleRate / fftSize;
  let totalSum = 0;
  let lowSum = 0;
  let lowCount = 0;
  let hornSum = 0;
  let hornCount = 0;
  let hornPeak = 0;
  let speechSum = 0;
  let speechCount = 0;
  let bellSum = 0;
  let bellCount = 0;
  let bellPeak = 0;
  let highSum = 0;
  let highCount = 0;
  let highPeak = 0;

  for (let i = 0; i < bufferLength; i++) {
    const val = dataArray[i];
    const hz = i * hzPerBin;
    totalSum += val;

    if (hz >= 80 && hz < 320) {
      lowSum += val;
      lowCount++;
    } else if (hz >= 320 && hz <= 650) {
      hornSum += val;
      hornCount++;
      if (val > hornPeak) hornPeak = val;
    }

    if (hz >= 800 && hz <= 3000) {
      speechSum += val;
      speechCount++;
    }
    if (hz >= 1000 && hz <= 2800) {
      bellSum += val;
      bellCount++;
      if (val > bellPeak) bellPeak = val;
    }
    if (hz > 2800 && hz <= 7500) {
      highSum += val;
      highCount++;
      if (val > highPeak) highPeak = val;
    }
  }

  const avgVol = Math.round(totalSum / bufferLength);
  const approxDb = estimateApproxDbSpl(avgVol);
  const vocalTier = getVocalEffortTier(approxDb);
  const lowAvg = lowSum / Math.max(1, lowCount);
  const hornAvg = hornSum / Math.max(1, hornCount);
  const speechAvg = speechSum / Math.max(1, speechCount);
  const bellAvg = bellSum / Math.max(1, bellCount);
  const highAvg = highSum / Math.max(1, highCount);
  const speechBandAvg = (lowAvg + hornAvg + speechAvg) / 3;

  // 1. EMERGENCY SIREN / ALARM (>2.8kHz strong high-frequency tone)
  if (highPeak >= 150 && highAvg > 28 && highAvg > hornAvg * 1.3 && highAvg > lowAvg * 1.3) {
    return { category: 'siren', confidence: 0.95, avgVol, speechBandAvg, approxDb, vocalTier };
  }

  // 2. DOORBELL / CHIME (tonal 1kHz - 2.8kHz chime)
  if (bellPeak >= 165 && bellAvg > 35 && bellAvg > hornAvg * 1.35) {
    return { category: 'doorbell', confidence: 0.88, avgVol, speechBandAvg, approxDb, vocalTier };
  }

  // 3. CAR HORN (loud, narrowband tonal blast in 320-650 Hz — rejects broadband human voice!)
  const isTonalHornPeak = hornPeak >= 170 && hornAvg >= 75 && hornPeak / Math.max(1, hornAvg) >= 1.35;
  const dominatesSpeech = hornAvg > speechAvg * 2.1 && hornAvg > lowAvg * 1.45;
  if (isTonalHornPeak && dominatesSpeech) {
    return { category: 'horn', confidence: 0.86, avgVol, speechBandAvg, approxDb, vocalTier };
  }

  // 4. VOCAL EFFORT & REAL-WORLD dB EQUIVALENT TIERS
  if (vocalTier === 'peak_scream') {
    return {
      category: 'siren',
      confidence: 0.96,
      avgVol,
      speechBandAvg,
      approxDb,
      vocalTier,
      customTitle: `🚨 PEAK SCREAM / SIREN LEVEL (~${approxDb} dB)`,
      customDescription: 'World-record scream / emergency siren or thunder intensity (120–129+ dB)',
    };
  }

  if (vocalTier === 'emergency_scream') {
    return {
      category: 'alarm',
      confidence: 0.9,
      avgVol,
      speechBandAvg,
      approxDb,
      vocalTier,
      customTitle: `⚡ FULL EMERGENCY SCREAM (~${approxDb} dB)`,
      customDescription: 'High-intensity emergency vocal scream (100–110+ dB motorcycle/chainsaw equivalent)',
    };
  }

  if (vocalTier === 'standard_shout') {
    return {
      category: 'general',
      confidence: 0.82,
      avgVol,
      speechBandAvg,
      approxDb,
      vocalTier,
      customTitle: `🔊 STANDARD SHOUT (~${approxDb} dB)`,
      customDescription: 'Raised voice / shout detected (85–95 dB blender/heavy traffic equivalent)',
    };
  }

  // Normal conversation (60–65 dB) & quiet office ambient -> do not trigger false alerts
  return { category: null, confidence: 0, avgVol, speechBandAvg, approxDb, vocalTier };
}

class SoundClassifier {
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private isListening = false;
  private currentVolume = 0;
  private alertCallback: SoundAlertCallback | null = null;
  private keywordCallback: EmergencyKeywordCallback | null = null;
  private animationFrameId: number | null = null;
  private speechRecognition: any = null;

  private lastAlertTimeByCategory: Map<SoundCategory, number> = new Map();
  private duplicateCooldownMs = 2000; // Fast 2s cooldown between alerts
  private windowHistory: SoundCategory[] = [];

  private mediaStream: MediaStream | null = null;
  private lastCloudKeywordCheck = 0;
  private lastKeywordTriggerTime = 0;
  private isCloudKeywordChecking = false;
  private sustainedScreamFrames = 0;

  public isMonitoring(): boolean {
    return this.isListening;
  }

  public getLiveVolume(): number {
    return this.currentVolume;
  }

  public async start(onAlert: SoundAlertCallback, onKeywordDetected?: EmergencyKeywordCallback): Promise<boolean> {
    this.alertCallback = onAlert;
    this.keywordCallback = onKeywordDetected || null;

    if (this.isListening) return true;

    try {
      if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        return false;
      }

      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
      });

      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      this.audioContext = new AudioCtxClass();
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      const source = this.audioContext.createMediaStreamSource(this.mediaStream);
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 1024;
      source.connect(this.analyser);

      this.isListening = true;

      // 1. REAL-TIME SPECTRAL ENERGY BAND ANALYSIS LOOP
      const analyzeLoop = () => {
        if (!this.isListening || !this.analyser) return;

        const bufferLength = this.analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufferLength);
        this.analyser.getByteFrequencyData(dataArray);

        const sampleRate = this.audioContext?.sampleRate || 48000;
        const fftSize = this.analyser.fftSize || 1024;
        const classified = classifySpectrum(dataArray, sampleRate, fftSize);

        this.currentVolume = Math.min(100, Math.round((classified.avgVol / 128) * 100));

        if (classified.category && classified.confidence >= 0.70) {
          this.processPredictionThroughAlertEngine(
            classified.category,
            classified.customTitle,
            classified.customDescription
          );
        } else {
          this.windowHistory = [];
        }

        // Non-verbal panic scream (100-129 dB sustained ~200ms) triggers cancellable SOS countdown
        if (
          classified.vocalTier === 'emergency_scream' ||
          classified.vocalTier === 'peak_scream'
        ) {
          this.sustainedScreamFrames += 1;
          if (this.sustainedScreamFrames >= 12) {
            const now = Date.now();
            if (now - this.lastKeywordTriggerTime > 15000) {
              this.lastKeywordTriggerTime = now;
              this.sustainedScreamFrames = 0;
              if (this.keywordCallback) {
                this.keywordCallback('non-verbal scream');
              }
            }
          }
        } else {
          this.sustainedScreamFrames = 0;
        }

        // On Android WebView (no WebSpeech), check spoken emergency keywords only on clear speech-band activity
        if (!this.speechRecognition && classified.speechBandAvg > 18) {
          this.checkCloudEmergencyKeywords();
        }

        this.animationFrameId = requestAnimationFrame(analyzeLoop);
      };

      analyzeLoop();

      // 2. REAL-TIME KEYWORD-BASED SOS RECOGNITION
      this.initKeywordRecognition();

      return true;
    } catch (err) {
      console.warn('Microphone stream error in soundClassifier:', err);
      return false;
    }
  }

  private initKeywordRecognition() {
    const SpeechRecognitionClass = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionClass) return;

    try {
      this.speechRecognition = new SpeechRecognitionClass();
      this.speechRecognition.continuous = true;
      this.speechRecognition.interimResults = true;
      this.speechRecognition.lang = 'en-IN';

      this.speechRecognition.onresult = (event: any) => {
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          if (!event.results[i].isFinal) continue;
          const transcript = event.results[i][0].transcript || '';
          const matchedKw = matchEmergencyKeyword(transcript);
          if (matchedKw) {
            const now = Date.now();
            if (now - this.lastKeywordTriggerTime > 10000) {
              this.lastKeywordTriggerTime = now;
              console.warn(`🚨 EMERGENCY KEYWORD DETECTED IN REAL-TIME: "${matchedKw}"`);
              if (this.keywordCallback) {
                this.keywordCallback(matchedKw);
              }
            }
            break;
          }
        }
      };

      this.speechRecognition.onerror = (e: any) => {
        if (e.error !== 'no-speech' && e.error !== 'aborted') {
          console.warn('Speech keyword recognition error:', e.error);
        }
      };

      this.speechRecognition.onend = () => {
        if (this.isListening && this.speechRecognition) {
          try {
            this.speechRecognition.start();
          } catch {}
        }
      };

      this.speechRecognition.start();
    } catch (err) {
      console.warn('Keyword recognition setup failed:', err);
    }
  }

  private checkCloudEmergencyKeywords(): void {
    const now = Date.now();
    if (
      !this.isListening ||
      !this.mediaStream ||
      !this.keywordCallback ||
      this.isCloudKeywordChecking ||
      now - this.lastCloudKeywordCheck < 3500 ||
      typeof MediaRecorder === 'undefined' ||
      !isAiProxyConfigured()
    ) {
      return;
    }

    this.lastCloudKeywordCheck = now;
    this.isCloudKeywordChecking = true;

    try {
      const mimeCandidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const supportedMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = supportedMime
        ? new MediaRecorder(this.mediaStream, { mimeType: supportedMime })
        : new MediaRecorder(this.mediaStream);
      const chunks: BlobPart[] = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          if (blob.size < 2500 || !this.isListening) return;

          const ext = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
          const audioBase64 = await blobToBase64(blob);
          const proxyRes = await postToAiProxy<{ text?: string }>(
            '/api/stt',
            { audioBase64, mimeType: blob.type || 'audio/webm', filename: `kw.${ext}` },
            5000
          );
          const transcript = proxyRes.ok ? proxyRes.data?.text?.trim() || '' : '';

          const matchedKw = matchEmergencyKeyword(transcript);
          if (matchedKw) {
            const triggerNow = Date.now();
            if (triggerNow - this.lastKeywordTriggerTime > 10000) {
              this.lastKeywordTriggerTime = triggerNow;
              if (this.keywordCallback) this.keywordCallback(matchedKw);
            }
          }
        } finally {
          this.isCloudKeywordChecking = false;
        }
      };

      recorder.start();
      setTimeout(() => {
        if (recorder.state === 'recording') {
          recorder.stop();
        } else {
          this.isCloudKeywordChecking = false;
        }
      }, 2500);
    } catch {
      this.isCloudKeywordChecking = false;
    }
  }

  private processPredictionThroughAlertEngine(
    category: SoundCategory,
    customTitle?: string,
    customDescription?: string
  ): void {
    this.windowHistory.push(category);
    if (this.windowHistory.length > 5) this.windowHistory.shift();

    // Require 5 consecutive matching frames (~85ms) to reject brief voice transients
    if (this.windowHistory.length < 5 || !this.windowHistory.every((c) => c === category)) {
      return;
    }

    const now = Date.now();
    const lastTime = this.lastAlertTimeByCategory.get(category) || 0;
    if (now - lastTime < this.duplicateCooldownMs) return;

    this.lastAlertTimeByCategory.set(category, now);

    const config = VALIDATED_SOUND_CONFIGS[category] || VALIDATED_SOUND_CONFIGS.general;

    const soundEvent: EnvironmentalAlert = {
      id: `alert-${Date.now()}`,
      category,
      title: customTitle || config.displayName,
      description: customDescription || config.description,
      severity: config.severity,
      timestamp: now,
      iconName: config.iconName,
    };

    if (hapticService.isSupported()) {
      try {
        hapticService.triggerHighIntensitySoundVibration(config.severity);
      } catch {}
    }

    if (this.alertCallback) {
      this.alertCallback(soundEvent);
    }
  }

  public stop(): void {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    if (this.mediaStream) {
      try {
        this.mediaStream.getTracks().forEach((track) => track.stop());
      } catch {}
      this.mediaStream = null;
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close();
      this.audioContext = null;
    }
    if (this.speechRecognition) {
      try {
        this.speechRecognition.stop();
      } catch {}
      this.speechRecognition = null;
    }
    this.analyser = null;
    this.isListening = false;
    this.currentVolume = 0;
    this.windowHistory = [];
  }

  public simulateAlert(category: SoundCategory = 'siren'): void {
    const config = VALIDATED_SOUND_CONFIGS[category] || VALIDATED_SOUND_CONFIGS.siren;

    const soundEvent: EnvironmentalAlert = {
      id: `sim-alert-${Date.now()}`,
      category,
      title: config.displayName,
      description: config.description,
      severity: config.severity,
      timestamp: Date.now(),
      iconName: config.iconName,
    };

    if (hapticService.isSupported()) {
      try {
        hapticService.triggerHighIntensitySoundVibration(config.severity);
      } catch {}
    }

    if (this.alertCallback) {
      this.alertCallback(soundEvent);
    }
  }
}

export const soundClassifier = new SoundClassifier();
