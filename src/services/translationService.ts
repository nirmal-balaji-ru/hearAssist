// Live Translation Service: Routes securely via Backend AI Proxy (Groq -> Sarvam AI Fallback)

import { isAiProxyConfigured, postToAiProxy } from './aiProxyClient';

export interface LanguageOption {
  code: string;
  label: string;
}

export const TRANSLATION_LANGUAGES: LanguageOption[] = [
  { code: 'off', label: 'Off (Original)' },
  { code: 'en-IN', label: 'English' },
  { code: 'hi-IN', label: 'Hindi (हिन्दी)' },
  { code: 'te-IN', label: 'Telugu (తెలుగు)' },
  { code: 'ta-IN', label: 'Tamil (தமிழ்)' },
  { code: 'kn-IN', label: 'Kannada (ಕನ್ನಡ)' },
  { code: 'ml-IN', label: 'Malayalam (മലയാളം)' },
  { code: 'bn-IN', label: 'Bengali (বাংলা)' },
  { code: 'mr-IN', label: 'Marathi (मराठी)' },
];

class TranslationService {
  public async translate(text: string, targetLangCode: string): Promise<string | null> {
    const cleanText = text.trim();
    if (!cleanText || !targetLangCode || targetLangCode === 'off') {
      return null;
    }
    if (!isAiProxyConfigured()) {
      return null;
    }

    const langLabel =
      TRANSLATION_LANGUAGES.find((l) => l.code === targetLangCode)?.label || targetLangCode;

    const res = await postToAiProxy<{ translatedText?: string }>(
      '/api/translate',
      {
        text: cleanText,
        targetLangCode,
        targetLangLabel: langLabel,
      },
      7000
    );

    if (!res.ok) return null;
    return res.data?.translatedText?.trim() || null;
  }
}

export const translationService = new TranslationService();
