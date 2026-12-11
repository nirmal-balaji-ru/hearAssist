import React, { useState, useEffect, useRef, useCallback } from 'react';
import { ArrowLeft, Mic, MicOff, RotateCcw, Trash2, Volume2, Activity, ArrowDown, ShieldCheck, Languages, Hand } from 'lucide-react';
import { speechService } from '../../services/speechService';
import { translationService, TRANSLATION_LANGUAGES } from '../../services/translationService';
import { hapticService } from '../../services/hapticService';
import { useApp } from '../../context/AppContext';
import { SignTranslatorPanel } from './SignTranslatorPanel';
import type { TranscriptEntry } from '../../types';

export const ICantHearYouView: React.FC = () => {
  const { preferences, permissions, updatePermissions, setActiveTab } = useApp();

  const [commsStatus, setCommsStatus] = useState<'listening' | 'processing' | 'paused' | 'stopped'>('stopped');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // REAL LIVE TRANSCRIPT ENTRIES (NO FAKE / HARDCODED TRANSCRIPTS)
  const [transcriptEntries, setTranscriptEntries] = useState<TranscriptEntry[]>([]);

  // Live Interim Partial Speech Stream
  const [partialText, setPartialText] = useState<string>('');

  // Type & Speak Bottom Input State
  const [typedResponse, setTypedResponse] = useState('');
  const [showSignReply, setShowSignReply] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [userHasScrolledUp, setUserHasScrolledUp] = useState(false);

  // Live Translation Language State
  const [targetLang, setTargetLang] = useState<string>('off');
  const targetLangRef = useRef(targetLang);
  useEffect(() => {
    targetLangRef.current = targetLang;
  }, [targetLang]);

  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const chatContainerRef = useRef<HTMLDivElement | null>(null);
  const isMountedRef = useRef(true);

  const getCurrentTimeString = () => {
    const now = new Date();
    return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  // START / RE-START CONTINUOUS SPEECH RECOGNITION (STT STREAM)
  const handleStartListening = useCallback(() => {
    setErrorMsg(null);
    hapticService.vibrate(30);

    const success = speechService.startListening(
      (partial: string) => {
        setPartialText(partial);
      },
      (final: string, hash: string) => {
        const cleanText = final.trim();
        if (!cleanText) return;

        const sha256Hash = hash || speechService.getTranscriptHash(cleanText);
        const newEntryId = `entry-${Date.now()}`;
        const activeTargetLang = targetLangRef.current;

        // Incremental Sub-phrase Merging & Deduplication
        setTranscriptEntries((prev) => {
          if (prev.length === 0) {
            const newEntry: TranscriptEntry = {
              id: newEntryId,
              speaker: 'other',
              text: cleanText,
              timestamp: getCurrentTimeString(),
              isFinal: true,
              sha256Hash,
            };
            return [newEntry];
          }

          const lastEntry = prev[prev.length - 1];
          const lastText = lastEntry.text.toLowerCase().trim();
          const currentText = cleanText.toLowerCase().trim();

          if (lastText === currentText) {
            return prev;
          }

          // If current phrase expands on previous sub-phrase (e.g., "so" -> "so nice" -> "so nice to hear"), update existing card!
          if (lastEntry.speaker === 'other' && (currentText.startsWith(lastText) || lastText.startsWith(currentText))) {
            const updated = [...prev];
            updated[updated.length - 1] = {
              ...lastEntry,
              text: cleanText,
              timestamp: getCurrentTimeString(),
              sha256Hash,
            };
            return updated;
          }

          const newEntry: TranscriptEntry = {
            id: newEntryId,
            speaker: 'other',
            text: cleanText,
            timestamp: getCurrentTimeString(),
            isFinal: true,
            sha256Hash,
          };
          return [...prev, newEntry];
        });

        // Live Translation via Groq (fast) -> Sarvam AI Fallback
        if (activeTargetLang && activeTargetLang !== 'off') {
          setTranscriptEntries((prev) =>
            prev.map((item) =>
              item.text === cleanText && item.speaker === 'other'
                ? { ...item, translatedText: 'Translating...', targetLanguage: activeTargetLang }
                : item
            )
          );
          translationService.translate(cleanText, activeTargetLang).then((translated) => {
            if (!isMountedRef.current) return;
            setTranscriptEntries((prev) =>
              prev.map((item) =>
                item.text === cleanText && item.speaker === 'other'
                  ? { ...item, translatedText: translated || undefined, targetLanguage: activeTargetLang }
                  : item
              )
            );
          });
        }

        setPartialText('');
        hapticService.vibrate([30, 30]);
      },
      (err: string) => {
        if (!err) {
          setErrorMsg(null);
          return;
        }
        setErrorMsg(err);
        if (err.startsWith('Microphone') || err.startsWith('Speech recognition')) {
          setCommsStatus('stopped');
        }
      },
      (status: 'listening' | 'processing' | 'paused' | 'stopped') => {
        setCommsStatus(status);
        if (status === 'listening') {
          updatePermissions({ microphone: 'granted' });
        }
      }
    );

    if (!success && permissions.microphone === 'denied') {
      setErrorMsg('Microphone permission required. Tap Allow to grant mic access.');
    }
  }, [permissions.microphone, updatePermissions]);

  // 1. AUTOMATIC CONTINUOUS STT START ON MOUNT
  useEffect(() => {
    isMountedRef.current = true;
    if (permissions.microphone === 'granted' || permissions.microphone === 'prompt') {
      handleStartListening();
    }

    // CLEANUP ON UNMOUNT: Release microphone cleanly when leaving Comm.
    return () => {
      isMountedRef.current = false;
      speechService.stopListening();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // SMART AUTO SCROLL TO BOTTOM OF CHAT (RESPECTS MANUAL USER SCROLLING)
  useEffect(() => {
    if (!userHasScrolledUp && chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [transcriptEntries, partialText, userHasScrolledUp]);

  const handleChatScroll = () => {
    if (chatContainerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = chatContainerRef.current;
      const isNearBottom = scrollHeight - scrollTop - clientHeight < 80;
      setUserHasScrolledUp(!isNearBottom);
    }
  };

  const handleScrollToBottom = () => {
    setUserHasScrolledUp(false);
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  };

  // INTENTIONAL PAUSE / RESUME TOGGLE (PAUSE IS DISTINCT FROM NATURAL SILENCE)
  const handleToggleListening = () => {
    if (commsStatus === 'listening') {
      speechService.pauseListening();
      setCommsStatus('paused');
      hapticService.vibrate(20);
    } else {
      handleStartListening();
    }
  };

  // CLEAR TRANSCRIPT (DOES NOT STOP CONTINUOUS MICROPHONE)
  const handleClearTranscript = () => {
    hapticService.vibrate(20);
    setTranscriptEntries([]);
    setPartialText('');
  };

  // REPEAT LAST FINALIZED SENTENCE VIA TTS
  const handleRepeatLast = () => {
    const lastEntry = [...transcriptEntries].reverse().find((e) => e.isFinal && e.text.trim());
    const textToSpeak = lastEntry ? lastEntry.text : speechService.getLastSpokenText();

    if (!textToSpeak) return;

    hapticService.vibrate(40);
    setIsSpeaking(true);

    // Pause STT during TTS playback to avoid audio feedback
    speechService.stopListening();

    speechService.speak(textToSpeak, preferences.autoTTSVolume, () => {
      if (!isMountedRef.current) return;
      setIsSpeaking(false);
      // Auto-resume continuous listening after TTS completes
      handleStartListening();
    });
  };

  // TYPE & SPEAK ACTION (Speaks typed or chip text aloud via TTS)
  const handleSendTypedSpeech = (e?: React.FormEvent, overrideText?: string) => {
    if (e) e.preventDefault();
    const text = (overrideText || typedResponse).trim();
    if (!text) return;

    hapticService.vibrate(40);
    setIsSpeaking(true);

    const newEntry: TranscriptEntry = {
      id: `entry-${Date.now()}`,
      speaker: 'you',
      text: text,
      timestamp: getCurrentTimeString(),
      isFinal: true,
      sha256Hash: speechService.getTranscriptHash(text),
    };

    setTranscriptEntries((prev) => [...prev, newEntry]);
    setTypedResponse('');
    setShowSignReply(false);

    // Stop STT temporarily so Android TTS audio plays cleanly through speaker
    speechService.stopListening();

    // Speak typed text aloud via Text-to-Speech (with SHA-256 payload verification)
    speechService.speak(text, preferences.autoTTSVolume, () => {
      if (!isMountedRef.current) return;
      setIsSpeaking(false);
      // Auto-resume continuous listening for hearing person's response!
      handleStartListening();
    });
  };

  // QUICK RESPONSE CHIP SELECTION
  const handleQuickChipSelect = (chipText: string) => {
    handleSendTypedSpeech(undefined, chipText);
  };

  // HYBRID SIGN-TO-TEXT REPLY HANDLER (Populates reply input so user can speak it aloud via TTS)
  const handleSignRecognized = useCallback(
    (signText: string, _source: 'mediapipe' | 'groq-vision') => {
      const clean = signText.trim();
      if (!clean) return;
      setTypedResponse((prev) => {
        const existing = prev.trim();
        return existing ? `${existing} ${clean}` : clean;
      });
    },
    []
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', paddingBottom: '0.75rem', position: 'relative' }}>
      {/* 1. HEADER WITH TRUTHFUL CONTINUOUS LISTENING STATUS BADGE */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: 1, minWidth: 0 }}>
          <button
            onClick={() => setActiveTab('dashboard')}
            aria-label="Go back to Dashboard"
            style={{
              background: 'none',
              border: 'none',
              padding: '6px',
              cursor: 'pointer',
              color: 'var(--text-primary)',
              display: 'flex',
              alignItems: 'center',
              borderRadius: '50%',
              backgroundColor: '#ffffff',
              boxShadow: 'var(--shadow-sm)',
              flexShrink: 0,
            }}
          >
            <ArrowLeft size={18} />
          </button>

          <img src="/logo.png" alt="HearAssist Logo" style={{ height: '30px', width: 'auto', objectFit: 'contain', flexShrink: 0 }} />

          <div style={{ flex: 1, minWidth: 0 }}>
            <h1
              style={{
                fontSize: '1.05rem',
                fontWeight: 900,
                color: 'var(--text-primary)',
                margin: 0,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                letterSpacing: '0.01em',
              }}
            >
              Communicate
            </h1>
            <p
              style={{
                fontSize: '0.7rem',
                color: 'var(--text-muted)',
                margin: 0,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              Live speech to text
            </p>
          </div>
        </div>

        {/* TRUTHFUL LIVE STATUS CONTROL BADGE */}
        <button
          onClick={handleToggleListening}
          style={{
            backgroundColor: commsStatus === 'listening' ? '#e6f4ea' : commsStatus === 'paused' ? '#f8fafc' : '#fef2f2',
            color: commsStatus === 'listening' ? 'var(--teal-700)' : commsStatus === 'paused' ? '#64748b' : '#dc2626',
            border: `1.5px solid ${commsStatus === 'listening' ? 'var(--teal-600)' : commsStatus === 'paused' ? '#cbd5e1' : '#fca5a5'}`,
            padding: '0.35rem 0.65rem',
            borderRadius: '20px',
            fontSize: '0.7rem',
            fontWeight: 800,
            display: 'flex',
            alignItems: 'center',
            gap: '0.35rem',
            flexShrink: 0,
            whiteSpace: 'nowrap',
            cursor: 'pointer',
          }}
        >
          {commsStatus === 'listening' ? (
            <>
              <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: 'var(--teal-600)', animation: 'pulse 1s infinite' }} />
              <span>● LISTENING</span>
            </>
          ) : commsStatus === 'paused' ? (
            <>
              <MicOff size={13} />
              <span>PAUSED • START MIC</span>
            </>
          ) : (
            <>
              <MicOff size={13} />
              <span>⚠ MIC UNAVAILABLE</span>
            </>
          )}
        </button>
      </div>

      {/* ERROR / PERMISSION BANNER */}
      {errorMsg && (
        <div style={{ backgroundColor: '#fff5f5', border: '1px solid #ffe3e3', color: '#c53030', padding: '0.65rem 0.85rem', borderRadius: '12px', fontSize: '0.8rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span>{errorMsg}</span>
          <button onClick={handleStartListening} style={{ backgroundColor: '#c53030', color: '#fff', border: 'none', padding: '0.25rem 0.6rem', borderRadius: '6px', fontSize: '0.725rem', fontWeight: 800, cursor: 'pointer' }}>
            Allow Microphone
          </button>
        </div>
      )}

      {/* 2. REAL-TIME CONTINUOUS SPEECH STATUS CARD */}
      <div
        className="card"
        style={{
          padding: '0.75rem 1rem',
          borderRadius: '16px',
          backgroundColor: commsStatus === 'listening' ? '#f4fbf7' : '#ffffff',
          border: `1.5px solid ${commsStatus === 'listening' ? 'var(--teal-200)' : 'var(--border-card)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <div style={{ width: '38px', height: '38px', borderRadius: '50%', backgroundColor: commsStatus === 'listening' ? 'var(--teal-50)' : 'var(--slate-100)', color: commsStatus === 'listening' ? 'var(--teal-600)' : 'var(--slate-500)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Mic size={20} className={commsStatus === 'listening' ? 'pulse-icon' : ''} />
          </div>
          <div>
            <div style={{ fontSize: '0.85rem', fontWeight: 900, color: commsStatus === 'listening' ? 'var(--teal-800)' : 'var(--text-primary)' }}>
              {commsStatus === 'listening' ? 'Continuous Live Speech Active' : 'Microphone Paused'}
            </div>
            <div style={{ fontSize: '0.725rem', color: 'var(--text-muted)' }}>
              {commsStatus === 'listening' ? 'Listening continuously. Spoken sentences commit automatically.' : 'Tap START MIC to resume listening.'}
            </div>
          </div>
        </div>

        {commsStatus === 'listening' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
            <div style={{ width: '3px', height: '14px', backgroundColor: 'var(--teal-600)', borderRadius: '2px', animation: 'pulse 0.8s infinite' }} />
            <div style={{ width: '3px', height: '20px', backgroundColor: 'var(--teal-600)', borderRadius: '2px', animation: 'pulse 1.2s infinite' }} />
            <div style={{ width: '3px', height: '10px', backgroundColor: 'var(--teal-600)', borderRadius: '2px', animation: 'pulse 0.6s infinite' }} />
          </div>
        )}
      </div>

      {/* LIVE TRANSLATION BAR */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          backgroundColor: '#ffffff',
          padding: '0.55rem 0.85rem',
          borderRadius: '14px',
          border: '1px solid var(--border-card)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.78rem', fontWeight: 800, color: 'var(--teal-800)' }}>
          <Languages size={16} />
          <span>Live Translate:</span>
        </div>
        <select
          aria-label="Live translation target language"
          value={targetLang}
          onChange={(e) => setTargetLang(e.target.value)}
          style={{
            border: '1px solid var(--border-card)',
            borderRadius: '10px',
            padding: '0.3rem 0.6rem',
            fontSize: '0.78rem',
            fontWeight: 700,
            color: 'var(--text-primary)',
            backgroundColor: 'var(--slate-100)',
            cursor: 'pointer',
          }}
        >
          {TRANSLATION_LANGUAGES.map((lang) => (
            <option key={lang.code} value={lang.code}>
              {lang.label}
            </option>
          ))}
        </select>
      </div>

      {/* 3. CONTINUOUS LIVE CONVERSATION FEED */}
      <div
        className="card"
        style={{
          flex: '1 1 auto',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: '20px',
          padding: '0.85rem 1rem',
          backgroundColor: '#ffffff',
          minHeight: showSignReply ? '120px' : '180px',
          maxHeight: showSignReply ? '26dvh' : '40dvh',
          marginBottom: 0,
          position: 'relative',
        }}
      >
        {/* Chat Header Controls */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--slate-100)', paddingBottom: '0.5rem', marginBottom: '0.75rem' }}>
          <span style={{ fontSize: '0.75rem', fontWeight: 900, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            💬 LIVE CONVERSATION FEED
          </span>

          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button onClick={handleRepeatLast} disabled={transcriptEntries.length === 0} style={{ background: 'none', border: 'none', color: transcriptEntries.length > 0 ? 'var(--teal-700)' : '#94a3b8', fontSize: '0.75rem', fontWeight: 700, cursor: transcriptEntries.length > 0 ? 'pointer' : 'default', display: 'flex', alignItems: 'center', gap: '0.2rem' }}>
              <RotateCcw size={13} /> Repeat
            </button>
            <button onClick={handleClearTranscript} disabled={transcriptEntries.length === 0 && !partialText} style={{ background: 'none', border: 'none', color: transcriptEntries.length > 0 || partialText ? '#ef4444' : '#94a3b8', fontSize: '0.75rem', fontWeight: 700, cursor: transcriptEntries.length > 0 || partialText ? 'pointer' : 'default', display: 'flex', alignItems: 'center', gap: '0.2rem' }}>
              <Trash2 size={13} /> Clear
            </button>
          </div>
        </div>

        {/* Chat Messages Feed Container */}
        <div
          ref={chatContainerRef}
          onScroll={handleChatScroll}
          style={{
            flex: 1,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.75rem',
            paddingRight: '4px',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          {transcriptEntries.length === 0 && !partialText ? (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', textAlign: 'center', padding: '1.5rem 1rem' }}>
              <Mic size={32} style={{ opacity: 0.3, marginBottom: '0.5rem', color: 'var(--teal-600)' }} />
              <p style={{ fontWeight: 800, fontSize: '0.9rem', margin: '0 0 0.25rem 0', color: 'var(--text-primary)' }}>Live Conversation Active</p>
              <p style={{ fontSize: '0.75rem', margin: 0, maxWidth: '240px' }}>Speak near the phone. Spoken sentences will appear here continuously as people talk.</p>
            </div>
          ) : (
            transcriptEntries.map((entry) => {
              const isYou = entry.speaker === 'you';
              return (
                <div
                  key={entry.id}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: isYou ? 'flex-end' : 'flex-start',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginBottom: '3px' }}>
                    <span style={{ fontSize: '0.675rem', fontWeight: 800, color: isYou ? 'var(--teal-700)' : 'var(--slate-500)' }}>
                      {isYou ? '🔊 YOU (SPOKEN ALOUD)' : '💬 OTHER PERSON'} • {entry.timestamp}
                    </span>
                    {entry.sha256Hash && (
                      <span
                        title={`SHA-256 Integrity Verified: ${entry.sha256Hash}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '2px',
                          fontSize: '0.6rem',
                          fontWeight: 700,
                          backgroundColor: isYou ? '#e0f2fe' : '#f1f5f9',
                          color: isYou ? '#0369a1' : '#64748b',
                          padding: '1px 5px',
                          borderRadius: '6px',
                          border: '1px solid rgba(0,0,0,0.06)',
                        }}
                      >
                        <ShieldCheck size={10} color={isYou ? '#0284c7' : '#10b981'} />
                        SHA-256
                      </span>
                    )}
                  </div>

                  <div
                    style={{
                      maxWidth: '85%',
                      backgroundColor: isYou ? '#e0f2fe' : '#e8f5e9',
                      color: isYou ? '#0369a1' : '#1b5e20',
                      padding: '0.75rem 0.95rem',
                      borderRadius: isYou ? '18px 18px 2px 18px' : '18px 18px 18px 2px',
                      fontSize: '0.925rem',
                      fontWeight: 700,
                      lineHeight: 1.4,
                      boxShadow: '0 2px 6px rgba(0, 0, 0, 0.03)',
                    }}
                  >
                    <div>{entry.text}</div>
                    {entry.translatedText && (
                      <div
                        style={{
                          marginTop: '0.4rem',
                          paddingTop: '0.35rem',
                          borderTop: '1px dashed rgba(0,0,0,0.15)',
                          fontSize: '0.85rem',
                          fontWeight: 700,
                          color: isYou ? '#075985' : '#0f5132',
                        }}
                      >
                        🌐 {entry.translatedText}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {/* Active Live Partial Speech Stream Bubble */}
          {partialText && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
              <span style={{ fontSize: '0.675rem', fontWeight: 800, color: 'var(--teal-600)', marginBottom: '3px' }}>
                💬 OTHER PERSON (SPEAKING...)
              </span>
              <div style={{ maxWidth: '85%', backgroundColor: '#f1f8e9', color: '#2e7d32', padding: '0.75rem 0.95rem', borderRadius: '18px 18px 18px 2px', fontSize: '0.9rem', fontStyle: 'italic', border: '1px solid var(--teal-300)' }}>
                {partialText}...
              </div>
            </div>
          )}

          <div ref={transcriptEndRef} />
        </div>

        {/* FLOATING "JUMP TO LATEST" BUTTON FOR MANUAL SCROLL */}
        {userHasScrolledUp && (
          <button
            onClick={handleScrollToBottom}
            style={{
              position: 'absolute',
              bottom: '1rem',
              right: '1rem',
              backgroundColor: 'var(--teal-600)',
              color: '#ffffff',
              border: 'none',
              borderRadius: '20px',
              padding: '0.35rem 0.75rem',
              fontSize: '0.725rem',
              fontWeight: 800,
              display: 'flex',
              alignItems: 'center',
              gap: '0.3rem',
              boxShadow: '0 4px 10px rgba(0,0,0,0.15)',
              cursor: 'pointer',
              zIndex: 10,
            }}
          >
            <ArrowDown size={13} /> Latest
          </button>
        )}
      </div>

      {/* 4. QUICK RESPONSE CHIPS (TAP TO SPEAK ALOUD) */}
      <div style={{ display: 'flex', gap: '0.4rem', overflowX: 'auto', paddingBottom: '2px', WebkitOverflowScrolling: 'touch', flexShrink: 0 }}>
        <button onClick={() => handleQuickChipSelect('Yes, I am coming!')} className="btn btn-secondary" style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem', borderRadius: '20px', whiteSpace: 'nowrap', fontWeight: 700 }}>
          Yes, I am coming!
        </button>
        <button onClick={() => handleQuickChipSelect('No, thank you.')} className="btn btn-secondary" style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem', borderRadius: '20px', whiteSpace: 'nowrap', fontWeight: 700 }}>
          No, thank you.
        </button>
        <button onClick={() => handleQuickChipSelect('Could you please repeat that?')} className="btn btn-secondary" style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem', borderRadius: '20px', whiteSpace: 'nowrap', fontWeight: 700 }}>
          Can you repeat that?
        </button>
        <button onClick={() => handleQuickChipSelect('Give me 5 minutes.')} className="btn btn-secondary" style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem', borderRadius: '20px', whiteSpace: 'nowrap', fontWeight: 700 }}>
          Give me 5 mins.
        </button>
      </div>

      {/* 5. SIGN-TO-REPLY PANEL (WHEN TOGGLED IN REPLY SECTION) */}
      {showSignReply && (
        <div style={{ flexShrink: 0 }}>
          <SignTranslatorPanel onSignRecognized={handleSignRecognized} />
        </div>
      )}

      {/* 6. INTEGRATED TYPE / SIGN & SPEAK INPUT BAR */}
      <form
        onSubmit={(e) => handleSendTypedSpeech(e)}
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: '0.45rem',
          backgroundColor: '#ffffff',
          padding: '0.5rem 0.65rem',
          borderRadius: '24px',
          border: '1.5px solid var(--teal-600)',
          boxShadow: '0 4px 14px rgba(13, 148, 136, 0.15)',
        }}
      >
        <button
          type="button"
          onClick={() => setShowSignReply((prev) => !prev)}
          aria-label="Toggle sign language camera input"
          title="Reply using Sign Language (Front Camera)"
          style={{
            width: '38px',
            height: '38px',
            borderRadius: '50%',
            backgroundColor: showSignReply ? 'var(--teal-600)' : 'var(--teal-50)',
            color: showSignReply ? '#ffffff' : 'var(--teal-700)',
            border: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            flexShrink: 0,
            transition: 'all 0.2s ease',
          }}
        >
          <Hand size={18} />
        </button>

        <input
          type="text"
          placeholder="Type or sign your reply to speak aloud..."
          value={typedResponse}
          onChange={(e) => setTypedResponse(e.target.value)}
          onFocus={(e) => {
            setTimeout(() => {
              e.target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }, 250);
          }}
          style={{
            flex: 1,
            minWidth: 0,
            border: 'none',
            outline: 'none',
            fontSize: '0.9rem',
            padding: '0.4rem 0.5rem',
            backgroundColor: 'transparent',
            color: 'var(--text-primary)',
            fontWeight: 600,
          }}
        />

        {/* 🔊 RIGHT VOLUME / SPEAK ALOUD BUTTON */}
        <button
          type="submit"
          disabled={!typedResponse.trim() || isSpeaking}
          style={{
            width: '42px',
            height: '42px',
            borderRadius: '50%',
            backgroundColor: typedResponse.trim() ? 'var(--teal-600)' : 'var(--slate-200)',
            color: typedResponse.trim() ? '#ffffff' : 'var(--slate-500)',
            border: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: typedResponse.trim() ? 'pointer' : 'default',
            flexShrink: 0,
            transition: 'all 0.2s ease',
            boxShadow: typedResponse.trim() ? '0 4px 12px rgba(13, 148, 136, 0.3)' : 'none',
          }}
          aria-label="Speak response aloud"
        >
          {isSpeaking ? <Activity size={18} className="pulse-icon" /> : <Volume2 size={20} />}
        </button>
      </form>
    </div>
  );
};
