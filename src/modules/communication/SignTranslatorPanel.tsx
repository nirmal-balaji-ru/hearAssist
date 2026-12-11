import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Camera, CameraOff, Sparkles, Hand } from 'lucide-react';
import { signLanguageService } from '../../services/signLanguageService';
import { hapticService } from '../../services/hapticService';

interface Props {
  onSignRecognized: (text: string, source: 'mediapipe' | 'groq-vision') => void;
}

export const SignTranslatorPanel: React.FC<Props> = ({ onSignRecognized }) => {
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);
  const [statusLabel, setStatusLabel] = useState('Front camera ready for hybrid sign translation');
  const [lastSign, setLastSign] = useState<{ text: string; source: 'mediapipe' | 'groq-vision' } | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const isActiveRef = useRef(false);

  // Hybrid state refs
  const lastFrameCheckRef = useRef(0);
  const stableSignRef = useRef<{ text: string; count: number }>({ text: '', count: 0 });
  const lastEmittedRef = useRef<{ text: string; time: number }>({ text: '', time: 0 });
  const unknownHandFramesRef = useRef(0);
  const isGroqRunningRef = useRef(false);
  const lastGroqCallRef = useRef(0);

  const stopCamera = useCallback(() => {
    isActiveRef.current = false;
    setIsCameraActive(false);
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (canvasRef.current) {
      const ctx = canvasRef.current.getContext('2d');
      ctx?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    }
    signLanguageService.dispose();
    setStatusLabel('Front camera stopped');
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  const emitRecognizedSign = useCallback(
    (text: string, source: 'mediapipe' | 'groq-vision') => {
      const now = Date.now();
      if (lastEmittedRef.current.text === text && now - lastEmittedRef.current.time < 3000) {
        return;
      }
      lastEmittedRef.current = { text, time: now };
      setLastSign({ text, source });
      hapticService.vibrate([25, 25]);
      onSignRecognized(text, source);
    },
    [onSignRecognized]
  );

  const runGroqFallback = useCallback(async () => {
    if (!videoRef.current || isGroqRunningRef.current || !isActiveRef.current) return;
    const now = Date.now();
    if (now - lastGroqCallRef.current < 3500) return;

    isGroqRunningRef.current = true;
    lastGroqCallRef.current = now;
    setStatusLabel('Unrecognized by local model → Checking Groq Vision AI...');

    try {
      const res = await signLanguageService.recognizeWithGroqVision(videoRef.current);
      if (!isMountedRef.current || !isActiveRef.current) return;
      if (res && res.text) {
        emitRecognizedSign(res.text, 'groq-vision');
        setStatusLabel(`AI Fallback recognized: "${res.text}"`);
      } else {
        setStatusLabel('Show a clear hand sign in front of camera');
      }
    } finally {
      isGroqRunningRef.current = false;
    }
  }, [emitRecognizedSign]);

  const runSingleFrame = useCallback(() => {
    if (!isActiveRef.current || !videoRef.current || !canvasRef.current) return;

    const now = performance.now();
    if (now - lastFrameCheckRef.current >= 100) {
      lastFrameCheckRef.current = now;
      const video = videoRef.current;
      const canvas = canvasRef.current;

      if (video.videoWidth > 0 && canvas.width !== video.videoWidth) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
      }

      const hands = signLanguageService.detectVideoFrame(video, now);
      signLanguageService.drawLandmarks(canvas, hands);

      if (hands.length > 0) {
        // PRIORITY 1 (Option B): Try on-device MediaPipe classifier first
        const localMatch = signLanguageService.classifyOptionB(hands);

        if (localMatch) {
          // Option B matched -> DO NOT call Option A (Groq Vision)
          unknownHandFramesRef.current = 0;

          if (stableSignRef.current.text === localMatch.text) {
            stableSignRef.current.count += 1;
          } else {
            stableSignRef.current = { text: localMatch.text, count: 1 };
          }

          setStatusLabel(`Tracking locally: ${localMatch.text}`);
          if (stableSignRef.current.count >= 4) {
            emitRecognizedSign(localMatch.text, 'mediapipe');
          }
        } else {
          // Hand visible, not in Option B vocabulary -> Immediate Option A fallback after 8 frames (~0.8s)
          stableSignRef.current = { text: '', count: 0 };
          unknownHandFramesRef.current += 1;
          if (unknownHandFramesRef.current >= 8) {
            unknownHandFramesRef.current = 0;
            void runGroqFallback();
          } else {
            setStatusLabel('Hand detected (checking local signs...)');
          }
        }
      } else {
        stableSignRef.current = { text: '', count: 0 };
        unknownHandFramesRef.current = 0;
        if (!isGroqRunningRef.current) {
          setStatusLabel('Show your hand sign to the front camera');
        }
      }
    }
  }, [emitRecognizedSign, runGroqFallback]);

  // Attach MediaStream once <video> mounts after isCameraActive becomes true
  useEffect(() => {
    if (!isCameraActive || !videoRef.current || !streamRef.current) return;
    const videoEl = videoRef.current;
    videoEl.srcObject = streamRef.current;
    videoEl.play().catch((err) => {
      console.warn('Video play error:', err);
    });
    const tick = () => {
      if (!isActiveRef.current) return;
      runSingleFrame();
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isCameraActive, runSingleFrame]);

  const startCamera = async () => {
    setCameraError(null);
    setIsInitializing(true);
    hapticService.vibrate(25);

    try {
      const modelReady = await signLanguageService.ensureInitialized();
      if (!isMountedRef.current) return;

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Camera API is not supported on this device.');
        setIsInitializing(false);
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });

      if (!isMountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      isActiveRef.current = true;
      setIsCameraActive(true);
      setStatusLabel(
        modelReady
          ? 'MediaPipe local model active (Groq Vision fallback ready)'
          : 'Groq Vision AI mode active'
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Camera permission denied';
      setCameraError(`Unable to access front camera: ${msg}`);
      stopCamera();
    } finally {
      if (isMountedRef.current) setIsInitializing(false);
    }
  };

  return (
    <div
      className="card"
      style={{
        padding: '0.9rem 1rem',
        borderRadius: '18px',
        backgroundColor: '#ffffff',
        border: '1.5px solid var(--border-card)',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.7rem',
        marginBottom: 0,
      }}
    >
      {/* Header Row */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
          <div
            style={{
              width: '34px',
              height: '34px',
              borderRadius: '10px',
              backgroundColor: 'var(--teal-50)',
              color: 'var(--teal-600)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Hand size={18} />
          </div>
          <div>
            <div style={{ fontSize: '0.85rem', fontWeight: 900, color: 'var(--text-primary)' }}>
              Sign Language → Text (Front Camera)
            </div>
            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
              On-device MediaPipe first • Instant Groq Vision fallback
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={isCameraActive ? stopCamera : startCamera}
          disabled={isInitializing}
          className={`btn ${isCameraActive ? 'btn-secondary' : 'btn-primary'}`}
          style={{ fontSize: '0.74rem', padding: '0.4rem 0.75rem', borderRadius: '12px', flexShrink: 0 }}
        >
          {isCameraActive ? (
            <>
              <CameraOff size={14} /> Stop
            </>
          ) : (
            <>
              <Camera size={14} /> {isInitializing ? 'Loading...' : 'Start Cam'}
            </>
          )}
        </button>
      </div>

      {cameraError && (
        <div style={{ fontSize: '0.75rem', color: '#c53030', backgroundColor: '#fff5f5', border: '1px solid #ffe3e3', padding: '0.5rem 0.7rem', borderRadius: '10px' }}>
          {cameraError}
        </div>
      )}

      {/* Live Front-Camera Video + Landmark Overlay (Full-Width, Non-Overlapping Controls Below) */}
      {isCameraActive && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
          <div
            style={{
              position: 'relative',
              width: '100%',
              height: '260px',
              maxHeight: '40dvh',
              borderRadius: '14px',
              overflow: 'hidden',
              backgroundColor: '#0f172a',
            }}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                transform: 'scaleX(-1)',
              }}
            />
            <canvas
              ref={canvasRef}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                transform: 'scaleX(-1)',
                pointerEvents: 'none',
              }}
            />
          </div>

          {/* Dedicated Status + AI Scan Row Below Video (No Overlap) */}
          <div
            style={{
              backgroundColor: '#f1f5f9',
              color: 'var(--text-primary)',
              padding: '0.45rem 0.65rem',
              borderRadius: '10px',
              fontSize: '0.75rem',
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
            }}
          >
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {statusLabel}
            </span>
            <button
              type="button"
              onClick={() => void runGroqFallback()}
              style={{
                backgroundColor: '#0284c7',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                padding: '0.35rem 0.65rem',
                fontSize: '0.72rem',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                flexShrink: 0,
              }}
            >
              <Sparkles size={12} /> AI Scan
            </button>
          </div>

          {lastSign && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                backgroundColor: lastSign.source === 'mediapipe' ? '#ecfdf5' : '#eff6ff',
                border: `1px solid ${lastSign.source === 'mediapipe' ? '#a7f3d0' : '#bfdbfe'}`,
                borderRadius: '10px',
                padding: '0.45rem 0.75rem',
                fontSize: '0.78rem',
                fontWeight: 800,
                color: lastSign.source === 'mediapipe' ? '#065f46' : '#1e40af',
              }}
            >
              <span>🤟 Detected: "{lastSign.text}"</span>
              <span style={{ fontSize: '0.68rem', opacity: 0.85 }}>
                {lastSign.source === 'mediapipe' ? '⚡ On-Device' : '🤖 Groq Vision'}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
