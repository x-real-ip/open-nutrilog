// Speech to text through the browser's own speech recognition (the Web Speech API). Chrome has it (it sends the audio
// to Google); Firefox-based browsers and Vanadium don't, or fail at the start: then the keyboard's microphone is the way.

type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

function recognitionClass(): (new () => Recognition) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechSupported(): boolean {
  return recognitionClass() !== null;
}

/**
 * Listens once. `onText` gets the words so far (and whether they are final); `onEnd` comes once at the end, with an
 * error code when it failed ('not-allowed', 'network', 'no-speech', …). Returns a function that stops listening.
 */
export function listen(lang: 'en' | 'nl', onText: (text: string, final: boolean) => void, onEnd: (error?: string) => void): () => void {
  const Rec = recognitionClass();
  if (!Rec) {
    onEnd('unsupported');
    return () => {};
  }
  const r = new Rec();
  r.lang = lang === 'nl' ? 'nl-NL' : 'en-GB';
  r.interimResults = true;
  r.continuous = false;
  let failed: string | undefined;
  r.onresult = (e) => {
    let text = '';
    let final = true;
    for (let i = 0; i < e.results.length; i++) {
      text += e.results[i][0].transcript;
      if (!e.results[i].isFinal) final = false;
    }
    onText(text.trim(), final);
  };
  r.onerror = (e) => {
    failed = e.error;
  };
  r.onend = () => onEnd(failed);
  try {
    r.start();
  } catch {
    onEnd('not-allowed');
  }
  return () => r.abort();
}
