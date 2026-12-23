export type SpeechLang = "en-IN" | "hi-IN";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechCtor() !== null;
}

export interface SpeechSession {
  stop: () => void;
}

/**
 * Browser-native Web Speech API wrapper (free, zero paid voice services).
 * Populates an editable transcript — NEVER automatically submits voice confirmations.
 */
export function startSpeechRecognition(options: {
  lang: SpeechLang;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): SpeechSession | null {
  const Ctor = getSpeechCtor();
  if (!Ctor) {
    options.onError("Voice input is not supported in this browser. Try Chrome or Edge.");
    return null;
  }

  const recognition = new Ctor();
  recognition.lang = options.lang;
  recognition.continuous = false;
  recognition.interimResults = true;

  recognition.onresult = (event) => {
    let combined = "";
    let finalSeen = false;
    for (let i = 0; i < event.results.length; i++) {
      const res = event.results[i];
      combined += res[0].transcript;
      if (res.isFinal) finalSeen = true;
    }
    options.onTranscript(combined.trim(), finalSeen);
  };

  recognition.onerror = (event) => {
    if (event.error === "aborted" || event.error === "no-speech") {
      return;
    }
    options.onError(
      event.error === "not-allowed"
        ? "Microphone permission was denied. Allow mic access to use voice input."
        : `Voice recognition error: ${event.error}`,
    );
  };

  recognition.onend = () => {
    options.onEnd();
  };

  recognition.start();
  return {
    stop: () => {
      try {
        recognition.stop();
      } catch {
        // Ignore already-stopped recognition
      }
    },
  };
}
