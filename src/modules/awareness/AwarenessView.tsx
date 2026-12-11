import React, { useState, useEffect } from 'react';
import { ArrowLeft, Bell, Volume2, PhoneCall, Clock, Check, Plus, Activity } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { hapticService } from '../../services/hapticService';
import { soundClassifier } from '../../services/soundClassifier';
import { Modal } from '../../components/common/Modal';

export const AwarenessView: React.FC = () => {
  const {
    isSoundMonitoringActive,
    toggleSoundMonitoring,
    alertsHistory,
    activeAlert,
    clearAlertsHistory,
    setActiveTab,
    reminders,
    toggleReminderStatus,
    addReminderTimer,
  } = useApp();

  // Feature Toggle States
  const [callsAlertsActive, setCallsAlertsActive] = useState(true);
  const [remindersActive, setRemindersActive] = useState(true);

  // Live Microphone Decibel Volume Meter (0-100%)
  const [liveVolume, setLiveVolume] = useState(0);

  useEffect(() => {
    if (!isSoundMonitoringActive) return;
    const interval = setInterval(() => {
      setLiveVolume(soundClassifier.getLiveVolume());
    }, 100);
    return () => clearInterval(interval);
  }, [isSoundMonitoringActive]);

  const displayedVolume = isSoundMonitoringActive ? liveVolume : 0;

  // Add Reminder Modal State
  const [isAddReminderOpen, setIsAddReminderOpen] = useState(false);
  const [newReminderTitle, setNewReminderTitle] = useState('');
  const [newReminderTime, setNewReminderTime] = useState('1 min');

  const handleToggleSoundMonitoring = async () => {
    hapticService.vibrate(30);
    await toggleSoundMonitoring();
  };

  const handleToggleReminderStatus = (id: string) => {
    toggleReminderStatus(id);
  };

  const handleAddPresetTimer = (title: string, seconds: number, icon: string) => {
    hapticService.vibrate(30);
    addReminderTimer(title, seconds, icon);
    setIsAddReminderOpen(false);
  };

  const handleAddReminder = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newReminderTitle.trim();
    if (!title) return;

    hapticService.vibrate(30);
    const timeInput = newReminderTime.trim() || '1 min';

    let totalSeconds = 60; // default 1 min
    if (timeInput.toLowerCase().includes('30 sec')) totalSeconds = 30;
    else if (timeInput.toLowerCase().includes('2 min')) totalSeconds = 120;
    else if (timeInput.toLowerCase().includes('5 min')) totalSeconds = 300;

    addReminderTimer(title, totalSeconds, '⏰');
    setNewReminderTitle('');
    setNewReminderTime('1 min');
    setIsAddReminderOpen(false);
  };

  // Get most recent detected alert or display default real-time listening banner
  const currentLatestAlert = activeAlert || alertsHistory[0];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
      {/* 1. HEADER WITH BACK TRACKING & LOGOO.PNG */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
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
            }}
          >
            <ArrowLeft size={20} />
          </button>

          <img src="/logo.png" alt="HearAssist Logo" style={{ height: '36px', width: 'auto', objectFit: 'contain' }} />

          <div>
            <h1 style={{ fontSize: '1.25rem', fontWeight: 900, color: 'var(--text-primary)', margin: 0, letterSpacing: '0.05em' }}>
              Awareness Hub
            </h1>
            <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '1px' }}>
              Real-time environmental sound detection
            </p>
          </div>
        </div>

        {/* Top Right Bell Icon Container */}
        <div style={{ position: 'relative' }}>
          <div style={{ width: '40px', height: '40px', borderRadius: '12px', backgroundColor: '#ffffff', border: '1px solid var(--border-card)', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: 'var(--shadow-sm)' }}>
            <Bell size={20} />
          </div>
          {alertsHistory.length > 0 && (
            <div style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: '#ef4444', border: '2px solid #ffffff', position: 'absolute', top: '-1px', right: '-1px' }} />
          )}
        </div>
      </div>

      {/* 2. REAL-TIME SYSTEM MONITORING & DECIBEL WAVEFORM METER CARD */}
      <div
        className="card"
        style={{
          padding: '1rem 1.15rem',
          borderRadius: '20px',
          backgroundColor: isSoundMonitoringActive ? '#f4fbf7' : '#ffffff',
          border: `1.5px solid ${isSoundMonitoringActive ? 'var(--teal-200)' : 'var(--border-card)'}`,
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
            <div style={{ width: '38px', height: '38px', borderRadius: '12px', backgroundColor: isSoundMonitoringActive ? 'var(--teal-50)' : 'var(--slate-100)', color: isSoundMonitoringActive ? 'var(--teal-600)' : 'var(--slate-600)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Activity size={22} className={isSoundMonitoringActive ? 'pulse-icon' : ''} />
            </div>

            <div>
              <div style={{ fontSize: '0.875rem', fontWeight: 900, color: isSoundMonitoringActive ? 'var(--teal-800)' : 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: isSoundMonitoringActive ? 'var(--teal-600)' : '#94a3b8' }} />
                {isSoundMonitoringActive ? 'MIC ACTIVE • REAL-TIME DETECT' : 'SOUND MONITORING PAUSED'}
              </div>
              <div style={{ fontSize: '0.725rem', color: 'var(--text-muted)', marginTop: '1px' }}>
                {isSoundMonitoringActive ? 'Listening for sirens, doorbells, alarms, claps & shouting' : 'Tap Environmental Alerts to start mic'}
              </div>
            </div>
          </div>

          <button
            className={`btn ${isSoundMonitoringActive ? 'btn-primary' : 'btn-secondary'}`}
            onClick={handleToggleSoundMonitoring}
            style={{ fontSize: '0.75rem', fontWeight: 800, padding: '0.4rem 0.85rem', borderRadius: '12px' }}
          >
            {isSoundMonitoringActive ? 'PAUSE MIC' : 'START MIC'}
          </button>
        </div>

        {/* Live Decibel Sound Waveform Bar */}
        {isSoundMonitoringActive && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', borderTop: '1px solid var(--teal-100)', paddingTop: '0.65rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.725rem', fontWeight: 800, color: 'var(--teal-800)' }}>
              <span>🔊 Real-Time Microphone Decibel Input</span>
              <span>{displayedVolume}% Volume Level</span>
            </div>
            <div style={{ width: '100%', height: '10px', backgroundColor: 'var(--teal-100)', borderRadius: '6px', overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: `${Math.max(4, displayedVolume)}%`,
                  backgroundColor: displayedVolume > 50 ? '#ef4444' : displayedVolume > 25 ? '#f59e0b' : 'var(--teal-600)',
                  transition: 'width 0.15s ease',
                  borderRadius: '6px',
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* 3. LATEST REAL-TIME DETECTED ALERT HERO CARD */}
      <div
        className="card"
        style={{
          padding: '1.25rem',
          borderRadius: '20px',
          backgroundColor: currentLatestAlert ? '#fff5f5' : '#ffffff',
          border: `1.5px solid ${currentLatestAlert ? '#fca5a5' : 'var(--border-card)'}`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ width: '56px', height: '56px', borderRadius: '50%', backgroundColor: currentLatestAlert ? '#fee2e2' : 'var(--teal-50)', color: currentLatestAlert ? '#ef4444' : 'var(--teal-600)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Bell size={26} className={currentLatestAlert ? 'pulse-icon' : ''} />
          </div>

          <div>
            <div style={{ fontSize: '0.7rem', fontWeight: 900, color: currentLatestAlert ? '#c53030' : 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {currentLatestAlert ? '🚨 REAL-TIME DETECTED EVENT' : 'REAL-TIME SOUND STATUS'}
            </div>
            <div style={{ fontSize: '1.1rem', fontWeight: 900, color: 'var(--text-primary)', marginTop: '2px' }}>
              {currentLatestAlert ? currentLatestAlert.title : 'Microphone Ready'}
            </div>
            <div style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--text-secondary)', marginTop: '1px' }}>
              {currentLatestAlert ? new Date(currentLatestAlert.timestamp).toLocaleTimeString() : 'Make a sound (clap, whistle, doorbell, shout) to trigger'}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '3px', lineHeight: 1.3 }}>
              {currentLatestAlert ? currentLatestAlert.description : 'Your device continuously analyzes environmental sound frequencies.'}
            </div>
          </div>
        </div>
      </div>

      {/* 4. 3-COLUMN FEATURE TOGGLE CARDS */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.65rem' }}>
        {/* COLUMN 1: ENVIRONMENTAL ALERTS */}
        <div
          className="card"
          onClick={handleToggleSoundMonitoring}
          style={{
            cursor: 'pointer',
            padding: '0.85rem 0.65rem',
            borderRadius: '18px',
            border: isSoundMonitoringActive ? '2px solid var(--teal-600)' : '1px solid var(--border-card)',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
          }}
        >
          <div style={{ width: '36px', height: '36px', borderRadius: '50%', backgroundColor: 'var(--teal-50)', color: 'var(--teal-600)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Volume2 size={18} />
          </div>

          <div>
            <div style={{ fontSize: '0.775rem', fontWeight: 900, color: 'var(--text-primary)', lineHeight: 1.25 }}>
              Environmental Alerts
            </div>
            <div style={{ fontSize: '0.675rem', color: 'var(--text-muted)', lineHeight: 1.2, marginTop: '3px' }}>
              Real mic sound detect
            </div>
          </div>

          <span
            className="badge"
            style={{
              backgroundColor: isSoundMonitoringActive ? 'var(--teal-50)' : 'var(--slate-100)',
              color: isSoundMonitoringActive ? 'var(--teal-700)' : 'var(--slate-600)',
              fontSize: '0.7rem',
              fontWeight: 900,
              padding: '0.25rem 0.65rem',
              borderRadius: '12px',
            }}
          >
            {isSoundMonitoringActive ? 'ACTIVE ●' : 'PAUSED ○'}
          </span>
        </div>

        {/* COLUMN 2: CALLS & NOTIFICATIONS */}
        <div
          className="card"
          onClick={() => setCallsAlertsActive(!callsAlertsActive)}
          style={{
            cursor: 'pointer',
            padding: '0.85rem 0.65rem',
            borderRadius: '18px',
            border: '1px solid var(--border-card)',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
          }}
        >
          <div style={{ width: '36px', height: '36px', borderRadius: '50%', backgroundColor: '#ffebee', color: '#e53935', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <PhoneCall size={18} />
          </div>

          <div>
            <div style={{ fontSize: '0.775rem', fontWeight: 900, color: 'var(--text-primary)', lineHeight: 1.25 }}>
              Calls & Alerts
            </div>
            <div style={{ fontSize: '0.675rem', color: 'var(--text-muted)', lineHeight: 1.2, marginTop: '3px' }}>
              Call vibration alerts
            </div>
          </div>

          <span
            className="badge"
            style={{
              backgroundColor: callsAlertsActive ? '#ffebee' : 'var(--slate-100)',
              color: callsAlertsActive ? '#c62828' : 'var(--slate-600)',
              fontSize: '0.7rem',
              fontWeight: 900,
              padding: '0.25rem 0.65rem',
              borderRadius: '12px',
            }}
          >
            {callsAlertsActive ? 'ON ●' : 'OFF ○'}
          </span>
        </div>

        {/* COLUMN 3: HOME REMINDERS */}
        <div
          className="card"
          onClick={() => setRemindersActive(!remindersActive)}
          style={{
            cursor: 'pointer',
            padding: '0.85rem 0.65rem',
            borderRadius: '18px',
            border: '1px solid var(--border-card)',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.5rem',
          }}
        >
          <div style={{ width: '36px', height: '36px', borderRadius: '50%', backgroundColor: '#f3e5f5', color: '#8e24aa', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Clock size={18} />
          </div>

          <div>
            <div style={{ fontSize: '0.775rem', fontWeight: 900, color: 'var(--text-primary)', lineHeight: 1.25 }}>
              Home Reminders
            </div>
            <div style={{ fontSize: '0.675rem', color: 'var(--text-muted)', lineHeight: 1.2, marginTop: '3px' }}>
              Timers & tasks
            </div>
          </div>

          <span
            className="badge"
            style={{
              backgroundColor: remindersActive ? '#f3e5f5' : 'var(--slate-100)',
              color: remindersActive ? '#7b1fa2' : 'var(--slate-600)',
              fontSize: '0.7rem',
              fontWeight: 900,
              padding: '0.25rem 0.65rem',
              borderRadius: '12px',
            }}
          >
            {remindersActive ? 'ON ●' : 'OFF ○'}
          </span>
        </div>
      </div>



      {/* 6. RECENT ACTIVITY LOG */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.65rem', gap: '0.5rem' }}>
          <h2 style={{ fontSize: '1rem', fontWeight: 900, color: 'var(--text-primary)', margin: 0 }}>
            Recent Real-Time Activity Log
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
            <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--teal-600)' }}>
              {alertsHistory.length} Event{alertsHistory.length === 1 ? '' : 's'}
            </span>
            {alertsHistory.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  hapticService.vibrate(20);
                  clearAlertsHistory();
                }}
                style={{
                  fontSize: '0.7rem',
                  fontWeight: 800,
                  color: '#dc2626',
                  backgroundColor: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderRadius: '8px',
                  padding: '0.2rem 0.5rem',
                  cursor: 'pointer',
                }}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {alertsHistory.length > 0 ? (
            alertsHistory.slice(0, 8).map((item) => (
              <div
                key={item.id}
                style={{
                  backgroundColor: '#ffffff',
                  padding: '0.75rem 0.9rem',
                  borderRadius: '14px',
                  border: '1px solid var(--border-card)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.65rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minWidth: 0, flex: 1 }}>
                  <div style={{ width: '34px', height: '34px', borderRadius: '10px', backgroundColor: item.severity === 'critical' ? '#ffebee' : 'var(--teal-50)', color: item.severity === 'critical' ? '#e53935' : 'var(--teal-600)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <Bell size={18} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '0.85rem', fontWeight: 800, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: '0.725rem', color: 'var(--text-muted)', marginTop: '1px' }}>
                      {item.description}
                    </div>
                  </div>
                </div>

                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                    {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </span>
                </div>
              </div>
            ))
          ) : (
            <div style={{ backgroundColor: '#ffffff', padding: '1.25rem', borderRadius: '14px', border: '1px solid var(--border-card)', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              No environmental sounds recorded yet. Microphone is actively monitoring in real-time.
            </div>
          )}
        </div>
      </div>

      {/* 7. HOME REMINDERS LIST SECTION */}
      {remindersActive && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.65rem' }}>
            <h2 style={{ fontSize: '1rem', fontWeight: 900, color: 'var(--text-primary)', margin: 0 }}>
              Home Reminders & Timers
            </h2>

            <button
              onClick={() => setIsAddReminderOpen(true)}
              style={{
                fontSize: '0.75rem',
                fontWeight: 800,
                color: 'var(--teal-700)',
                backgroundColor: 'var(--teal-50)',
                border: 'none',
                padding: '0.35rem 0.65rem',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                gap: '0.25rem',
                cursor: 'pointer',
              }}
            >
              <Plus size={14} /> Add Reminder
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {reminders.map((rem) => (
              <div
                key={rem.id}
                onClick={() => handleToggleReminderStatus(rem.id)}
                style={{
                  backgroundColor: '#ffffff',
                  padding: '0.75rem 0.9rem',
                  borderRadius: '14px',
                  border: '1px solid var(--border-card)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  opacity: rem.status === 'done' ? 0.65 : 1,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                  <div style={{ fontSize: '1.25rem' }}>{rem.icon}</div>
                  <div>
                    <div style={{ fontSize: '0.85rem', fontWeight: 800, color: 'var(--text-primary)', textDecoration: rem.status === 'done' ? 'line-through' : 'none' }}>
                      {rem.title}
                    </div>
                    <div style={{ fontSize: '0.725rem', color: 'var(--text-muted)', marginTop: '1px' }}>
                      {rem.time}
                    </div>
                  </div>
                </div>

                <div style={{ width: '24px', height: '24px', borderRadius: '50%', backgroundColor: rem.status === 'done' ? 'var(--teal-600)' : 'var(--slate-100)', color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {rem.status === 'done' && <Check size={14} />}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ADD REMINDER MODAL */}
      <Modal isOpen={isAddReminderOpen} onClose={() => setIsAddReminderOpen(false)} title="Add Home Reminder">
        <form onSubmit={handleAddReminder} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div>
            <label className="form-label">Reminder Title:</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Check Washing Machine"
              value={newReminderTitle}
              onChange={(e) => setNewReminderTitle(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="form-label">Timer Duration:</label>
            <select
              className="form-input"
              value={newReminderTime}
              onChange={(e) => setNewReminderTime(e.target.value)}
            >
              <option value="30 sec">30 Seconds</option>
              <option value="1 min">1 Minute</option>
              <option value="2 min">2 Minutes</option>
              <option value="5 min">5 Minutes</option>
            </select>
          </div>

          {/* Quick Preset Timer Buttons */}
          <div>
            <label className="form-label" style={{ fontSize: '0.8rem', fontWeight: 800 }}>1-Click Quick Real-Time Timers:</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', marginBottom: '0.75rem' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleAddPresetTimer('Quick 1-Min Alarm', 60, '⏱️')}
                style={{ fontSize: '0.8rem', padding: '0.6rem', border: '1px solid #00897b', color: '#00897b', fontWeight: 700 }}
              >
                ⏱️ 1 Min Alarm
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleAddPresetTimer('Cooking (Oven)', 120, '🍳')}
                style={{ fontSize: '0.8rem', padding: '0.6rem', border: '1px solid #00897b', color: '#00897b', fontWeight: 700 }}
              >
                🍳 2 Min Cooking
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleAddPresetTimer('Medicine Alert', 300, '💊')}
                style={{ fontSize: '0.8rem', padding: '0.6rem', border: '1px solid #00897b', color: '#00897b', fontWeight: 700 }}
              >
                💊 5 Min Medicine
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleAddPresetTimer('Fast 10s Alarm Test', 10, '⚡')}
                style={{ fontSize: '0.8rem', padding: '0.6rem', border: '1px solid #ef4444', color: '#ef4444', fontWeight: 700 }}
              >
                ⚡ 10 Sec Test
              </button>
            </div>
          </div>

          <button type="submit" className="btn btn-primary btn-full">
            Save Custom Reminder
          </button>
        </form>
      </Modal>
    </div>
  );
};
