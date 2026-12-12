/** All times in tapescript are integer milliseconds on the source timeline unless a name says otherwise. */

export interface Word {
  /** Display text as whisper produced it, punctuation included ("editor."). */
  text: string;
  start: number;
  end: number;
}

export interface Range {
  start: number;
  end: number;
}

export interface SilenceInfo {
  noiseDb: number;
  minMs: number;
  ranges: Range[];
}

export interface SourceInfo {
  file: string;
  sha256: string;
  size: number;
  durationMs: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

/** The `.tape.json` sidecar written by `tapescript transcribe`. */
export interface Sidecar {
  format: 'tapescript-sidecar';
  version: 1;
  source: SourceInfo;
  whisper: { model: string; language: string };
  words: Word[];
  /** The `.tape` text exactly as transcribe wrote it, kept so edits can always be diffed against it. */
  originalText: string;
  silences: SilenceInfo | null;
  createdAt: string;
}
