// Single-place configuration for Project TIRTHA HearAssist Empowerment Hub
// Swap VITE_TIRTHA_URL in .env or update DEFAULT_TIRTHA_BASE_URL below:
// - Production:       https://tirtha.onrender.com/dashboard
// - Local Wi-Fi:      http://172.18.156.189:8000
// - Android emulator: http://10.0.2.2:8000

const DEFAULT_TIRTHA_BASE_URL = 'https://tirtha.onrender.com/dashboard';

export const TIRTHA_BASE_URL = (
  import.meta.env.VITE_TIRTHA_URL || DEFAULT_TIRTHA_BASE_URL
)
  .trim()
  .replace(/\/+$/, '');

export function getTirthaEmpowermentUrl(): string {
  const url = new URL(TIRTHA_BASE_URL);
  url.searchParams.set('source', 'hearassist');
  return url.toString();
}
