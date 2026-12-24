import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Mic, MicOff, Send, Square } from "lucide-react";
import {
  isSpeechRecognitionSupported,
  startSpeechRecognition,
  type SpeechLang,
  type SpeechSession,
} from "../lib/speech";

interface ChatComposerProps {
  streaming: boolean;
  onSend: (message: string) => void;
  onStop: () => void;
}

export function ChatComposer({ streaming, onSend, onStop }: ChatComposerProps) {
  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [speechLang, setSpeechLang] = useState<SpeechLang>("en-IN");
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const sessionRef = useRef<SpeechSession | null>(null);
  const supported = isSpeechRecognitionSupported();

  useEffect(() => {
    return () => {
      sessionRef.current?.stop();
    };
  }, []);

  const submit = () => {
    const clean = text.trim();
    if (!clean || streaming) return;
    if (listening) {
      sessionRef.current?.stop();
      setListening(false);
    }
    setText("");
    setVoiceNotice(null);
    onSend(clean);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const toggleVoice = () => {
    setVoiceNotice(null);
    if (listening) {
      sessionRef.current?.stop();
      setListening(false);
      return;
    }
    if (!supported) {
      setVoiceNotice("Voice input is unavailable in this browser. Use Chrome or Edge.");
      return;
    }
    const base = text.trim();
    const session = startSpeechRecognition({
      lang: speechLang,
      onTranscript: (transcript) => {
        // Always populate editable transcript — NEVER auto-submit voice input!
        setText(base ? `${base} ${transcript}` : transcript);
      },
      onError: (msg) => {
        setVoiceNotice(msg);
        setListening(false);
      },
      onEnd: () => {
        setListening(false);
      },
    });
    if (session) {
      sessionRef.current = session;
      setListening(true);
    }
  };

  return (
    <div className="border-t border-[#E7E0D6] bg-white/90 px-4 py-3 backdrop-blur">
      {voiceNotice && (
        <div className="mb-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-1.5 text-[11px] text-amber-900">
          {voiceNotice}
        </div>
      )}

      {listening && (
        <div className="mb-2 flex items-center justify-between rounded-lg bg-[#FFF7ED] border border-orange-200 px-3 py-1.5 text-[11px] text-[#9A3412]">
          <span className="flex items-center gap-2 font-medium">
            <span className="h-2 w-2 rounded-full bg-[#E85D04] animate-ping" />
            Listening ({speechLang === "hi-IN" ? "Hindi" : "English"}) — review before sending
          </span>
          <span className="text-[10px]">Voice never auto-confirms orders</span>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex items-end gap-2 rounded-2xl border border-[#E7E0D6] bg-[#FAF7F2] p-2 transition focus-within:border-[#E85D04] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#E85D04]/15"
      >
        <div className="flex shrink-0 items-center gap-1 self-end pb-0.5">
          <select
            aria-label="Voice input language"
            value={speechLang}
            onChange={(e) => setSpeechLang(e.target.value as SpeechLang)}
            className="rounded-lg bg-white px-1.5 py-1.5 text-[10px] font-semibold text-[#57534E] ring-1 ring-[#E7E0D6] outline-none"
          >
            <option value="en-IN">EN</option>
            <option value="hi-IN">HI</option>
          </select>
          <button
            type="button"
            onClick={toggleVoice}
            aria-label={listening ? "Stop voice input" : "Start voice input"}
            title={
              supported
                ? "Speak your craving (transcript stays editable; never auto-submits)"
                : "Speech recognition unavailable in this browser"
            }
            className={`flex h-9 w-9 items-center justify-center rounded-xl transition-all ${
              listening
                ? "bg-[#E85D04] text-white shadow-sm"
                : "bg-white text-[#57534E] ring-1 ring-[#E7E0D6] hover:text-[#E85D04]"
            }`}
          >
            {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </button>
        </div>

        <textarea
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder='Ask Genie: "Spicy veg under ₹300" or "make it two"'
          className="min-h-[38px] max-h-32 flex-1 resize-none bg-transparent py-2 text-sm leading-snug text-[#1C1917] placeholder:text-[#A8A29E] placeholder:truncate outline-none"
        />

        {streaming ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop streaming response"
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-[#1C1917] px-3 text-xs font-semibold text-white transition hover:bg-[#44403C]"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
            Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={!text.trim()}
            aria-label="Send message"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E85D04] text-white shadow-sm transition hover:bg-[#C2410C] disabled:cursor-not-allowed disabled:bg-[#E7E0D6] disabled:text-[#A8A29E]"
          >
            <Send className="h-4 w-4" />
          </button>
        )}
      </form>
      <div className="mt-1.5 flex items-center justify-between px-1 text-[10px] text-[#A8A29E]">
        <span>English, Hindi &amp; Hinglish • Orders require explicit confirmation</span>
        <span className="hidden sm:inline">Enter to send · Shift+Enter newline</span>
      </div>
    </div>
  );
}
