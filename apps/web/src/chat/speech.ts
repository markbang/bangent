/** The part of the Web Speech API the composer uses; TypeScript's DOM lib does not ship it. */
export interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: SpeechResultEvent) => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
  start(): void
  stop(): void
}

export interface SpeechResultEvent {
  resultIndex: number
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
}

export function speechRecognition(): SpeechRecognitionConstructor | undefined {
  if (typeof window === 'undefined') {return undefined}
  return window.SpeechRecognition ?? window.webkitSpeechRecognition
}

export function finalTranscript(event: SpeechResultEvent): string {
  let text = ''
  for (let index = event.resultIndex; index < event.results.length; index++) {
    const result = event.results[index]
    if (result?.isFinal) {text += result[0].transcript}
  }
  return text
}
