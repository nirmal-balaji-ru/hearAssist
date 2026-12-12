package com.pscmr.hearassist;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.Locale;

@CapacitorPlugin(name = "NativeSpeech")
public class NativeSpeechPlugin extends Plugin {
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer speechRecognizer;
    private boolean isListening = false;
    private String currentLang = "en-IN";
    private int consecutiveErrors = 0;

    private final Runnable restartRunnable = new Runnable() {
        @Override
        public void run() {
            if (isListening) {
                startRecognizerInternal();
            }
        }
    };

    @PluginMethod
    public void isAvailable(PluginCall call) {
        mainHandler.post(() -> {
            boolean available = SpeechRecognizer.isRecognitionAvailable(getContext());
            JSObject ret = new JSObject();
            ret.put("available", available);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void startListening(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            JSObject err = new JSObject();
            err.put("message", "Microphone permission denied. Tap Allow to enable speech recognition.");
            notifyListeners("speechError", err);
            JSObject st = new JSObject();
            st.put("status", "stopped");
            notifyListeners("status", st);
            call.reject("RECORD_AUDIO permission not granted");
            return;
        }

        String lang = call.getString("lang", "en-IN");
        if (lang != null && !lang.trim().isEmpty()) {
            currentLang = lang.trim();
        }

        mainHandler.post(() -> {
            if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
                JSObject err = new JSObject();
                err.put("message", "On-device Speech Recognition service is unavailable on this device.");
                notifyListeners("speechError", err);
                JSObject st = new JSObject();
                st.put("status", "stopped");
                notifyListeners("status", st);
                call.reject("SpeechRecognizer unavailable");
                return;
            }

            isListening = true;
            consecutiveErrors = 0;
            mainHandler.removeCallbacks(restartRunnable);
            startRecognizerInternal();

            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        mainHandler.post(() -> {
            stopInternal();
            JSObject st = new JSObject();
            st.put("status", "stopped");
            notifyListeners("status", st);
            call.resolve();
        });
    }

    private void stopInternal() {
        isListening = false;
        mainHandler.removeCallbacks(restartRunnable);
        if (speechRecognizer != null) {
            try {
                speechRecognizer.cancel();
                speechRecognizer.destroy();
            } catch (Exception ignored) {
            }
            speechRecognizer = null;
        }
    }

    private void startRecognizerInternal() {
        if (!isListening) return;

        try {
            if (speechRecognizer != null) {
                try {
                    speechRecognizer.cancel();
                    speechRecognizer.destroy();
                } catch (Exception ignored) {
                }
                speechRecognizer = null;
            }

            speechRecognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            speechRecognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                    consecutiveErrors = 0;
                    JSObject st = new JSObject();
                    st.put("status", "listening");
                    notifyListeners("status", st);
                }

                @Override
                public void onBeginningOfSpeech() {}

                @Override
                public void onRmsChanged(float rmsdB) {}

                @Override
                public void onBufferReceived(byte[] buffer) {}

                @Override
                public void onEndOfSpeech() {}

                @Override
                public void onError(int error) {
                    if (!isListening) return;

                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        stopInternal();
                        JSObject st = new JSObject();
                        st.put("status", "stopped");
                        notifyListeners("status", st);
                        JSObject err = new JSObject();
                        err.put("message", "Microphone permission denied. Tap Allow to enable speech recognition.");
                        notifyListeners("speechError", err);
                        return;
                    }

                    if (error == SpeechRecognizer.ERROR_NO_MATCH
                            || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                            || error == SpeechRecognizer.ERROR_CLIENT) {
                        scheduleRestart(250);
                        return;
                    }

                    consecutiveErrors += 1;
                    if (error == SpeechRecognizer.ERROR_NETWORK
                            || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT
                            || error == SpeechRecognizer.ERROR_SERVER) {
                        if (consecutiveErrors >= 2) {
                            JSObject err = new JSObject();
                            err.put("message", "Speech recognition network error. Check internet or offline speech pack.");
                            notifyListeners("speechError", err);
                        }
                        scheduleRestart(Math.min(3000, 500 * consecutiveErrors));
                        return;
                    }

                    if (error == SpeechRecognizer.ERROR_AUDIO || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
                        if (consecutiveErrors >= 4) {
                            stopInternal();
                            JSObject st = new JSObject();
                            st.put("status", "stopped");
                            notifyListeners("status", st);
                            JSObject err = new JSObject();
                            err.put("message", "Microphone busy (close other audio apps or disarm background monitor and tap START MIC).");
                            notifyListeners("speechError", err);
                            return;
                        }
                        scheduleRestart(600);
                        return;
                    }

                    if (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                            || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE) {
                        if (!"en-US".equals(currentLang)) {
                            currentLang = Locale.getDefault().toLanguageTag().equals(currentLang)
                                ? "en-US"
                                : Locale.getDefault().toLanguageTag();
                            if (currentLang == null || currentLang.trim().isEmpty()) {
                                currentLang = "en-US";
                            }
                            scheduleRestart(250);
                            return;
                        }
                        stopInternal();
                        JSObject st = new JSObject();
                        st.put("status", "stopped");
                        notifyListeners("status", st);
                        JSObject err = new JSObject();
                        err.put("message", "Offline speech language pack unavailable. Enable Google Speech Services or internet.");
                        notifyListeners("speechError", err);
                        return;
                    }

                    JSObject err = new JSObject();
                    err.put("message", "Speech recognition error code " + error + ". Retrying...");
                    notifyListeners("speechError", err);
                    scheduleRestart(600);
                }

                @Override
                public void onResults(Bundle results) {
                    if (results != null) {
                        ArrayList<String> matches = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                        if (matches != null && !matches.isEmpty()) {
                            String text = matches.get(0);
                            if (text != null && !text.trim().isEmpty()) {
                                JSObject res = new JSObject();
                                res.put("text", text.trim());
                                notifyListeners("finalResult", res);
                            }
                        }
                    }
                    if (isListening) {
                        scheduleRestart(200);
                    }
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                    if (partialResults == null) return;
                    ArrayList<String> matches = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (matches != null && !matches.isEmpty()) {
                        String text = matches.get(0);
                        if (text != null && !text.trim().isEmpty()) {
                            JSObject res = new JSObject();
                            res.put("text", text.trim());
                            notifyListeners("partialResult", res);
                        }
                    }
                }

                @Override
                public void onEvent(int eventType, Bundle params) {}
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, currentLang);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            speechRecognizer.startListening(intent);
        } catch (Exception e) {
            stopInternal();
            JSObject st = new JSObject();
            st.put("status", "stopped");
            notifyListeners("status", st);
            JSObject err = new JSObject();
            err.put("message", "Unable to start Android speech recognition: " + e.getMessage());
            notifyListeners("speechError", err);
        }
    }

    private void scheduleRestart(long delayMs) {
        mainHandler.removeCallbacks(restartRunnable);
        if (isListening) {
            mainHandler.postDelayed(restartRunnable, delayMs);
        }
    }

    @Override
    protected void handleOnDestroy() {
        mainHandler.post(this::stopInternal);
        super.handleOnDestroy();
    }
}
