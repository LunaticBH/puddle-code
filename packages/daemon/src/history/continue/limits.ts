/**
 * Every bound of the continue builder (memory and history M15a). Each is
 * explained where it is used. Packages after M15a import these by name and
 * declare no second constant.
 */

/** What a part or outline file holds at most, counted over the whole file. */
export const CONTINUE_PART_LIMITS = Object.freeze({
  bytes: 60_000,
  lines: 1_500,
  lineCodePoints: 1_000,
});

/** Appended to every piece but the last of a cut line: a space and U+21A9. */
export const CONTINUE_LINE_MARK = ' ↩';

/** A cut prefers the last ASCII space within a window's last this many code points. */
export const CONTINUE_SPLIT_WINDOW = 200;
/**
 * Code points in one piece of a cut line. A later prose piece can gain the
 * escape's backslash, and 997 plus that backslash plus the mark's two code
 * points is 1,000.
 */
export const CONTINUE_PIECE_CODE_POINTS = 997;

/** Bytes of a fenced block's content kept in a part, by kind. */
export const CONTINUE_ATTACHMENT_BYTES = 16_384;
export const CONTINUE_TOOL_CALL_BYTES = 1_024;
export const CONTINUE_TOOL_RESULT_BYTES = 2_048;
export const CONTINUE_UNKNOWN_BYTES = 2_048;
/** Archive lines of one fenced block kept in a part. */
export const CONTINUE_FENCE_LINES = 200;
/** Kept bytes stop just before the first backtick run this long. */
export const CONTINUE_FENCE_RUN_LIMIT = 500;

/** Code points of a message's text start in its outline entry. */
export const CONTINUE_OUTLINE_TEXT = 100;
/** Artifact row numbers listed in one outline entry. */
export const CONTINUE_OUTLINE_ROWS = 20;
/** Rows whose marks the outline holds. Past it the outline says the rows are not listed. */
export const CONTINUE_MARK_ROWS = 262_144;
/** Code points of an artifact's title in a table cell. */
export const CONTINUE_TITLE_CELL = 200;

/** Bytes of one artifact table row line read from the archive. */
export const CONTINUE_ROW_LINE_BYTES = 4 * 1024 * 1024;
/** Bytes of one recovered-contents note line read from the archive. */
export const CONTINUE_NOTES_BYTES = 64 * 1024;

/** Seed files one build takes, and the bytes of each. */
export const CONTINUE_SEED_FILES = 8;
export const CONTINUE_SEED_FILE_BYTES = 64 * 1024;
/** Bytes of the artifact index header the caller gives. */
export const CONTINUE_INDEX_HEADER_BYTES = 4 * 1024;
/** Bytes of `history/source.json`. */
export const CONTINUE_SOURCE_BYTES = 16 * 1024;

/** Checks for a cancel run at least once per this many bytes read. */
export const CONTINUE_CANCEL_BYTES = 64 * 1024;
/** The estimate's clock: past it the estimate answers what it counted. */
export const CONTINUE_ESTIMATE_MS = 2_000;

/** Characters every builder path below the folder needs, copies excepted. */
export const CONTINUE_PATH_RESERVE_CHARS = 40;
/** The old-generation heap the build is tested in. */
export const CONTINUE_BUILD_HEAP_MB = 64;

/** Entries of an archive artifact folder the builder lists. */
export const CONTINUE_ARTIFACT_FILES = 16_384;

/** Item lines of `history/progress.md`, hand-off included, and the bytes of each. */
export const CONTINUE_PROGRESS_ITEMS = 280;
export const CONTINUE_PROGRESS_ITEM_BYTES = 200;
