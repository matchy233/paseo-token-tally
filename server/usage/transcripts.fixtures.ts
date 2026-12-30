import type { TranscriptFormat } from "./records.js";
import { readLine } from "./transcripts.js";

/** What a transcript of these lines reads as, after the lines that led to `state`. */
export function readLines<State>(
  format: TranscriptFormat<State>,
  lines: readonly string[],
  state = format.initial(),
) {
  const read = lines.map((line) => readLine(format, line, state));
  return {
    records: read.flatMap(({ records = [] }) => records),
    activities: read.flatMap(({ activities = [] }) => activities),
  };
}
