/**
 * The export reader's caps (memory and history M3, roadmap section 4.2). Past
 * any of the first six the read stops with `history_import_too_large`. A name
 * past `nameBytes` is only counted.
 */
export const IMPORT_LIMITS = Object.freeze({
  /** ZIP parts in one import. */
  parts: 8,
  /** Bytes of one part on disk. */
  partBytes: 2 * 1024 ** 3,
  /** Bytes of all parts on disk. */
  totalBytes: 8 * 1024 ** 3,
  /** Entries in one ZIP. */
  entries: 100_000,
  /** Bytes actually inflated from every member read, never a size the ZIP claims (a ZIP bomb guard). */
  uncompressedBytes: 16 * 1024 ** 3,
  /**
   * Conversations kept for merging, about 200 bytes of memory each. The same as the archive's
   * cap (`ARCHIVE_CHATS`, M4): the manifest must fit the worker's heap beside the reader.
   */
  conversations: 100_000,
  /** A longer entry name is counted and never matched. */
  nameBytes: 1024,
});

export type ImportLimits = { -readonly [K in keyof typeof IMPORT_LIMITS]: number };

/** Caps inside one value (a message, a conversation's other fields, a project). */
export const VALUE_LIMITS = Object.freeze({
  /** Strings, keys and a fixed charge per value held while one value is built. Strings spool beyond it. */
  heldBytes: 8 * 1024 * 1024,
  /** The fixed charge per value, so many tiny values still spend the budget. */
  valueCost: 16,
  /** Containers nested inside one value. */
  depth: 64,
  /** UTF-8 bytes of one object key. */
  keyBytes: 64 * 1024,
  /** Characters of one number literal. */
  numberChars: 256,
});

/** Bytes of the ZIP stream fed to the JSON parser at a time. */
export const PARSE_PIECE_BYTES = 64 * 1024;
