import type { ChapterSnapshot } from "./libraryTypes";
import { resolvePageBlocksForReading } from "./blockReadingOrder";

const REVIEW_COLUMNS = [
  "chapter_id",
  "page_id",
  "page_index",
  "page_name",
  "block_id",
  "block_order",
  "source_text",
  "translated_text",
  "review_status",
  "review_note",
] as const;

type ReviewColumn = (typeof REVIEW_COLUMNS)[number];

export type ReviewRow = Record<ReviewColumn, string>;

const BOM = "\uFEFF";

export function buildReviewRows(
  chapter: ChapterSnapshot,
  direction: "ltr" | "rtl" = "rtl",
  pageIds?: ReadonlySet<string>,
): ReviewRow[] {
  const rows: ReviewRow[] = [];
  for (const [pageIndex, page] of chapter.pages.entries()) {
    if (pageIds && !pageIds.has(page.id)) continue;
    const orderedBlocks = resolvePageBlocksForReading(page, direction);
    for (const [blockIndex, block] of orderedBlocks.entries()) {
      rows.push({
        chapter_id: chapter.id,
        page_id: page.id,
        page_index: String(pageIndex),
        page_name: page.name,
        block_id: block.id,
        block_order: String(blockIndex),
        source_text: block.sourceText,
        translated_text: block.translatedText,
        review_status: block.reviewStatus ?? "",
        review_note: block.reviewNote ?? "",
      });
    }
  }
  return rows;
}

export function serializeReviewRows(
  rows: ReviewRow[],
  format: "csv" | "tsv",
  includeBom = true,
): string {
  const delimiter = format === "tsv" ? "\t" : ",";
  const lines = [
    REVIEW_COLUMNS.join(delimiter),
    ...rows.map((row) =>
      REVIEW_COLUMNS.map((column) =>
        escapeDelimitedCell(row[column], delimiter),
      ).join(delimiter),
    ),
  ];
  return `${includeBom ? BOM : ""}${lines.join("\r\n")}\r\n`;
}

export function parseReviewTable(
  content: string,
  format: "csv" | "tsv" | "auto",
): ReviewRow[] {
  const document = parseReviewDocument(content, format);
  if (document.duplicateColumns.length) {
    throw new Error(
      `검수표 컬럼이 중복되었습니다: ${document.duplicateColumns.join(", ")}`,
    );
  }
  return document.rows;
}

/** Canonical parsed columns are exposed so explicit import surfaces can report unsupported fields. */
export function parseReviewDocument(
  content: string,
  format: "csv" | "tsv" | "auto",
): { rows: ReviewRow[]; ignoredColumns: string[]; duplicateColumns: string[] } {
  const normalizedContent = stripBom(content);
  const delimiter =
    format === "auto"
      ? detectDelimiter(normalizedContent)
      : resolveDelimiter(format);
  const records = parseDelimitedRecords(normalizedContent, delimiter);
  if (records.length === 0) {
    return { rows: [], ignoredColumns: [], duplicateColumns: [] };
  }

  const header = records[0]?.map((cell) => cell.trim()) ?? [];
  assertRequiredColumns(header);
  const columnIndex = new Map(header.map((column, index) => [column, index]));

  const rows = records.slice(1).flatMap((record, index) => {
    if (record.every((cell) => cell.trim() === "")) {
      return [];
    }
    if (
      REVIEW_COLUMNS.some(
        (column) => (columnIndex.get(column) ?? -1) >= record.length,
      )
    ) {
      throw new Error(`검수표 ${index + 2}행의 필수 셀이 누락되었습니다.`);
    }
    const row = Object.fromEntries(
      REVIEW_COLUMNS.map((column) => [
        column,
        record[columnIndex.get(column) ?? -1] ?? "",
      ]),
    );
    return [row as ReviewRow];
  });
  return {
    rows,
    ignoredColumns: header.filter(
      (name) => !REVIEW_COLUMNS.some((column) => column === name),
    ),
    duplicateColumns: header.filter(
      (name, index) => header.indexOf(name) !== index,
    ),
  };
}

function escapeDelimitedCell(value: string, delimiter: string): string {
  if (
    value.includes('"') ||
    value.includes("\r") ||
    value.includes("\n") ||
    value.includes(delimiter)
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function stripBom(content: string): string {
  return content.startsWith(BOM) ? content.slice(1) : content;
}

function detectDelimiter(content: string): "," | "\t" {
  const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
  return firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
}

function resolveDelimiter(format: "csv" | "tsv"): "," | "\t" {
  return format === "tsv" ? "\t" : ",";
}

function parseDelimitedRecords(
  content: string,
  delimiter: "," | "\t",
): string[][] {
  const state: DelimitedParserState = {
    records: [],
    record: [],
    cell: "",
    inQuotes: false,
  };

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];
    index = state.inQuotes
      ? consumeQuotedCharacter(state, char, next, index)
      : consumeUnquotedCharacter(state, char, next, delimiter, index);
  }

  if (state.inQuotes) {
    throw new Error("검수표에서 닫는 따옴표가 빠진 칸을 확인해 주세요.");
  }
  if (state.cell || state.record.length > 0) {
    finishRecord(state);
  }
  return state.records;
}

type DelimitedParserState = {
  records: string[][];
  record: string[];
  cell: string;
  inQuotes: boolean;
};

function consumeQuotedCharacter(
  state: DelimitedParserState,
  char: string,
  next: string | undefined,
  index: number,
): number {
  if (char !== '"') {
    state.cell += char;
    return index;
  }
  if (next === '"') {
    state.cell += '"';
    return index + 1;
  }
  state.inQuotes = false;
  return index;
}

function consumeUnquotedCharacter(
  state: DelimitedParserState,
  char: string,
  next: string | undefined,
  delimiter: "," | "\t",
  index: number,
): number {
  if (char === '"') {
    state.inQuotes = true;
  } else if (char === delimiter) {
    finishCell(state);
  } else if (char === "\r" || char === "\n") {
    finishRecord(state);
    return char === "\r" && next === "\n" ? index + 1 : index;
  } else {
    state.cell += char;
  }
  return index;
}

function finishCell(state: DelimitedParserState): void {
  state.record.push(state.cell);
  state.cell = "";
}

function finishRecord(state: DelimitedParserState): void {
  finishCell(state);
  state.records.push(state.record);
  state.record = [];
}

function assertRequiredColumns(header: string[]): void {
  const missingColumns = REVIEW_COLUMNS.filter(
    (column) => !header.includes(column),
  );
  if (missingColumns.length > 0) {
    throw new Error(
      `검수표 필수 컬럼이 없습니다: ${missingColumns.join(", ")}`,
    );
  }
}
