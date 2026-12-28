import { parseCsv, type GtfsRow } from "./parse";

/** A row and the exact text it was read from. No text = it has to be written out. */
type Line = { row: GtfsRow; text: string | null };

/**
 * One file of a feed that can be changed a row at a time. Rows left alone keep
 * their exact text, columns nobody here has heard of included, so comparing the
 * file before and after shows the change and nothing else.
 */
export class FeedFile {
  readonly columns: string[];
  changed = false;
  private lines: Line[];
  private readonly head: string;
  private readonly newline: string;

  constructor(private readonly original: string | null, columns: string[] = []) {
    const [head = "", ...records] = original === null ? [] : splitRecords(original);
    const rows = original === null ? [] : parseCsv(original);
    this.head = head || columns.join(",");
    this.newline = original?.includes("\r\n") ? "\r\n" : "\n";
    this.columns = original === null ? columns : parseHeader(head);
    // If the two readings ever disagree on where rows end, the text can't be trusted.
    const aligned = records.length === rows.length;
    this.lines = rows.map((row, i) => ({ row, text: aligned ? records[i] : null }));
  }

  get rows(): GtfsRow[] {
    return this.lines.map((line) => line.row);
  }

  add(rows: GtfsRow[]): void {
    if (rows.length === 0) return;
    this.lines.push(...rows.map((row) => ({ row, text: null })));
    this.changed = true;
  }

  /** Changes or drops rows. `edit` returns the same row to leave it, or null to drop it. */
  edit(edit: (row: GtfsRow) => GtfsRow | null): void {
    this.lines = this.lines.flatMap((line) => {
      const next = edit(line.row);
      if (next === line.row) return [line];
      this.changed = true;
      return next ? [{ row: next, text: null }] : [];
    });
  }

  toText(): string {
    if (!this.changed) return this.original ?? "";
    const text = this.lines.map(
      (line) => line.text ?? this.columns.map((column) => quoted(line.row[column] ?? "")).join(",")
    );
    return [this.head, ...text, ""].join(this.newline);
  }
}

const quoted = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

const parseHeader = (head: string) => Object.keys(parseCsv(`${head}\n${head}`)[0] ?? {});

/** A CSV file's records as text, without the empty ones. A line break inside quotes doesn't end one. */
function splitRecords(text: string): string[] {
  const records: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i <= text.length; i++) {
    if (text[i] === '"') inQuotes = !inQuotes;
    if (i < text.length && (text[i] !== "\n" || inQuotes)) continue;
    const record = text.slice(start, i).replace(/\r$/, "");
    if (record.trim()) records.push(record);
    start = i + 1;
  }
  return records;
}
