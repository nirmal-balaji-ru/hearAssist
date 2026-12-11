import React from 'react';
import { AlertTriangle, RotateCcw, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  componentStack: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '', componentStack: '' };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected UI error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('HearAssist ErrorBoundary caught error:', error, info?.componentStack);
    this.setState({ componentStack: info?.componentStack || '' });
  }

  private handleRestartFeature = () => {
    this.setState({ hasError: false, errorMessage: '', componentStack: '' });
  };

  private handleReloadApp = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          aria-live="assertive"
          style={{
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '2rem',
            textAlign: 'center',
            gap: '1rem',
            backgroundColor: '#f8fafc',
          }}
        >
          <AlertTriangle size={48} color="#dc2626" />
          <h1 style={{ fontSize: '1.3rem', fontWeight: 800, margin: 0, color: '#0f172a' }}>
            Something went wrong
          </h1>
          <p style={{ fontSize: '0.95rem', color: '#475569', maxWidth: '340px', margin: 0 }}>
            {this.state.errorMessage}
          </p>
          {this.state.componentStack && (
            <details style={{ maxWidth: '340px', fontSize: '0.75rem', color: '#64748b', textAlign: 'left' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Technical Details</summary>
              <pre style={{ whiteSpace: 'pre-wrap', overflowX: 'auto', marginTop: '0.5rem' }}>
                {this.state.componentStack.trim()}
              </pre>
            </details>
          )}
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={this.handleRestartFeature}
              className="btn btn-primary"
              style={{ minHeight: '48px', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.75rem 1.25rem' }}
            >
              <RotateCcw size={18} /> Restart Feature
            </button>
            <button
              type="button"
              onClick={this.handleReloadApp}
              className="btn btn-secondary"
              style={{ minHeight: '48px', display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.75rem 1.25rem' }}
            >
              <RefreshCw size={18} /> Reload App
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
