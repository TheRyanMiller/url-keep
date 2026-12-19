import { ApiError } from "@url-keep/api-client";

const titles = {
  generate: "Couldn’t generate audio",
  check: "Couldn’t check audio",
  download: "Couldn’t download audio",
  play: "Couldn’t play audio",
};

export class InvalidAudio extends Error {
  constructor() { super("invalid audio response"); }
}

// The server can include private details. Only show or copy codes we recognize.
const reasons = new Map([
  ["text_too_large", "This article exceeds the server’s text limit."],
  ["file_too_large", "The article or recording exceeds the narration service’s size limit."],
  ["empty_text", "This article has no text to narrate."],
  ["rate_limited", "Too many audio requests. Try again later."],
  ["narration_service_unavailable", "The narration service is busy. Try again later."],
  ["narration_unavailable", "Save the full article before generating audio."],
  ["source_mismatch", "The article changed before audio finished. Refresh your library."],
  ["article_changed", "The article changed before audio finished. Refresh your library."],
  ["input_mismatch", "The narration service received different text. Refresh your library."],
  ["audio_missing", "Article audio needs to be generated again."],
  ["not_found", "The server couldn’t find this recording. Refresh your library or try again."],
  ["submission_required", "The audio request expired. Try generating it again."],
  ["retry_unavailable", "There are no more retries for this recording. Refresh your library."],
  ["disabled", "Narration is turned off on this server."],
  ["storage_full", "The narration server is out of storage space."],
  ["storage_io", "The server couldn’t save the recording."],
  ["encoder_failed", "The server couldn’t encode the recording as an MP3."],
  ["worker_interrupted", "The narration service stopped before it finished."],
  ["invalid_service_output", "The narration service returned an invalid response."],
  ["invalid_response", "URL Keep returned an invalid response."],
  ["network_error", "Check your connection and try again."],
  ["server_error", "URL Keep couldn’t complete the request. Try again later."],
  ["offline", "Audio wasn’t saved for offline use. Reconnect and try again."],
  ["checksum_mismatch", "The downloaded file didn’t match the recording. Try downloading it again."],
  ["playback_blocked", "Your browser needs another tap. Press Play to start the recording."],
  ["interrupted", "Playback was interrupted. Press Play to try again."],
  ["decoder_failed", "Your browser couldn’t read the audio file."],
  ["generation_failed", "Audio could not be prepared."],
  ["check_failed", "Try checking the recording again."],
  ["download_failed", "Check your connection and try downloading the recording again."],
  ["playback_failed", "Check your audio output and try again."],
]);

export function audioProblem(stage: keyof typeof titles, error: unknown) {
  const fallback = { generate: "generation_failed", check: "check_failed", download: "download_failed", play: "playback_failed" };
  const status = error instanceof ApiError ? error.status : 0;
  const code = error instanceof ApiError ? error.code : error instanceof InvalidAudio ? "checksum_mismatch" : error;
  const known = typeof code === "string" && reasons.has(code) ? code : fallback[stage];
  return {
    title: titles[stage],
    message: reasons.get(known)!,
    code: status > 0 ? `HTTP ${status} · ${known}` : known,
    date: new Date().toISOString(),
  };
}

export type AudioProblem = ReturnType<typeof audioProblem>;
