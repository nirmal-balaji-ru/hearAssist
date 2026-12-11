import React, { useState } from 'react';
import { Award, ExternalLink, AlertCircle } from 'lucide-react';
import { tirthaLauncherService } from '../../services/tirthaLauncherService';
import { hapticService } from '../../services/hapticService';

export const TirthaEmpowermentCard: React.FC = () => {
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [isLaunching, setIsLaunching] = useState(false);

  const handleOpenTirtha = async () => {
    if (isLaunching) return;
    hapticService.vibrate(30);
    setIsLaunching(true);
    setErrorToast(null);

    const result = await tirthaLauncherService.openTirthaHub();
    setIsLaunching(false);

    if (!result.success) {
      setErrorToast(result.error || 'Could not open Project TIRTHA Empowerment Hub.');
      setTimeout(() => {
        setErrorToast(null);
      }, 4000);
    }
  };

  return (
    <>
      <div
        className="card card-interactive"
        role="button"
        tabIndex={0}
        onClick={handleOpenTirtha}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void handleOpenTirtha();
          }
        }}
        style={{
          cursor: 'pointer',
          padding: '1rem',
          borderRadius: '18px',
          background: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)',
          border: '1.5px solid #fcd34d',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minWidth: 0 }}>
          <div
            style={{
              width: '42px',
              height: '42px',
              borderRadius: '12px',
              backgroundColor: '#f59e0b',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              boxShadow: '0 4px 10px rgba(245, 158, 11, 0.3)',
            }}
          >
            <Award size={22} />
          </div>

          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '0.875rem', fontWeight: 900, color: '#78350f', lineHeight: 1.25 }}>
              Craft Skills &amp; Deaf Empowerment Schemes (TIRTHA)
            </div>
            <div style={{ fontSize: '0.725rem', color: '#92400e', marginTop: '3px', lineHeight: 1.35 }}>
              Opens step-by-step craft guides &amp; government empowerment schemes for deaf artisans.
            </div>
          </div>
        </div>

        <span
          className="btn"
          style={{
            backgroundColor: '#b45309',
            color: '#ffffff',
            fontSize: '0.725rem',
            fontWeight: 800,
            padding: '0.45rem 0.75rem',
            borderRadius: '10px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.3rem',
            flexShrink: 0,
          }}
        >
          {isLaunching ? 'Opening...' : 'Explore'} <ExternalLink size={13} />
        </span>
      </div>

      {/* Safe Visual Error Toast / Snackbar */}
      {errorToast && (
        <div
          role="alert"
          style={{
            position: 'fixed',
            bottom: 'calc(var(--navbar-height) + 1rem)',
            left: '50%',
            transform: 'translateX(-50%)',
            width: 'calc(100% - 2rem)',
            maxWidth: '420px',
            backgroundColor: '#991b1b',
            color: '#ffffff',
            padding: '0.75rem 1rem',
            borderRadius: '14px',
            boxShadow: '0 10px 25px rgba(0, 0, 0, 0.25)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.6rem',
            fontSize: '0.825rem',
            fontWeight: 700,
            zIndex: 999999,
          }}
        >
          <AlertCircle size={18} style={{ flexShrink: 0 }} />
          <span>{errorToast}</span>
        </div>
      )}
    </>
  );
};
