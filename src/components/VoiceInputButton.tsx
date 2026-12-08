import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';

interface Props {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  className?: string;
  lang?: string;
  title?: string;
}

export function VoiceInputButton({
  onTranscript,
  disabled = false,
  className = '',
  lang = 'ar-SA',
  title = 'إدخال صوتي',
}: Props) {
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(true);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      setSupported(false);
      return;
    }
    setSupported(true);
    return () => {
      try { recognitionRef.current?.stop?.(); } catch {}
    };
  }, []);

  const stop = () => {
    try { recognitionRef.current?.stop?.(); } catch {}
    recognitionRef.current = null;
    setListening(false);
  };

  const start = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR || disabled) return;
    try {
      const rec = new SR();
      recognitionRef.current = rec;
      rec.lang = lang;
      rec.interimResults = false;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      rec.onresult = (event: any) => {
        let text = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          if (res?.isFinal) text += res[0]?.transcript || '';
        }
        text = text.trim();
        if (text) onTranscript(text);
      };
      rec.onerror = () => {
        stop();
      };
      rec.onend = () => {
        recognitionRef.current = null;
        setListening(false);
      };
      rec.start();
      setListening(true);
    } catch {
      stop();
    }
  };

  if (!supported) return null;

  return (
    <button
      type="button"
      onClick={() => (listening ? stop() : start())}
      disabled={disabled}
      className={`inline-flex items-center justify-center w-6.5 h-6.5 rounded-md border transition-colors cursor-pointer disabled:opacity-45 ${
        listening
          ? 'border-red-500/50 bg-red-500/10 text-red-600 dark:text-red-400 animate-pulse'
          : 'border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-800'
      } ${className}`}
      title={listening ? 'إيقاف التسجيل الصوتي' : title}
      aria-label={listening ? 'إيقاف التسجيل الصوتي' : title}
    >
      {listening ? <MicOff className="w-3 h-3" /> : <Mic className="w-3 h-3" />}
    </button>
  );
}
