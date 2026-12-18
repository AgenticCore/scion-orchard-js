// The reader for the text inside pictures, films, sound files and subtitles.
//
// LIKE THE READER OF OFFICE FILES, THIS READER GETS BYTES (reader/index.mjs: readsBytes,
// textOfBytes):
//
//   fromBytes(bytes, { path }) -> text     the text fields of the file, ALREADY MASKED by
//                                          the secret scanner, in the form of an office file
//                                          ("# Section" and lines of words; graph/media.mjs
//                                          says what is read of each kind, what is refused,
//                                          and the bounds)
//   read(text, { path })       -> the reading of THAT text: the same as for an office file
//                                 (graph/reader/office-text.mjs): one 'heading' piece per
//                                 section ("ID3 tags", "EXIF", "MP4 chapters", "Cues 1", …)
//                                 and one 'ref' per word of a line, with the line as evidence
//   MAX_BYTES                  the largest file that is handed over
//
// Nothing is seen or heard: only the text that the format itself carries is read. A
// subtitle file is a text, but it is read the same way, so that its times, numbers and
// tags of style are not words of the index.

import { MEDIA_EXTENSIONS, MEDIA_MAX_FILE, SUBTITLE_EXTENSIONS, mediaText } from '../media.mjs';

export { read } from './office-text.mjs';
export const LANGUAGE = 'media';
export const EXTENSIONS = [...MEDIA_EXTENSIONS, ...SUBTITLE_EXTENSIONS];
export const MAX_BYTES = MEDIA_MAX_FILE;

export function fromBytes(bytes, { path } = {}) {
  return mediaText(bytes, path);
}
